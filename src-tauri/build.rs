fn main() {
    // screencapturekit uses a Swift bridge. Link args from a dependency's build
    // script do not reach our binaries, so add the Swift runtime path here
    // (the libraries live in the macOS dyld shared cache under /usr/lib/swift).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    }
    tauri_build::build()
}
