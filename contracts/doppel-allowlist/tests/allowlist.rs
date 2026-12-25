//! Allowlist policy on the real OZ v0.8.0 account, Ed25519 verifier and simple-threshold wasm,
//! with the allowlist wasm built by `stellar contract build`. Every account auth is a real
//! ed25519 signature; the shared harness is doppel-policy's test world.

#[path = "../../doppel-policy/tests/common/mod.rs"]
mod common;

use common::*;
use doppel_allowlist::{
    AKey, AllowlistError, AllowlistParams, ContextRuleType, DoppelAllowlistClient, MAX_RECIPIENTS,
};
use doppel_policy::{DoppelError, DoppelParams};
use doppel_test_wasm::ALLOWLIST_WASM;
use proptest::prelude::*;
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    Address, IntoVal, Map, MuxedAddress, String, Val, Vec,
};

/// Rule 0 of every test wallet: the owner key under [threshold(1)].
const OWNER: u8 = 7;
const AGENT: u8 = 42;
/// OZ v0.8 `SmartAccountError::UnvalidatedContext`: no rule of the signer covers the call.
const UNVALIDATED_CONTEXT: u32 = 3002;

struct Setup {
    w: World,
    allowlist: Address,
    wallet: Wallet,
    agent: Key,
}

fn code(err: AllowlistError) -> CheckResult {
    contract_err(err as u32)
}

fn setup() -> Setup {
    let w = World::new();
    let allowlist = w.e.register(ALLOWLIST_WASM, ());
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(w.threshold.clone(), w.threshold_params(1));
    let wallet = w.wallet_with(&[OWNER], policies);
    w.fund(&wallet, 100);
    let agent = w.key(AGENT);
    Setup {
        w,
        allowlist,
        wallet,
        agent,
    }
}

impl Setup {
    fn params(&self, recipients: &[Address]) -> Val {
        AllowlistParams {
            recipients: Vec::from_slice(&self.w.e, recipients),
        }
        .into_val(&self.w.e)
    }

    /// The owner adds an agent rule on `context` with the given policies. Returns the call result.
    fn add_rule_with(
        &self,
        context: ContextRuleType,
        policies: Map<Address, Val>,
    ) -> Result<Val, Result<soroban_sdk::Error, soroban_sdk::InvokeError>> {
        let e = &self.w.e;
        let args = std::vec![
            context.into_val(e),
            String::from_str(e, "agent").into_val(e),
            Option::<u32>::None.into_val(e),
            Vec::from_array(e, [self.agent.signer.clone()]).into_val(e),
            policies.into_val(e),
        ];
        self.w
            .invoke_signed(&self.wallet, &self.wallet.addr, "add_context_rule", args)
    }

    /// Agent rule CallContract(token) with [threshold(1), allowlist(recipients)]; returns its id.
    fn agent_rule(&self, recipients: &[Address]) -> u32 {
        let mut policies: Map<Address, Val> = Map::new(&self.w.e);
        policies.set(self.w.threshold.clone(), self.w.threshold_params(1));
        policies.set(self.allowlist.clone(), self.params(recipients));
        let before = self.count();
        self.add_rule_with(
            ContextRuleType::CallContract(self.w.token.clone()),
            policies,
        )
        .expect("add agent rule");
        before
    }

    fn count(&self) -> u32 {
        self.w.e.invoke_contract(
            &self.wallet.addr,
            &soroban_sdk::Symbol::new(&self.w.e, "get_context_rules_count"),
            Vec::new(&self.w.e),
        )
    }

    /// Authorizes exactly one direct call `allowlist.f(args)` as `who` (narrow, not mock_all_auths).
    fn authorize(&self, who: &Address, f: &str, args: Vec<Val>) {
        self.w.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.allowlist,
                fn_name: f,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn client(&self) -> DoppelAllowlistClient<'_> {
        DoppelAllowlistClient::new(&self.w.e, &self.allowlist)
    }

    /// `__check_auth` on a 1-unit transfer to `to`, signed by the agent on `rule`.
    fn agent_check(&self, to: Val, rule: u32) -> CheckResult {
        let ctx = self.w.transfer_ctx(&self.wallet, to, 1);
        self.w.check_with(&self.wallet, ctx, rule, &[&self.agent])
    }

    /// A real token transfer signed by the agent on `rule`.
    fn agent_pay(&self, to: Val, rule: u32) -> bool {
        self.w.hold_val(&to);
        let args = std::vec![self.wallet.addr.to_val(), to, (UNIT).into_val(&self.w.e)];
        self.w
            .invoke_signed_with(
                &self.wallet,
                &self.w.token,
                "transfer",
                args,
                &[rule],
                &[&self.agent],
            )
            .is_ok()
    }

    fn stored(&self, rule: u32) -> Option<Vec<Address>> {
        let key = AKey::Recipients(self.wallet.addr.clone(), rule);
        self.w.e.as_contract(&self.allowlist, || {
            self.w.e.storage().persistent().get(&key)
        })
    }

    /// The owner (rule 0) calls `allowlist.fn_name(wallet, rule, recipient)` directly.
    fn owner_edit(&self, fn_name: &str, rule: u32, recipient: &Address) -> bool {
        let e = &self.w.e;
        let args = std::vec![
            self.wallet.addr.to_val(),
            rule.into_val(e),
            recipient.to_val()
        ];
        self.w
            .invoke_signed(&self.wallet, &self.allowlist, fn_name, args)
            .is_ok()
    }
}

#[test]
fn approved_recipient_is_paid_and_unapproved_is_refused() {
    let s = setup();
    let merchant = Address::generate(&s.w.e);
    let other = Address::generate(&s.w.e);
    let rule = s.agent_rule(std::slice::from_ref(&merchant));
    assert_eq!(s.agent_check(merchant.to_val(), rule), Ok(()));
    assert_eq!(
        s.agent_check(other.to_val(), rule),
        code(AllowlistError::RecipientNotApproved)
    );
    assert!(s.agent_pay(merchant.to_val(), rule));
    assert_eq!(s.w.balance(&merchant), 1);
    assert!(!s.agent_pay(other.to_val(), rule));
    assert_eq!(s.w.balance(&other), 0);
    assert_eq!(s.w.balance(&s.wallet.addr), 99);
}

#[test]
fn muxed_recipients_resolve_to_their_base() {
    let s = setup();
    let (g, c) = (s.w.g(REAL_BASE), s.w.g(C_REAL));
    let rule = s.agent_rule(&[g.clone(), c.clone()]);
    let mux = |k: &str| MuxedAddress::from_str(&s.w.e, k).to_val();
    // M and W of approved bases pass; muxed lookalikes with other bases do not.
    assert_eq!(s.agent_check(mux(M_REAL), rule), Ok(()));
    assert_eq!(s.agent_check(mux(W_REAL), rule), Ok(()));
    assert_eq!(
        s.agent_check(mux(M_FAKE_STRONG), rule),
        code(AllowlistError::RecipientNotApproved)
    );
    assert_eq!(
        s.agent_check(mux(W_FAKE_STRONG), rule),
        code(AllowlistError::RecipientNotApproved)
    );
    assert!(s.client().is_approved(
        &s.wallet.addr,
        &rule,
        MuxedAddress::from_str(&s.w.e, M_REAL)
    ));
    assert!(s.agent_pay(mux(M_REAL), rule));
    assert_eq!(s.w.balance(&g), 1);
}

#[test]
fn install_caps_recipients_after_dropping_duplicates() {
    let s = setup();
    let e = &s.w.e;
    let many: std::vec::Vec<Address> = (0..=MAX_RECIPIENTS).map(|_| Address::generate(e)).collect();
    let mut policies: Map<Address, Val> = Map::new(e);
    policies.set(s.w.threshold.clone(), s.w.threshold_params(1));
    policies.set(s.allowlist.clone(), s.params(&many));
    let r = s.add_rule_with(ContextRuleType::CallContract(s.w.token.clone()), policies);
    assert!(r.is_err(), "33 recipients must be refused");

    // 32 distinct plus one duplicate fits.
    let mut capped = many[..MAX_RECIPIENTS as usize].to_vec();
    capped.push(capped[0].clone());
    let rule = s.agent_rule(&capped);
    assert_eq!(s.stored(rule).map(|l| l.len()), Some(MAX_RECIPIENTS));
    // add_recipient past the cap is refused; an existing one is a no-op.
    assert!(!s.owner_edit("add_recipient", rule, &many[MAX_RECIPIENTS as usize]));
    assert!(s.owner_edit("add_recipient", rule, &many[0]));
    assert_eq!(s.stored(rule).map(|l| l.len()), Some(MAX_RECIPIENTS));
}

#[test]
fn cap_error_code_is_too_many_recipients() {
    let s = setup();
    let rule = s.agent_rule(&[]);
    for _ in 0..MAX_RECIPIENTS {
        assert!(s.owner_edit("add_recipient", rule, &Address::generate(&s.w.e)));
    }
    let extra = Address::generate(&s.w.e);
    let r = s.w.e.as_contract(&s.allowlist, || {
        s.w.e
            .storage()
            .persistent()
            .get::<_, Vec<Address>>(&AKey::Recipients(s.wallet.addr.clone(), rule))
    });
    assert_eq!(r.map(|l| l.len()), Some(MAX_RECIPIENTS));
    // Through the owner's signed call, the policy's own code surfaces.
    let args = std::vec![
        s.wallet.addr.to_val(),
        rule.into_val(&s.w.e),
        extra.to_val()
    ];
    let got =
        s.w.invoke_signed(&s.wallet, &s.allowlist, "add_recipient", args);
    assert_eq!(
        got.err(),
        Some(Ok(soroban_sdk::Error::from_contract_error(
            AllowlistError::TooManyRecipients as u32
        )))
    );
}

#[test]
fn owner_edits_the_list_and_the_agent_cannot() {
    let s = setup();
    let merchant = Address::generate(&s.w.e);
    let newcomer = Address::generate(&s.w.e);
    let rule = s.agent_rule(std::slice::from_ref(&merchant));
    assert_eq!(
        s.agent_check(newcomer.to_val(), rule),
        code(AllowlistError::RecipientNotApproved)
    );

    // The agent signing on its own rule: CallContract(token) does not match a call into the
    // allowlist, so the account refuses before the allowlist runs.
    let args = std::vec![
        s.wallet.addr.to_val(),
        rule.into_val(&s.w.e),
        newcomer.to_val()
    ];
    let agent_try = s.w.invoke_signed_with(
        &s.wallet,
        &s.allowlist,
        "add_recipient",
        args.clone(),
        &[rule],
        &[&s.agent],
    );
    assert!(agent_try.is_err());
    // The same refusal at `__check_auth` (OZ UnvalidatedContext, 3002), while rule 0 accepts it.
    let ctx = s.w.call_ctx(&s.allowlist, "add_recipient", args.clone());
    assert_eq!(
        s.w.check_with(&s.wallet, ctx.clone(), rule, &[&s.agent]),
        contract_err(UNVALIDATED_CONTEXT)
    );
    let owner = &s.wallet.keys[0];
    assert_eq!(s.w.check_with(&s.wallet, ctx, 0, &[owner]), Ok(()));
    // Nor on rule 0, where it is not a signer.
    let agent_r0 = s.w.invoke_signed_with(
        &s.wallet,
        &s.allowlist,
        "add_recipient",
        args,
        &[0],
        &[&s.agent],
    );
    assert!(agent_r0.is_err());
    assert_eq!(s.stored(rule).map(|l| l.len()), Some(1));

    // The owner on rule 0 can.
    assert!(s.owner_edit("add_recipient", rule, &newcomer));
    assert_eq!(s.agent_check(newcomer.to_val(), rule), Ok(()));
    assert!(s.owner_edit("remove_recipient", rule, &merchant));
    assert_eq!(
        s.agent_check(merchant.to_val(), rule),
        code(AllowlistError::RecipientNotApproved)
    );
    assert_eq!(
        s.client().recipients(&s.wallet.addr, &rule),
        Vec::from_array(&s.w.e, [newcomer])
    );
}

#[test]
fn only_transfer_passes_on_the_rule() {
    let s = setup();
    let merchant = Address::generate(&s.w.e);
    let rule = s.agent_rule(std::slice::from_ref(&merchant));
    let e = &s.w.e;
    for (f, args) in [
        (
            "approve",
            std::vec![
                s.wallet.addr.to_val(),
                merchant.to_val(),
                (UNIT).into_val(e),
                100u32.into_val(e)
            ],
        ),
        (
            "transfer_from",
            std::vec![
                merchant.to_val(),
                s.wallet.addr.to_val(),
                merchant.to_val(),
                (UNIT).into_val(e)
            ],
        ),
        (
            "burn",
            std::vec![s.wallet.addr.to_val(), (UNIT).into_val(e)],
        ),
    ] {
        let ctx = s.w.call_ctx(&s.w.token, f, args);
        assert_eq!(
            s.w.check_with(&s.wallet, ctx, rule, &[&s.agent]),
            code(AllowlistError::NotTransfer),
            "{f}"
        );
    }
    // A transfer whose recipient slot is not an address.
    let ctx = s.w.call_ctx(
        &s.w.token,
        "transfer",
        std::vec![s.wallet.addr.to_val(), 5u32.into_val(e), (UNIT).into_val(e)],
    );
    assert_eq!(
        s.w.check_with(&s.wallet, ctx, rule, &[&s.agent]),
        code(AllowlistError::BadArgs)
    );
}

#[test]
fn install_needs_a_call_contract_rule_and_a_signer_policy() {
    let s = setup();
    let e = &s.w.e;
    let m = Address::generate(e);
    let mut both: Map<Address, Val> = Map::new(e);
    both.set(s.w.threshold.clone(), s.w.threshold_params(1));
    both.set(s.allowlist.clone(), s.params(std::slice::from_ref(&m)));
    assert!(s.add_rule_with(ContextRuleType::Default, both).is_err());

    let mut alone: Map<Address, Val> = Map::new(e);
    alone.set(s.allowlist.clone(), s.params(&[m]));
    assert!(s
        .add_rule_with(ContextRuleType::CallContract(s.w.token.clone()), alone)
        .is_err());
    assert_eq!(s.count(), 1, "no rule was added");

    // The same checks, with their codes, on a direct install call.
    let mut rule = s.w.rule(&s.wallet, 0);
    rule.policies.push_back(s.allowlist.clone());
    let p = AllowlistParams {
        recipients: Vec::new(e),
    };
    let to_al = |r: &doppel_policy::ContextRule| -> doppel_allowlist::ContextRule {
        doppel_allowlist::ContextRule {
            id: r.id,
            context_type: ContextRuleType::Default,
            name: r.name.clone(),
            signers: Vec::new(e),
            signer_ids: r.signer_ids.clone(),
            policies: r.policies.clone(),
            policy_ids: r.policy_ids.clone(),
            valid_until: r.valid_until,
        }
    };
    let mut r = to_al(&rule);
    s.authorize(
        &s.wallet.addr,
        "install",
        (p.clone(), r.clone(), s.wallet.addr.clone()).into_val(e),
    );
    assert_eq!(
        s.client().try_install(&p, &r, &s.wallet.addr),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            AllowlistError::OnlyCallContract as u32
        )))
    );
    r.context_type = ContextRuleType::CallContract(s.w.token.clone());
    r.policies = Vec::from_array(e, [s.allowlist.clone()]);
    s.authorize(
        &s.wallet.addr,
        "install",
        (p.clone(), r.clone(), s.wallet.addr.clone()).into_val(e),
    );
    assert_eq!(
        s.client().try_install(&p, &r, &s.wallet.addr),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            AllowlistError::NeedsSignerPolicy as u32
        )))
    );
}

#[test]
fn enforce_refuses_without_a_signer_or_a_list() {
    let s = setup();
    let e = &s.w.e;
    let m = Address::generate(e);
    let rule_id = s.agent_rule(std::slice::from_ref(&m));
    let rule = s.w.rule(&s.wallet, rule_id);
    let rule = doppel_allowlist::ContextRule {
        id: rule.id,
        context_type: ContextRuleType::CallContract(s.w.token.clone()),
        name: rule.name,
        signers: Vec::new(e),
        signer_ids: rule.signer_ids,
        policies: rule.policies,
        policy_ids: rule.policy_ids,
        valid_until: rule.valid_until,
    };
    let ctx = s.w.transfer_ctx(&s.wallet, m.to_val(), 1);
    let none: Vec<doppel_allowlist::Signer> = Vec::new(e);
    let enforce_args = |signers: &Vec<doppel_allowlist::Signer>, who: &Address| -> Vec<Val> {
        (ctx.clone(), signers.clone(), rule.clone(), who.clone()).into_val(e)
    };
    s.authorize(
        &s.wallet.addr,
        "enforce",
        enforce_args(&none, &s.wallet.addr),
    );
    assert_eq!(
        s.client().try_enforce(&ctx, &none, &rule, &s.wallet.addr),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            AllowlistError::NoSigner as u32
        )))
    );
    let signers = Vec::from_array(
        e,
        [match &s.agent.signer {
            doppel_policy::Signer::External(v, k) => {
                doppel_allowlist::Signer::External(v.clone(), k.clone())
            }
            doppel_policy::Signer::Delegated(a) => doppel_allowlist::Signer::Delegated(a.clone()),
        }],
    );
    s.authorize(
        &s.wallet.addr,
        "enforce",
        enforce_args(&signers, &s.wallet.addr),
    );
    assert_eq!(
        s.client()
            .try_enforce(&ctx, &signers, &rule, &s.wallet.addr),
        Ok(Ok(()))
    );
    let stranger = Address::generate(e);
    s.authorize(&stranger, "enforce", enforce_args(&signers, &stranger));
    assert_eq!(
        s.client().try_enforce(&ctx, &signers, &rule, &stranger),
        Err(Ok(soroban_sdk::Error::from_contract_error(
            AllowlistError::NotInstalled as u32
        )))
    );
}

#[test]
fn removing_the_rule_or_the_policy_drops_the_list() {
    let s = setup();
    let m = Address::generate(&s.w.e);
    let r1 = s.agent_rule(std::slice::from_ref(&m));
    let r2 = s.agent_rule(std::slice::from_ref(&m));
    assert!(s.stored(r1).is_some() && s.stored(r2).is_some());

    let e = &s.w.e;
    s.w.invoke_signed(
        &s.wallet,
        &s.wallet.addr,
        "remove_context_rule",
        std::vec![r1.into_val(e)],
    )
    .expect("remove rule");
    assert_eq!(s.stored(r1), None);

    let pid = s.w.policy_id(&s.wallet, &s.allowlist);
    s.w.invoke_signed(
        &s.wallet,
        &s.wallet.addr,
        "remove_policy",
        std::vec![r2.into_val(e), pid.into_val(e)],
    )
    .expect("remove policy");
    assert_eq!(s.stored(r2), None);
    // Without the allowlist, rule r2 is back to [threshold(1)] and pays anyone.
    assert_eq!(s.agent_check(Address::generate(e).to_val(), r2), Ok(()));
}

#[test]
fn two_rules_and_two_wallets_keep_separate_lists() {
    let s = setup();
    let (m1, m2) = (Address::generate(&s.w.e), Address::generate(&s.w.e));
    let r1 = s.agent_rule(std::slice::from_ref(&m1));
    let r2 = s.agent_rule(std::slice::from_ref(&m2));
    assert_eq!(s.agent_check(m1.to_val(), r1), Ok(()));
    assert_eq!(
        s.agent_check(m2.to_val(), r1),
        code(AllowlistError::RecipientNotApproved)
    );
    assert_eq!(s.agent_check(m2.to_val(), r2), Ok(()));
    assert_eq!(
        s.agent_check(m1.to_val(), r2),
        code(AllowlistError::RecipientNotApproved)
    );

    // A second wallet on the same allowlist instance has no list for the same rule id.
    let mut policies: Map<Address, Val> = Map::new(&s.w.e);
    policies.set(s.w.threshold.clone(), s.w.threshold_params(1));
    let other = s.w.wallet_with(&[OWNER + 1], policies);
    assert!(!s
        .client()
        .is_approved(&other.addr, &r1, MuxedAddress::from(m1.clone())));
    assert!(s
        .client()
        .is_approved(&s.wallet.addr, &r1, MuxedAddress::from(m1)));
}

#[test]
fn doppel_still_blocks_an_approved_but_listed_recipient() {
    let s = setup();
    let e = &s.w.e;
    let merchant = Address::generate(e);
    let poisoner = Address::generate(e);
    s.w.report(&poisoner);
    let mut policies: Map<Address, Val> = Map::new(e);
    policies.set(s.w.threshold.clone(), s.w.threshold_params(1));
    policies.set(s.w.policy.clone(), DoppelParams::fallback().into_val(e));
    policies.set(
        s.allowlist.clone(),
        s.params(&[merchant.clone(), poisoner.clone()]),
    );
    let rule = s.count();
    s.add_rule_with(ContextRuleType::CallContract(s.w.token.clone()), policies)
        .expect("add [threshold, doppel, allowlist] rule");
    assert_eq!(s.agent_check(merchant.to_val(), rule), Ok(()));
    assert_eq!(
        s.agent_check(poisoner.to_val(), rule),
        contract_err(DoppelError::KnownPoisoner as u32)
    );
    assert!(s.agent_pay(merchant.to_val(), rule));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(24))]

    /// A transfer passes exactly when its recipient is on the list.
    #[test]
    fn passes_iff_approved(approved in proptest::collection::vec(any::<bool>(), 1..8), pick in 0usize..8) {
        let s = setup();
        let addrs: std::vec::Vec<Address> = approved.iter().map(|_| Address::generate(&s.w.e)).collect();
        let list: std::vec::Vec<Address> = addrs.iter().zip(&approved).filter(|(_, a)| **a).map(|(x, _)| x.clone()).collect();
        let rule = s.agent_rule(&list);
        let i = pick % addrs.len();
        let got = s.agent_check(addrs[i].to_val(), rule);
        let want = if approved[i] { Ok(()) } else { code(AllowlistError::RecipientNotApproved) };
        prop_assert_eq!(got, want);
    }
}
