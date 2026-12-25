#![no_std]
//! Doppel allowlist: an OpenZeppelin v0.8 smart-account policy that lets a rule pay only
//! recipients the account owner approved. Built for agent keys: put the agent on a
//! `CallContract(token)` rule with [threshold, allowlist, ...] and it can pay approved merchants
//! and nothing else.
//!
//! Guarantees enforced in code:
//! - Installs only on a `CallContract` rule (#3932) and never as the rule's only policy (#3937).
//! - `enforce` passes only a `transfer` whose `to` (muxed M/W resolved to its base) is approved
//!   (#3930); any other call on the rule is refused (#3931), and so is a rule with no
//!   authenticated signer (#3936).
//! - At most `MAX_RECIPIENTS` per (account, rule) (#3933). State is keyed by (account, rule id).
//! - No admin and no upgrade: the code is fixed at deployment.

mod oz;

// SEP-49 binary version.
soroban_sdk::contractmeta!(key = "binver", val = "0.1.0");

pub use oz::{ContextRule, ContextRuleType, Signer};

use soroban_sdk::{
    auth::Context, contract, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, symbol_short, Address, Env, MuxedAddress, TryFromVal, Vec,
};

const DAY: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY;
const TTL_EXTEND: u32 = 30 * DAY;
/// Most approved recipients per (account, rule).
pub const MAX_RECIPIENTS: u32 = 32;

/// Per-rule install parameters.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AllowlistParams {
    /// Approved recipients (G or C). Duplicates are dropped; at most `MAX_RECIPIENTS`.
    pub recipients: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AKey {
    /// Approved recipients of (account, rule id).
    Recipients(Address, u32),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AllowlistError {
    /// The transfer's recipient is not on the rule's approved list.
    RecipientNotApproved = 3930,
    /// A call on the rule other than `transfer`, or a non-contract context.
    NotTransfer = 3931,
    /// Install on a rule type other than `CallContract`.
    OnlyCallContract = 3932,
    /// More than `MAX_RECIPIENTS` approved recipients for one rule.
    TooManyRecipients = 3933,
    /// No approved list for this account and rule.
    NotInstalled = 3934,
    /// Install for an account and rule that already have a list.
    AlreadyInstalled = 3935,
    /// No authenticated rule signer.
    NoSigner = 3936,
    /// The allowlist would be the rule's only policy, so it would be the signer authority.
    NeedsSignerPolicy = 3937,
    /// The transfer's recipient argument is missing or not an address.
    BadArgs = 3938,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Installed {
    #[topic]
    pub account: Address,
    pub rule_id: u32,
    pub recipients: Vec<Address>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Uninstalled {
    #[topic]
    pub account: Address,
    pub rule_id: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecipientAdded {
    #[topic]
    pub account: Address,
    pub rule_id: u32,
    pub recipient: Address,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecipientRemoved {
    #[topic]
    pub account: Address,
    pub rule_id: u32,
    pub recipient: Address,
}

#[contract]
pub struct DoppelAllowlist;

#[contractimpl]
impl DoppelAllowlist {
    /// Called by the account in `__check_auth` for every context its rule matches.
    /// Panics with an `AllowlistError` to deny.
    pub fn enforce(
        e: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        // OZ skips its own signer check once a rule has policies; never pass with no signer.
        if authenticated_signers.is_empty() {
            panic_with_error!(&e, AllowlistError::NoSigner);
        }
        let list = load(&e, &smart_account, context_rule.id);
        let Context::Contract(c) = context else {
            panic_with_error!(&e, AllowlistError::NotTransfer);
        };
        if c.fn_name != symbol_short!("transfer") {
            panic_with_error!(&e, AllowlistError::NotTransfer);
        }
        let to = c
            .args
            .get(1)
            .and_then(|v| MuxedAddress::try_from_val(&e, &v).ok())
            .unwrap_or_else(|| panic_with_error!(&e, AllowlistError::BadArgs));
        if !list.contains(to.address()) {
            panic_with_error!(&e, AllowlistError::RecipientNotApproved);
        }
        extend_instance(&e);
    }

    /// Called by the account from `add_policy`, `add_context_rule` or its constructor. OZ v0.8
    /// passes the rule with this policy already in `policies`.
    pub fn install(e: Env, params: AllowlistParams, rule: ContextRule, account: Address) {
        account.require_auth();
        if !matches!(rule.context_type, ContextRuleType::CallContract(_)) {
            panic_with_error!(&e, AllowlistError::OnlyCallContract);
        }
        if rule.policies.len() < 2 {
            panic_with_error!(&e, AllowlistError::NeedsSignerPolicy);
        }
        let key = AKey::Recipients(account.clone(), rule.id);
        if e.storage().persistent().has(&key) {
            panic_with_error!(&e, AllowlistError::AlreadyInstalled);
        }
        let mut list = Vec::new(&e);
        for r in params.recipients.iter() {
            if !list.contains(&r) {
                list.push_back(r);
            }
        }
        if list.len() > MAX_RECIPIENTS {
            panic_with_error!(&e, AllowlistError::TooManyRecipients);
        }
        save(&e, &key, &list);
        Installed {
            account,
            rule_id: rule.id,
            recipients: list,
        }
        .publish(&e);
    }

    /// Called by the account from `remove_policy` and `remove_context_rule`. Drops the list.
    pub fn uninstall(e: Env, rule: ContextRule, account: Address) {
        account.require_auth();
        let key = AKey::Recipients(account.clone(), rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(&e, AllowlistError::NotInstalled);
        }
        e.storage().persistent().remove(&key);
        Uninstalled {
            account,
            rule_id: rule.id,
        }
        .publish(&e);
    }

    /// Approves `recipient` for `rule_id`. Needs the account's own auth, which a rule scoped
    /// to `CallContract(token)` cannot give, so an agent on such a rule cannot widen its list.
    pub fn add_recipient(e: Env, account: Address, rule_id: u32, recipient: Address) {
        account.require_auth();
        let key = AKey::Recipients(account.clone(), rule_id);
        let mut list = load(&e, &account, rule_id);
        if list.contains(&recipient) {
            return;
        }
        if list.len() >= MAX_RECIPIENTS {
            panic_with_error!(&e, AllowlistError::TooManyRecipients);
        }
        list.push_back(recipient.clone());
        save(&e, &key, &list);
        RecipientAdded {
            account,
            rule_id,
            recipient,
        }
        .publish(&e);
    }

    /// Removes `recipient` from `rule_id`'s list. Needs the account's own auth.
    pub fn remove_recipient(e: Env, account: Address, rule_id: u32, recipient: Address) {
        account.require_auth();
        let key = AKey::Recipients(account.clone(), rule_id);
        let mut list = load(&e, &account, rule_id);
        let Some(i) = list.first_index_of(&recipient) else {
            return;
        };
        list.remove(i);
        save(&e, &key, &list);
        RecipientRemoved {
            account,
            rule_id,
            recipient,
        }
        .publish(&e);
    }

    /// Approved recipients of (account, rule). Panics `NotInstalled` if there is no list.
    pub fn recipients(e: Env, account: Address, rule_id: u32) -> Vec<Address> {
        load(&e, &account, rule_id)
    }

    /// Whether `recipient` (muxed resolved to its base) is approved for (account, rule).
    pub fn is_approved(e: Env, account: Address, rule_id: u32, recipient: MuxedAddress) -> bool {
        let key = AKey::Recipients(account, rule_id);
        e.storage()
            .persistent()
            .get::<_, Vec<Address>>(&key)
            .is_some_and(|l| l.contains(recipient.address()))
    }
}

fn load(e: &Env, account: &Address, rule_id: u32) -> Vec<Address> {
    let key = AKey::Recipients(account.clone(), rule_id);
    let list = e
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| panic_with_error!(e, AllowlistError::NotInstalled));
    bump(e, &key);
    list
}

fn save(e: &Env, key: &AKey, list: &Vec<Address>) {
    e.storage().persistent().set(key, list);
    bump(e, key);
}

fn bump(e: &Env, key: &AKey) {
    e.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

fn extend_instance(e: &Env) {
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}
