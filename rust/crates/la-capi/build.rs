//! Names the shared library. Without a name, a program linked with the library's path, as
//! CMake links an imported target, looks for the library at that path only.

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    let name = match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("linux" | "android" | "freebsd") => "-soname,liblabelanything.so",
        Ok("macos") => "-install_name,@rpath/liblabelanything.dylib",
        _ => return,
    };
    println!("cargo::rustc-cdylib-link-arg=-Wl,{name}");
}
