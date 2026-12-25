//! Test-only. The policy and registry wasm, built by `build.rs` with `stellar contract build`,
//! so integration tests run the same optimized artifacts that get deployed. Keeping this out of
//! the contract crates leaves their builds free of build scripts (reproducible, SEP-58).

/// `doppel_policy.wasm` as built by `stellar contract build`.
pub const POLICY_WASM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/doppel_policy.wasm"));
/// `doppel_registry.wasm` as built by `stellar contract build`.
pub const REGISTRY_WASM: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/doppel_registry.wasm"));
/// `doppel_allowlist.wasm` as built by `stellar contract build`.
pub const ALLOWLIST_WASM: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/doppel_allowlist.wasm"));
/// Demo "v1": `doppel_policy.wasm` built with `--no-default-features` (no muxed rule).
pub const POLICY_V1_WASM: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/doppel_policy_v1.wasm"));
