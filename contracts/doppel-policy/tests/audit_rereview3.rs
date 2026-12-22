//! Re-review 3 PoCs (contract audit, "Re-review 3"). `*_open` tests assert a
//! weakness still present; the others pin behavior verified correct on the real OZ fixtures.

mod common;

use common::*;
use doppel_policy::{DoppelError, DoppelParams};
use soroban_sdk::{testutils::Address as _, Address, IntoVal, Map, Symbol, Val, Vec};

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

fn signer_id(w: &World, a: &Wallet, k: &Key) -> u32 {
    w.e.invoke_contract(
        &a.addr,
        &Symbol::new(&w.e, "get_signer_id"),
        Vec::from_array(&w.e, [k.signer.clone().into_val(&w.e)]),
    )
}

fn remove_signer_ctx(w: &World, a: &Wallet, sid: u32) -> soroban_sdk::auth::Context {
    w.call_ctx(
        &a.addr,
        "remove_signer",
        std::vec![0u32.into_val(&w.e), sid.into_val(&w.e)],
    )
}

/// Verified: on a 2-of-3 rule the real OZ threshold still owns quorum for remove_signer. One
/// compromised key cannot strip the others; two keys can, exactly as threshold alone allows.
#[test]
fn rereview3_threshold_two_of_three_blocks_single_signer_remove_signer() {
    let w = World::new();
    let mut p: Map<Address, Val> = Map::new(&w.e);
    p.set(w.threshold.clone(), w.threshold_params(2));
    p.set(w.policy.clone(), strict().into_val(&w.e));
    let a = w.wallet_with(&[7, 8, 9], p);
    let victim = signer_id(&w, &a, &a.keys[1]);
    let ctx = remove_signer_ctx(&w, &a, victim);
    let one = w.check_with(&a, ctx.clone(), 0, &[&a.keys[0]]);
    assert!(one.is_err());
    assert_ne!(
        one,
        code(DoppelError::NoSigner),
        "threshold, not Doppel, refuses"
    );
    assert_eq!(w.check_with(&a, ctx, 0, &[&a.keys[0], &a.keys[2]]), Ok(()));
}

/// R3-1: `require_all_signers: true` no longer means n-of-n. With threshold 1, one signer is
/// refused a payment, removes the other signer through the new remove_signer exit, and is then
/// "every signer" and pays alone.
#[test]
fn rereview3_single_signer_escapes_require_all_signers_via_remove_signer_open() {
    let w = World::new();
    let all = DoppelParams {
        require_all_signers: true,
        ..strict()
    };
    let a = w.wallet(&[7, 8], Some(all));
    w.fund(&a, 10);
    let to = Address::generate(&w.e).to_val();
    let only7 = [&a.keys[0]];
    assert_eq!(
        w.check_with(&a, w.transfer_ctx(&a, to, 1), 0, &only7),
        code(DoppelError::NoSigner)
    );

    let other = signer_id(&w, &a, &a.keys[1]);
    let rs = std::vec![0u32.into_val(&w.e), other.into_val(&w.e)];
    assert!(w
        .invoke_signed_with(&a, &a.addr, "remove_signer", rs, &[0], &only7)
        .is_ok());
    assert_eq!(w.rule(&a, 0).signers.len(), 1);
    assert_eq!(
        w.check_with(&a, w.transfer_ctx(&a, to, 1), 0, &only7),
        Ok(())
    );
}

/// R3-2 (Info): the last signer of a paired rule can remove itself (threshold 1 passes, OZ keeps
/// the rule because it still has policies). The rule then has no signers and no exit.
#[test]
fn rereview3_removing_the_last_signer_kills_the_rule_open() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let me = signer_id(&w, &a, &a.keys[0]);
    let rs = std::vec![0u32.into_val(&w.e), me.into_val(&w.e)];
    assert!(w.invoke_signed(&a, &a.addr, "remove_signer", rs).is_ok());
    assert!(w.rule(&a, 0).signers.is_empty());
    let pid = w.policy_id(&a, &w.policy);
    let rm = w.call_ctx(
        &a.addr,
        "remove_policy",
        std::vec![0u32.into_val(&w.e), pid.into_val(&w.e)],
    );
    assert!(w.check_with(&a, rm, 0, &[]).is_err());
}
