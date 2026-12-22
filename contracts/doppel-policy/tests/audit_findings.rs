//! Audit PoCs (contract audit), flipped: each test keeps its original name and now
//! asserts the fixed behavior, on the real OZ account and simple-threshold wasm.

mod common;

use common::*;
use doppel_policy::{DecoderRule, DoppelError, DoppelParams, PKey};
use doppel_registry::RegistryClient;
use soroban_sdk::{
    contract, contractimpl, panic_with_error,
    testutils::{Events as _, MockAuth, MockAuthInvoke},
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    },
    Address, Bytes, Env, Event as _, IntoVal, Symbol, TryFromVal, Val, Vec,
};
use std::sync::atomic::{AtomicI64, Ordering};

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

/// Malicious upgrade target: approves every context, no signer check.
#[contract]
pub struct AcceptAll;

#[contractimpl]
impl AcceptAll {
    pub fn enforce(_e: Env, _c: Val, _s: Vec<Val>, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn install(_e: Env, _p: Val, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn uninstall(_e: Env, _r: Val, account: Address) {
        account.require_auth();
    }
}

/// Malicious or buggy upgrade target: denies every context.
#[contract]
pub struct DenyAll;

#[contractimpl]
impl DenyAll {
    pub fn enforce(e: Env, _c: Val, _s: Vec<Val>, _r: Val, _account: Address) {
        panic_with_error!(&e, soroban_sdk::Error::from_contract_error(3999));
    }
    pub fn install(_e: Env, _p: Val, _r: Val, account: Address) {
        account.require_auth();
    }
    pub fn uninstall(_e: Env, _r: Val, account: Address) {
        account.require_auth();
    }
}

/// Minimal swap/payment router: pulls from `from` (authorized), pays `to` from its own balance.
#[contract]
pub struct Router;

#[contractimpl]
impl Router {
    pub fn forward(e: Env, token: Address, from: Address, to: Address, amount: i128) {
        from.require_auth();
        let me = e.current_contract_address();
        let transfer = Symbol::new(&e, "transfer");
        let pull: Vec<Val> = (from, me.clone(), amount).into_val(&e);
        e.invoke_contract::<()>(&token, &transfer, pull);
        let push: Vec<Val> = (me, to, amount).into_val(&e);
        e.invoke_contract::<()>(&token, &transfer, push);
    }
}

fn remove_doppel_args(w: &World, a: &Wallet) -> std::vec::Vec<Val> {
    let pid = w.policy_id(a, &w.policy);
    std::vec![0u32.into_val(&w.e), pid.into_val(&w.e)]
}

static NONCE: AtomicI64 = AtomicI64::new(1 << 40);

fn invocation(e: &Env, contract: &Address, f: &str, args: &[Val]) -> SorobanAuthorizedInvocation {
    SorobanAuthorizedInvocation {
        function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
            contract_address: sc_addr(contract),
            function_name: f.try_into().expect("symbol"),
            args: args
                .iter()
                .map(|v| ScVal::try_from_val(e, v).expect("ScVal"))
                .collect::<std::vec::Vec<_>>()
                .try_into()
                .expect("args"),
        }),
        sub_invocations: Default::default(),
    }
}

/// Signed auth entry for a root call with one sub-invocation (two auth contexts, both rule 0).
fn entry_with_sub(
    w: &World,
    a: &Wallet,
    root: SorobanAuthorizedInvocation,
    sub: SorobanAuthorizedInvocation,
) -> SorobanAuthorizationEntry {
    let e = &w.e;
    let mut root = root;
    root.sub_invocations = std::vec![sub].try_into().expect("subs");
    let nonce = NONCE.fetch_add(1, Ordering::Relaxed);
    let exp = e.ledger().sequence() + 100;
    let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
        network_id: xdr::Hash(e.ledger().network_id().to_array()),
        nonce,
        signature_expiration_ledger: exp,
        invocation: root.clone(),
    });
    let bytes = Bytes::from_slice(e, &pre.to_xdr(Limits::none()).expect("xdr"));
    let payload = e.crypto().sha256(&bytes).to_bytes();
    let keys: std::vec::Vec<&Key> = a.keys.iter().collect();
    let sig = w.auth_payload(a, &payload, &[0, 0], &keys);
    SorobanAuthorizationEntry {
        credentials: SorobanCredentials::Address(SorobanAddressCredentials {
            address: sc_addr(&a.addr),
            nonce,
            signature_expiration_ledger: exp,
            signature: ScVal::try_from_val(e, &IntoVal::<Env, Val>::into_val(&sig, e))
                .expect("ScVal"),
        }),
        root_invocation: root,
    }
}

/// C1 (drain), fixed: Doppel refuses to be a rule's only policy, so the drainable configuration
/// cannot be created, and a malicious upgrade cannot remove the threshold policy beside it.
#[test]
fn audit_upgrade_drains_doppel_only_wallet_without_any_signature() {
    let w = World::new();
    // `kit.policies.add(0, DOPPEL_POLICY, ..)` on a wallet without a signer policy is refused.
    let plain = w.wallet(&[7], None);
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

    // Paired wallet, after a fully timelocked AcceptAll upgrade: the unsigned drain still fails.
    let victim = w.wallet(&[8], Some(strict()));
    w.fund(&victim, 1_000);
    assert!(w.upgrade_as(&w.admin, &w.e.upload(AcceptAll)));
    let thief = w.g(FAKE_BASE);
    let args = [
        victim.addr.to_val(),
        thief.to_val(),
        1_000i128.into_val(&w.e),
    ];
    let ctx = w.transfer_ctx(&victim, thief.to_val(), 1_000);
    assert!(w.check_with(&victim, ctx, 0, &[]).is_err());
    let entry = w.entry(&victim, &w.token, "transfer", &args, &[0], &[]);
    w.e.set_auths(&[entry]);
    assert!(w
        .e
        .try_invoke_contract::<Val, soroban_sdk::Error>(
            &w.token,
            &Symbol::new(&w.e, "transfer"),
            Vec::from_slice(&w.e, &args),
        )
        .is_err());
    assert_eq!(w.balance(&victim.addr), 1_000);
}

/// C1 (freeze), fixed: a proposed upgrade waits `upgrade_delay` ledgers, and removing Doppel
/// always passes Doppel, so an owner who sees `UpgradeProposed` leaves before it lands.
#[test]
fn audit_upgrade_freezes_threshold_paired_wallet_and_blocks_remove_policy() {
    let w = World::new();
    let leaver = w.wallet(&[7], Some(strict()));
    let stayer = w.wallet(&[8], Some(strict()));
    let real = w.g(REAL_BASE);
    for x in [&leaver, &stayer] {
        w.fund(x, 1_000);
        assert!(w.pay(x, real.to_val(), 1).is_ok());
    }

    let deny = w.e.upload(DenyAll);
    w.authorize_policy_call(&w.admin, "propose_upgrade", (deny.clone(),).into_val(&w.e));
    w.policy_client().propose_upgrade(&deny);
    let eta = w.policy_client().pending_upgrade().unwrap().eta;
    assert_eq!(eta, START + DELAY);

    // During the delay nothing changed, and the owner removes Doppel with its usual signature.
    assert!(w.pay(&stayer, real.to_val(), 1).is_ok());
    let rm = remove_doppel_args(&w, &leaver);
    assert!(w
        .invoke_signed(&leaver, &leaver.addr, "remove_policy", rm)
        .is_ok());
    w.authorize_policy_call(&w.admin, "execute_upgrade", Vec::new(&w.e));
    assert_eq!(
        w.policy_client().try_execute_upgrade().map(|_| ()),
        code(DoppelError::Timelocked)
    );

    w.advance(DELAY);
    w.authorize_policy_call(&w.admin, "execute_upgrade", Vec::new(&w.e));
    w.policy_client().execute_upgrade();
    // The owner who left is unaffected; one who ignored the warning window is frozen.
    assert!(w.pay(&leaver, real.to_val(), 1).is_ok());
    assert!(w.pay(&stayer, real.to_val(), 1).is_err());
    assert_eq!(w.balance(&leaver.addr), 998);
}

/// H1, fixed: a timelocked decoder entry `(router, "forward") -> Arg(2)` makes Doppel check the
/// router's recipient, and `strict` wallets refuse routers that have no entry.
#[test]
fn audit_router_recipient_bypasses_lookalike_check() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let router = w.e.register(Router, ());
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());

    let forward = Symbol::new(&w.e, "forward");
    let rule = DecoderRule::Arg(2);
    w.authorize_policy_call(
        &w.admin,
        "propose_decoder",
        (router.clone(), forward.clone(), rule.clone()).into_val(&w.e),
    );
    w.policy_client().propose_decoder(&router, &forward, &rule);
    w.advance(DELAY);
    w.authorize_policy_call(
        &w.admin,
        "apply_decoder",
        (router.clone(), forward.clone()).into_val(&w.e),
    );
    w.policy_client().apply_decoder(&router, &forward);

    let send = |to: &Address| {
        let fwd = [
            w.token.to_val(),
            a.addr.to_val(),
            to.to_val(),
            (50 * UNIT).into_val(&w.e),
        ];
        let pull = [a.addr.to_val(), router.to_val(), (50 * UNIT).into_val(&w.e)];
        let entry = entry_with_sub(
            &w,
            &a,
            invocation(&w.e, &router, "forward", &fwd),
            invocation(&w.e, &w.token, "transfer", &pull),
        );
        w.e.set_auths(&[entry]);
        w.e.try_invoke_contract::<(), soroban_sdk::Error>(
            &router,
            &forward,
            Vec::from_slice(&w.e, &fwd),
        )
    };
    assert!(send(&fake).is_err());
    assert_eq!(w.balance(&fake), 0);
    assert!(send(&real).is_ok());
    assert_eq!(w.balance(&real), 51);

    // A router without a decoder entry: refused for strict wallets.
    let other = w.e.register(Router, ());
    let s = w.wallet(
        &[9],
        Some(DoppelParams {
            strict: true,
            ..strict()
        }),
    );
    let ctx = w.call_ctx(
        &other,
        "forward",
        std::vec![
            w.token.to_val(),
            s.addr.to_val(),
            fake.to_val(),
            50i128.into_val(&w.e)
        ],
    );
    assert_eq!(w.check(&s, ctx), code(DoppelError::UnknownCall));
}

/// M1, fixed: `execute(policy, "uninstall", ..)` is refused (#3916), so params cannot be lost
/// while the account still lists Doppel; missing params would fall back to strict defaults
/// anyway, and `remove_policy` always works.
#[test]
fn audit_execute_uninstall_bricks_account() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 100);
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());

    let rule0 = w.rule(&a, 0);
    let args = std::vec![rule0.into_val(&w.e), a.addr.to_val()];
    assert_eq!(
        w.check(&a, w.execute_ctx(&a, &w.policy, "uninstall", args.clone())),
        code(DoppelError::UseRemovePolicy)
    );
    assert!(w.execute(&a, &w.policy, "uninstall", args).is_err());
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(strict()));

    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    let rm = remove_doppel_args(&w, &a);
    assert!(w.invoke_signed(&a, &a.addr, "remove_policy", rm).is_ok());
    let add = std::vec![
        0u32.into_val(&w.e),
        w.policy.to_val(),
        strict().into_val(&w.e)
    ];
    assert!(w.invoke_signed(&a, &a.addr, "add_policy", add).is_ok());
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(strict()));
    assert_eq!(w.balance(&a.addr), 98);
}

/// M2, fixed: install params seed `known` addresses (and `remember` adds more later), so a
/// lookalike paid first no longer becomes canonical for a seeded address.
#[test]
fn audit_lookalike_paid_first_becomes_canonical() {
    let w = World::new();
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let seeded = DoppelParams {
        known: Some(Vec::from_array(&w.e, [real.clone()])),
        ..strict()
    };
    let a = w.wallet(&[7], Some(seeded));
    w.fund(&a, 100);
    assert!(w.pay(&a, fake.to_val(), 1).is_err());
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    let fp = doppel_match::prints(&real).fp;
    assert_eq!(w.stored(&PKey::Fp(a.addr.clone(), fp)), Some(real.clone()));
    // Stored params never keep the seed list.
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(strict()));

    // An existing install seeds later through `remember` (owner, via execute).
    let b = w.wallet(&[8], Some(strict()));
    let args = std::vec![
        b.addr.to_val(),
        Vec::from_array(&w.e, [real.clone()]).to_val()
    ];
    assert!(w.execute(&b, &w.policy, "remember", args).is_ok());
    assert_eq!(
        w.check(&b, w.transfer_ctx(&b, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
}

/// L2, documented and delayed: the registry admin can still report by rotating the attestor to a
/// key it controls, but the rotation now waits the registry delay after a public
/// `attestor_proposed`, so the power is visible before it can be used.
#[test]
fn audit_registry_admin_can_report_via_set_attestor() {
    let w = World::new();
    let reg = RegistryClient::new(&w.e, &w.registry);
    let victim_dest = w.g(REAL_BASE);
    let addrs = Vec::from_array(&w.e, [victim_dest.clone()]);
    let as_admin = |f: &'static str, args: Vec<Val>| {
        w.e.mock_auths(&[MockAuth {
            address: &w.admin,
            invoke: &MockAuthInvoke {
                contract: &w.registry,
                fn_name: f,
                args,
                sub_invokes: &[],
            },
        }]);
    };
    as_admin("propose_attestor", (w.admin.clone(),).into_val(&w.e));
    reg.propose_attestor(&w.admin);
    let proposed = doppel_registry::AttestorProposed {
        attestor: w.admin.clone(),
        eta: START + DELAY,
    };
    assert_eq!(
        w.e.events().all().filter_by_contract(&w.registry),
        std::vec![proposed.to_xdr(&w.e, &w.registry)]
    );
    as_admin("apply_attestor", Vec::new(&w.e));
    assert!(reg.try_apply_attestor().is_err());
    w.advance(DELAY);
    as_admin("apply_attestor", Vec::new(&w.e));
    reg.apply_attestor();
    reg.mock_auths(&[MockAuth {
        address: &w.admin,
        invoke: &MockAuthInvoke {
            contract: &w.registry,
            fn_name: "report",
            args: (addrs.clone(), u32::MAX, 0u32).into_val(&w.e),
            sub_invokes: &[],
        },
    }])
    .report(&addrs, &u32::MAX, &0u32);
    assert!(reg.is_listed(&victim_dest));
}
