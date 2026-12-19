use std::{env, fs, path::PathBuf};

const ICON: &str = "../assets/icon.ico";
// The vector mark stays razor-sharp at every DPI scale, so no raster export is needed.
const MARK: &str = "../assets/icon.svg";
const PAYLOAD_ENV: &str = "ALL_VIEWER_NSIS_PAYLOAD";

fn main() {
    println!("cargo:rerun-if-env-changed={PAYLOAD_ENV}");
    println!("cargo:rerun-if-changed={ICON}");
    println!("cargo:rerun-if-changed={MARK}");
    println!("cargo:rerun-if-changed=setup.manifest");
    println!("cargo:rerun-if-changed=src/wizard.html");
    println!("cargo:rerun-if-changed=src/wizard.css");
    println!("cargo:rerun-if-changed=src/wizard.js");

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    use base64::Engine;
    fs::write(
        out.join("mark.txt"),
        base64::engine::general_purpose::STANDARD.encode(fs::read(MARK).expect("read icon.svg")),
    )
    .unwrap();

    let dest = out.join("payload.bin");
    let (hash, bytes) = if let Some(path) = env::var_os(PAYLOAD_ENV) {
        let source = PathBuf::from(path)
            .canonicalize()
            .unwrap_or_else(|_| panic!("missing {PAYLOAD_ENV}"));
        println!("cargo:rerun-if-changed={}", source.display());
        let payload = fs::read(&source).expect("read NSIS payload");
        assert!(
            payload.starts_with(b"MZ"),
            "{PAYLOAD_ENV} is not a Windows executable"
        );
        fs::write(&dest, &payload).expect("copy NSIS payload");
        use sha2::{Digest, Sha256};
        (
            format!("{:x}", Sha256::digest(&payload)),
            payload.len() as u64,
        )
    } else {
        // Debug, check and test builds run without a payload and report it as missing at
        // runtime. A release binary is the public setup, so it never ships empty.
        assert!(
            env::var("PROFILE").map_or(true, |profile| profile != "release"),
            "{PAYLOAD_ENV} is required for release builds: run scripts/build-windows-setup.ps1"
        );
        fs::write(&dest, []).unwrap();
        (String::new(), 0)
    };

    fs::write(
        out.join("payload.rs"),
        format!(
            "pub const HAS_PAYLOAD: bool = {};\npub const PAYLOAD_SHA256: &str = {hash:?};\npub const PAYLOAD_BYTES: u64 = {bytes};\n",
            !hash.is_empty()
        ),
    )
    .unwrap();

    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let mut resource = tauri_winres::WindowsResource::new();
    resource
        .set_icon(ICON)
        .set("ProductName", "All Viewer")
        .set("FileDescription", "All Viewer Setup")
        .set("CompanyName", "All Viewer")
        .set("LegalCopyright", "Copyright (c) 2026 shrimpdev")
        .set("OriginalFilename", "all-viewer-setup.exe")
        .set("ProductVersion", &version)
        .set("FileVersion", &version);
    resource
        .set_manifest_file("setup.manifest")
        .compile()
        .expect("embed All Viewer icon, version info and asInvoker manifest");
}
