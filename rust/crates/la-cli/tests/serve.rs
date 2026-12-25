//! End-to-end tests of `label-anything serve`.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

const BIN: &str = env!("CARGO_BIN_EXE_label-anything");

/// A running server, killed when dropped.
struct Server {
    process: Child,
    port: u16,
}

impl Server {
    /// Starts a server on a free port, which its first line on stderr names.
    fn start(args: &[&str]) -> Server {
        let mut command = Command::new(BIN);
        command.args(["serve", "--port", "0"]).args(args);
        Server::run(command)
    }

    fn run(mut command: Command) -> Server {
        let mut process = command.stderr(Stdio::piped()).spawn().unwrap();
        let line = line_of_stderr(&mut process);
        let port = line
            .strip_prefix("label-anything serving on http://127.0.0.1:")
            .and_then(|l| l.split(' ').next()?.parse().ok())
            .unwrap_or_else(|| panic!("{line}"));
        Server { process, port }
    }

    fn connect(&self) -> Client {
        let stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        Client(BufReader::new(stream))
    }

    /// The answer to a request on a connection of its own.
    fn ask(&self, request: &str) -> Answer {
        let mut client = self.connect();
        client.send(request);
        client.answer()
    }
}

/// The next line on stderr, which the server writes one at a time.
fn line_of_stderr(process: &mut Child) -> String {
    let mut line = String::new();
    let mut stderr = BufReader::new(process.stderr.as_mut().unwrap());
    stderr.read_line(&mut line).unwrap();
    line
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

/// A connection to the server.
struct Client(BufReader<TcpStream>);

impl Client {
    fn send(&mut self, request: &str) {
        self.0.get_mut().write_all(request.as_bytes()).unwrap();
    }

    /// The next answer.
    fn answer(&mut self) -> Answer {
        let mut head = String::new();
        while !head.ends_with("\r\n\r\n") {
            let n = self.0.read_line(&mut head).expect("an answer");
            assert!(n > 0, "the connection was closed: {head:?}");
        }
        let length = head
            .lines()
            .find_map(|l| l.strip_prefix("Content-Length: "))
            .map_or(0, |n| n.parse().unwrap());
        let mut body = vec![0; length];
        self.0.read_exact(&mut body).unwrap();
        Answer {
            status: head[9..12].parse().unwrap(),
            head,
            body: String::from_utf8(body).unwrap(),
        }
    }

    fn is_closed(&mut self) -> bool {
        matches!(self.0.read(&mut [0]), Ok(0))
    }
}

struct Answer {
    status: u16,
    head: String,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or_else(|e| panic!("{e}: {}", self.body))
    }

    /// The status and the code of the error: every error has the form of those of /place.
    fn error(&self) -> (u16, String) {
        let error = &self.json()["errors"][0];
        assert!(error["pointer"].is_string() && error["message"].is_string());
        (self.status, error["code"].as_str().unwrap().to_string())
    }
}

const HEALTH: &str = "GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n";

fn post(path: &str, body: &str) -> String {
    let length = body.len();
    format!("POST {path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: {length}\r\n\r\n{body}")
}

/// `request` with more header lines.
fn with(request: &str, headers: &str) -> String {
    request.replacen(
        "Host: localhost\r\n",
        &format!("Host: localhost\r\n{headers}"),
        1,
    )
}

/// A problem with one label.
fn problem() -> Value {
    json!({"items": [{"id": "a", "anchor": {"type": "point", "x": 50, "y": 50},
                      "label": {"type": "text", "text": "A"}}]})
}

#[test]
fn a_request_waits_for_no_other_connection() {
    let server = Server::start(&["--workers", "1"]);
    let start = std::sync::Barrier::new(32);
    let client = || {
        start.wait();
        let mut client = server.connect();
        for _ in 0..4 {
            client.send(&post("/place", &problem().to_string()));
            assert_eq!(client.answer().json()["stats"]["placed"], 1);
        }
        client
    };
    // all stay connected until the last one has its answers
    let _connected: Vec<Client> = std::thread::scope(|s| {
        let clients: Vec<_> = (0..32).map(|_| s.spawn(client)).collect();
        clients.into_iter().map(|c| c.join().unwrap()).collect()
    });
}

/// On a kept-alive connection a body sent after its header waits 40 ms for the client's
/// acknowledgement of the header: the server sends both at once.
#[test]
fn header_and_body_come_together() {
    let server = Server::start(&[]);
    let mut stream = server.connect().0.into_inner();
    let mut answer = vec![0; 1 << 16];
    for _ in 0..5 {
        stream
            .write_all(post("/place", &problem().to_string()).as_bytes())
            .unwrap();
        let n = stream.read(&mut answer).unwrap();
        assert!(
            answer[..n].ends_with(b"}"),
            "one read gives the whole answer"
        );
    }
}

#[test]
fn every_error_has_the_same_form() {
    let server = Server::start(&["--max-body", "1"]);
    let mut client = server.connect();
    let mut ask = |request: &str| {
        client.send(request);
        client.answer()
    };
    // malformed JSON is an invalid problem: 422 from /place, an error in the report of /validate
    assert_eq!(ask(&post("/place", "{bad")).error(), (422, "parse".into()));
    assert_eq!(
        ask(&post("/validate", "{bad")).error(),
        (200, "parse".into())
    );
    let answer = ask(&post("/plaice", "{}"));
    assert_eq!(answer.error(), (404, "not_found".into()));
    let answer = ask("GET /place HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(answer.error(), (405, "not_allowed".into()));
    assert!(answer.head.contains("\r\nAllow: POST, OPTIONS\r\n"));
    // the connection is still good
    assert_eq!(ask(HEALTH).status, 200);
}

#[test]
fn head_asks_for_the_header_of_get() {
    let server = Server::start(&[]);
    let mut client = server.connect();
    client.send(&HEALTH.replace("GET", "HEAD"));
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        client.0.read_line(&mut head).unwrap();
    }
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    client.send(HEALTH);
    assert_eq!(client.answer().json()["name"], "label-anything"); // no body before this answer
}

#[test]
fn web_pages_may_ask() {
    let server = Server::start(&[]);
    let preflight = server.ask(
        "OPTIONS /place HTTP/1.1\r\nHost: localhost\r\nOrigin: http://example.com\r\n\
         Access-Control-Request-Method: POST\r\n\r\n",
    );
    assert_eq!(preflight.status, 204);
    for header in [
        "Access-Control-Allow-Origin: *",
        "Access-Control-Allow-Methods: POST, GET, OPTIONS",
        "Access-Control-Allow-Headers: Content-Type",
    ] {
        assert!(preflight.head.contains(header), "{}", preflight.head);
    }
    let request = post("/place", &problem().to_string());
    let answer = server.ask(&with(&request, "Origin: http://example.com\r\n"));
    assert_eq!(answer.status, 200);
    assert!(answer.head.contains("Access-Control-Allow-Origin: *"));
}

/// Clients that would rather speak HTTP/2 or WebSocket say so and go on with HTTP/1.1.
#[test]
fn offers_of_another_protocol_are_ignored() {
    let server = Server::start(&[]);
    let offer = "Connection: Upgrade, HTTP2-Settings\r\nUpgrade: h2c\r\n\
                 HTTP2-Settings: AAEAAEAAAAIAAAABAAMAAABkAAQBAAAAAAUAAEAA\r\n";
    let mut client = server.connect();
    for _ in 0..2 {
        client.send(&with(&post("/place", &problem().to_string()), offer));
        assert_eq!(client.answer().json()["stats"]["placed"], 1);
    }
}

#[test]
fn large_bodies_are_refused_before_they_arrive() {
    let server = Server::start(&["--max-body", "1"]);
    // only the header: the answer does not wait for a body, and no memory is set aside for it
    for length in [
        "1048577",
        "100000000000000",
        "9223372036854775807",
        "18446744073709551613",
    ] {
        for path in ["/place", "/nowhere"] {
            let mut client = server.connect();
            client.send(&format!(
                "POST {path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: {length}\r\n\r\n"
            ));
            assert_eq!(client.answer().error(), (413, "limit".into()), "{length}");
        }
    }
    // a client that sends everything before it looks for the answer gets to see it
    let mut client = server.connect();
    client.send(&post("/place", &" ".repeat(20 << 20)));
    assert_eq!(client.answer().error(), (413, "limit".into()));
    assert!(client.is_closed());
    // without a length
    let mut client = server.connect();
    client.send("POST /place HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n");
    for _ in 0..3 {
        client.send(&format!("80000\r\n{}\r\n", " ".repeat(0x80000)));
    }
    assert_eq!(client.answer().error(), (413, "limit".into()));
    assert_eq!(server.ask(HEALTH).status, 200);
}

#[test]
fn problems_read_files_only_where_allowed() {
    // the file is read, and is no image
    let image = format!("{}/../../../fonts/README.md", env!("CARGO_MANIFEST_DIR"));
    let problem = json!({"items": [], "obstacles": {"raster": {"source": image}}}).to_string();
    let from_program = post("/place", &problem);
    // any web page can reach the server, and must not learn about the machine's files
    let from_page = with(&from_program, "Origin: https://example.com\r\n");
    let refused = |server: &Server, request: &str| {
        let answer = server.ask(request);
        assert_eq!(answer.status, 422);
        answer.body.contains("file access disabled")
    };
    let server = Server::start(&[]);
    assert!(refused(&server, &from_program) && refused(&server, &from_page));
    let server = Server::start(&["--allow-files"]);
    assert!(!refused(&server, &from_program) && refused(&server, &from_page));
}

/// Problems whose background is a named pipe keep a worker busy until the test feeds it.
#[cfg(unix)]
mod busy {
    use super::*;
    use std::fs::{File, OpenOptions};
    use std::net::Shutdown;
    use std::path::PathBuf;

    struct Pipe(PathBuf);

    impl Pipe {
        fn new(name: &str) -> Pipe {
            let path = std::env::temp_dir().join(format!("la-serve-{}-{name}", std::process::id()));
            let _ = std::fs::remove_file(&path);
            assert!(Command::new("mkfifo")
                .arg(&path)
                .status()
                .unwrap()
                .success());
            Pipe(path)
        }

        /// A request that waits for the pipe.
        fn request(&self) -> String {
            let mut problem = problem();
            problem["obstacles"] = json!({"svg": {"path": self.0}});
            post("/place", &problem.to_string())
        }

        /// Returns when a solve has come to read the pipe.
        fn reached(&self) -> File {
            OpenOptions::new().write(true).open(&self.0).unwrap()
        }
    }

    impl Drop for Pipe {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    fn let_go(mut pipe: File) {
        pipe.write_all(b"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"90\" height=\"90\"/>")
            .unwrap();
    }

    #[test]
    fn health_does_not_wait_for_a_worker() {
        let server = Server::start(&["--workers", "1", "--allow-files"]);
        let (first, second) = (Pipe::new("first"), Pipe::new("second"));
        let mut busy = server.connect();
        busy.send(&first.request());
        let running = first.reached();
        // requests whose clients give up before their turn are not solved: this one would
        // keep the only worker for good
        let mut gone = server.connect();
        gone.send(&second.request());
        assert_eq!(server.ask(HEALTH).status, 200);
        gone.0.get_ref().shutdown(Shutdown::Write).unwrap();
        assert!(gone.is_closed());
        let mut waiting = server.connect();
        waiting.send(&post("/place", &problem().to_string()));
        assert_eq!(server.ask(HEALTH).status, 200);
        let_go(running);
        assert_eq!(busy.answer().status, 200);
        assert_eq!(waiting.answer().status, 200);
    }

    #[test]
    fn a_signal_ends_the_server_after_the_running_solves() {
        for signal in ["-TERM", "-INT"] {
            let mut server = Server::start(&["--allow-files"]);
            let pipe = Pipe::new(signal);
            let mut idle = server.connect();
            idle.send(HEALTH);
            assert_eq!(idle.answer().status, 200);
            let mut busy = server.connect();
            busy.send(&pipe.request());
            let running = pipe.reached();
            let id = server.process.id().to_string();
            assert!(Command::new("kill")
                .args([signal, &id])
                .status()
                .unwrap()
                .success());
            // idle connections are closed, and nobody gets in any more
            assert!(idle.is_closed());
            assert!(TcpStream::connect(("127.0.0.1", server.port)).is_err());
            let_go(running);
            assert_eq!(busy.answer().status, 200);
            assert_eq!(server.process.wait().unwrap().code(), Some(0));
        }
    }

    #[test]
    fn running_out_of_descriptors_is_no_end() {
        let mut command = Command::new("sh");
        command.args(["-c", "ulimit -n 40; exec \"$0\" serve --port 0", BIN]);
        let mut server = Server::run(command);
        let mut clients: Vec<Client> = (0..60).map(|_| server.connect()).collect();
        let line = line_of_stderr(&mut server.process);
        assert!(line.contains("cannot accept a connection"), "{line}");
        // the last one waits until others have gone
        let mut last = clients.pop().unwrap();
        last.send(HEALTH);
        drop(clients);
        assert_eq!(last.answer().status, 200);
    }
}
