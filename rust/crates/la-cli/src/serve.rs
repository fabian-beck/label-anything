//! `serve`: the HTTP server.
//!
//! One thread looks after all connections, so a client costs little and never waits for
//! another one. Solves run on threads of their own, at most `--workers` at a time.

use crate::{say, without_bom, Failure, ServeArgs};
use hyper::body::{Body, Incoming};
use hyper::header::{self, HeaderName, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use label_anything::NativeEnv;
use serde_json::json;
use std::convert::Infallible;
use std::future::{poll_fn, Future};
use std::pin::{pin, Pin};
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{watch, Semaphore};
use tokio::time::{sleep, sleep_until, timeout, Instant};

/// How long a client may take to send a request, and to take the answer and send the next.
const PATIENCE: Duration = Duration::from_secs(180);

/// How long requests in progress may go on when the server is asked to end: `docker stop`
/// kills after 10 s.
const GRACE: Duration = Duration::from_secs(8);

pub fn serve(args: ServeArgs) -> Result<ExitCode, Failure> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("cannot start the server: {e}"))?;
    let ended = runtime.block_on(listen(args));
    // does not wait for a solve that takes longer than the grace period
    runtime.shutdown_background();
    ended?;
    Ok(ExitCode::SUCCESS)
}

async fn listen(args: ServeArgs) -> Result<(), String> {
    let ServeArgs {
        host,
        port,
        allow_files,
        workers,
        max_body,
    } = args;
    let failed = |e| format!("cannot listen on {host}, port {port}: {e}");
    let listener = TcpListener::bind((host.as_str(), port))
        .await
        .map_err(failed)?;
    let address = listener.local_addr().map_err(failed)?;
    let files = allow_files || address.ip().is_loopback();
    let workers = workers.map(usize::from).unwrap_or_else(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
    });
    say(&format!(
        "label-anything serving on http://{address} (POST /place, POST /validate; {workers} workers; file access {})",
        if files { "on" } else { "off; --allow-files turns it on" }
    ));
    let server = Server {
        files,
        max_body: (max_body as usize) << 20,
        workers: Arc::new(Semaphore::new(workers)),
        patience: PATIENCE,
    };
    run(server, listener, end_signal())
        .await
        .map_err(|e| format!("cannot wait for signals: {e}"))
}

/// Accepts connections until `asked_to_end`. Then nobody gets in any more, and requests in
/// progress have a while to finish.
async fn run(
    server: Server,
    listener: TcpListener,
    asked_to_end: impl Future<Output = std::io::Result<()>>,
) -> std::io::Result<()> {
    let server = Arc::new(server);
    // Every connection holds a receiver. A message asks them all to end; none is left when
    // they have.
    let (ending, _) = watch::channel(());
    let mut asked_to_end = pin!(asked_to_end);
    let mut reported: Option<Instant> = None;
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            asked = &mut asked_to_end => {
                asked?;
                break;
            }
        };
        match accepted {
            Ok((stream, _)) => {
                tokio::spawn(connection(stream, Arc::clone(&server), ending.subscribe()));
            }
            // as a rule, no file descriptor is left: new clients wait until others are gone
            Err(e) => {
                if reported.is_none_or(|t| t.elapsed() > Duration::from_secs(60)) {
                    say(&format!("label-anything: cannot accept a connection: {e}"));
                    reported = Some(Instant::now());
                }
                sleep(Duration::from_millis(50)).await;
            }
        }
    }
    drop(listener);
    let _ = ending.send(());
    tokio::select! {
        () = ending.closed() => {}
        // asked twice: at once
        _ = end_signal() => {}
        () = sleep(GRACE) => say("label-anything: ended before all requests were answered"),
    }
    Ok(())
}

/// Waits for Ctrl-C or, on Unix, SIGTERM. Both end the server also where they are ignored
/// by default, as the first process of a container.
async fn end_signal() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        let mut terminate =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
        tokio::select! {
            _ = terminate.recv() => Ok(()),
            interrupted = tokio::signal::ctrl_c() => interrupted,
        }
    }
    #[cfg(not(unix))]
    tokio::signal::ctrl_c().await
}

/// Answers the requests of a connection, one after the other.
async fn connection(mut stream: TcpStream, server: Arc<Server>, mut ending: watch::Receiver<()>) {
    // TCP would hold back the end of a long answer until the client has acknowledged the
    // rest, which most take 40 ms for
    let _ = stream.set_nodelay(true);
    let (server, deadline) = (&*server, &Deadline::new(server.patience));
    let service = service_fn(move |request| async move {
        deadline.suspend();
        let answer = server.answer(request).await;
        deadline.renew();
        Ok::<_, Infallible>(answer)
    });
    let mut http = pin!(http1::Builder::new()
        .title_case_headers(true)
        .serve_connection(TokioIo::new(&mut stream), service));
    loop {
        tokio::select! {
            // done, or the client is gone
            _ = http.as_mut() => return,
            _ = ending.changed() => http.as_mut().graceful_shutdown(),
            () = deadline.passed() => return,
        }
    }
}

/// When a connection is closed because its client has neither taken the answer nor sent the
/// next request.
struct Deadline {
    patience: Duration,
    /// `None` while the client waits for the server.
    at: Mutex<Option<Instant>>,
}

impl Deadline {
    fn new(patience: Duration) -> Deadline {
        Deadline {
            patience,
            at: Mutex::new(Some(Instant::now() + patience)),
        }
    }

    fn renew(&self) {
        *self.at.lock().unwrap() = Some(Instant::now() + self.patience);
    }

    fn suspend(&self) {
        *self.at.lock().unwrap() = None;
    }

    async fn passed(&self) {
        loop {
            let at = *self.at.lock().unwrap();
            match at {
                Some(at) if at <= Instant::now() => return,
                Some(at) => sleep_until(at).await,
                None => sleep(self.patience).await,
            }
        }
    }
}

struct Server {
    /// Problems may read files.
    files: bool,
    /// The largest request body in bytes.
    max_body: usize,
    /// A permit for each solve that may run at the same time.
    workers: Arc<Semaphore>,
    patience: Duration,
}

impl Server {
    async fn answer(&self, request: Request<Incoming>) -> Response<String> {
        let (head, mut body) = request.into_parts();
        let read = timeout(self.patience, self.read(&mut body));
        let text = match read.await {
            Ok(Ok(text)) => text,
            Ok(Err(answer)) => return give_up(body, answer),
            Err(_) => {
                let seconds = self.patience.as_secs();
                let message = format!("the request body did not arrive within {seconds} s");
                return give_up(
                    body,
                    error(StatusCode::REQUEST_TIMEOUT, "timeout", &message),
                );
            }
        };
        // A request with an Origin header comes from a web page. Any page may ask this server
        // to solve a problem (CORS), so such a problem must not read files: the page would
        // learn which files exist, and see images through the debug overlay.
        let files = self.files && !head.headers.contains_key(header::ORIGIN);
        match (&head.method, head.uri.path()) {
            // browsers ask before they POST with Content-Type: application/json
            (&Method::OPTIONS, _) => with_headers(
                respond(StatusCode::NO_CONTENT, String::new()),
                &[
                    (header::ACCESS_CONTROL_ALLOW_METHODS, "POST, GET, OPTIONS"),
                    (header::ACCESS_CONTROL_ALLOW_HEADERS, "Content-Type"),
                    (header::ACCESS_CONTROL_MAX_AGE, "86400"),
                ],
            ),
            // malformed JSON is an invalid problem, as on the command line: 422 here, a
            // `parse` error in the report of /validate
            (&Method::POST, "/place") => {
                self.work(move || {
                    let mut env = NativeEnv::new();
                    env.allow_files = files;
                    match label_anything::place_json_with(&text, &env) {
                        Ok(result) => respond(StatusCode::OK, result),
                        Err(errors) => respond(
                            StatusCode::UNPROCESSABLE_ENTITY,
                            format!("{{\"errors\":{errors}}}"),
                        ),
                    }
                })
                .await
            }
            (&Method::POST, "/validate") => {
                self.work(move || {
                    let report = label_anything::validate_json(&text);
                    respond(
                        StatusCode::OK,
                        serde_json::to_string(&report).unwrap_or_default(),
                    )
                })
                .await
            }
            (&Method::GET | &Method::HEAD, "/" | "/health") => respond(
                StatusCode::OK,
                json!({"name": "label-anything", "version": label_anything::VERSION}).to_string(),
            ),
            (method, path @ ("/place" | "/validate")) => not_allowed(path, method, "POST, OPTIONS"),
            (method, path @ ("/" | "/health")) => not_allowed(path, method, "GET, HEAD, OPTIONS"),
            (_, path) => error(
                StatusCode::NOT_FOUND,
                "not_found",
                &format!("there is no '{path}' (POST /place, POST /validate, GET /health)"),
            ),
        }
    }

    /// The text of a request body, or the answer to one that cannot be used.
    async fn read(&self, body: &mut Incoming) -> Result<String, Response<String>> {
        let too_large = || {
            let limit = self.max_body >> 20;
            let message = format!("the request body is larger than {limit} MiB (--max-body)");
            error(StatusCode::PAYLOAD_TOO_LARGE, "limit", &message)
        };
        let unreadable = |message: &str| error(StatusCode::BAD_REQUEST, "parse", message);
        // what the client announces: without having read any of it
        if body.size_hint().lower() > self.max_body as u64 {
            return Err(too_large());
        }
        let mut bytes = Vec::new();
        while let Some(frame) = next_frame(body).await {
            let frame = frame.map_err(|e| unreadable(&format!("invalid request body: {e}")))?;
            let data = frame.into_data().unwrap_or_default(); // trailers have none
            if bytes.len() + data.len() > self.max_body {
                return Err(too_large());
            }
            bytes.extend_from_slice(&data);
        }
        String::from_utf8(bytes)
            .map(without_bom)
            .map_err(|_| unreadable("the request body is not UTF-8 text (is it compressed?)"))
    }

    /// Runs `job` on its own thread as soon as a worker is free.
    async fn work(
        &self,
        job: impl FnOnce() -> Response<String> + Send + 'static,
    ) -> Response<String> {
        let worker = Arc::clone(&self.workers).acquire_owned().await;
        let job = tokio::task::spawn_blocking(move || {
            // busy to the end of the job, also when its client no longer waits
            let _worker = worker;
            job()
        });
        // an error is a panic in the engine: it is this request's alone
        job.await.unwrap_or_else(|_| {
            error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "internal error (panic) in label placement",
            )
        })
    }
}

async fn next_frame(
    body: &mut Incoming,
) -> Option<Result<hyper::body::Frame<hyper::body::Bytes>, hyper::Error>> {
    poll_fn(|cx| Pin::new(&mut *body).poll_frame(cx)).await
}

/// Ends the connection with `answer`, which comes before the end of the request: many clients
/// read no answer until they have sent everything, so the rest is taken and dropped.
fn give_up(mut body: Incoming, answer: Response<String>) -> Response<String> {
    tokio::spawn(async move { while let Some(Ok(_)) = next_frame(&mut body).await {} });
    with_headers(answer, &[(header::CONNECTION, "close")])
}

fn respond(status: StatusCode, json: String) -> Response<String> {
    let mut answer = Response::new(json);
    *answer.status_mut() = status;
    with_headers(
        answer,
        &[
            (header::CONTENT_TYPE, "application/json"),
            (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
        ],
    )
}

fn with_headers(
    mut answer: Response<String>,
    headers: &[(HeaderName, &'static str)],
) -> Response<String> {
    for (name, value) in headers {
        answer
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    answer
}

/// An error in the form of those of `/place`.
fn error(status: StatusCode, code: &str, message: &str) -> Response<String> {
    let error = json!({"pointer": "", "code": code, "message": message});
    respond(status, json!({ "errors": [error] }).to_string())
}

fn not_allowed(path: &str, method: &Method, allowed: &'static str) -> Response<String> {
    let message = format!("'{path}' takes {allowed}, not {method}");
    with_headers(
        error(StatusCode::METHOD_NOT_ALLOWED, "not_allowed", &message),
        &[(header::ALLOW, allowed)],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{ErrorKind, Read, Write};

    fn server(patience: Duration) -> Server {
        Server {
            files: false,
            max_body: 1 << 20,
            workers: Arc::new(Semaphore::new(1)),
            patience,
        }
    }

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
    }

    #[test]
    fn clients_that_stop_are_given_up() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            runtime().block_on(async {
                let listener = TcpListener::from_std(listener).unwrap();
                let never = std::future::pending();
                run(server(Duration::from_secs(1)), listener, never).await
            })
        });
        let connect = || {
            let client = std::net::TcpStream::connect(address).unwrap();
            let limit = Some(Duration::from_secs(60));
            client.set_read_timeout(limit).unwrap();
            client.set_write_timeout(limit).unwrap();
            client
        };
        let answer_to = |request: &str| {
            let mut client = connect();
            client.write_all(request.as_bytes()).unwrap();
            let mut answer = String::new();
            client.read_to_string(&mut answer).unwrap();
            answer
        };
        std::thread::scope(|s| {
            s.spawn(|| assert_eq!(answer_to("GET /health HTTP/1.1\r\nHost: loc"), ""));
            s.spawn(|| {
                let answer = answer_to("POST /place HTTP/1.1\r\nContent-Length: 9\r\n\r\n{");
                assert!(answer.starts_with("HTTP/1.1 408 "), "{answer}");
                assert!(answer.contains(r#""code":"timeout""#), "{answer}");
            });
            // asks and asks, and takes no answer
            s.spawn(|| {
                let mut client = connect();
                let request = b"GET /health HTTP/1.1\r\n\r\n";
                let end =
                    std::iter::repeat_with(|| client.write_all(request)).find_map(Result::err);
                let end = end.unwrap().kind();
                assert!(
                    !matches!(end, ErrorKind::WouldBlock | ErrorKind::TimedOut),
                    "{end}"
                );
            });
        });
    }

    #[test]
    fn a_panic_is_an_error_of_its_request_only() {
        let server = server(PATIENCE);
        runtime().block_on(async {
            let answer = server.work(|| panic!("a bug in the engine")).await;
            assert_eq!(answer.status(), StatusCode::INTERNAL_SERVER_ERROR);
            assert!(answer.body().contains(r#""code":"internal""#));
            // the worker is free again
            let answer = server.work(|| respond(StatusCode::OK, String::new())).await;
            assert_eq!(answer.status(), StatusCode::OK);
        });
    }
}
