//! C ABI of Label Anything (see `include/label_anything.h`).
//!
//! JSON in, JSON out. `la_place_json` also accepts a raster background as raw pixels,
//! which skips base64 and image decoding entirely (the buffer is read once).
//!
//! With the cargo feature `jni`, the same library also exports the JNI entry points of
//! the Java binding (`bindings/java`, class `io.github.fabianbeck.labelanything.JniNative`).
//! Both entry points share the implementation below, so the C ABI (used by the Java FFM
//! path) and the JNI path give identical results.

use label_anything::{Env, NativeEnv, RgbaImage};
use serde_json::Value;
use std::cell::Cell;
use std::ffi::{c_char, CStr, CString};
use std::sync::atomic::{AtomicI32, Ordering};
use std::time::{Duration, Instant};

#[cfg(feature = "jni")]
mod jni;

pub const LA_OK: i32 = 0;
pub const LA_INVALID: i32 = 1;
pub const LA_ERROR: i32 = 2;

const LA_NO_FILES: u32 = 1;
const LA_NO_CLOCK: u32 = 2;
const LA_BGRA: u32 = 4;

/// `la_options` of the header.
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Options {
    size: usize,
    pixels: *const u8,
    pixels_size: usize,
    width: u32,
    height: u32,
    stride: usize,
    flags: u32,
    timeout_ms: u32,
    cancel: *const i32,
}

/// `LA_OPTIONS_INIT`
const DEFAULT_OPTIONS: Options = Options {
    size: std::mem::size_of::<Options>(),
    pixels: std::ptr::null(),
    pixels_size: 0,
    width: 0,
    height: 0,
    stride: 0,
    flags: 0,
    timeout_ms: 0,
    cancel: std::ptr::null(),
};

impl Options {
    /// The options of a call. This error and the others (JSON) are for options that cannot be
    /// right.
    ///
    /// # Safety
    /// `ptr` must be NULL or point to a `la_options`, or at least to its `size`.
    unsafe fn read(ptr: *const Options) -> Result<Options, String> {
        if ptr.is_null() {
            return Ok(DEFAULT_OPTIONS);
        }
        let (size, known) = ((*ptr).size, DEFAULT_OPTIONS.size);
        if size != known {
            return Err(wrong(&format!(
                "options.size is {size} instead of {known}: start with LA_OPTIONS_INIT of the header of version {}",
                env!("CARGO_PKG_VERSION")
            )));
        }
        let unknown = (*ptr).flags & !(LA_NO_FILES | LA_NO_CLOCK | LA_BGRA);
        if unknown != 0 {
            return Err(wrong(&format!(
                "options.flags has unknown bits: {unknown:#x}"
            )));
        }
        Ok(*ptr)
    }

    /// The bytes from one row of the pixels to the next, or `None` without pixels.
    fn stride(&self) -> Result<Option<usize>, String> {
        let (width, height, size) = (self.width, self.height, self.pixels_size);
        let given = [!self.pixels.is_null(), size > 0, width > 0, height > 0];
        if given == [false; 4] {
            return Ok(None);
        }
        if given != [true; 4] {
            return Err(wrong("a background needs options.pixels, options.pixels_size, options.width and options.height"));
        }
        let row = 4 * u128::from(width);
        let stride = match self.stride as u128 {
            0 => row,
            s => s,
        };
        if stride < row {
            return Err(wrong(&format!(
                "options.stride is {stride}, but a row of {width} pixels has {row} bytes"
            )));
        }
        let needed = stride * u128::from(height - 1) + row;
        if needed > size as u128 {
            return Err(wrong(&format!(
                "options.pixels_size is {size}, but {width}x{height} pixels need {needed} bytes"
            )));
        }
        Ok(Some(stride as usize)) // no more than `size`, or the only row's
    }

    /// The pixels as the engine wants them: RGBA, without gaps between the rows.
    ///
    /// # Safety
    /// `pixels` must be NULL or point to `pixels_size` readable bytes.
    unsafe fn image(&self) -> Result<Option<RgbaImage>, String> {
        let Some(stride) = self.stride()? else {
            return Ok(None);
        };
        let (width, height) = (self.width, self.height);
        let (mut data, _) = pixel_memory(width, height)?;
        for y in 0..height as usize {
            let row = self.pixels.add(y * stride);
            data.extend_from_slice(std::slice::from_raw_parts(row, 4 * width as usize));
        }
        if self.flags & LA_BGRA != 0 {
            let (pixels, _) = data.as_chunks_mut::<4>();
            pixels.iter_mut().for_each(|p| p.swap(0, 2));
        }
        Ok(Some(RgbaImage {
            width,
            height,
            data,
        }))
    }

    /// The environment of a solve that began at `start`.
    ///
    /// # Safety
    /// `cancel` must be NULL or valid for as long as the environment is used.
    unsafe fn env<'a>(&self, start: Instant, rgba: Option<RgbaImage>) -> CEnv<'a> {
        let mut inner = NativeEnv::new();
        inner.allow_files = self.flags & LA_NO_FILES == 0;
        inner.clock = self.flags & LA_NO_CLOCK == 0;
        CEnv {
            inner,
            rgba: Cell::new(rgba),
            cancel: self.cancel.cast::<AtomicI32>().as_ref(),
            deadline: (self.timeout_ms > 0)
                .then(|| start + Duration::from_millis(self.timeout_ms.into())),
        }
    }
}

struct CEnv<'a> {
    inner: NativeEnv,
    /// The pixels of the caller, until the engine takes them.
    rgba: Cell<Option<RgbaImage>>,
    cancel: Option<&'a AtomicI32>,
    deadline: Option<Instant>,
}

impl Env for CEnv<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.is_some_and(|c| c.load(Ordering::Relaxed) != 0)
            || self.deadline.is_some_and(|end| Instant::now() >= end)
    }
    fn raster_override(&self) -> Option<RgbaImage> {
        self.rgba.take()
    }
    fn read_file(&self, path: &str) -> Result<Vec<u8>, String> {
        self.inner.read_file(path)
    }
    fn now_ms(&self) -> f64 {
        self.inner.now_ms()
    }
    fn has_measure_callback(&self) -> bool {
        false
    }
}

fn out_string(dst: *mut *mut c_char, s: String) {
    if dst.is_null() {
        return;
    }
    let c = CString::new(s.replace('\0', "")).unwrap_or_default();
    // SAFETY: `dst` is a valid pointer provided by the caller (checked non-null).
    unsafe { *dst = c.into_raw() };
}

fn error_json(code: &str, message: &str) -> String {
    serde_json::json!([{ "pointer": "", "code": code, "message": message }]).to_string()
}

/// The error for a wrong option.
fn wrong(message: &str) -> String {
    error_json("invalid_value", message)
}

/// # Safety
/// `ptr` must be NULL or a NUL-terminated string that is valid for as long as the result.
unsafe fn read_str<'a>(ptr: *const c_char) -> Result<&'a str, String> {
    if ptr.is_null() {
        return Err("null string".into());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map_err(|e| format!("invalid UTF-8: {e}"))
}

/// Memory for a copy of the caller's pixels, and their number of bytes. The error (JSON) is
/// for a size that cannot be right, which would end the caller's process: a side above
/// `i32::MAX`, which is a negative number (the height of a top-down Windows bitmap), or more
/// bytes than there is memory for.
fn pixel_memory(width: u32, height: u32) -> Result<(Vec<u8>, usize), String> {
    let reserve = || {
        i32::try_from(width.max(height)).ok()?;
        let len = (width as usize)
            .checked_mul(height as usize)?
            .checked_mul(4)?;
        let mut data = Vec::new();
        data.try_reserve_exact(len).ok()?;
        Some((data, len))
    };
    reserve().ok_or_else(|| {
        let message = format!("raster of {width}x{height} pixels is too large");
        error_json("limit", &message)
    })
}

/// Runs `f`; its error is an `LA_ERROR`. So is a panic, with the code `internal`: unwinding
/// out of an `extern "C"` function would abort the caller's process.
fn guarded(what: &str, f: impl FnOnce() -> Result<(i32, String), String>) -> (i32, String) {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(f))
        .unwrap_or_else(|_| {
            let message = format!("internal error (panic) in {what}");
            Err(error_json("internal", &message))
        })
        .unwrap_or_else(|error| (LA_ERROR, error))
}

/// Solve a problem given as JSON text: the return code and the result JSON (or the JSON array
/// of errors).
fn place_text(text: &str, env: &CEnv) -> (i32, String) {
    match label_anything::place_json_with(text, env) {
        Ok(result) => (LA_OK, result),
        Err(errors) => (LA_INVALID, errors),
    }
}

/// Validate a problem given as JSON text: the return code and the report JSON.
fn validate_text(text: &str) -> (i32, String) {
    guarded("validation", || {
        let r = label_anything::validate_json(text);
        let code = if r.valid { LA_OK } else { LA_INVALID };
        Ok((code, serde_json::to_string(&r).unwrap_or_default()))
    })
}

/// Report JSON for a problem that is not even a string (NULL or invalid UTF-8).
fn validate_unreadable(message: &str) -> String {
    serde_json::json!({"valid": false, "errors": [{"pointer": "", "code": "parse", "message": message}], "warnings": []}).to_string()
}

/// Render the debug SVG of a problem and a result given as JSON text.
fn render_text(problem: &str, result: &str, env: &dyn Env) -> (i32, String) {
    let parse = |what: &str, text: &str| {
        serde_json::from_str::<Value>(text)
            .map_err(|e| error_json("parse", &format!("invalid {what} JSON: {e}")))
    };
    let svg = parse("problem", problem).and_then(|p| {
        label_anything::render_svg(&p, &parse("result", result)?, env)
            .map_err(|e| serde_json::to_string(&e.errors).unwrap_or_default())
    });
    match svg {
        Ok(svg) => (LA_OK, svg),
        Err(errors) => (LA_INVALID, errors),
    }
}

/// Solve a problem. See the header for the contract.
///
/// # Safety
/// `problem` must be NULL or a NUL-terminated string; `options` must be NULL or point to a
/// `la_options` whose `pixels` are `pixels_size` readable bytes, and whose `cancel` is NULL
/// or valid until the call returns; `result` must be NULL or a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_place_json(
    problem: *const c_char,
    options: *const Options,
    result: *mut *mut c_char,
) -> i32 {
    let start = Instant::now();
    let (code, out) = guarded("label placement", || {
        let text = read_str(problem).map_err(|e| error_json("parse", &e))?;
        let options = Options::read(options)?;
        let env = options.env(start, options.image()?);
        Ok(place_text(text, &env))
    });
    out_string(result, out);
    code
}

/// Validate a problem.
///
/// # Safety
/// `problem` must be NULL or a NUL-terminated string; `report` NULL or a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_validate_json(problem: *const c_char, report: *mut *mut c_char) -> i32 {
    let (code, out) = match read_str(problem) {
        Ok(text) => validate_text(text),
        Err(e) => (LA_INVALID, validate_unreadable(&e)),
    };
    out_string(report, out);
    code
}

/// Render the debug SVG overlay.
///
/// # Safety
/// `problem` and `result` must be NULL or NUL-terminated strings; `options` must be NULL or
/// point to a `la_options`; `svg` must be NULL or a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_render_svg(
    problem: *const c_char,
    result: *const c_char,
    options: *const Options,
    svg: *mut *mut c_char,
) -> i32 {
    let (code, out) = guarded("rendering", || {
        let read = |text| read_str(text).map_err(|e| error_json("parse", &e));
        let (problem, result) = (read(problem)?, read(result)?);
        let options = Options::read(options)?;
        let size = options.stride()?.map(|_| RgbaImage {
            width: options.width,
            height: options.height,
            data: Vec::new(), // the overlay does not show them
        });
        let env = options.env(Instant::now(), size);
        Ok(render_text(problem, result, &env))
    });
    out_string(svg, out);
    code
}

/// Library version (static).
#[no_mangle]
pub extern "C" fn la_version() -> *const c_char {
    static V: &[u8] = concat!(env!("CARGO_PKG_VERSION"), "\0").as_bytes();
    V.as_ptr() as *const c_char
}

/// Free a string returned by this library.
///
/// # Safety
/// `s` must be NULL or a pointer previously returned by this library and not yet freed.
#[no_mangle]
pub unsafe extern "C" fn la_free(s: *mut c_char) {
    if !s.is_null() {
        drop(CString::from_raw(s));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null;

    /// The code and the JSON or SVG that a function writes to its last argument.
    fn call(f: impl FnOnce(*mut *mut c_char) -> i32) -> (i32, String) {
        let mut out: *mut c_char = std::ptr::null_mut();
        let code = f(&mut out);
        let text = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
        unsafe { la_free(out) };
        (code, text)
    }

    fn place(problem: &str, options: *const Options) -> (i32, Value) {
        let p = CString::new(problem).unwrap();
        let (code, text) = call(|out| unsafe { la_place_json(p.as_ptr(), options, out) });
        (code, serde_json::from_str(&text).unwrap())
    }

    /// `n` items around the middle of a canvas that a background defines.
    fn problem(n: usize) -> String {
        let item = |k: usize| {
            let x = 50.0 - k as f64 * 20.0 / n as f64;
            format!(
                r#"{{"anchor":{{"type":"point","x":{x},"y":30}},"label":{{"type":"text","text":"A{k}"}}}}"#
            )
        };
        let items: Vec<String> = (0..n).map(item).collect();
        format!(
            r#"{{"items":[{}],"obstacles":{{"raster":{{"source":"host"}}}},"avoid":{{"label":{{"ink":"hard"}}}}}}"#,
            items.join(",")
        )
    }

    /// 100x60 pixels, white but for a dark block at the right, with `gap` bytes after each row.
    fn pixels(gap: usize, dark: [u8; 4]) -> Vec<u8> {
        let row = |_| {
            (0..100)
                .flat_map(|x| if x > 55 { dark } else { [255; 4] })
                .chain(std::iter::repeat_n(9, gap))
        };
        let mut data: Vec<u8> = (0..60).flat_map(row).collect();
        data.truncate(60 * (400 + gap) - gap);
        data
    }

    fn with_pixels(data: &[u8], gap: usize, flags: u32) -> Options {
        Options {
            pixels: data.as_ptr(),
            pixels_size: data.len(),
            width: 100,
            height: 60,
            stride: if gap == 0 { 0 } else { 400 + gap },
            flags,
            ..DEFAULT_OPTIONS
        }
    }

    #[test]
    fn roundtrip() {
        let (code, result) = place(
            r#"{"items":[{"anchor":{"type":"point","x":10,"y":10},"label":{"type":"text","text":"A"}}]}"#,
            null(),
        );
        assert_eq!((code, &result["stats"]["placed"]), (LA_OK, &1.into()));
        let (code, errors) = place(r#"{"items":[{"anchor":{"type":"point"}}]}"#, null());
        assert_eq!((code, &errors[0]["code"]), (LA_INVALID, &"required".into()));
        let (code, errors) = call(|out| unsafe { la_place_json(null(), null(), out) });
        assert_eq!(code, LA_ERROR);
        assert!(errors.contains("null string"), "{errors}");
    }

    #[test]
    fn rows_with_gaps_and_bgra_are_the_same_background() {
        let rgba = pixels(0, [80, 20, 0, 255]);
        let result = place(&problem(1), &with_pixels(&rgba, 0, LA_NO_CLOCK));
        assert_eq!(result.0, LA_OK, "{}", result.1);
        let side = |result: &Value| result["placements"][0]["anchor_side"].clone();
        let blank = place(&problem(1), &with_pixels(&[255; 24000], 0, 0));
        assert_eq!(side(&result.1), "left"); // the block is at the right
        assert_ne!(side(&blank.1), "left");
        let bgra = pixels(24, [0, 20, 80, 255]);
        let options = with_pixels(&bgra, 24, LA_NO_CLOCK | LA_BGRA);
        assert_eq!(place(&problem(1), &options), result);
    }

    #[test]
    fn options_that_cannot_be_right_are_errors() {
        let data = pixels(0, [0; 4]);
        let good = with_pixels(&data, 0, 0);
        let huge = usize::MAX;
        for (options, code, message) in [
            (
                Options { size: 0, ..good },
                "invalid_value",
                "options.size is 0 instead of",
            ),
            (
                Options { flags: 8, ..good },
                "invalid_value",
                "unknown bits: 0x8",
            ),
            (
                Options {
                    pixels: null(),
                    ..good
                },
                "invalid_value",
                "a background needs options.pixels",
            ),
            (
                Options { height: 0, ..good },
                "invalid_value",
                "a background needs options.pixels",
            ),
            (
                Options {
                    stride: 100,
                    ..good
                },
                "invalid_value",
                "a row of 100 pixels has 400 bytes",
            ),
            (
                Options { height: 61, ..good },
                "invalid_value",
                "options.pixels_size is 24000, but 100x61 pixels need 24400 bytes",
            ),
            // a negative height passed as unsigned; more bytes than an address space holds
            (
                Options {
                    width: 1,
                    height: -300i32 as u32,
                    pixels_size: huge,
                    ..good
                },
                "limit",
                "1x4294966996",
            ),
            (
                Options {
                    width: i32::MAX as u32,
                    height: 1 << 29,
                    pixels_size: huge,
                    ..good
                },
                "limit",
                "too large",
            ),
        ] {
            let (rc, errors) = place(&problem(1), &options);
            assert_eq!(
                (rc, &errors[0]["code"]),
                (LA_ERROR, &code.into()),
                "{errors}"
            );
            assert!(
                errors[0]["message"].as_str().unwrap().contains(message),
                "{errors}"
            );
        }
    }

    #[test]
    fn a_problem_reads_files_only_if_it_may() {
        let file = r#"{"canvas":{"width":10,"height":10},"items":[],"obstacles":{"svg":{"path":"Cargo.toml"}}}"#;
        let no_files = Options {
            flags: LA_NO_FILES,
            ..DEFAULT_OPTIONS
        };
        let p = CString::new(file).unwrap();
        let empty = CString::new(r#"{"version":"1","placements":[],"stats":{}}"#).unwrap();
        for (options, message) in [
            (null(), "unexpected content before the root element"),
            (&raw const no_files, "file access disabled"),
        ] {
            let (code, errors) = place(file, options);
            assert_eq!(code, LA_INVALID);
            assert!(errors.to_string().contains(message), "{errors}");
            let (code, errors) =
                call(|out| unsafe { la_render_svg(p.as_ptr(), empty.as_ptr(), options, out) });
            assert_eq!(code, LA_INVALID);
            assert!(errors.contains(message), "{errors}");
        }
    }

    #[test]
    fn a_solve_stops_when_the_host_or_the_clock_says_so() {
        let data = pixels(0, [0, 0, 0, 255]);
        let options = with_pixels(&data, 0, 0);
        let (stop, go) = (1, 0);
        for (options, cancelled) in [
            (
                Options {
                    cancel: &stop,
                    ..options
                },
                true,
            ),
            (
                Options {
                    timeout_ms: 1,
                    ..options
                },
                true,
            ), // (reading the problem takes longer)
            (
                Options {
                    cancel: &go,
                    timeout_ms: u32::MAX,
                    ..options
                },
                false,
            ),
        ] {
            let (code, result) = place(&problem(2000), &options);
            assert_eq!(
                (code, &result["stats"]["cancelled"]),
                (LA_OK, &cancelled.into())
            );
            assert_eq!(result["stats"]["hard_violations"], 0);
        }
    }

    #[test]
    fn the_engine_takes_the_pixels_without_another_copy() {
        let img = RgbaImage {
            width: 1,
            height: 1,
            data: vec![0; 4],
        };
        let at = img.data.as_ptr();
        let env = unsafe { DEFAULT_OPTIONS.env(Instant::now(), Some(img)) };
        assert_eq!(env.raster_override().unwrap().data.as_ptr(), at);
    }

    #[test]
    fn validate_and_render() {
        let bad = CString::new(r#"{"items":[{"anchor":{"type":"point","x":1}}]}"#).unwrap();
        let (code, report) = call(|out| unsafe { la_validate_json(bad.as_ptr(), out) });
        assert_eq!(code, LA_INVALID);
        assert!(report.starts_with(r#"{"valid":false,"#), "{report}");
        // the canvas is the background of the solve
        let data = pixels(0, [0, 0, 0, 255]);
        let options = with_pixels(&data, 0, 0);
        let (p, result) = (
            CString::new(problem(1)).unwrap(),
            place(&problem(1), &options).1,
        );
        let result = CString::new(result.to_string()).unwrap();
        let (code, svg) =
            call(|out| unsafe { la_render_svg(p.as_ptr(), result.as_ptr(), &options, out) });
        assert_eq!(code, LA_OK, "{svg}");
        assert!(svg.contains(r#"width="100" height="60""#), "{svg}");
    }

    #[test]
    fn an_overlay_that_cannot_be_drawn_has_errors() {
        let problem = |obstacles: &str| {
            format!(r#"{{"canvas":{{"width":10,"height":10}},"items":[],"obstacles":{obstacles}}}"#)
        };
        let render = |problem: &str, result: &str| render_text(problem, result, &NativeEnv::new());
        // the pixels of la_place_json are not needed
        let pixels = problem(r#"{"raster":{"source":"host"}}"#);
        let empty = r#"{"version":"1"}"#;
        assert_eq!(render(&pixels, empty).0, LA_OK);
        let gone = problem(r#"{"svg":{"path":"gone.svg"}}"#);
        for (problem, result, pointer, message) in [
            (gone.as_str(), empty, "/obstacles/svg/path", "gone.svg"),
            (pixels.as_str(), "{}", "/version", "the result"),
            (pixels.as_str(), "{", "", "invalid result JSON"),
            ("", empty, "", "invalid problem JSON"),
        ] {
            let (code, errors) = render(problem, result);
            assert_eq!(code, LA_INVALID);
            let errors: Value = serde_json::from_str(&errors).unwrap();
            assert_eq!(errors[0]["pointer"], pointer);
            assert!(
                errors[0]["message"].as_str().unwrap().contains(message),
                "{errors}"
            );
        }
    }
}
