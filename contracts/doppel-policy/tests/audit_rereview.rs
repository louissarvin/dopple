//! Re-review PoCs (contract audit, "Re-review Dec 23"), flipped: each keeps its
//! name and now asserts the fix.

mod common;

use common::*;
use doppel_policy::{ContextRuleType, DoppelError, DoppelParams};
use soroban_sdk::{
    contract, contractimpl, testutils::Address as _, Address, Env, IntoVal, Map, String, Symbol,
    Val, Vec,
};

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

/// Adds rule 1 = CallContract(token) for an agent key, with [threshold(1), Doppel].
fn add_agent_rule(w: &World, a: &Wallet) -> Key {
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
        .invoke_signed(a, &a.addr, "add_context_rule", args)
        .is_ok());
    agent
}

/// N1, fixed: on any rule Doppel guards, only Doppel itself can be removed, whichever rule
/// authorizes the call. Rule 1 keeps its threshold, so even a malicious upgrade cannot drain it.
#[test]
fn rereview_cross_rule_remove_leaves_doppel_alone_then_upgrade_drains() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 1_000);
    add_agent_rule(&w, &a);
    let thr = w.policy_id(&a, &w.threshold);

    for target in [0u32, 1] {
        let rm = std::vec![target.into_val(&w.e), thr.into_val(&w.e)];
        assert_eq!(
            w.check(&a, w.call_ctx(&a.addr, "remove_policy", rm.clone())),
            code(DoppelError::NeedsSignerPolicy)
        );
        assert!(w.invoke_signed(&a, &a.addr, "remove_policy", rm).is_err());
    }
    assert_eq!(w.rule(&a, 1).policies.len(), 2);

    let thief = w.g(FAKE_BASE);
    let ctx = w.transfer_ctx(&a, thief.to_val(), 1_000);
    assert!(w.upgrade_as(&w.admin, &w.e.upload(AcceptAll)));
    // Threshold still runs on rule 1, so an unsigned drain fails after the upgrade.
    assert!(w.check_with(&a, ctx, 1, &[]).is_err());
    let args = [a.addr.to_val(), thief.to_val(), 1_000i128.into_val(&w.e)];
    let entry = w.entry(&a, &w.token, "transfer", &args, &[1], &[]);
    w.e.set_auths(&[entry]);
    assert!(w
        .e
        .try_invoke_contract::<Val, soroban_sdk::Error>(
            &w.token,
            &Symbol::new(&w.e, "transfer"),
            Vec::from_slice(&w.e, &args),
        )
        .is_err());
    assert_eq!(w.balance(&a.addr), 1_000);
}

/// N2, fixed: `execute(policy, "uninstall")` is refused (#3916), so strict mode cannot be
/// silently reset; `remove_policy` is the only way out, and it really uninstalls.
#[test]
fn rereview_exit_uninstall_downgrades_strict_mode() {
    let w = World::new();
    let strict_on = DoppelParams {
        strict: true,
        ..strict()
    };
    let a = w.wallet(&[7], Some(strict_on.clone()));
    let router = Address::generate(&w.e);
    let swap = w.call_ctx(&router, "swap", std::vec![a.addr.to_val()]);
    assert_eq!(w.check(&a, swap.clone()), code(DoppelError::UnknownCall));

    let rule0 = w.rule(&a, 0);
    let args = std::vec![rule0.into_val(&w.e), a.addr.to_val()];
    assert_eq!(
        w.check(&a, w.execute_ctx(&a, &w.policy, "uninstall", args.clone())),
        code(DoppelError::UseRemovePolicy)
    );
    assert!(w.execute(&a, &w.policy, "uninstall", args).is_err());
    assert_eq!(w.policy_client().params(&a.addr, &0), Some(strict_on));
    assert_eq!(w.check(&a, swap), code(DoppelError::UnknownCall));
}

/// N3, fixed: in strict mode a built-in name whose recipient slot is not an address falls through
/// to the decoder table, so an undecodable `transfer(from, memo, to, amount)` fails #3913.
#[test]
fn rereview_strict_mode_passes_builtin_name_with_odd_signature() {
    let w = World::new();
    let a = w.wallet(
        &[7],
        Some(DoppelParams {
            strict: true,
            ..strict()
        }),
    );
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert_eq!(w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)), Ok(()));
    let bridge = Address::generate(&w.e);
    let odd = w.call_ctx(
        &bridge,
        "transfer",
        std::vec![
            a.addr.to_val(),
            Symbol::new(&w.e, "memo").to_val(),
            fake.to_val(),
            1i128.into_val(&w.e),
        ],
    );
    assert_eq!(w.check(&a, odd), code(DoppelError::UnknownCall));
}
