//! Names the shared library. A program linked with it looks for this name, which without this
//! script would be the path that the linker got (CMake names the path of the build machine).

fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    let name = match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        // with the version, so that a program does not load a library that it was not built for
        Ok("linux" | "freebsd") => {
            concat!("-soname,liblabelanything.so.", env!("CARGO_PKG_VERSION"))
        }
        Ok("android") => "-soname,liblabelanything.so", // (a package holds only `lib*.so`)
        Ok("macos") => "-install_name,@rpath/liblabelanything.dylib",
        _ => return,
    };
    println!("cargo::rustc-cdylib-link-arg=-Wl,{name}");
}
