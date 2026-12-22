//! Guarantees added after the audit (contract audit): the timelock, owner exit,
//! never being the only policy, decoders, strict mode, registry opt-out, seeding, and the
//! invariant "Doppel + threshold passes only if threshold alone passes" on the real wasm.

mod common;

use common::*;
use doppel_policy::Signer;
use doppel_policy::{
    AdminCancelled, Configured, DecoderApplied, DecoderProposed, DecoderRule, DoppelError,
    DoppelParams, SignerPolicyProposed, SignerPolicySet, UpgradeCancelled, UpgradeProposed,
    MAX_KNOWN, MIN_DELAY,
};
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _},
    Address, BytesN, Event as _, IntoVal, Map, Symbol, Val, Vec,
};

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

fn as_check<T, E: Into<soroban_sdk::Error>>(
    r: Result<T, Result<E, soroban_sdk::InvokeError>>,
) -> CheckResult {
    r.map(|_| ()).map_err(|e| e.map(Into::into))
}

fn hash(w: &World, b: u8) -> BytesN<32> {
    BytesN::from_array(&w.e, &[b; 32])
}

#[test]
fn constructor_fixes_and_publishes_the_upgrade_delay() {
    let w = World::new();
    let p = w.e.register(
        POLICY_WASM,
        (w.admin.clone(), w.registry.clone(), 17_280u32),
    );
    let configured = Configured {
        admin: w.admin.clone(),
        registry: w.registry.clone(),
        upgrade_delay: 17_280,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&p),
        std::vec![configured.to_xdr(&w.e, &p)]
    );
    let c = doppel_policy::DoppelPolicyClient::new(&w.e, &p);
    assert_eq!(c.upgrade_delay(), 17_280);
    assert_eq!(w.policy_client().upgrade_delay(), DELAY);
}

#[test]
fn upgrade_waits_for_the_delay_and_can_be_cancelled() {
    let w = World::new();
    let h = w.e.upload(PolicyStub);
    w.authorize_policy_call(&w.admin, "propose_upgrade", (h.clone(),).into_val(&w.e));
    w.policy_client().propose_upgrade(&h);
    let proposed = UpgradeProposed {
        wasm_hash: h.clone(),
        eta: START + DELAY,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![proposed.to_xdr(&w.e, &w.policy)]
    );

    w.advance(DELAY - 1);
    w.authorize_policy_call(&w.admin, "execute_upgrade", Vec::new(&w.e));
    assert_eq!(
        as_check(w.policy_client().try_execute_upgrade()),
        code(DoppelError::Timelocked)
    );

    w.authorize_policy_call(&w.admin, "cancel_upgrade", Vec::new(&w.e));
    w.policy_client().cancel_upgrade();
    let cancelled = UpgradeCancelled { wasm_hash: h };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![cancelled.to_xdr(&w.e, &w.policy)]
    );
    assert_eq!(w.policy_client().pending_upgrade(), None);
    w.advance(1);
    w.authorize_policy_call(&w.admin, "execute_upgrade", Vec::new(&w.e));
    assert_eq!(
        as_check(w.policy_client().try_execute_upgrade()),
        code(DoppelError::NoPendingChange)
    );
}

#[test]
fn only_the_admin_can_propose_execute_or_cancel() {
    let w = World::new();
    let stranger = Address::generate(&w.e);
    let h = hash(&w, 1);
    w.authorize_policy_call(&stranger, "propose_upgrade", (h.clone(),).into_val(&w.e));
    assert!(w.policy_client().try_propose_upgrade(&h).is_err());

    w.authorize_policy_call(&w.admin, "propose_upgrade", (h.clone(),).into_val(&w.e));
    w.policy_client().propose_upgrade(&h);
    w.advance(DELAY);
    for f in ["execute_upgrade", "cancel_upgrade"] {
        w.authorize_policy_call(&stranger, f, Vec::new(&w.e));
        let r = if f == "execute_upgrade" {
            w.policy_client().try_execute_upgrade().is_err()
        } else {
            w.policy_client().try_cancel_upgrade().is_err()
        };
        assert!(r, "{f}");
    }
    assert!(w.policy_client().pending_upgrade().is_some());
}

/// A stand-in upgrade target with the policy interface.
#[soroban_sdk::contract]
pub struct PolicyStub;

#[soroban_sdk::contractimpl]
impl PolicyStub {
    pub fn enforce(_e: soroban_sdk::Env, _c: Val, _s: Vec<Val>, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn install(_e: soroban_sdk::Env, _p: Val, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn uninstall(_e: soroban_sdk::Env, _r: Val, account: Address) {
        account.require_auth();
    }
}

#[test]
fn removing_the_other_policy_is_refused_but_removing_doppel_passes() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let thr = w.policy_id(&a, &w.threshold);
    let rm = |pid: u32| std::vec![0u32.into_val(&w.e), pid.into_val(&w.e)];
    assert_eq!(
        w.check(&a, w.call_ctx(&a.addr, "remove_policy", rm(thr))),
        code(DoppelError::NeedsSignerPolicy)
    );
    assert!(w
        .invoke_signed(&a, &a.addr, "remove_policy", rm(thr))
        .is_err());
    let ours = w.policy_id(&a, &w.policy);
    assert!(w
        .invoke_signed(&a, &a.addr, "remove_policy", rm(ours))
        .is_ok());
}

#[test]
fn exit_paths_skip_every_check_except_signers() {
    let w = World::new();
    let a = w.wallet(&[7, 8], Some(strict()));
    // remove_policy of Doppel and remove_context_rule are the exits.
    let ours = w.policy_id(&a, &w.policy);
    let ctxs = [
        w.call_ctx(
            &a.addr,
            "remove_context_rule",
            std::vec![0u32.into_val(&w.e)],
        ),
        w.call_ctx(
            &a.addr,
            "remove_policy",
            std::vec![0u32.into_val(&w.e), ours.into_val(&w.e)],
        ),
    ];
    for ctx in ctxs {
        assert_eq!(w.check(&a, ctx.clone()), Ok(()));
        // One signer is enough even with require_all_signers (the threshold owns quorum, N7);
        // none is never enough.
        assert_eq!(w.check_with(&a, ctx.clone(), 0, &[&a.keys[0]]), Ok(()));
        assert!(w.check_with(&a, ctx, 0, &[]).is_err());
    }
}

#[test]
fn doppel_alone_on_a_rule_only_allows_exit() {
    let w = World::new();
    // Built by hand: the account lists only Doppel, as if the threshold policy had been removed
    // by older code. Install refuses this shape, so register a plain account and inspect enforce.
    let a = w.wallet(&[7], Some(strict()));
    let ours = w.policy_id(&a, &w.policy);
    let rule = {
        let mut r = w.rule(&a, 0);
        r.policies = Vec::from_array(&w.e, [w.policy.clone()]);
        r.policy_ids = Vec::from_array(&w.e, [ours]);
        r
    };
    assert_eq!(rule.policies.len(), 1);
    // Normal contexts are refused even when signed.
    let pay = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    assert_eq!(
        enforce_as_account(&w, &a, pay, &rule),
        code(DoppelError::NeedsSignerPolicy)
    );
    // Removing Doppel still works.
    let rm = w.call_ctx(
        &a.addr,
        "remove_policy",
        std::vec![0u32.into_val(&w.e), ours.into_val(&w.e)],
    );
    assert_eq!(enforce_as_account(&w, &a, rm, &rule), Ok(()));
}

/// Calls `enforce` directly with the account's own auth (as the account does in __check_auth).
fn enforce_as_account(
    w: &World,
    a: &Wallet,
    ctx: soroban_sdk::auth::Context,
    rule: &doppel_policy::ContextRule,
) -> CheckResult {
    let signers = Vec::from_array(&w.e, [a.keys[0].signer.clone()]);
    w.e.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &a.addr,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &w.policy,
            fn_name: "enforce",
            args: (ctx.clone(), signers.clone(), rule.clone(), a.addr.clone()).into_val(&w.e),
            sub_invokes: &[],
        },
    }]);
    as_check(w.policy_client().try_enforce(&ctx, &signers, rule, &a.addr))
}

fn set_decoder(w: &World, contract: &Address, f: &str, rule: DecoderRule) {
    let f = Symbol::new(&w.e, f);
    w.authorize_policy_call(
        &w.admin,
        "propose_decoder",
        (contract.clone(), f.clone(), rule.clone()).into_val(&w.e),
    );
    w.policy_client().propose_decoder(contract, &f, &rule);
    w.advance(DELAY);
    w.authorize_policy_call(
        &w.admin,
        "apply_decoder",
        (contract.clone(), f.clone()).into_val(&w.e),
    );
    w.policy_client().apply_decoder(contract, &f);
}

#[test]
fn decoder_changes_are_timelocked_admin_only_and_evented() {
    let w = World::new();
    let target = Address::generate(&w.e);
    let f = Symbol::new(&w.e, "pay");
    let rule = DecoderRule::Arg(1);
    let stranger = Address::generate(&w.e);
    w.authorize_policy_call(
        &stranger,
        "propose_decoder",
        (target.clone(), f.clone(), rule.clone()).into_val(&w.e),
    );
    assert!(w
        .policy_client()
        .try_propose_decoder(&target, &f, &rule)
        .is_err());

    w.authorize_policy_call(
        &w.admin,
        "propose_decoder",
        (target.clone(), f.clone(), rule.clone()).into_val(&w.e),
    );
    w.policy_client().propose_decoder(&target, &f, &rule);
    let proposed = DecoderProposed {
        contract: target.clone(),
        fn_name: f.clone(),
        rule: rule.clone(),
        eta: START + DELAY,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![proposed.to_xdr(&w.e, &w.policy)]
    );
    let apply = (target.clone(), f.clone()).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "apply_decoder", apply);
    assert_eq!(
        as_check(w.policy_client().try_apply_decoder(&target, &f)),
        code(DoppelError::Timelocked)
    );
    w.advance(DELAY);
    let apply = (target.clone(), f.clone()).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "apply_decoder", apply);
    w.policy_client().apply_decoder(&target, &f);
    let applied = DecoderApplied {
        contract: target.clone(),
        fn_name: f.clone(),
        rule: rule.clone(),
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![applied.to_xdr(&w.e, &w.policy)]
    );
    assert_eq!(w.policy_client().decoder(&target, &f), Some(rule));

    set_decoder(&w, &target, "pay", DecoderRule::Remove);
    assert_eq!(w.policy_client().decoder(&target, &f), None);
}

#[test]
fn decoder_arg_must_hold_an_address() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let target = Address::generate(&w.e);
    set_decoder(&w, &target, "pay", DecoderRule::Arg(1));
    let ctx = w.call_ctx(
        &target,
        "pay",
        std::vec![a.addr.to_val(), 7u32.into_val(&w.e)],
    );
    assert_eq!(w.check(&a, ctx), code(DoppelError::BadArgs));
}

#[test]
fn strict_mode_refuses_unknown_calls_but_passes_known_ones() {
    let w = World::new();
    let a = w.wallet(
        &[7],
        Some(DoppelParams {
            strict: true,
            ..strict()
        }),
    );
    let dex = Address::generate(&w.e);
    let deposit = w.call_ctx(&dex, "deposit", std::vec![a.addr.to_val()]);
    assert_eq!(w.check(&a, deposit.clone()), code(DoppelError::UnknownCall));
    set_decoder(&w, &dex, "deposit", DecoderRule::NoRecipient);
    assert_eq!(w.check(&a, deposit), Ok(()));
    // SEP-41 built-ins, the account's own governance, and Doppel's owner calls stay allowed.
    let pay = w.transfer_ctx(&a, Address::generate(&w.e).to_val(), 1);
    assert_eq!(w.check(&a, pay), Ok(()));
    let gov = w.call_ctx(&a.addr, "add_signer", std::vec![0u32.into_val(&w.e)]);
    assert_eq!(w.check(&a, gov), Ok(()));
    let allow = w.execute_ctx(
        &a,
        &w.policy,
        "allow",
        std::vec![a.addr.to_val(), Address::generate(&w.e).to_val()],
    );
    assert_eq!(w.check(&a, allow), Ok(()));
    // Non-strict wallets pass unknown calls (the documented router limit).
    let b = w.wallet(&[8], Some(strict()));
    let other = w.call_ctx(&dex, "swap", std::vec![b.addr.to_val()]);
    assert_eq!(w.check(&b, other), Ok(()));
}

#[test]
fn use_registry_off_ignores_listings() {
    let w = World::new();
    let listed = w.g(FAKE_BASE);
    w.report(&listed);
    let on = w.wallet(&[7], Some(strict()));
    let off = w.wallet(
        &[8],
        Some(DoppelParams {
            use_registry: false,
            ..strict()
        }),
    );
    let pay = |x: &Wallet| w.check(x, w.transfer_ctx(x, listed.to_val(), 1));
    assert_eq!(pay(&on), code(DoppelError::KnownPoisoner));
    assert_eq!(pay(&off), Ok(()));
}

#[test]
fn known_and_remember_are_bounded() {
    let w = World::new();
    let mut many = Vec::new(&w.e);
    for _ in 0..=MAX_KNOWN {
        many.push_back(Address::generate(&w.e));
    }
    // Install path: add Doppel next to an existing threshold policy.
    let mut thr: Map<Address, Val> = Map::new(&w.e);
    thr.set(w.threshold.clone(), w.threshold_params(1));
    let a = w.wallet_with(&[7], thr);
    let params = DoppelParams {
        known: Some(many.clone()),
        ..strict()
    };
    let add = std::vec![
        0u32.into_val(&w.e),
        w.policy.to_val(),
        params.into_val(&w.e)
    ];
    assert_eq!(
        w.invoke_signed(&a, &a.addr, "add_policy", add).map(|_| ()),
        code(DoppelError::TooManyKnown)
    );
    let b = w.wallet(&[8], Some(strict()));
    let args = std::vec![b.addr.to_val(), many.to_val()];
    assert!(w.execute(&b, &w.policy, "remember", args).is_err());
}

#[test]
fn zero_approve_always_passes_so_allowances_can_be_revoked() {
    let w = World::new();
    let pair = &vectors()[1];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let a = w.wallet(
        &[7],
        Some(DoppelParams {
            known: Some(Vec::from_array(&w.e, [real])),
            ..strict()
        }),
    );
    let approve = |amount: i128| {
        w.call_ctx(
            &w.token,
            "approve",
            std::vec![
                a.addr.to_val(),
                fake.to_val(),
                amount.into_val(&w.e),
                100u32.into_val(&w.e)
            ],
        )
    };
    assert_eq!(w.check(&a, approve(5)), code(DoppelError::Lookalike));
    assert_eq!(w.check(&a, approve(0)), Ok(()));
    w.report(&fake);
    assert_eq!(w.check(&a, approve(0)), Ok(()));
}

#[test]
fn mint_and_set_admin_recipients_are_checked() {
    let w = World::new();
    let pair = &vectors()[2];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let a = w.wallet(
        &[7],
        Some(DoppelParams {
            known: Some(Vec::from_array(&w.e, [real])),
            ..strict()
        }),
    );
    let mint = w.call_ctx(
        &w.token,
        "mint",
        std::vec![fake.to_val(), 5i128.into_val(&w.e)],
    );
    assert_eq!(w.check(&a, mint), code(DoppelError::Lookalike));
    let set_admin = w.call_ctx(&w.token, "set_admin", std::vec![fake.to_val()]);
    assert_eq!(w.check(&a, set_admin), code(DoppelError::Lookalike));
}

/// Context kinds for the invariant, built for a given account.
fn context_for(
    w: &World,
    a: &Wallet,
    kind: u8,
    listed: &Address,
    fake: &Address,
) -> soroban_sdk::auth::Context {
    let n = |x: i128| x.into_val(&w.e);
    match kind {
        0 => w.transfer_ctx(a, Address::generate(&w.e).to_val(), 1),
        1 => w.transfer_ctx(a, listed.to_val(), 1),
        2 => w.transfer_ctx(a, fake.to_val(), 1),
        3 => w.call_ctx(
            &w.token,
            "approve",
            std::vec![a.addr.to_val(), fake.to_val(), n(0), 9u32.into_val(&w.e)],
        ),
        4 => w.call_ctx(
            &w.token,
            "approve",
            std::vec![a.addr.to_val(), fake.to_val(), n(3), 9u32.into_val(&w.e)],
        ),
        5 => w.call_ctx(
            &a.addr,
            "remove_policy",
            std::vec![0u32.into_val(&w.e), 0u32.into_val(&w.e)],
        ),
        6 => w.call_ctx(
            &a.addr,
            "remove_policy",
            std::vec![0u32.into_val(&w.e), 1u32.into_val(&w.e)],
        ),
        7 => w.call_ctx(
            &a.addr,
            "remove_context_rule",
            std::vec![0u32.into_val(&w.e)],
        ),
        8 => w.call_ctx(&Address::generate(&w.e), "swap", std::vec![a.addr.to_val()]),
        _ => w.execute_ctx(
            a,
            &w.token,
            "transfer",
            std::vec![a.addr.to_val(), fake.to_val(), n(1)],
        ),
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(40))]

    /// For any context and any signer subset: [threshold, Doppel] passes only if threshold alone
    /// passes. Doppel can add refusals, never approvals.
    #[test]
    fn doppel_with_threshold_passes_only_if_threshold_alone_passes(
        kind in 0u8..10,
        mask in 0u8..4,
        threshold in 1u32..=2,
        strict_mode in any::<bool>(),
    ) {
        let w = World::new();
        let pair = &vectors()[3];
        let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
        let listed = w.g(FAKE_BASE);
        w.report(&listed);
        let mut t_only: Map<Address, Val> = Map::new(&w.e);
        t_only.set(w.threshold.clone(), w.threshold_params(threshold));
        let mut both = t_only.clone();
        let params = DoppelParams {
            strict: strict_mode,
            known: Some(Vec::from_array(&w.e, [real])),
            ..strict()
        };
        both.set(w.policy.clone(), params.into_val(&w.e));
        let t = w.wallet_with(&[7, 8], t_only);
        let td = w.wallet_with(&[7, 8], both);
        let signed = |x: &Wallet| {
            let ks: std::vec::Vec<&Key> =
                (0..2).filter(|i| mask & (1 << i) != 0).map(|i| &x.keys[i]).collect();
            w.check_with(x, context_for(&w, x, kind, &listed, &fake), 0, &ks)
        };
        let t_ok = signed(&t).is_ok();
        let td_ok = signed(&td).is_ok();
        prop_assert!(!td_ok || t_ok, "kind {kind} mask {mask} threshold {threshold}");
    }
}

fn hex32(w: &World, hex: &str) -> BytesN<32> {
    let mut out = [0u8; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).expect("hex");
    }
    BytesN::from_array(&w.e, &out)
}

/// A wallet whose rule 0 holds only `PolicyStub`, a policy that checks no signers.
fn stub_wallet(w: &World, seed: u8) -> (Wallet, Address) {
    let stub = w.e.register(PolicyStub, ());
    let mut p: Map<Address, Val> = Map::new(&w.e);
    p.set(stub.clone(), 0u32.into_val(&w.e));
    (w.wallet_with(&[seed], p), stub)
}

fn add_doppel(w: &World, a: &Wallet) -> CheckResult {
    let add = std::vec![
        0u32.into_val(&w.e),
        w.policy.to_val(),
        strict().into_val(&w.e)
    ];
    w.invoke_signed(a, &a.addr, "add_policy", add).map(|_| ())
}

#[test]
fn install_needs_an_approved_signer_policy_beside_it() {
    let w = World::new();
    // Two policies, but the other one checks no signers: refused.
    let (a, _) = stub_wallet(&w, 7);
    assert_eq!(
        add_doppel(&w, &a),
        code(DoppelError::SignerPolicyNotApproved)
    );
    // Next to the real OZ simple threshold: accepted (World::wallet does exactly that).
    let b = w.wallet(&[8], Some(strict()));
    assert_eq!(w.policy_client().params(&b.addr, &0), Some(strict()));
}

#[test]
fn signer_policy_allowlist_is_seeded_with_oz_thresholds_and_timelocked() {
    let w = World::new();
    let simple = hex32(&w, THRESHOLD_SHA256);
    let weighted = hex32(
        &w,
        "79b4e299c39c9bfb7a64d03c896b510cee382770714ac9b2f00ee2c9df4c5d13",
    );
    assert!(w.policy_client().is_signer_policy(&simple));
    assert!(w.policy_client().is_signer_policy(&weighted));

    let (a, stub) = stub_wallet(&w, 7);
    let stub_hash = match stub.executable() {
        Some(soroban_sdk::Executable::Wasm(h)) => h,
        other => panic!("{other:?}"),
    };
    let stranger = Address::generate(&w.e);
    let args = (stub_hash.clone(), true).into_val(&w.e);
    w.authorize_policy_call(&stranger, "propose_signer_policy", args);
    assert!(w
        .policy_client()
        .try_propose_signer_policy(&stub_hash, &true)
        .is_err());

    let args = (stub_hash.clone(), true).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "propose_signer_policy", args);
    w.policy_client().propose_signer_policy(&stub_hash, &true);
    let proposed = SignerPolicyProposed {
        wasm_hash: stub_hash.clone(),
        approved: true,
        eta: START + DELAY,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![proposed.to_xdr(&w.e, &w.policy)]
    );
    let apply = (stub_hash.clone(),).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "apply_signer_policy", apply);
    assert_eq!(
        as_check(w.policy_client().try_apply_signer_policy(&stub_hash)),
        code(DoppelError::Timelocked)
    );
    w.advance(DELAY);
    let apply = (stub_hash.clone(),).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "apply_signer_policy", apply);
    w.policy_client().apply_signer_policy(&stub_hash);
    let set = SignerPolicySet {
        wasm_hash: stub_hash.clone(),
        approved: true,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![set.to_xdr(&w.e, &w.policy)]
    );
    assert!(w.policy_client().is_signer_policy(&stub_hash));
    assert_eq!(add_doppel(&w, &a), Ok(()));
}

#[test]
fn proposals_expire_after_their_window() {
    let w = World::new();
    let h = w.e.upload(PolicyStub);
    let target = Address::generate(&w.e);
    let f = Symbol::new(&w.e, "pay");
    let next = Address::generate(&w.e);
    w.authorize_policy_call(&w.admin, "propose_upgrade", (h.clone(),).into_val(&w.e));
    w.policy_client().propose_upgrade(&h);
    let rule = DecoderRule::Arg(1);
    let args = (target.clone(), f.clone(), rule.clone()).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "propose_decoder", args);
    w.policy_client().propose_decoder(&target, &f, &rule);
    w.authorize_policy_call(&w.admin, "propose_admin", (next.clone(),).into_val(&w.e));
    w.policy_client().propose_admin(&next);

    // Executable on [eta, eta + delay]; one ledger later every proposal is stale.
    w.advance(2 * DELAY + 1);
    w.authorize_policy_call(&w.admin, "execute_upgrade", Vec::new(&w.e));
    assert_eq!(
        as_check(w.policy_client().try_execute_upgrade()),
        code(DoppelError::ProposalExpired)
    );
    let apply = (target.clone(), f.clone()).into_val(&w.e);
    w.authorize_policy_call(&w.admin, "apply_decoder", apply);
    assert_eq!(
        as_check(w.policy_client().try_apply_decoder(&target, &f)),
        code(DoppelError::ProposalExpired)
    );
    w.authorize_policy_call(&next, "accept_admin", Vec::new(&w.e));
    assert_eq!(
        as_check(w.policy_client().try_accept_admin()),
        code(DoppelError::ProposalExpired)
    );
    assert_eq!(w.policy_client().admin(), w.admin);
}

#[test]
fn constructor_rejects_delay_below_minimum() {
    let w = World::new();
    let ok = w.e.register(
        POLICY_WASM,
        (w.admin.clone(), w.registry.clone(), MIN_DELAY),
    );
    assert_eq!(
        doppel_policy::DoppelPolicyClient::new(&w.e, &ok).upgrade_delay(),
        MIN_DELAY
    );
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        w.e.register(
            POLICY_WASM,
            (w.admin.clone(), w.registry.clone(), MIN_DELAY - 1),
        )
    }));
    assert!(r.is_err());
}

#[test]
fn current_admin_can_cancel_a_stolen_key_handover() {
    let w = World::new();
    let thief = Address::generate(&w.e);
    w.authorize_policy_call(&w.admin, "propose_admin", (thief.clone(),).into_val(&w.e));
    w.policy_client().propose_admin(&thief);
    w.authorize_policy_call(&w.admin, "cancel_admin", Vec::new(&w.e));
    w.policy_client().cancel_admin();
    let cancelled = AdminCancelled {
        pending: thief.clone(),
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.policy),
        std::vec![cancelled.to_xdr(&w.e, &w.policy)]
    );
    w.advance(DELAY);
    w.authorize_policy_call(&thief, "accept_admin", Vec::new(&w.e));
    assert_eq!(
        as_check(w.policy_client().try_accept_admin()),
        code(DoppelError::NoPendingAdmin)
    );
    assert_eq!(w.policy_client().admin(), w.admin);
}

#[test]
fn weighted_threshold_fixture_is_the_allowlisted_oz_code_and_pairs_with_doppel() {
    let w = World::new();
    assert_eq!(sha256_hex(&w.e, WEIGHTED_WASM), WEIGHTED_SHA256);
    assert!(w
        .policy_client()
        .is_signer_policy(&hex32(&w, WEIGHTED_SHA256)));

    // A real install next to the real weighted threshold (two keys, weight 1 each, threshold 1).
    let weighted = w.e.register(WEIGHTED_WASM, ());
    let (k7, k8) = (w.key(7), w.key(8));
    let mut weights: Map<Signer, u32> = Map::new(&w.e);
    weights.set(k7.signer.clone(), 1);
    weights.set(k8.signer.clone(), 1);
    let params = WeightedThresholdAccountParams {
        signer_weights: weights,
        threshold: 1,
    };
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(weighted, params.into_val(&w.e));
    let doppel = DoppelParams {
        require_all_signers: false,
        ..strict()
    };
    policies.set(w.policy.clone(), doppel.clone().into_val(&w.e));
    let a = w.wallet_with(&[7, 8], policies);
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(doppel));

    let pair = &vectors()[4];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let one = [&a.keys[0]];
    assert_eq!(
        w.check_with(&a, w.transfer_ctx(&a, real.to_val(), 1), 0, &one),
        Ok(())
    );
    assert_eq!(
        w.check_with(&a, w.transfer_ctx(&a, fake.to_val(), 1), 0, &one),
        code(DoppelError::Lookalike)
    );
}
