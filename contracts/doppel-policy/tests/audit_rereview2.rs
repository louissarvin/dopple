//! Re-review 2 PoCs (contract audit, "Re-review 2 (Dec 23)"). The `*_open` PoCs
//! were inverted once fixed and renamed without the suffix; the others pin verified behavior.

mod common;

use common::*;
use doppel_policy::{DoppelError, DoppelParams, DoppelPolicyClient};
use soroban_sdk::{
    contract, contractimpl, contracttype,
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    Address, Env, IntoVal, Symbol, Val, Vec,
};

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

/// N7, fixed: exits and `remove_signer` need one signer, because the approved threshold policy
/// beside Doppel owns the quorum. Losing one key of a [passkey, backup] rule never freezes the
/// wallet, even with the `require_all_signers` opt-in, which now defaults to false.
#[test]
fn rereview2_require_all_signers_bricks_backup_signer_wallet() {
    let w = World::new();
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));

    // Opt-in require_all_signers: payments still need both keys, but recovery does not.
    let a = w.wallet(&[7, 8], Some(strict()));
    w.fund(&a, 10);
    let only7 = [&a.keys[0]];
    assert_eq!(
        w.check_with(&a, w.transfer_ctx(&a, real.to_val(), 1), 0, &only7),
        code(DoppelError::NoSigner)
    );
    let lost = signer_id(&w, &a, &a.keys[1]);
    let ours = w.policy_id(&a, &w.policy);
    let rm_policy = std::vec![0u32.into_val(&w.e), ours.into_val(&w.e)];
    let rm_signer = std::vec![0u32.into_val(&w.e), lost.into_val(&w.e)];
    assert_eq!(
        w.check_with(
            &a,
            w.call_ctx(&a.addr, "remove_policy", rm_policy),
            0,
            &only7
        ),
        Ok(())
    );
    // The backup key alone removes the lost signer, then pays a real recipient.
    assert!(w
        .invoke_signed_with(&a, &a.addr, "remove_signer", rm_signer, &[0], &only7)
        .is_ok());
    let recovered = Wallet {
        addr: a.addr.clone(),
        keys: std::vec![w.key(7)],
    };
    assert!(w.pay(&recovered, real.to_val(), 1).is_ok());
    assert_eq!(w.balance(&real), 1);
    // Doppel still guards the recovered wallet.
    assert!(w.pay(&recovered, fake.to_val(), 1).is_err());

    // Default params (require_all_signers: false): the backup key pays right away.
    let b = w.wallet(
        &[7, 8],
        Some(DoppelParams {
            require_all_signers: false,
            ..strict()
        }),
    );
    w.fund(&b, 10);
    let only_b7 = [&b.keys[0]];
    let to = Address::generate(&w.e);
    let args = std::vec![b.addr.to_val(), to.to_val(), UNIT.into_val(&w.e)];
    assert!(w
        .invoke_signed_with(&b, &w.token, "transfer", args, &[0], &only_b7)
        .is_ok());
    assert_eq!(w.balance(&to), 1);
    let lost_b = signer_id(&w, &b, &b.keys[1]);
    let rs = std::vec![0u32.into_val(&w.e), lost_b.into_val(&w.e)];
    assert!(w
        .invoke_signed_with(&b, &b.addr, "remove_signer", rs, &[0], &only_b7)
        .is_ok());
}

#[contracttype]
enum VKey {
    Owner,
    Token,
}

/// A vault the account owns: `transfer(from = vault, to, amount)` needs the owner's auth and pays
/// from the vault's own balance (the token sees the vault as direct invoker).
#[contract]
pub struct Vault;

#[contractimpl]
impl Vault {
    pub fn __constructor(e: Env, owner: Address, token: Address) {
        e.storage().instance().set(&VKey::Owner, &owner);
        e.storage().instance().set(&VKey::Token, &token);
    }
    pub fn transfer(e: Env, from: Address, to: Address, amount: i128) {
        let owner: Address = e.storage().instance().get(&VKey::Owner).unwrap();
        owner.require_auth();
        let token: Address = e.storage().instance().get(&VKey::Token).unwrap();
        let args: Vec<Val> = (from, to, amount).into_val(&e);
        e.invoke_contract::<()>(&token, &Symbol::new(&e, "transfer"), args);
    }
}

/// N8, fixed: every built-in recipient the account authorizes is checked, whoever the actor is,
/// so a vault transfer to a lookalike fails like a direct one. It is never learned, because the
/// account is not `from`.
#[test]
fn rereview2_owner_authorized_vault_transfer_skips_lookalike_check() {
    let w = World::new();
    let a = w.wallet(&[7], Some(strict()));
    w.fund(&a, 10);
    let vault = w.e.register(Vault, (a.addr.clone(), w.token.clone()));
    w.fund(
        &Wallet {
            addr: vault.clone(),
            keys: std::vec![],
        },
        100,
    );
    let pair = &vectors()[0];
    let (real, fake) = (w.g(&pair.real), w.g(&pair.lookalike));
    let seed = std::vec![
        a.addr.to_val(),
        Vec::from_array(&w.e, [real.clone()]).to_val()
    ];
    assert!(w.execute(&a, &w.policy, "remember", seed).is_ok());

    w.hold(&fake);
    let to_fake = std::vec![vault.to_val(), fake.to_val(), (50 * UNIT).into_val(&w.e)];
    assert_eq!(
        w.check(&a, w.call_ctx(&vault, "transfer", to_fake.clone())),
        code(DoppelError::Lookalike)
    );
    assert!(w.invoke_signed(&a, &vault, "transfer", to_fake).is_err());
    assert_eq!(w.balance(&fake), 0);

    // A vault payment to a fresh address passes but does not teach the account's history.
    let fresh = Address::generate(&w.e);
    let to_fresh = std::vec![vault.to_val(), fresh.to_val(), (50 * UNIT).into_val(&w.e)];
    assert!(w.invoke_signed(&a, &vault, "transfer", to_fresh).is_ok());
    assert_eq!(w.balance(&fresh), 50);
    let fp = doppel_match::prints(&fresh).fp;
    assert_eq!(w.stored(&doppel_policy::PKey::Fp(a.addr.clone(), fp)), None);
}

/// Verified: the execution window is inclusive at both ends.
#[test]
fn rereview2_window_is_inclusive_at_eta_plus_delay() {
    let w = World::new();
    let next = Address::generate(&w.e);
    w.authorize_policy_call(&w.admin, "propose_admin", (next.clone(),).into_val(&w.e));
    w.policy_client().propose_admin(&next);
    w.advance(DELAY - 1);
    w.authorize_policy_call(&next, "accept_admin", Vec::new(&w.e));
    assert_eq!(
        w.policy_client().try_accept_admin().map(|_| ()),
        code(DoppelError::Timelocked)
    );
    w.advance(DELAY + 1);
    w.authorize_policy_call(&next, "accept_admin", Vec::new(&w.e));
    w.policy_client().accept_admin();
    assert_eq!(w.policy_client().admin(), next);
}

/// N9, fixed: the delay is capped at `MAX_DELAY` (about 31 days, #3919), so a proposal can
/// always execute.
#[test]
fn rereview2_huge_delay_saturates_eta_and_freezes_changes() {
    let w = World::new();
    let refused = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        w.e.register(POLICY_WASM, (w.admin.clone(), w.registry.clone(), u32::MAX))
    }));
    assert!(refused.is_err());

    let p = w.e.register(
        POLICY_WASM,
        (
            w.admin.clone(),
            w.registry.clone(),
            doppel_policy::MAX_DELAY,
        ),
    );
    let c = DoppelPolicyClient::new(&w.e, &p);
    let h = w.e.deployer().upload_contract_wasm(POLICY_WASM);
    let as_admin = |f: &'static str, args: Vec<Val>| {
        w.e.mock_auths(&[MockAuth {
            address: &w.admin,
            invoke: &MockAuthInvoke {
                contract: &p,
                fn_name: f,
                args,
                sub_invokes: &[],
            },
        }]);
    };
    as_admin("propose_upgrade", (h.clone(),).into_val(&w.e));
    c.propose_upgrade(&h);
    let eta = c.pending_upgrade().unwrap().eta;
    assert_eq!(eta, START + doppel_policy::MAX_DELAY);
    w.advance(doppel_policy::MAX_DELAY);
    as_admin("execute_upgrade", Vec::new(&w.e));
    assert!(c.try_execute_upgrade().is_ok());
}
