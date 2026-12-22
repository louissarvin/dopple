//! doppel-policy recipient decoding: for any call shape and argument values, `enforce` either
//! passes or fails with a Doppel error (3901 to 3919), never with a host trap or a Rust panic.
//! Auth is mocked here; account auth is covered by the policy test suite.
#![no_main]

use arbitrary::Arbitrary;
use doppel_policy::{
    ContextRule, ContextRuleType, DoppelParams, DoppelPolicy, DoppelPolicyClient, PKey, Signer,
};
use doppel_registry::Registry;
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{
    auth::{Context, ContractContext},
    testutils::Address as _,
    Address, Bytes, Env, IntoVal, String, Symbol, Val, Vec,
};

const FNS: [&str; 10] = [
    "transfer",
    "approve",
    "transfer_from",
    "mint",
    "set_admin",
    "execute",
    "remove_policy",
    "remove_context_rule",
    "uninstall",
    "swap",
];

#[derive(Arbitrary, Debug)]
enum Arg {
    U32(u32),
    I128(i128),
    Account,
    Policy,
    Fresh,
    Sym(u8),
    Bytes(std::vec::Vec<u8>),
    Inner(std::vec::Vec<InnerArg>),
}

#[derive(Arbitrary, Debug)]
enum InnerArg {
    I128(i128),
    Account,
    Fresh,
}

#[derive(Arbitrary, Debug)]
struct Input {
    target: u8,
    f: u8,
    args: std::vec::Vec<Arg>,
    strict: bool,
    all_signers: bool,
    stored: bool,
}

fuzz_target!(|i: Input| {
    if i.args.len() > 6 {
        return;
    }
    let e = Env::default();
    e.mock_all_auths();
    let admin = Address::generate(&e);
    let registry = e.register(Registry, (admin.clone(), admin.clone(), 10u32));
    let policy = e.register(DoppelPolicy, (admin, registry, 10u32));
    let account = Address::generate(&e);
    let token = Address::generate(&e);
    let co_policy = Address::generate(&e);

    let to_val = |a: &Arg| -> Val {
        match a {
            Arg::U32(x) => x.into_val(&e),
            Arg::I128(x) => x.into_val(&e),
            Arg::Account => account.to_val(),
            Arg::Policy => policy.to_val(),
            Arg::Fresh => Address::generate(&e).to_val(),
            Arg::Sym(s) => Symbol::new(&e, FNS[*s as usize % FNS.len()]).to_val(),
            Arg::Bytes(b) => Bytes::from_slice(&e, b).to_val(),
            Arg::Inner(v) => {
                let mut inner: Vec<Val> = Vec::new(&e);
                for x in v.iter().take(4) {
                    inner.push_back(match x {
                        InnerArg::I128(n) => n.into_val(&e),
                        InnerArg::Account => account.to_val(),
                        InnerArg::Fresh => Address::generate(&e).to_val(),
                    });
                }
                inner.to_val()
            }
        }
    };
    let mut args: Vec<Val> = Vec::new(&e);
    for a in &i.args {
        args.push_back(to_val(a));
    }
    let contract = match i.target % 3 {
        0 => token,
        1 => account.clone(),
        _ => policy.clone(),
    };
    let ctx = Context::Contract(ContractContext {
        contract,
        fn_name: Symbol::new(&e, FNS[i.f as usize % FNS.len()]),
        args,
    });
    let signer = Signer::Delegated(Address::generate(&e));
    let rule = ContextRule {
        id: 0,
        context_type: ContextRuleType::Default,
        name: String::from_str(&e, "fuzz"),
        signers: Vec::from_array(&e, [signer.clone()]),
        signer_ids: Vec::from_array(&e, [0]),
        policies: Vec::from_array(&e, [co_policy, policy.clone()]),
        policy_ids: Vec::from_array(&e, [0, 1]),
        valid_until: None,
    };
    let client = DoppelPolicyClient::new(&e, &policy);
    if i.stored {
        // Stored params instead of `install`: the fuzz co-policy has no approved code.
        let params = DoppelParams {
            require_all_signers: i.all_signers,
            suffix_rule: true,
            use_registry: true,
            strict: i.strict,
            known: None,
        };
        e.as_contract(&policy, || {
            e.storage()
                .persistent()
                .set(&PKey::Params(account.clone(), 0), &params)
        });
    }
    let signers = Vec::from_array(&e, [signer]);
    match client.try_enforce(&ctx, &signers, &rule, &account) {
        Ok(_) => {}
        Err(Ok(err)) => {
            let code = err;
            assert!(
                code.is_type(soroban_sdk::xdr::ScErrorType::Contract)
                    && (3901..=3919).contains(&code.get_code()),
                "unexpected error {code:?} for {i:?}"
            );
        }
        Err(Err(invoke)) => panic!("host failure {invoke:?} for {i:?}"),
    }
});
