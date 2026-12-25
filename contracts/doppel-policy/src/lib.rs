#![no_std]
//! Doppel: an OpenZeppelin v0.8 smart-account policy that refuses payments to lookalikes of
//! addresses the account paid before, and to destinations listed in the Doppel registry.
//!
//! Guarantees enforced in code:
//! - Doppel installs only next to an approved signer policy (OZ simple or weighted threshold by
//!   wasm hash, #3915), refuses to work alone (#3910), and refuses removing any other policy from
//!   a rule it guards, so honest code never leaves a rule without its signer policy.
//! - Removing Doppel (`remove_policy`, `remove_context_rule`) only needs every rule signer, never
//!   passes destination checks, and works without install params.
//! - Code, decoder, signer-policy and admin changes wait `upgrade_delay` ledgers (at least
//!   `MIN_DELAY`, fixed at deployment) and expire `upgrade_delay` ledgers after that.

mod check;
mod oz;

// SEP-49 binary version, readable from the wasm while a proposed upgrade waits.
soroban_sdk::contractmeta!(key = "binver", val = "0.2.1");

pub use oz::{ContextRule, ContextRuleType, Signer};

use soroban_sdk::{
    auth::Context, bytesn, contract, contractclient, contracterror, contractevent, contractimpl,
    contracttype, panic_with_error, Address, BytesN, ContractExecutable, Env, Executable, Symbol,
    Vec,
};

const DAY: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY;
const TTL_EXTEND: u32 = 30 * DAY;
/// Max addresses per `known` seed list or `remember` call.
pub const MAX_KNOWN: u32 = 20;
/// Smallest SAC amount (base units; 0.1 of a 7-decimal asset) whose payment teaches history.
pub const LEARN_FLOOR: i128 = 1_000_000;
/// Smallest accepted `upgrade_delay`, in ledgers (about 50 s). Canonical deployments use 17,280.
pub const MIN_DELAY: u32 = 10;
/// Largest accepted `upgrade_delay` (about 31 days), so a proposal can always execute.
pub const MAX_DELAY: u32 = 535_680;

/// Per-rule install parameters.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DoppelParams {
    /// Opt-in: payments need every rule signer, which disables backup signers for payments.
    /// Default false: the approved signer policy beside Doppel owns the quorum. Exits and
    /// `remove_signer` always need only one signer, so losing a key never freezes the wallet.
    pub require_all_signers: bool,
    /// Also block SUFFIX lookalikes (last 4 chars), not only STRONG (first 4 + last 4).
    pub suffix_rule: bool,
    /// Refuse destinations listed in the Doppel registry.
    pub use_registry: bool,
    /// Refuse calls whose recipient Doppel cannot decode (unknown contract functions).
    pub strict: bool,
    /// Install only: addresses to seed as already paid (at most `MAX_KNOWN`). Never stored.
    pub known: Option<Vec<Address>>,
}

impl DoppelParams {
    /// Used when an (account, rule) has no stored params, so a lost entry never bricks a rule.
    pub fn fallback() -> Self {
        DoppelParams {
            require_all_signers: false,
            suffix_rule: true,
            use_registry: true,
            strict: false,
            known: None,
        }
    }
}

/// How to find the recipient of a contract function that is not a SEP-41 built-in.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DecoderRule {
    /// The recipient is the argument at this index.
    Arg(u32),
    /// Known function without a recipient (passes strict mode).
    NoRecipient,
    /// Proposals only: deletes the entry when applied. Never stored.
    Remove,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingUpgrade {
    pub wasm_hash: BytesN<32>,
    /// First ledger at which `execute_upgrade` succeeds.
    pub eta: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingAdmin {
    pub admin: Address,
    pub eta: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingSignerPolicy {
    pub approved: bool,
    pub eta: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PendingDecoder {
    pub rule: DecoderRule,
    pub eta: u32,
}

/// Storage keys. Never holds a `MuxedAddress` (prohibited in keys); muxed state keys by base.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PKey {
    Admin,
    PendingAdmin,
    Registry,
    UpgradeDelay,
    PendingUpgrade,
    /// (contract, fn) -> DecoderRule
    Decoder(Address, Symbol),
    /// (contract, fn) -> PendingDecoder
    PendingDecoder(Address, Symbol),
    /// wasm hash -> true when a policy with this code checks signers
    SignerPolicy(BytesN<32>),
    /// wasm hash -> PendingSignerPolicy
    PendingSignerPolicy(BytesN<32>),
    /// (account, rule id) -> DoppelParams
    Params(Address, u32),
    /// (account, first 4 + last 4 strkey chars) -> first base address paid with that fingerprint
    Fp(Address, BytesN<8>),
    /// (account, kind char, last 4 strkey chars) -> first base address paid with that suffix
    Suf(Address, u32, BytesN<4>),
    /// (account, destination) -> owner override for a false positive
    Allow(Address, Address),
}

/// OZ reserves 3900-3999 for third-party policies.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum DoppelError {
    /// No authenticated signer, or not every rule signer when all are required.
    NoSigner = 3901,
    /// STRONG lookalike (first 4 + last 4 chars) of an address this account paid before.
    Lookalike = 3902,
    /// Destination is listed in the Doppel threat registry.
    KnownPoisoner = 3903,
    /// Muxed (M/W) address looks like a paid muxed address with a different base.
    MuxedLookalike = 3904,
    /// Arguments of the account's own call or of a decoder-table entry cannot be decoded.
    BadArgs = 3905,
    /// Install on a rule type other than Default or CallContract.
    UnsupportedRule = 3906,
    /// SUFFIX lookalike (last 4 chars) of an address this account paid before.
    SuffixLookalike = 3907,
    /// Uninstall for an account and rule that have no install params.
    NotInstalled = 3908,
    /// Accept or cancel an admin handover when none is proposed.
    NoPendingAdmin = 3909,
    /// Doppel would be a rule's only policy, or the call would remove its signer policy.
    NeedsSignerPolicy = 3910,
    /// Execute or cancel an upgrade, decoder or signer-policy change when none is proposed.
    NoPendingChange = 3911,
    /// The proposal's delay has not passed yet.
    Timelocked = 3912,
    /// Strict mode: the call's recipient cannot be decoded.
    UnknownCall = 3913,
    /// More addresses than allowed in one known list or remember call.
    TooManyKnown = 3914,
    /// None of the rule's other policies runs approved signer-policy code.
    SignerPolicyNotApproved = 3915,
    /// Uninstall through execute is refused; use the account's remove_policy.
    UseRemovePolicy = 3916,
    /// The proposal's execution window has passed.
    ProposalExpired = 3917,
    /// The constructor's upgrade delay is below the minimum.
    DelayTooShort = 3918,
    /// The constructor's upgrade delay is above the maximum.
    DelayTooLong = 3919,
}

#[contractclient(name = "RegistryClient")]
pub trait RegistryInterface {
    fn is_listed(env: Env, addr: Address) -> bool;
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Configured {
    pub admin: Address,
    pub registry: Address,
    pub upgrade_delay: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checked {
    #[topic]
    pub account: Address,
    pub dest: Address,
    pub muxed_id: Option<u64>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Installed {
    #[topic]
    pub account: Address,
    pub rule_id: u32,
    pub params: DoppelParams,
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
pub struct Remembered {
    #[topic]
    pub account: Address,
    pub count: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AllowSet {
    #[topic]
    pub account: Address,
    pub dest: Address,
    pub allowed: bool,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpgradeProposed {
    pub wasm_hash: BytesN<32>,
    pub eta: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UpgradeCancelled {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Upgraded {
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecoderProposed {
    #[topic]
    pub contract: Address,
    pub fn_name: Symbol,
    pub rule: DecoderRule,
    pub eta: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecoderApplied {
    #[topic]
    pub contract: Address,
    pub fn_name: Symbol,
    pub rule: DecoderRule,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DecoderCancelled {
    #[topic]
    pub contract: Address,
    pub fn_name: Symbol,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdminProposed {
    pub admin: Address,
    pub pending: Address,
    pub eta: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdminCancelled {
    pub pending: Address,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignerPolicyProposed {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub approved: bool,
    pub eta: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignerPolicySet {
    #[topic]
    pub wasm_hash: BytesN<32>,
    pub approved: bool,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignerPolicyCancelled {
    #[topic]
    pub wasm_hash: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdminChanged {
    pub previous: Address,
    pub admin: Address,
}

#[contract]
pub struct DoppelPolicy;

#[contractimpl]
impl DoppelPolicy {
    /// `upgrade_delay` (ledgers, `MIN_DELAY..=MAX_DELAY`) is immutable: every privileged change
    /// waits this long. Seeds the signer-policy allowlist with OZ v0.8.0 simple and weighted
    /// threshold.
    pub fn __constructor(e: Env, admin: Address, registry: Address, upgrade_delay: u32) {
        if upgrade_delay < MIN_DELAY {
            panic_with_error!(&e, DoppelError::DelayTooShort);
        }
        if upgrade_delay > MAX_DELAY {
            panic_with_error!(&e, DoppelError::DelayTooLong);
        }
        for h in oz_signer_policies(&e) {
            let key = PKey::SignerPolicy(h);
            e.storage().persistent().set(&key, &true);
            bump(&e, &key);
        }
        let inst = e.storage().instance();
        inst.set(&PKey::Admin, &admin);
        inst.set(&PKey::Registry, &registry);
        inst.set(&PKey::UpgradeDelay, &upgrade_delay);
        extend_instance(&e);
        Configured {
            admin,
            registry,
            upgrade_delay,
        }
        .publish(&e);
    }

    /// Called by the account in `__check_auth` for every context its rule matches.
    /// Panics with a `DoppelError` to deny.
    pub fn enforce(
        e: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        check::enforce(
            &e,
            &context,
            &authenticated_signers,
            &context_rule,
            &smart_account,
        );
        extend_instance(&e);
    }

    /// Called by the account from `add_policy`, `add_context_rule` or its constructor. OZ v0.8
    /// passes the rule with this policy already in `policies`, so it must list another one too.
    pub fn install(e: Env, params: DoppelParams, rule: ContextRule, account: Address) {
        account.require_auth();
        match rule.context_type {
            ContextRuleType::Default | ContextRuleType::CallContract(_) => {}
            _ => panic_with_error!(&e, DoppelError::UnsupportedRule),
        }
        if rule.policies.len() < 2 {
            panic_with_error!(&e, DoppelError::NeedsSignerPolicy);
        }
        let me = e.current_contract_address();
        if !rule
            .policies
            .iter()
            .any(|p| p != me && is_signer_policy_code(&e, &p))
        {
            panic_with_error!(&e, DoppelError::SignerPolicyNotApproved);
        }
        let mut params = params;
        let known = params.known.take();
        let key = PKey::Params(account.clone(), rule.id);
        e.storage().persistent().set(&key, &params);
        bump(&e, &key);
        if let Some(addrs) = known {
            check::seed(&e, &account, &addrs);
        }
        Installed {
            account,
            rule_id: rule.id,
            params,
        }
        .publish(&e);
    }

    /// Called by the account from `remove_policy` (through `try_uninstall`). Payment history is
    /// kept: it is keyed by account, may serve other rules, and lapses with its TTL.
    pub fn uninstall(e: Env, rule: ContextRule, account: Address) {
        account.require_auth();
        let key = PKey::Params(account.clone(), rule.id);
        if !e.storage().persistent().has(&key) {
            panic_with_error!(&e, DoppelError::NotInstalled);
        }
        e.storage().persistent().remove(&key);
        Uninstalled {
            account,
            rule_id: rule.id,
        }
        .publish(&e);
    }

    /// Seeds history with addresses the owner already trusts (at most `MAX_KNOWN`), so a
    /// lookalike paid later cannot claim their fingerprints. Call through `account.execute`.
    pub fn remember(e: Env, account: Address, addrs: Vec<Address>) {
        account.require_auth();
        check::seed(&e, &account, &addrs);
    }

    /// Owner override for a false positive. Call through `account.execute`; a direct call
    /// re-enters the policy from the account's `__check_auth` and fails.
    pub fn allow(e: Env, account: Address, dest: Address) {
        account.require_auth();
        let key = PKey::Allow(account.clone(), dest.clone());
        e.storage().persistent().set(&key, &true);
        bump(&e, &key);
        AllowSet {
            account,
            dest,
            allowed: true,
        }
        .publish(&e);
    }

    /// Removes an override. Call through `account.execute`.
    pub fn revoke_allow(e: Env, account: Address, dest: Address) {
        account.require_auth();
        e.storage()
            .persistent()
            .remove(&PKey::Allow(account.clone(), dest.clone()));
        AllowSet {
            account,
            dest,
            allowed: false,
        }
        .publish(&e);
    }

    /// Schedules a code change for every installed account after `upgrade_delay` ledgers.
    /// Replaces any earlier proposal. Admin only.
    pub fn propose_upgrade(e: Env, wasm_hash: BytesN<32>) {
        Self::admin(e.clone()).require_auth();
        let eta = eta(&e);
        let pending = PendingUpgrade {
            wasm_hash: wasm_hash.clone(),
            eta,
        };
        e.storage().instance().set(&PKey::PendingUpgrade, &pending);
        UpgradeProposed { wasm_hash, eta }.publish(&e);
    }

    /// Applies the proposed code once its delay has passed. Admin only.
    pub fn execute_upgrade(e: Env) {
        Self::admin(e.clone()).require_auth();
        let pending: PendingUpgrade = e
            .storage()
            .instance()
            .get(&PKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingChange));
        ready(&e, pending.eta);
        e.storage().instance().remove(&PKey::PendingUpgrade);
        e.deployer()
            .update_current_contract(ContractExecutable::Wasm(pending.wasm_hash.clone()));
        Upgraded {
            wasm_hash: pending.wasm_hash,
        }
        .publish(&e);
    }

    /// Drops the proposed code change. Admin only.
    pub fn cancel_upgrade(e: Env) {
        Self::admin(e.clone()).require_auth();
        let pending: PendingUpgrade = e
            .storage()
            .instance()
            .get(&PKey::PendingUpgrade)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingChange));
        e.storage().instance().remove(&PKey::PendingUpgrade);
        UpgradeCancelled {
            wasm_hash: pending.wasm_hash,
        }
        .publish(&e);
    }

    /// Schedules a recipient-decoder change for `contract.fn_name` after `upgrade_delay`
    /// ledgers. `DecoderRule::Remove` deletes the entry. Admin only.
    pub fn propose_decoder(e: Env, contract: Address, fn_name: Symbol, rule: DecoderRule) {
        Self::admin(e.clone()).require_auth();
        let eta = eta(&e);
        let key = PKey::PendingDecoder(contract.clone(), fn_name.clone());
        let pending = PendingDecoder {
            rule: rule.clone(),
            eta,
        };
        e.storage().persistent().set(&key, &pending);
        bump(&e, &key);
        DecoderProposed {
            contract,
            fn_name,
            rule,
            eta,
        }
        .publish(&e);
    }

    /// Applies a proposed decoder change once its delay has passed. Admin only.
    pub fn apply_decoder(e: Env, contract: Address, fn_name: Symbol) {
        Self::admin(e.clone()).require_auth();
        let pkey = PKey::PendingDecoder(contract.clone(), fn_name.clone());
        let pending: PendingDecoder = e
            .storage()
            .persistent()
            .get(&pkey)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingChange));
        ready(&e, pending.eta);
        e.storage().persistent().remove(&pkey);
        let key = PKey::Decoder(contract.clone(), fn_name.clone());
        match &pending.rule {
            DecoderRule::Remove => e.storage().persistent().remove(&key),
            rule => {
                e.storage().persistent().set(&key, rule);
                bump(&e, &key);
            }
        }
        DecoderApplied {
            contract,
            fn_name,
            rule: pending.rule,
        }
        .publish(&e);
    }

    /// Drops a proposed decoder change. Admin only.
    pub fn cancel_decoder(e: Env, contract: Address, fn_name: Symbol) {
        Self::admin(e.clone()).require_auth();
        let pkey = PKey::PendingDecoder(contract.clone(), fn_name.clone());
        if !e.storage().persistent().has(&pkey) {
            panic_with_error!(&e, DoppelError::NoPendingChange);
        }
        e.storage().persistent().remove(&pkey);
        DecoderCancelled { contract, fn_name }.publish(&e);
    }

    /// Approves (or withdraws) policy code `wasm_hash` as a signer policy Doppel may pair with,
    /// after `upgrade_delay` ledgers. Admin only.
    pub fn propose_signer_policy(e: Env, wasm_hash: BytesN<32>, approved: bool) {
        Self::admin(e.clone()).require_auth();
        let eta = eta(&e);
        let key = PKey::PendingSignerPolicy(wasm_hash.clone());
        e.storage()
            .persistent()
            .set(&key, &PendingSignerPolicy { approved, eta });
        bump(&e, &key);
        SignerPolicyProposed {
            wasm_hash,
            approved,
            eta,
        }
        .publish(&e);
    }

    /// Applies a proposed signer-policy change once its delay has passed. Admin only.
    pub fn apply_signer_policy(e: Env, wasm_hash: BytesN<32>) {
        Self::admin(e.clone()).require_auth();
        let pkey = PKey::PendingSignerPolicy(wasm_hash.clone());
        let pending: PendingSignerPolicy = e
            .storage()
            .persistent()
            .get(&pkey)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingChange));
        ready(&e, pending.eta);
        e.storage().persistent().remove(&pkey);
        let key = PKey::SignerPolicy(wasm_hash.clone());
        if pending.approved {
            e.storage().persistent().set(&key, &true);
            bump(&e, &key);
        } else {
            e.storage().persistent().remove(&key);
        }
        SignerPolicySet {
            wasm_hash,
            approved: pending.approved,
        }
        .publish(&e);
    }

    /// Drops a proposed signer-policy change. Admin only.
    pub fn cancel_signer_policy(e: Env, wasm_hash: BytesN<32>) {
        Self::admin(e.clone()).require_auth();
        let pkey = PKey::PendingSignerPolicy(wasm_hash.clone());
        if !e.storage().persistent().has(&pkey) {
            panic_with_error!(&e, DoppelError::NoPendingChange);
        }
        e.storage().persistent().remove(&pkey);
        SignerPolicyCancelled { wasm_hash }.publish(&e);
    }

    /// Step 1 of an admin handover: the current admin nominates `pending`, who can accept only
    /// after `upgrade_delay` ledgers. A later call replaces the nomination.
    pub fn propose_admin(e: Env, pending: Address) {
        let admin = Self::admin(e.clone());
        admin.require_auth();
        let eta = eta(&e);
        let next = PendingAdmin {
            admin: pending.clone(),
            eta,
        };
        e.storage().instance().set(&PKey::PendingAdmin, &next);
        AdminProposed {
            admin,
            pending,
            eta,
        }
        .publish(&e);
    }

    /// Step 2: the nominee accepts inside its window, proving it controls the new key.
    pub fn accept_admin(e: Env) {
        let pending: PendingAdmin = e
            .storage()
            .instance()
            .get(&PKey::PendingAdmin)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingAdmin));
        pending.admin.require_auth();
        ready(&e, pending.eta);
        let previous = Self::admin(e.clone());
        e.storage().instance().set(&PKey::Admin, &pending.admin);
        e.storage().instance().remove(&PKey::PendingAdmin);
        AdminChanged {
            previous,
            admin: pending.admin,
        }
        .publish(&e);
    }

    /// The current admin drops a nomination before it is accepted.
    pub fn cancel_admin(e: Env) {
        Self::admin(e.clone()).require_auth();
        let pending: PendingAdmin = e
            .storage()
            .instance()
            .get(&PKey::PendingAdmin)
            .unwrap_or_else(|| panic_with_error!(&e, DoppelError::NoPendingAdmin));
        e.storage().instance().remove(&PKey::PendingAdmin);
        AdminCancelled {
            pending: pending.admin,
        }
        .publish(&e);
    }

    /// Instance TTL keepalive, callable by anyone.
    pub fn extend(e: Env) {
        extend_instance(&e);
    }

    pub fn params(e: Env, account: Address, rule_id: u32) -> Option<DoppelParams> {
        e.storage()
            .persistent()
            .get(&PKey::Params(account, rule_id))
    }

    pub fn is_allowed(e: Env, account: Address, dest: Address) -> bool {
        e.storage().persistent().has(&PKey::Allow(account, dest))
    }

    pub fn decoder(e: Env, contract: Address, fn_name: Symbol) -> Option<DecoderRule> {
        e.storage()
            .persistent()
            .get(&PKey::Decoder(contract, fn_name))
    }

    pub fn pending_decoder(e: Env, contract: Address, fn_name: Symbol) -> Option<PendingDecoder> {
        e.storage()
            .persistent()
            .get(&PKey::PendingDecoder(contract, fn_name))
    }

    pub fn pending_upgrade(e: Env) -> Option<PendingUpgrade> {
        e.storage().instance().get(&PKey::PendingUpgrade)
    }

    pub fn upgrade_delay(e: Env) -> u32 {
        e.storage()
            .instance()
            .get(&PKey::UpgradeDelay)
            .expect("delay set in constructor")
    }

    pub fn pending_admin(e: Env) -> Option<PendingAdmin> {
        e.storage().instance().get(&PKey::PendingAdmin)
    }

    pub fn is_signer_policy(e: Env, wasm_hash: BytesN<32>) -> bool {
        e.storage()
            .persistent()
            .get(&PKey::SignerPolicy(wasm_hash))
            .unwrap_or(false)
    }

    pub fn pending_signer_policy(e: Env, wasm_hash: BytesN<32>) -> Option<PendingSignerPolicy> {
        e.storage()
            .persistent()
            .get(&PKey::PendingSignerPolicy(wasm_hash))
    }

    pub fn admin(e: Env) -> Address {
        e.storage()
            .instance()
            .get(&PKey::Admin)
            .expect("admin set in constructor")
    }

    pub fn registry(e: Env) -> Address {
        e.storage()
            .instance()
            .get(&PKey::Registry)
            .expect("registry set in constructor")
    }
}

/// OZ stellar-accounts v0.8.0 policy code that enforces signer thresholds (testnet `CAZ2WFUD`
/// and `CDBYLFLU`). Neither contract has an upgrade or admin entry point.
fn oz_signer_policies(e: &Env) -> [BytesN<32>; 2] {
    [
        // simple_threshold
        bytesn!(
            e,
            0xf72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94
        ),
        // weighted_threshold
        bytesn!(
            e,
            0x79b4e299c39c9bfb7a64d03c896b510cee382770714ac9b2f00ee2c9df4c5d13
        ),
    ]
}

/// True when `policy` runs wasm on the signer-policy allowlist.
fn is_signer_policy_code(e: &Env, policy: &Address) -> bool {
    match policy.executable() {
        Some(Executable::Wasm(hash)) => e
            .storage()
            .persistent()
            .get(&PKey::SignerPolicy(hash))
            .unwrap_or(false),
        _ => false,
    }
}

/// First ledger at which a proposal made now can execute.
fn eta(e: &Env) -> u32 {
    e.ledger()
        .sequence()
        .saturating_add(DoppelPolicy::upgrade_delay(e.clone()))
}

/// A proposal executes from `eta` through `eta + upgrade_delay`, then expires.
fn ready(e: &Env, eta: u32) {
    let now = e.ledger().sequence();
    if now < eta {
        panic_with_error!(e, DoppelError::Timelocked);
    }
    if now > eta.saturating_add(DoppelPolicy::upgrade_delay(e.clone())) {
        panic_with_error!(e, DoppelError::ProposalExpired);
    }
}

fn bump(e: &Env, key: &PKey) {
    e.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}

fn extend_instance(e: &Env) {
    e.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}
