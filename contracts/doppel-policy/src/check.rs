//! `enforce` internals: context classification, recipient decoding, history checks.

use crate::{
    bump, Checked, ContextRule, DecoderRule, DoppelError, DoppelParams, PKey, RegistryClient,
    Remembered, Signer, LEARN_FLOOR, MAX_KNOWN,
};
use doppel_match::{muxed_prints, prints};
use soroban_sdk::{
    auth::{Context, ContractContext},
    panic_with_error, symbol_short, Address, Env, Executable, MuxedAddress, Symbol, TryFromVal,
    Val, Vec,
};

/// What a context means for Doppel.
/// A recipient to check, and whether a passing payment may teach history.
struct Dest {
    to: MuxedAddress,
    learn: bool,
}

enum Action {
    /// The owner is removing Doppel: only signer coverage applies.
    Exit,
    /// Everything else, with the recipient if the call has one.
    Check(Option<Dest>),
}

pub(crate) fn enforce(
    e: &Env,
    context: &Context,
    signers: &Vec<Signer>,
    rule: &ContextRule,
    account: &Address,
) {
    let key = PKey::Params(account.clone(), rule.id);
    let params: DoppelParams = match e.storage().persistent().get(&key) {
        Some(p) => {
            bump(e, &key);
            p
        }
        // Missing params must not brick the rule (they are lost after `execute(.., uninstall)`).
        None => DoppelParams::fallback(),
    };
    // The OZ v0.8 account skips its own signer check once a rule has policies, so a rule where
    // Doppel is alone would make Doppel the signer authority. It never accepts that role.
    let alone = rule.policies.len() < 2;

    let action = match context {
        Context::Contract(c) => classify(e, c, rule, account, &params),
        _ => Action::Check(None),
    };
    match action {
        // Exits need one rule signer; the approved signer policy beside Doppel owns the quorum
        // (policies are ANDed). Alone, Doppel falls back to OZ's no-policy rule: every signer.
        Action::Exit => {
            let n = signers.len();
            if n == 0 || (alone && n != rule.signers.len()) {
                panic_with_error!(e, DoppelError::NoSigner);
            }
        }
        Action::Check(dest) => {
            if alone {
                panic_with_error!(e, DoppelError::NeedsSignerPolicy);
            }
            check_signers(e, &params, signers, rule);
            if let Some(d) = dest {
                check_destination(e, &params, account, &d.to, d.learn);
            }
        }
    }
}

/// At least one signer; every rule signer when the owner opted into `require_all_signers`.
fn check_signers(e: &Env, params: &DoppelParams, signers: &Vec<Signer>, rule: &ContextRule) {
    // The account only passes rule signers that authenticated, so a count is enough.
    let n = signers.len();
    if n == 0 || (params.require_all_signers && n != rule.signers.len()) {
        panic_with_error!(e, DoppelError::NoSigner);
    }
}

fn classify(
    e: &Env,
    c: &ContractContext,
    rule: &ContextRule,
    account: &Address,
    params: &DoppelParams,
) -> Action {
    if c.contract != *account {
        return Action::Check(recipient(
            e,
            account,
            &c.contract,
            &c.fn_name,
            &c.args,
            params,
        ));
    }
    // The account calling itself: governance, removal, or `execute`.
    let f = &c.fn_name;
    if *f == symbol_short!("execute") {
        let target = arg::<Address>(e, &c.args, 0);
        let inner_fn = arg::<Symbol>(e, &c.args, 1);
        let inner_args = arg::<Vec<Val>>(e, &c.args, 2);
        // Uninstalling through `execute` would drop params while the account still lists
        // Doppel, silently resetting them. `remove_policy` is the real exit.
        if target == e.current_contract_address() && inner_fn == Symbol::new(e, "uninstall") {
            panic_with_error!(e, DoppelError::UseRemovePolicy);
        }
        // The call `execute` makes is authorized by invoker auth and never reaches
        // `__check_auth`, so its recipient is checked here.
        return Action::Check(recipient(
            e,
            account,
            &target,
            &inner_fn,
            &inner_args,
            params,
        ));
    }
    // Removing a signer is how a wallet recovers from a lost key; quorum is the signer policy's.
    if *f == Symbol::new(e, "remove_context_rule") || *f == Symbol::new(e, "remove_signer") {
        return Action::Exit;
    }
    if *f == Symbol::new(e, "remove_policy") {
        let rule_id = arg::<u32>(e, &c.args, 0);
        let policy_id = arg::<u32>(e, &c.args, 1);
        // `rule` authorizes the call, but `rule_id` can be any rule, and the target rule cannot be
        // read from inside `__check_auth`. So on any rule Doppel guards, only Doppel itself can be
        // removed; the owner removes Doppel first to rearrange the rest.
        let guarded = rule_id == rule.id
            || e.storage()
                .persistent()
                .has(&PKey::Params(account.clone(), rule_id));
        if guarded && Some(policy_id) != own_policy_id(e, rule) {
            panic_with_error!(e, DoppelError::NeedsSignerPolicy);
        }
        return Action::Exit;
    }
    Action::Check(None)
}

fn own_policy_id(e: &Env, rule: &ContextRule) -> Option<u32> {
    let me = e.current_contract_address();
    let pos = rule.policies.iter().position(|p| p == me)?;
    rule.policy_ids.get(pos as u32)
}

/// Recipient of `contract.f(args)`, if it has one. Built-ins cover SEP-41 and SAC admin calls;
/// other functions use the timelocked decoder table.
fn recipient(
    e: &Env,
    account: &Address,
    contract: &Address,
    f: &Symbol,
    args: &Vec<Val>,
    params: &DoppelParams,
) -> Option<Dest> {
    if *contract == e.current_contract_address() {
        // Owner calls into Doppel itself (allow, remember, ...).
        return None;
    }
    // (recipient slot, actor slot, amount slot of a payment that may teach history)
    let builtin = if *f == symbol_short!("transfer") {
        Some((1, Some(0), Some(2)))
    } else if *f == symbol_short!("approve") {
        // A zero allowance revokes, so it always passes.
        if args.get(2).and_then(|v| i128::try_from_val(e, &v).ok()) == Some(0) {
            return None;
        }
        Some((1, Some(0), None))
    } else if *f == Symbol::new(e, "transfer_from") {
        Some((2, Some(0), Some(3)))
    } else if *f == symbol_short!("mint") || *f == Symbol::new(e, "set_admin") {
        Some((0, None, None))
    } else {
        None
    };
    if let Some((slot, actor, amount)) = builtin {
        // Every recipient the account is asked to authorize is checked, whoever the actor is: a
        // vault it controls and a CAP-71 parent look the same from here, so fail closed. Only the
        // account's own payments (it is `from`, or the spender) teach history.
        let ours = actor.is_some_and(|a| {
            args.get(a)
                .and_then(|v| Address::try_from_val(e, &v).ok())
                .is_some_and(|x| x == *account)
        });
        let to = args
            .get(slot)
            .and_then(|v| MuxedAddress::try_from_val(e, &v).ok());
        if let Some(to) = to {
            let learn = ours && amount.is_some_and(|i| teaches_history(e, contract, args, i));
            return Some(Dest { to, learn });
        }
        // No address in the slot (NFT ids, votes): not a token call. Non-strict wallets treat it
        // as no recipient; strict ones fall through to the decoder table.
        if !params.strict {
            return None;
        }
    }
    let key = PKey::Decoder(contract.clone(), f.clone());
    let rule = e.storage().persistent().get::<_, DecoderRule>(&key);
    if rule.is_some() {
        bump(e, &key);
    }
    match rule {
        Some(DecoderRule::Arg(i)) => Some(Dest {
            to: arg::<MuxedAddress>(e, args, i),
            learn: false,
        }),
        Some(DecoderRule::NoRecipient) => None,
        // `Remove` is never stored; treat it like a missing entry.
        _ if params.strict => panic_with_error!(e, DoppelError::UnknownCall),
        _ => None,
    }
}

/// Only a SAC transfer of at least `LEARN_FLOOR` teaches history. Auth contexts can be declared
/// in a signed tree and never run (OZ #1025), so cheap or fake-token contexts must not teach.
fn teaches_history(e: &Env, contract: &Address, args: &Vec<Val>, amount_slot: u32) -> bool {
    let amount = args
        .get(amount_slot)
        .and_then(|v| i128::try_from_val(e, &v).ok());
    amount.is_some_and(|a| a >= LEARN_FLOOR)
        && matches!(contract.executable(), Some(Executable::StellarAsset))
}

fn arg<T: TryFromVal<Env, Val>>(e: &Env, args: &Vec<Val>, i: u32) -> T {
    args.get(i)
        .and_then(|v| T::try_from_val(e, &v).ok())
        .unwrap_or_else(|| panic_with_error!(e, DoppelError::BadArgs))
}

fn check_destination(
    e: &Env,
    params: &DoppelParams,
    account: &Address,
    to: &MuxedAddress,
    learn: bool,
) {
    let base = to.address();
    let allow_key = PKey::Allow(account.clone(), base.clone());
    let allowed = e.storage().persistent().has(&allow_key);
    if allowed {
        bump(e, &allow_key);
    }

    let p = prints(&base);
    let fp = Seen::load(e, PKey::Fp(account.clone(), p.fp));
    let suf = Seen::load(e, PKey::Suf(account.clone(), p.kind, p.suf));
    let muxed = muxed_prints(to).map(|m| {
        (
            Seen::load(e, PKey::Fp(account.clone(), m.fp)),
            Seen::load(e, PKey::Suf(account.clone(), m.kind, m.suf)),
        )
    });

    if !allowed {
        // An exact fingerprint match means this base was paid before.
        let known = fp.is(&base);
        if fp.other_than(&base) {
            panic_with_error!(e, DoppelError::Lookalike);
        }
        if !known && params.suffix_rule && suf.other_than(&base) {
            panic_with_error!(e, DoppelError::SuffixLookalike);
        }
        // Runs even for a known base, so a lookalike paid earlier (say under v1) cannot whitelist
        // the attacker's base. v1, built without `muxed`, records muxed history but skips this.
        #[cfg(feature = "muxed")]
        if let Some((mfp, msuf)) = &muxed {
            if mfp.other_than(&base) || (params.suffix_rule && msuf.other_than(&base)) {
                panic_with_error!(e, DoppelError::MuxedLookalike);
            }
        }
        if params.use_registry && registry_lists(e, &base) {
            panic_with_error!(e, DoppelError::KnownPoisoner);
        }
    }

    // First payment wins: record absent fingerprints, refresh TTL on exact matches.
    if learn {
        fp.remember(e, &base);
        suf.remember(e, &base);
        if let Some((mfp, msuf)) = muxed {
            mfp.remember(e, &base);
            msuf.remember(e, &base);
        }
    }

    Checked {
        account: account.clone(),
        dest: base,
        muxed_id: to.id(),
    }
    .publish(e);
}

/// Records `addrs` as already paid, first entry wins (bounded by `MAX_KNOWN`).
pub(crate) fn seed(e: &Env, account: &Address, addrs: &Vec<Address>) {
    if addrs.len() > MAX_KNOWN {
        panic_with_error!(e, DoppelError::TooManyKnown);
    }
    for a in addrs.iter() {
        let p = prints(&a);
        Seen::load(e, PKey::Fp(account.clone(), p.fp)).remember(e, &a);
        Seen::load(e, PKey::Suf(account.clone(), p.kind, p.suf)).remember(e, &a);
    }
    Remembered {
        account: account.clone(),
        count: addrs.len(),
    }
    .publish(e);
}

/// A history key and the base address it holds, read once.
struct Seen {
    key: PKey,
    owner: Option<Address>,
}

impl Seen {
    fn load(e: &Env, key: PKey) -> Self {
        let owner = e.storage().persistent().get(&key);
        Seen { key, owner }
    }

    fn is(&self, base: &Address) -> bool {
        self.owner.as_ref() == Some(base)
    }

    fn other_than(&self, base: &Address) -> bool {
        self.owner.as_ref().is_some_and(|o| o != base)
    }

    fn remember(&self, e: &Env, base: &Address) {
        match &self.owner {
            None => {
                e.storage().persistent().set(&self.key, base);
                bump(e, &self.key);
            }
            Some(o) if o == base => bump(e, &self.key),
            Some(_) => {}
        }
    }
}

fn registry_lists(e: &Env, base: &Address) -> bool {
    let registry: Address = e
        .storage()
        .instance()
        .get(&PKey::Registry)
        .expect("registry set in constructor");
    RegistryClient::new(e, &registry).is_listed(base)
}
