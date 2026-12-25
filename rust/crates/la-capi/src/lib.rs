//! C ABI of Label Anything (see `include/label_anything.h`).
//!
//! JSON in, JSON out. `la_place_json` also accepts a raster background as a raw RGBA8
//! buffer, which skips base64 and image decoding entirely (the buffer is read once).
//!
//! With the cargo feature `jni`, the same library also exports the JNI entry points of
//! the Java binding (`bindings/java`, class `io.github.fabianbeck.labelanything.JniNative`).
//! Both entry points share the implementation below, so the C ABI (used by the Java FFM
//! path) and the JNI path give identical results.

use label_anything::{Env, NativeEnv, RgbaImage};
use serde_json::Value;
use std::cell::Cell;
use std::ffi::{c_char, CStr, CString};

#[cfg(feature = "jni")]
mod jni;

pub const LA_OK: i32 = 0;
pub const LA_INVALID: i32 = 1;
pub const LA_ERROR: i32 = 2;

struct CEnv {
    inner: NativeEnv,
    /// The pixels of the caller, until the engine takes them.
    rgba: Cell<Option<RgbaImage>>,
}

impl Env for CEnv {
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

/// # Safety
/// `ptr` must be NULL or a valid NUL-terminated string.
unsafe fn read_str(ptr: *const c_char) -> Result<String, String> {
    if ptr.is_null() {
        return Err("null string".into());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map(str::to_string)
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

/// Runs `f`. A panic becomes `LA_ERROR` with an `internal` error: unwinding out of an
/// `extern "C"` function would abort the caller's process.
fn guarded(what: &str, f: impl FnOnce() -> (i32, String)) -> (i32, String) {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)) {
        Ok(reply) => reply,
        Err(_) => (
            LA_ERROR,
            error_json("internal", &format!("internal error (panic) in {what}")),
        ),
    }
}

/// Solve a problem given as JSON text, with an optional raster override. Returns the
/// return code and the result JSON (or the JSON array of errors).
pub(crate) fn place_text(text: &str, img: Option<RgbaImage>) -> (i32, String) {
    guarded("label placement", || place_text_unguarded(text, img))
}

fn place_text_unguarded(text: &str, img: Option<RgbaImage>) -> (i32, String) {
    let env = CEnv {
        inner: NativeEnv::new(),
        rgba: Cell::new(img),
    };
    match label_anything::place_json_with(text, &env) {
        Ok(result) => (LA_OK, result),
        Err(errors) => (LA_INVALID, errors),
    }
}

/// Validate a problem given as JSON text: return code and the report JSON.
pub(crate) fn validate_text(text: &str) -> (i32, String) {
    guarded("validation", || validate_text_unguarded(text))
}

fn validate_text_unguarded(text: &str) -> (i32, String) {
    let r = label_anything::validate_json(text);
    let code = if r.valid { LA_OK } else { LA_INVALID };
    (code, serde_json::to_string(&r).unwrap_or_default())
}

/// Report JSON for a problem that is not even a string (NULL or invalid UTF-8).
pub(crate) fn validate_unreadable(message: &str) -> String {
    serde_json::json!({"valid": false, "errors": [{"pointer": "", "code": "parse", "message": message}], "warnings": []}).to_string()
}

/// Render the debug SVG of a problem and a result given as JSON text.
pub(crate) fn render_text(problem: &str, result: &str) -> (i32, String) {
    guarded("rendering", || render_text_unguarded(problem, result))
}

fn render_text_unguarded(problem: &str, result: &str) -> (i32, String) {
    let parse = |what: &str, text: &str| {
        serde_json::from_str::<Value>(text)
            .map_err(|e| error_json("parse", &format!("invalid {what} JSON: {e}")))
    };
    let svg = parse("problem", problem).and_then(|p| {
        label_anything::render_svg(&p, &parse("result", result)?, &NativeEnv::new())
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
/// `problem` must be a valid NUL-terminated UTF-8 string; `rgba` must be NULL or point to
/// `width * height * 4` readable bytes; `result` must be a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_place_json(
    problem: *const c_char,
    rgba: *const u8,
    width: u32,
    height: u32,
    result: *mut *mut c_char,
) -> i32 {
    let text = match read_str(problem) {
        Ok(t) => t,
        Err(e) => {
            out_string(result, error_json("parse", &e));
            return LA_ERROR;
        }
    };
    let img = if rgba.is_null() || width == 0 || height == 0 {
        None
    } else {
        let (mut data, len) = match pixel_memory(width, height) {
            Ok(memory) => memory,
            Err(e) => {
                out_string(result, e);
                return LA_ERROR;
            }
        };
        data.extend_from_slice(std::slice::from_raw_parts(rgba, len));
        Some(RgbaImage {
            width,
            height,
            data,
        })
    };
    let (code, out) = place_text(&text, img);
    out_string(result, out);
    code
}

/// Validate a problem.
///
/// # Safety
/// `problem` must be a valid NUL-terminated UTF-8 string; `report` a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_validate_json(problem: *const c_char, report: *mut *mut c_char) -> i32 {
    let text = match read_str(problem) {
        Ok(t) => t,
        Err(e) => {
            out_string(report, validate_unreadable(&e));
            return LA_INVALID;
        }
    };
    let (code, out) = validate_text(&text);
    out_string(report, out);
    code
}

/// Render the debug SVG overlay.
///
/// # Safety
/// `problem` and `result_json` must be valid NUL-terminated UTF-8 strings; `svg` a valid pointer.
#[no_mangle]
pub unsafe extern "C" fn la_render_svg(
    problem: *const c_char,
    result_json: *const c_char,
    svg: *mut *mut c_char,
) -> i32 {
    let (Ok(p), Ok(r)) = (read_str(problem), read_str(result_json)) else {
        out_string(svg, error_json("parse", "null or invalid string"));
        return LA_ERROR;
    };
    let (code, out) = render_text(&p, &r);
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

    #[test]
    fn roundtrip() {
        let p = CString::new(r#"{"items":[{"anchor":{"type":"point","x":10,"y":10},"label":{"type":"text","text":"A"}}]}"#).unwrap();
        let mut out: *mut c_char = std::ptr::null_mut();
        let rc = unsafe { la_place_json(p.as_ptr(), std::ptr::null(), 0, 0, &mut out) };
        assert_eq!(rc, LA_OK);
        let s = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
        unsafe { la_free(out) };
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["stats"]["placed"], 1);
        let bad = CString::new(r#"{"items":[{"anchor":{"type":"point"}}]}"#).unwrap();
        let rc = unsafe { la_place_json(bad.as_ptr(), std::ptr::null(), 0, 0, &mut out) };
        assert_eq!(rc, LA_INVALID);
        unsafe { la_free(out) };
    }

    #[test]
    fn a_raster_size_that_cannot_be_right_is_an_error() {
        let p = CString::new(r#"{"canvas":{"width":10,"height":10},"items":[]}"#).unwrap();
        let mut out: *mut c_char = std::ptr::null_mut();
        // a negative height passed as unsigned; more bytes than an address space holds
        for (width, height) in [(1, -300i32 as u32), (i32::MAX as u32, 1 << 29)] {
            let rc =
                unsafe { la_place_json(p.as_ptr(), [0u8; 4].as_ptr(), width, height, &mut out) };
            assert_eq!(rc, LA_ERROR);
            let s = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
            unsafe { la_free(out) };
            let v: Value = serde_json::from_str(&s).unwrap();
            assert_eq!(v[0]["code"], "limit", "{s}");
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
        let env = CEnv {
            inner: NativeEnv::new(),
            rgba: Cell::new(Some(img)),
        };
        assert_eq!(env.raster_override().unwrap().data.as_ptr(), at);
    }

    #[test]
    fn validate_and_render() {
        let mut out: *mut c_char = std::ptr::null_mut();
        let bad = CString::new(r#"{"items":[{"anchor":{"type":"point","x":1}}]}"#).unwrap();
        let rc = unsafe { la_validate_json(bad.as_ptr(), &mut out) };
        assert_eq!(rc, LA_INVALID);
        let s = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_string();
        unsafe { la_free(out) };
        let v: Value = serde_json::from_str(&s).unwrap();
        assert_eq!(v["valid"], false);
        let (code, svg) = render_text(
            r#"{"canvas":{"width":10,"height":10},"items":[]}"#,
            r#"{"version":"1","placements":[],"stats":{}}"#,
        );
        assert_eq!(code, LA_OK);
        assert!(svg.contains("<svg"), "{svg}");
    }

    #[test]
    fn an_overlay_that_cannot_be_drawn_has_errors() {
        let problem = |obstacles: &str| {
            format!(r#"{{"canvas":{{"width":10,"height":10}},"items":[],"obstacles":{obstacles}}}"#)
        };
        // the pixels of la_place_json are not needed
        let pixels = problem(r#"{"raster":{"source":"host"}}"#);
        let empty = r#"{"version":"1"}"#;
        assert_eq!(render_text(&pixels, empty).0, LA_OK);
        let gone = problem(r#"{"svg":{"path":"gone.svg"}}"#);
        for (problem, result, pointer, message) in [
            (gone.as_str(), empty, "/obstacles/svg/path", "gone.svg"),
            (pixels.as_str(), "{}", "/version", "the result"),
            (pixels.as_str(), "{", "", "invalid result JSON"),
            ("", empty, "", "invalid problem JSON"),
        ] {
            let (code, errors) = render_text(problem, result);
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
