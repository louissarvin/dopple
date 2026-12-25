//! Runs `stellar contract build` for the policy, registry and allowlist and copies the wasm into OUT_DIR.

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

/// (package, extra build flags, target subdir, output file)
const BUILDS: [(&str, &[&str], &str, &str); 4] = [
    ("doppel-policy", &[], "test-wasm", "doppel_policy.wasm"),
    ("doppel-registry", &[], "test-wasm", "doppel_registry.wasm"),
    (
        "doppel-allowlist",
        &[],
        "test-wasm",
        "doppel_allowlist.wasm",
    ),
    // Demo "v1": the policy without the muxed rule.
    (
        "doppel-policy",
        &["--no-default-features"],
        "test-wasm-v1",
        "doppel_policy_v1.wasm",
    ),
];

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("set by cargo"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("set by cargo"));
    let ws = manifest_dir.parent().expect("crate lives in the workspace");
    for p in [
        "doppel-policy/src",
        "doppel-policy/Cargo.toml",
        "doppel-registry/src",
        "doppel-registry/Cargo.toml",
        "doppel-allowlist/src",
        "doppel-allowlist/Cargo.toml",
        "doppel-match/src",
        "doppel-match/Cargo.toml",
        "Cargo.toml",
        "Cargo.lock",
    ] {
        println!("cargo:rerun-if-changed={}", ws.join(p).display());
    }

    for (pkg, flags, subdir, out_name) in BUILDS {
        // Separate target dirs: the outer cargo holds the lock on the default one, and v1
        // must not overwrite the default policy artifact.
        let target_dir = ws.join("target").join(subdir);
        build(ws, &target_dir, pkg, flags);
        let wasm = target_dir
            .join("wasm32v1-none/release")
            .join(format!("{}.wasm", pkg.replace('-', "_")));
        fs::copy(&wasm, out_dir.join(out_name))
            .unwrap_or_else(|e| panic!("copy {}: {e}", wasm.display()));
    }
}

fn build(ws: &Path, target_dir: &Path, pkg: &str, flags: &[&str]) {
    let mut cmd = Command::new("stellar");
    cmd.args(["contract", "build", "--locked", "--quiet", "--package", pkg])
        .args(flags)
        .arg("--manifest-path")
        .arg(ws.join("Cargo.toml"))
        .current_dir(ws)
        .env("CARGO_TARGET_DIR", target_dir);
    // Outer-cargo settings that would leak into the nested wasm build.
    for var in [
        "CARGO_ENCODED_RUSTFLAGS",
        "RUSTC_WORKSPACE_WRAPPER",
        "CARGO_BUILD_TARGET",
        "CARGO_PRIMARY_PACKAGE",
    ] {
        cmd.env_remove(var);
    }
    let out = cmd.output().unwrap_or_else(|e| {
        panic!("could not run `stellar contract build` ({e}); install stellar-cli 30.x")
    });
    if !out.status.success() {
        panic!(
            "`stellar contract build --package {pkg} {flags:?}` failed:\n{}\n{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }
}
