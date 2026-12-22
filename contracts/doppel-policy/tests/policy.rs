//! Doppel policy against the real OZ v0.8.0 account wasm with real ed25519 signatures.
//!
//! Note: `enforce` runs inside `__check_auth`, so it may run for auth contexts that never
//! execute (simulation, `try_invoke_contract_check_auth` here, or a tx that fails later).
//! History it records then rolls back with the tx on-chain, but persists in these direct
//! `__check_auth` tests, which several tests use to seed "paid before" history.

mod common;

use common::*;
use doppel_match::prints;
use doppel_policy::{
    AdminChanged, AdminProposed, AllowSet, Checked, ContextRuleType, DoppelError, DoppelParams,
    Installed, PKey, Signer, Uninstalled, Upgraded,
};
use soroban_sdk::testutils::cost_estimate::{
    InvocationResourceLimits, NetworkInvocationResourceLimits,
};
use soroban_sdk::{
    contract, contractimpl,
    testutils::{
        storage::Instance as _, Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
        MuxedAddress as _,
    },
    Address, BytesN, Env, Event as _, IntoVal, Map, MuxedAddress, String, TryFromVal, Val, Vec,
};

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

#[test]
fn fixtures_match_testnet_wasm_hashes() {
    let w = World::new();
    assert_eq!(sha256_hex(&w.e, ACCOUNT_WASM), ACCOUNT_SHA256);
    assert!(ACCOUNT_SHA256.starts_with("c514d35e"));
    assert_eq!(sha256_hex(&w.e, VERIFIER_WASM), VERIFIER_SHA256);
    assert_eq!(sha256_hex(&w.e, THRESHOLD_WASM), THRESHOLD_SHA256);
    assert!(THRESHOLD_SHA256.starts_with("f72a11de"));
}

#[test]
fn context_rule_shape_matches_replica() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let rule = w.rule(&a, 0);
    assert_eq!(rule.context_type, ContextRuleType::Default);
    assert_eq!(rule.policies.len(), 2);
    assert!(rule.policies.contains(&w.policy) && rule.policies.contains(&w.threshold));
    assert_eq!(
        rule.signers,
        Vec::from_array(&w.e, [a.keys[0].signer.clone()])
    );
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(strict()));
}

#[test]
fn first_payment_records_fingerprint_and_moves_funds() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let real = w.g(REAL_BASE);
    assert!(w.pay(&a, real.to_val(), 40).is_ok());
    let checked = Checked {
        account: a.addr.clone(),
        dest: real.clone(),
        muxed_id: None,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![checked.to_xdr(&w.e, &w.policy)]
    );
    assert_eq!(w.balance(&real), 40);
    let p = prints(&real);
    assert_eq!(
        w.stored(&PKey::Fp(a.addr.clone(), p.fp)),
        Some(real.clone())
    );
    assert_eq!(
        w.stored(&PKey::Suf(a.addr.clone(), p.kind, p.suf)),
        Some(real.clone())
    );
    // Paying a known address again passes.
    assert!(w.pay(&a, real.to_val(), 10).is_ok());
    assert_eq!(w.balance(&real), 50);
}

#[test]
fn lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let pair = &vectors()[0];
    assert_eq!(pair.expect, "STRONG");
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    // The real transaction fails too, and no funds move.
    assert!(w.pay(&a, fake.to_val(), 50).is_err());
    assert_eq!(w.balance(&fake), 0);
    assert_eq!(w.balance(&a.addr), 99);
}

#[test]
fn suffix_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let pair = vectors()
        .into_iter()
        .find(|p| p.source.starts_with("census-loss"))
        .expect("a loss pair");
    assert_eq!(pair.expect, "SUFFIX");
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::SuffixLookalike)
    );
}

#[test]
fn suffix_rule_off_passes_suffix_lookalike_but_blocks_strong() {
    let w = World::new();
    let lax = DoppelParams {
        suffix_rule: false,
        ..strict()
    };
    let a = w.wallet(&[7], Some(lax));
    let pairs = vectors();
    let suffix = pairs.iter().find(|p| p.expect == "SUFFIX").unwrap();
    let strong = pairs.iter().find(|p| p.expect == "STRONG").unwrap();
    for p in [suffix, strong] {
        let ctx = w.transfer_ctx(&a, w.g(&p.real).to_val(), 1);
        assert_eq!(w.check(&a, ctx), Ok(()));
    }
    let to_suffix = w.transfer_ctx(&a, w.g(&suffix.lookalike).to_val(), 1);
    assert_eq!(w.check(&a, to_suffix), Ok(()));
    let to_strong = w.transfer_ctx(&a, w.g(&strong.lookalike).to_val(), 1);
    assert_eq!(w.check(&a, to_strong), code(DoppelError::Lookalike));
}

#[test]
fn every_census_lookalike_blocked_after_paying_the_real_address() {
    let w = World::new();
    let pairs = vectors();
    assert_eq!(pairs.len(), 59);
    for p in &pairs {
        // Fresh account per pair so pairs cannot interact.
        let a = w.wallet(&[7], Some(strict()));
        let real = w.transfer_ctx(&a, w.g(&p.real).to_val(), 1);
        assert_eq!(w.check(&a, real), Ok(()), "{}", p.real);
        let want = match p.expect.as_str() {
            "STRONG" => DoppelError::Lookalike,
            _ => DoppelError::SuffixLookalike,
        };
        let fake = w.transfer_ctx(&a, w.g(&p.lookalike).to_val(), 1);
        assert_eq!(w.check(&a, fake), code(want), "{}", p.lookalike);
    }
}

#[test]
fn registry_blocks_with_no_history() {
    let w = World::new();
    let b = w.wallet(&[8], Some(strict()));
    w.fund(&b, 10);
    let poisoner = w.g(FAKE_BASE);
    w.report(&poisoner);
    assert_eq!(
        w.check(&b, w.transfer_ctx(&b, poisoner.to_val(), 1)),
        code(DoppelError::KnownPoisoner)
    );
    assert!(w.pay(&b, poisoner.to_val(), 1).is_err());
    assert_eq!(w.balance(&poisoner), 0);
}

#[test]
fn muxed_strong_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let real = MuxedAddress::from_str(&w.e, M_REAL);
    let fake = MuxedAddress::from_str(&w.e, M_FAKE_STRONG);
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::MuxedLookalike)
    );
    // The fake's base G is not itself a lookalike: only the full M strkey is.
    let base_only = w.transfer_ctx(&a, fake.address().to_val(), 1);
    assert_eq!(w.check(&a, base_only), Ok(()));
}

#[test]
fn muxed_suffix_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let real = MuxedAddress::from_str(&w.e, M_REAL);
    let fake = MuxedAddress::from_str(&w.e, M_FAKE_SUFFIX);
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::MuxedLookalike)
    );
}

#[test]
fn muxed_contract_w_lookalikes_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let real = MuxedAddress::from_str(&w.e, W_REAL);
    assert_eq!(real.address(), w.g(C_REAL));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    for fake in [W_FAKE_STRONG, W_FAKE_SUFFIX] {
        let fake = MuxedAddress::from_str(&w.e, fake);
        assert_eq!(
            w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
            code(DoppelError::MuxedLookalike)
        );
        assert!(w.pay(&a, fake.to_val(), 1).is_err());
    }
}

#[test]
fn muxed_lookalike_blocked_even_if_its_base_was_paid_before() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    // The fake's base is not a G-level lookalike, so a plain payment to it passes.
    assert!(w.pay(&a, w.g(FAKE_BASE).to_val(), 1).is_ok());
    assert!(w
        .pay(&a, MuxedAddress::from_str(&w.e, M_REAL).to_val(), 1)
        .is_ok());
    let fake = MuxedAddress::from_str(&w.e, M_FAKE_STRONG);
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::MuxedLookalike)
    );
}

#[test]
fn same_muxed_base_with_new_memo_id_passes() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let real = MuxedAddress::from_str(&w.e, M_REAL);
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    let other_id = MuxedAddress::new(real.address(), 77);
    assert!(w.pay(&a, other_id.to_val(), 1).is_ok());
    assert_eq!(w.balance(&real.address()), 2);
}

#[test]
fn muxed_w_destination_decodes_through_sdk28_account() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let base = Address::generate(&w.e);
    let m = MuxedAddress::new(base.clone(), 42);
    assert!(m.to_strkey().to_string().starts_with('W'));
    assert!(w.pay(&a, m.to_val(), 5).is_ok());
    assert_eq!(w.balance(&base), 5);
    let mp = doppel_match::muxed_prints(&m).unwrap();
    assert_eq!(w.stored(&PKey::Fp(a.addr.clone(), mp.fp)), Some(base));
}

#[test]
fn approve_to_lookalike_spender_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let pair = &vectors()[1];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let approve = |spender: &Address| {
        w.call_ctx(
            &w.token,
            "approve",
            [
                a.addr.to_val(),
                spender.to_val(),
                100i128.into_val(&w.e),
                5_000u32.into_val(&w.e),
            ]
            .into(),
        )
    };
    // Approvals are checked but never teach history, so the real twin is learned by a payment.
    assert_eq!(w.check(&a, approve(&real)), Ok(()));
    assert_eq!(w.check(&a, approve(&fake)), Ok(()));
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    assert_eq!(w.check(&a, approve(&fake)), code(DoppelError::Lookalike));
    let args = [
        a.addr.to_val(),
        fake.to_val(),
        100i128.into_val(&w.e),
        5_000u32.into_val(&w.e),
    ];
    assert!(w
        .invoke_signed(&a, &w.token, "approve", args.into())
        .is_err());
    assert_eq!(w.allowance(&a.addr, &fake), 0);
}

#[test]
fn transfer_from_to_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let pair = &vectors()[2];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    let owner = Address::generate(&w.e);
    let ctx = w.call_ctx(
        &w.token,
        "transfer_from",
        [
            a.addr.to_val(),
            owner.to_val(),
            fake.to_val(),
            1i128.into_val(&w.e),
        ]
        .into(),
    );
    assert_eq!(w.check(&a, ctx), code(DoppelError::Lookalike));
}

#[test]
fn execute_wrapped_transfer_to_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let pair = &vectors()[3];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let inner =
        |to: &Address, n: i128| std::vec![a.addr.to_val(), to.to_val(), (n * UNIT).into_val(&w.e)];
    // Via execute, the token sees invoker auth, so enforce must unwrap the execute context.
    assert!(w
        .execute(&a, &w.token, "transfer", inner(&real, 30))
        .is_ok());
    assert_eq!(w.balance(&real), 30);
    let ctx = w.execute_ctx(&a, &w.token, "transfer", inner(&fake, 30));
    assert_eq!(w.check(&a, ctx), code(DoppelError::Lookalike));
    assert!(w
        .execute(&a, &w.token, "transfer", inner(&fake, 30))
        .is_err());
    assert_eq!(w.balance(&fake), 0);
}

#[test]
fn execute_wrapped_approve_to_lookalike_blocked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let pair = &vectors()[4];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    let inner = std::vec![
        a.addr.to_val(),
        fake.to_val(),
        1i128.into_val(&w.e),
        10u32.into_val(&w.e)
    ];
    let ctx = w.execute_ctx(&a, &w.token, "approve", inner);
    assert_eq!(w.check(&a, ctx), code(DoppelError::Lookalike));
}

#[test]
fn token_name_without_address_arg_has_no_recipient() {
    // L4: `transfer(id, ..)` on an escrow or `approve(proposal_id, ..)` is not a token call.
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let ctx = w.transfer_ctx(&a, 5u32.into_val(&w.e), 1);
    assert_eq!(w.check(&a, ctx), Ok(()));
    let short = w.call_ctx(&w.token, "transfer", std::vec![a.addr.to_val()]);
    assert_eq!(w.check(&a, short), Ok(()));
}

#[test]
fn non_payment_calls_pass_after_signer_check() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let ctx = w.call_ctx(&w.token, "balance", std::vec![a.addr.to_val()]);
    assert_eq!(w.check(&a, ctx.clone()), Ok(()));
    assert!(w.check_with(&a, ctx, 0, &[]).is_err());
}

#[test]
fn allow_override_via_execute() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let pair = &vectors()[5];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert!(w.pay(&a, fake.to_val(), 1).is_err());

    let args = std::vec![a.addr.to_val(), fake.to_val()];
    assert!(w.execute(&a, &w.policy, "allow", args.clone()).is_ok());
    assert!(w.policy_client().is_allowed(&a.addr, &fake));
    assert!(w.pay(&a, fake.to_val(), 1).is_ok());
    assert_eq!(w.balance(&fake), 1);

    assert!(w.execute(&a, &w.policy, "revoke_allow", args).is_ok());
    assert!(!w.policy_client().is_allowed(&a.addr, &fake));
    assert!(w.pay(&a, fake.to_val(), 1).is_err());
}

#[test]
fn allow_overrides_registry_listing() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let p = w.g(FAKE_BASE);
    w.report(&p);
    let args = std::vec![a.addr.to_val(), p.to_val()];
    assert!(w.execute(&a, &w.policy, "allow", args).is_ok());
    assert_eq!(w.check(&a, w.transfer_ctx(&a, p.to_val(), 1)), Ok(()));
}

#[test]
fn direct_allow_call_fails_with_reentry() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let x = Address::generate(&w.e);
    // Policy on the stack, then the account's __check_auth, then policy.enforce again.
    let r = w.invoke_signed(
        &a,
        &w.policy,
        "allow",
        std::vec![a.addr.to_val(), x.to_val()],
    );
    assert!(r.is_err());
    assert!(!w.policy_client().is_allowed(&a.addr, &x));
}

#[test]
fn empty_signer_map_fails_no_signer() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let ctx = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    // Threshold and Doppel both refuse; whichever runs first reports.
    let r = w.check_with(&a, ctx.clone(), 0, &[]);
    assert!(r.is_err(), "{r:?}");
    // Doppel's own check, reached via the exit path that skips everything else.
    let pid = w.policy_id(&a, &w.policy);
    let rm = w.call_ctx(
        &a.addr,
        "remove_policy",
        std::vec![0u32.into_val(&w.e), pid.into_val(&w.e)],
    );
    assert!(w.check_with(&a, rm, 0, &[]).is_err());
}

#[test]
fn bad_signature_rejected() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let payload = BytesN::from_array(&w.e, &[9u8; 32]);
    let mut sig = w.auth_payload(&a, &payload, &[0], &[&a.keys[0]]);
    sig.signers.set(
        a.keys[0].signer.clone(),
        soroban_sdk::Bytes::from_array(&w.e, &[1u8; 64]),
    );
    let ctx = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    let r = w.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
        &a.addr,
        &payload,
        sig.into_val(&w.e),
        &Vec::from_array(&w.e, [ctx]),
    );
    assert!(r.is_err());
}

#[test]
fn partial_signers_rejected_unless_relaxed() {
    let w = World::new();
    let strict_w = w.wallet(&[7, 8], Some(strict()));
    let relaxed = w.wallet(
        &[7, 8],
        Some(DoppelParams {
            require_all_signers: false,
            ..strict()
        }),
    );
    let to = Address::generate(&w.e).to_val();
    let one = |wl: &Wallet| w.check_with(wl, w.transfer_ctx(wl, to, 1), 0, &[&wl.keys[0]]);
    assert_eq!(one(&strict_w), code(DoppelError::NoSigner));
    assert_eq!(one(&relaxed), Ok(()));
    assert_eq!(w.check(&strict_w, w.transfer_ctx(&strict_w, to, 1)), Ok(()));
}

/// Accepts everything: shows the v0.8 hazard that makes Doppel's signer check mandatory.
#[contract]
pub struct NaivePolicy;

#[contractimpl]
impl NaivePolicy {
    pub fn enforce(_e: Env, _c: Val, _s: Vec<Signer>, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn install(_e: Env, _p: Val, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn uninstall(_e: Env, _r: Val, account: Address) {
        account.require_auth();
    }
}

#[test]
fn naive_policy_authorizes_without_any_signature() {
    let w = World::new();
    let naive = w.e.register(NaivePolicy, ());
    let k = w.key(7);
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(naive, 0u32.into_val(&w.e));
    let addr = w.e.register(
        ACCOUNT_WASM,
        (Vec::from_array(&w.e, [k.signer.clone()]), policies),
    );
    let a = Wallet {
        addr,
        keys: std::vec![k],
    };
    let ctx = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1_000_000);
    assert_eq!(w.check_with(&a, ctx.clone(), 0, &[]), Ok(()));
    // Doppel on the same account shape refuses it.
    let d = w.wallet(&[7], Some(strict()));
    let ctx = w.transfer_ctx(&d, Address::generate(&w.e).to_val(), 1_000_000);
    assert!(w.check_with(&d, ctx, 0, &[]).is_err());
}

#[test]
fn install_rejects_create_contract_rule() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(w.policy.clone(), strict().into_val(&w.e));
    let rule_type = ContextRuleType::CreateContract(BytesN::from_array(&w.e, &[1u8; 32]));
    let args = std::vec![
        rule_type.into_val(&w.e),
        String::from_str(&w.e, "deploy").into_val(&w.e),
        Option::<u32>::None.into_val(&w.e),
        Vec::from_array(&w.e, [a.keys[0].signer.clone()]).into_val(&w.e),
        policies.into_val(&w.e),
    ];
    let r = w.invoke_signed(&a, &a.addr, "add_context_rule", args);
    assert_eq!(
        r.map(|_| ()),
        contract_err(DoppelError::UnsupportedRule as u32)
    );
}

#[test]
fn agent_call_contract_rule_blocks_lookalike() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let agent = w.key(9);
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(w.threshold.clone(), w.threshold_params(1));
    policies.set(w.policy.clone(), strict().into_val(&w.e));
    let args = std::vec![
        ContextRuleType::CallContract(w.token.clone()).into_val(&w.e),
        String::from_str(&w.e, "agent").into_val(&w.e),
        Option::<u32>::None.into_val(&w.e),
        Vec::from_array(&w.e, [agent.signer.clone()]).into_val(&w.e),
        policies.into_val(&w.e),
    ];
    assert!(w
        .invoke_signed(&a, &a.addr, "add_context_rule", args)
        .is_ok());
    assert_eq!(
        w.rule(&a, 1).context_type,
        ContextRuleType::CallContract(w.token.clone())
    );
    assert_eq!(w.policy_client().params(&a.addr, &1), Some(strict()));

    let pair = &vectors()[6];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    // The owner pays the real address on rule 0; the agent key then pays on rule 1.
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    let ctx = w.transfer_ctx(&a, fake.to_val(), 1);
    assert_eq!(
        w.check_with(&a, ctx, 1, &[&agent]),
        code(DoppelError::Lookalike)
    );
    let ok = w.transfer_ctx(&a, real.to_val(), 1);
    assert_eq!(w.check_with(&a, ok, 1, &[&agent]), Ok(()));
}

#[test]
fn uninstall_cleans_params_and_stops_enforcement() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let pair = &vectors()[7];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert!(w.pay(&a, fake.to_val(), 1).is_err());

    let policy_id: u32 = w.e.invoke_contract(
        &a.addr,
        &soroban_sdk::Symbol::new(&w.e, "get_policy_id"),
        Vec::from_array(&w.e, [w.policy.to_val()]),
    );
    let args = std::vec![0u32.into_val(&w.e), policy_id.into_val(&w.e)];
    assert!(w.invoke_signed(&a, &a.addr, "remove_policy", args).is_ok());
    assert_eq!(w.policy_client().params(&a.addr, &0), None);
    assert_eq!(
        w.rule(&a, 0).policies,
        Vec::from_array(&w.e, [w.threshold.clone()])
    );
    // Doppel no longer runs; the threshold policy still gates signers.
    assert!(w.pay(&a, fake.to_val(), 1).is_ok());
}

fn direct_enforce(w: &World, rule_policies: &[Address], to: &Address) -> CheckResult {
    let stranger = Address::generate(&w.e);
    let k = w.key(7);
    let rule = doppel_policy::ContextRule {
        id: 0,
        context_type: ContextRuleType::Default,
        name: String::from_str(&w.e, "x"),
        signers: Vec::from_array(&w.e, [k.signer.clone()]),
        signer_ids: Vec::from_array(&w.e, [0]),
        policies: Vec::from_slice(&w.e, rule_policies),
        policy_ids: Vec::from_slice(&w.e, &[0, 1][..rule_policies.len()]),
        valid_until: None,
    };
    let ctx = soroban_sdk::auth::Context::Contract(soroban_sdk::auth::ContractContext {
        contract: w.token.clone(),
        fn_name: soroban_sdk::Symbol::new(&w.e, "transfer"),
        args: Vec::from_array(&w.e, [stranger.to_val(), to.to_val(), 1i128.into_val(&w.e)]),
    });
    let signers = Vec::from_array(&w.e, [k.signer.clone()]);
    w.e.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &w.policy,
            fn_name: "enforce",
            args: (ctx.clone(), signers.clone(), rule.clone(), stranger.clone()).into_val(&w.e),
            sub_invokes: &[],
        },
    }]);
    w.policy_client()
        .try_enforce(&ctx, &signers, &rule, &stranger)
        .map(|_| ())
}

#[test]
fn enforce_refuses_to_be_the_only_policy() {
    let w = World::new();
    let to = Address::generate(&w.e);
    assert_eq!(
        direct_enforce(&w, std::slice::from_ref(&w.policy), &to),
        code(DoppelError::NeedsSignerPolicy)
    );
}

#[test]
fn enforce_without_install_params_uses_strict_defaults() {
    // M1: no stored params never fails closed with #3908; strict defaults apply.
    let w = World::new();
    let listed = w.g(FAKE_BASE);
    w.report(&listed);
    let pair = [w.threshold.clone(), w.policy.clone()];
    assert_eq!(direct_enforce(&w, &pair, &Address::generate(&w.e)), Ok(()));
    assert_eq!(
        direct_enforce(&w, &pair, &listed),
        code(DoppelError::KnownPoisoner)
    );
}

/// Test-only v2: "paid-before only" mode, reading the history v1 recorded.
#[contract]
pub struct PolicyV2;

#[contractimpl]
impl PolicyV2 {
    pub fn enforce(
        e: Env,
        context: soroban_sdk::auth::Context,
        _s: Vec<Signer>,
        _r: doppel_policy::ContextRule,
        account: Address,
    ) {
        account.require_auth();
        if let soroban_sdk::auth::Context::Contract(c) = context {
            let to = MuxedAddress::try_from_val(&e, &c.args.get(1).unwrap()).unwrap();
            let base = to.address();
            let key = PKey::Fp(account, prints(&base).fp);
            let seen: Option<Address> = e.storage().persistent().get(&key);
            if seen != Some(base) {
                soroban_sdk::panic_with_error!(&e, soroban_sdk::Error::from_contract_error(3950));
            }
        }
    }
    pub fn install(_e: Env, _p: Val, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn uninstall(_e: Env, _r: Val, account: Address) {
        account.require_auth();
    }
}

#[test]
fn upgrade_changes_behavior_for_two_installed_accounts() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let b = w.wallet(&[8], Some(strict()));
    w.fund(&a, 10);
    w.fund(&b, 10);
    let known = w.g(REAL_BASE);
    assert!(w.pay(&a, known.to_val(), 1).is_ok());
    let to_new = |x: &Wallet| {
        let ctx = w.transfer_ctx(x, Address::generate(&w.e).to_val(), 1);
        w.check(x, ctx)
    };
    // v1 lets both accounts pay brand-new addresses.
    assert_eq!(to_new(&a), Ok(()));
    assert_eq!(to_new(&b), Ok(()));

    let v2 = w.e.upload(PolicyV2);
    assert!(w.upgrade_as(&w.admin, &v2));

    // One admin tx changed the code behind both accounts' installed policy.
    assert_eq!(to_new(&a), contract_err(3950));
    assert_eq!(to_new(&b), contract_err(3950));
    // v2 reads the history v1 recorded.
    assert!(w.pay(&a, known.to_val(), 1).is_ok());
    assert!(w.pay(&b, known.to_val(), 1).is_err());
}

#[test]
fn upgrade_by_non_admin_rejected() {
    let w = World::new();
    let v2 = w.e.upload(PolicyV2);
    let stranger = Address::generate(&w.e);
    assert!(!w.upgrade_as(&stranger, &v2));
    let a = w.wallet(&[7], Some(strict()));
    let ctx = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    assert_eq!(w.check(&a, ctx), Ok(()));
}

#[test]
fn extend_keeps_policy_instance_alive_without_auth() {
    let w = World::new();
    w.e.ledger().with_mut(|l| l.sequence_number += 25 * 17_280);
    w.policy_client().extend();
    let ttl =
        w.e.as_contract(&w.policy, || w.e.storage().instance().get_ttl());
    assert_eq!(ttl, 30 * 17_280);
}

#[test]
fn transfer_check_fits_mainnet_limits_with_policy_as_wasm() {
    // Account, verifier, policy and registry all run as wasm, under the default Env's
    // enforced mainnet limits (a native policy would hide its VM cost).
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let pair = &vectors()[8];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let budget = || w.e.cost_estimate().budget();
    let used = || {
        (
            budget().cpu_instruction_cost(),
            budget().memory_bytes_cost(),
        )
    };

    // Worst case: a muxed destination with no history reads every key, calls the registry
    // and writes four fingerprints.
    let m = MuxedAddress::from_str(&w.e, M_REAL);
    assert!(w.pay(&a, m.to_val(), 1).is_ok());
    let (cpu_m, mem_m) = used();
    let res = w.e.cost_estimate().resources();
    let lim = InvocationResourceLimits::mainnet();
    println!("RESOURCES muxed first payment (full tx): {res:?}");
    assert!(res.instructions <= lim.instructions && res.mem_bytes <= lim.mem_bytes);
    assert!(res.disk_read_entries <= lim.disk_read_entries);
    assert!(res.disk_read_entries + res.memory_read_entries <= lim.ledger_entries);
    assert!(res.write_entries <= lim.write_entries && res.write_bytes <= lim.write_bytes);
    assert!(res.contract_events_size_bytes <= lim.contract_events_size_bytes);

    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    let (cpu_p, mem_p) = used();

    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1)),
        Ok(())
    );
    let (cpu1, mem1) = used();
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    let (cpu2, mem2) = used();

    println!("BUDGET full transfer, muxed first payment: cpu={cpu_m} mem={mem_m}");
    println!("BUDGET full transfer, G first payment:     cpu={cpu_p} mem={mem_p}");
    println!("BUDGET __check_auth, first payment:        cpu={cpu1} mem={mem1}");
    println!("BUDGET __check_auth, blocked lookalike:    cpu={cpu2} mem={mem2}");
}

#[test]
fn real_stellar_asset_contract_transfer_is_checked() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let issuer_admin = Address::generate(&w.e);
    let sac = w.e.register_stellar_asset_contract_v2(issuer_admin.clone());
    let sac_id = sac.address();
    let amount = 1_000 * UNIT;
    soroban_sdk::token::StellarAssetClient::new(&w.e, &sac_id)
        .mock_auths(&[MockAuth {
            address: &issuer_admin,
            invoke: &MockAuthInvoke {
                contract: &sac_id,
                fn_name: "mint",
                args: (a.addr.clone(), amount).into_val(&w.e),
                sub_invokes: &[],
            },
        }])
        .mint(&a.addr, &amount);

    // Contract destinations need no trustline, so the SAC can settle them in the test ledger.
    let shop = Address::generate(&w.e);
    let args = std::vec![a.addr.to_val(), shop.to_val(), (10 * UNIT).into_val(&w.e)];
    assert!(w.invoke_signed(&a, &sac_id, "transfer", args).is_ok());
    let sac_token = soroban_sdk::token::TokenClient::new(&w.e, &sac_id);
    assert_eq!(sac_token.balance(&shop), 10 * UNIT);
    let p = prints(&shop);
    assert_eq!(w.stored(&PKey::Fp(a.addr.clone(), p.fp)), Some(shop));

    let poisoner = Address::generate(&w.e);
    w.report(&poisoner);
    let args = std::vec![
        a.addr.to_val(),
        poisoner.to_val(),
        (10 * UNIT).into_val(&w.e)
    ];
    assert!(w.invoke_signed(&a, &sac_id, "transfer", args).is_err());
    assert_eq!(sac_token.balance(&poisoner), 0);
    assert_eq!(sac_token.balance(&a.addr), amount - 10 * UNIT);
}

#[test]
fn admin_transfer_is_two_step_and_old_admin_loses_upgrade() {
    let w = World::new();
    let next = Address::generate(&w.e);
    w.authorize_policy_call(&w.admin, "propose_admin", (next.clone(),).into_val(&w.e));
    w.policy_client().propose_admin(&next);
    let proposed = AdminProposed {
        admin: w.admin.clone(),
        pending: next.clone(),
        eta: START + DELAY,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![proposed.to_xdr(&w.e, &w.policy)]
    );
    assert_eq!(w.policy_client().admin(), w.admin);

    // The nominee waits out the delay (N4), so a stolen key cannot take over at once.
    w.authorize_policy_call(&next, "accept_admin", Vec::new(&w.e));
    assert_eq!(
        w.policy_client().try_accept_admin().map(|_| ()),
        code(DoppelError::Timelocked)
    );
    w.advance(DELAY);
    let stranger = Address::generate(&w.e);
    w.authorize_policy_call(&stranger, "accept_admin", Vec::new(&w.e));
    assert!(w.policy_client().try_accept_admin().is_err());

    w.authorize_policy_call(&next, "accept_admin", Vec::new(&w.e));
    w.policy_client().accept_admin();
    let changed = AdminChanged {
        previous: w.admin.clone(),
        admin: next.clone(),
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![changed.to_xdr(&w.e, &w.policy)]
    );
    assert_eq!(w.policy_client().admin(), next);

    let v2 = w.e.upload(PolicyV2);
    assert!(!w.upgrade_as(&w.admin, &v2));
    assert!(w.upgrade_as(&next, &v2));
    let upgraded = Upgraded { wasm_hash: v2 };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![upgraded.to_xdr(&w.e, &w.policy)]
    );
}

#[test]
fn transfer_admin_by_non_admin_rejected() {
    let w = World::new();
    let attacker = Address::generate(&w.e);
    w.authorize_policy_call(
        &attacker,
        "propose_admin",
        (attacker.clone(),).into_val(&w.e),
    );
    assert!(w.policy_client().try_propose_admin(&attacker).is_err());
    assert_eq!(w.policy_client().pending_admin(), None);
    w.authorize_policy_call(&w.admin, "accept_admin", Vec::new(&w.e));
    assert_eq!(
        w.policy_client().try_accept_admin(),
        Err(Ok(DoppelError::NoPendingAdmin.into()))
    );
}

#[test]
fn owner_actions_emit_events() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let dest = Address::generate(&w.e);
    let args = std::vec![a.addr.to_val(), dest.to_val()];
    assert!(w.execute(&a, &w.policy, "allow", args.clone()).is_ok());
    let allowed = AllowSet {
        account: a.addr.clone(),
        dest: dest.clone(),
        allowed: true,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![allowed.to_xdr(&w.e, &w.policy)]
    );
    assert!(w.execute(&a, &w.policy, "revoke_allow", args).is_ok());
    let revoked = AllowSet {
        account: a.addr.clone(),
        dest,
        allowed: false,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![revoked.to_xdr(&w.e, &w.policy)]
    );

    let policy_id: u32 = w.e.invoke_contract(
        &a.addr,
        &soroban_sdk::Symbol::new(&w.e, "get_policy_id"),
        Vec::from_array(&w.e, [w.policy.to_val()]),
    );
    let args = std::vec![0u32.into_val(&w.e), policy_id.into_val(&w.e)];
    assert!(w.invoke_signed(&a, &a.addr, "remove_policy", args).is_ok());
    let gone = Uninstalled {
        account: a.addr.clone(),
        rule_id: 0,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![gone.to_xdr(&w.e, &w.policy)]
    );

    let args = std::vec![
        0u32.into_val(&w.e),
        w.policy.to_val(),
        strict().into_val(&w.e)
    ];
    assert!(w.invoke_signed(&a, &a.addr, "add_policy", args).is_ok());
    let installed = Installed {
        account: a.addr.clone(),
        rule_id: 0,
        params: strict(),
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![installed.to_xdr(&w.e, &w.policy)]
    );
}

#[test]
fn v1_passes_muxed_lookalike_until_one_upgrade_blocks_it_on_three_wallets() {
    // Demo proof 5 on the real artifacts: v1 is `--no-default-features` (no muxed rule).
    let w = World::with_policy(POLICY_V1_WASM);
    let wallets = [7u8, 8, 9].map(|s| w.wallet(&[s], Some(strict())));
    let (real, fake) = (
        MuxedAddress::from_str(&w.e, M_REAL),
        MuxedAddress::from_str(&w.e, M_FAKE_STRONG),
    );
    for x in &wallets {
        w.fund(x, 10);
        assert!(w.pay(x, real.to_val(), 1).is_ok());
        // v1: the muxed lookalike goes through on-chain and funds move.
        assert!(w.pay(x, fake.to_val(), 1).is_ok());
    }
    assert_eq!(w.balance(&fake.address()), 3);

    let v2 = w.e.deployer().upload_contract_wasm(POLICY_WASM);
    assert!(w.upgrade_as(&w.admin, &v2));

    // The same payment now fails on every installed wallet, history recorded by v1 included.
    for x in &wallets {
        assert_eq!(
            w.check(x, w.transfer_ctx(x, fake.to_val(), 1)),
            code(DoppelError::MuxedLookalike)
        );
        assert!(w.pay(x, fake.to_val(), 1).is_err());
        assert!(w.pay(x, real.to_val(), 1).is_ok());
    }
    assert_eq!(w.balance(&fake.address()), 3);
}
