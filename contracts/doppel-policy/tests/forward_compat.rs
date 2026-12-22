//! R5: the guarantee checks against an OZ smart account built from stellar-contracts main
//! (commit 239b89c, 2026-12-22: soroban-sdk 30, includes #1025 and #1039), without migrating our
//! dependencies. The deployed SAK wallets run the v0.8.0 fixture used everywhere else.

mod common;

use common::*;
use doppel_policy::{DoppelError, DoppelParams};
use soroban_sdk::{testutils::Address as _, Address, IntoVal, Vec};

/// `examples/multisig-smart-account/account`, built with `stellar contract build` at 239b89c.
const MAIN_ACCOUNT_WASM: &[u8] = include_bytes!("fixtures/oz_account_main_239b89c.wasm");
const MAIN_ACCOUNT_SHA256: &str =
    "a1c77d78100f2bc7d0c2cdc6595bda11a84d75edf4124cfb8c04246e245a38dd";

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

fn main_wallet(w: &World, seeds: &[u8], params: Option<DoppelParams>) -> Wallet {
    w.wallet_on(MAIN_ACCOUNT_WASM, Some("main"), seeds, params)
}

#[test]
fn main_account_fixture_hash() {
    let w = World::new();
    assert_eq!(sha256_hex(&w.e, MAIN_ACCOUNT_WASM), MAIN_ACCOUNT_SHA256);
}

#[test]
fn main_account_blocks_lookalikes_and_listed_destinations() {
    let w = World::new();
    let a = main_wallet(&w, &[7], Some(strict()));
    w.fund(&a, 10);
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert_eq!(w.balance(&real), 1);
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    assert!(w.pay(&a, fake.to_val(), 1).is_err());
    let listed = w.g(FAKE_BASE);
    w.report(&listed);
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, listed.to_val(), 1)),
        code(DoppelError::KnownPoisoner)
    );
}

#[test]
fn main_account_keeps_exit_and_signer_policy_guards() {
    let w = World::new();
    let a = main_wallet(&w, &[7], Some(strict()));
    let ctx = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    assert!(w.check_with(&a, ctx, 0, &[]).is_err());
    let thr = w.policy_id(&a, &w.threshold);
    let rm = |pid: u32| std::vec![0u32.into_val(&w.e), pid.into_val(&w.e)];
    assert!(w
        .invoke_signed(&a, &a.addr, "remove_policy", rm(thr))
        .is_err());
    let ours = w.policy_id(&a, &w.policy);
    assert!(w
        .invoke_signed(&a, &a.addr, "remove_policy", rm(ours))
        .is_ok());

    // Doppel without a signer policy is refused on main too.
    let plain = main_wallet(&w, &[8], None);
    let add = std::vec![
        0u32.into_val(&w.e),
        w.policy.to_val(),
        strict().into_val(&w.e)
    ];
    assert_eq!(
        w.invoke_signed(&plain, &plain.addr, "add_policy", add)
            .map(|_| ()),
        code(DoppelError::NeedsSignerPolicy)
    );
}

#[test]
fn main_account_rejects_a_tree_declaring_a_lookalike_payment() {
    let w = World::new();
    let pair = &vectors()[1];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let a = main_wallet(
        &w,
        &[7],
        Some(DoppelParams {
            known: Some(Vec::from_array(&w.e, [real])),
            ..strict()
        }),
    );
    let dapp = Address::generate(&w.e);
    let act = w.call_ctx(&dapp, "act", std::vec![a.addr.to_val()]);
    assert_eq!(
        w.check_many(&a, std::vec![act, w.transfer_ctx(&a, fake.to_val(), 1)]),
        code(DoppelError::Lookalike)
    );
}
