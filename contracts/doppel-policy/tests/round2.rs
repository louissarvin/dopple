//! Round 2: auth contexts that are declared but never run (OZ #1025, R1), and contexts an
//! account receives as a CAP-71 delegate of another account.

mod common;

use common::*;
use doppel_match::prints;
use doppel_policy::{DoppelError, DoppelParams, PKey, LEARN_FLOOR};
use soroban_sdk::{
    contract, contractimpl, testutils::Address as _, Address, Env, IntoVal, Symbol, Vec,
};

fn code(e: DoppelError) -> CheckResult {
    contract_err(e as u32)
}

/// A dapp call that needs the user's auth and does nothing else, so anything declared under it
/// in the signed tree never runs.
#[contract]
pub struct Dapp;

#[contractimpl]
impl Dapp {
    pub fn act(_e: Env, user: Address) {
        user.require_auth();
    }
}

/// Signs `dapp.act(account)` with `token.transfer(account, to, amount)` declared under it, then
/// runs only `act`.
fn act_declaring(
    w: &World,
    a: &Wallet,
    dapp: &Address,
    token: &Address,
    to: &Address,
    amount: i128,
) -> Result<(), ()> {
    let root = w.node(dapp, "act", &[a.addr.to_val()]);
    let declared = w.node(
        token,
        "transfer",
        &[a.addr.to_val(), to.to_val(), amount.into_val(&w.e)],
    );
    w.e.set_auths(&[w.tree_entry(a, root, std::vec![declared])]);
    w.e.try_invoke_contract::<(), soroban_sdk::Error>(
        dapp,
        &Symbol::new(&w.e, "act"),
        Vec::from_array(&w.e, [a.addr.to_val()]),
    )
    .map(|_| ())
    .map_err(|_| ())
}

fn learned(w: &World, a: &Wallet, addr: &Address) -> bool {
    w.stored(&PKey::Fp(a.addr.clone(), prints(addr).fp)) == Some(addr.clone())
}

#[test]
fn r1_declared_transfer_to_a_lookalike_reverts_the_tree_once_the_twin_is_known() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let dapp = w.e.register(Dapp, ());
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(w.pay(&a, real.to_val(), 1).is_ok());

    // enforce runs on every declared context, so the lookalike context fails the whole tree.
    let act = w.call_ctx(&dapp, "act", std::vec![a.addr.to_val()]);
    assert_eq!(
        w.check_many(&a, std::vec![act, w.transfer_ctx(&a, fake.to_val(), 1)]),
        code(DoppelError::Lookalike)
    );
    assert!(act_declaring(&w, &a, &dapp, &w.token, &fake, UNIT).is_err());
    assert!(!learned(&w, &a, &fake));
}

#[test]
fn r1_declared_dust_or_non_sac_transfer_teaches_nothing() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let dapp = w.e.register(Dapp, ());
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));

    // Below the floor on the real SAC, and any amount on a token that is not a SAC.
    assert!(act_declaring(&w, &a, &dapp, &w.token, &fake, LEARN_FLOOR - 1).is_ok());
    assert!(act_declaring(&w, &a, &dapp, &w.fake_token, &fake, 1_000_000 * UNIT).is_ok());
    assert!(!learned(&w, &a, &fake));
    // So the real twin still pays normally afterwards, and becomes the known one.
    assert!(w.pay(&a, real.to_val(), 1).is_ok());
    assert!(learned(&w, &a, &real));
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, fake.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
}

/// Documented limit (README "Known limits", OZ #1025): a declared SAC transfer at or above the
/// floor still teaches history before the twin is known, like a lookalike paid first (M2).
#[test]
fn r1_declared_sac_transfer_above_floor_still_teaches_before_the_twin_is_known() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let dapp = w.e.register(Dapp, ());
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    assert!(act_declaring(&w, &a, &dapp, &w.token, &fake, LEARN_FLOOR).is_ok());
    assert!(learned(&w, &a, &fake));
    assert_eq!(w.balance(&fake), 0);
    assert_eq!(
        w.check(&a, w.transfer_ctx(&a, real.to_val(), 1)),
        code(DoppelError::Lookalike)
    );
    // Seeding the twin at install (`known`) closes it, as for M2.
    let seeded = w.wallet(
        &[8],
        Some(DoppelParams {
            known: Some(Vec::from_array(&w.e, [real.clone()])),
            ..strict()
        }),
    );
    assert!(act_declaring(&w, &seeded, &dapp, &w.token, &fake, LEARN_FLOOR).is_err());
}

#[test]
fn approve_mint_and_decoder_recipients_are_checked_but_never_learned() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    let spender = Address::generate(&w.e);
    let approve = w.call_ctx(
        &w.token,
        "approve",
        std::vec![
            a.addr.to_val(),
            spender.to_val(),
            (5 * UNIT).into_val(&w.e),
            5_000u32.into_val(&w.e)
        ],
    );
    assert_eq!(w.check(&a, approve), Ok(()));
    let minted = Address::generate(&w.e);
    let mint = w.call_ctx(
        &w.token,
        "mint",
        std::vec![minted.to_val(), (5 * UNIT).into_val(&w.e)],
    );
    assert_eq!(w.check(&a, mint), Ok(()));
    assert!(!learned(&w, &a, &spender) && !learned(&w, &a, &minted));
}

/// CAP-71: a delegate's `__check_auth` runs with the parent's payload and contexts. Calling the
/// delegate's `__check_auth` with the parent's context is exactly what the host does. From inside
/// `enforce` a parent's context looks like a vault the account controls, so Doppel fails closed:
/// it checks the recipient against the delegate's history, but never learns from it (N8).
#[test]
fn delegate_checks_but_never_learns_its_parents_payments() {
    let w = World::new();
    let pair = &vectors()[1];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let delegate = w.wallet(
        &[7],
        Some(DoppelParams {
            known: Some(Vec::from_array(&w.e, [real])),
            ..strict()
        }),
    );
    let parent = Address::generate(&w.e);
    let pays = |to: &Address| {
        w.call_ctx(
            &w.token,
            "transfer",
            std::vec![parent.to_val(), to.to_val(), UNIT.into_val(&w.e)],
        )
    };
    assert_eq!(
        w.check(&delegate, pays(&fake)),
        code(DoppelError::Lookalike)
    );
    let fresh = Address::generate(&w.e);
    assert_eq!(w.check(&delegate, pays(&fresh)), Ok(()));
    assert!(!learned(&w, &delegate, &fresh));
}

#[test]
fn transfer_from_is_checked_for_any_spender_but_learned_only_as_spender() {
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
    let owner = Address::generate(&w.e);
    let pull = |spender: &Address, to: &Address| {
        w.call_ctx(
            &w.token,
            "transfer_from",
            std::vec![
                spender.to_val(),
                owner.to_val(),
                to.to_val(),
                UNIT.into_val(&w.e)
            ],
        )
    };
    for spender in [&a.addr, &owner] {
        assert_eq!(
            w.check(&a, pull(spender, &fake)),
            code(DoppelError::Lookalike)
        );
    }
    let (mine, theirs) = (Address::generate(&w.e), Address::generate(&w.e));
    assert_eq!(w.check(&a, pull(&a.addr, &mine)), Ok(()));
    assert_eq!(w.check(&a, pull(&owner, &theirs)), Ok(()));
    assert!(learned(&w, &a, &mine));
    assert!(!learned(&w, &a, &theirs));
}
