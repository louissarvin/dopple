//! Test world: the real OZ v0.8.0 account wasm (testnet hash c514d35e...), the real Ed25519
//! verifier and simple-threshold wasm, and the Doppel policy and registry wasm built by
//! `stellar contract build`. Wallets use the deployed pairing: rule 0 = [threshold(1), Doppel].
//! Account auth always uses real ed25519 signatures; nothing here calls `mock_all_auths`.
#![allow(dead_code)]

use doppel_policy::{ContextRule, DoppelParams, DoppelPolicyClient, PKey, Signer};
use doppel_registry::RegistryClient;
use ed25519_dalek::{Signer as _, SigningKey};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contractimpl, contracttype,
    testutils::{Address as _, Ledger as _, MockAuth, MockAuthInvoke},
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScAddress, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, ToXdr,
        WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, InvokeError, Map, MuxedAddress, Symbol, TryFromVal, Val,
    Vec,
};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

pub const ACCOUNT_WASM: &[u8] = include_bytes!("../fixtures/oz_account_v080.wasm");
pub const VERIFIER_WASM: &[u8] = include_bytes!("../fixtures/ed25519_verifier.wasm");
/// OZ v0.8.0 simple threshold policy, fetched from testnet CAZ2WFUD...VS4S.
pub const THRESHOLD_WASM: &[u8] = include_bytes!("../fixtures/oz_simple_threshold_v080.wasm");
/// OZ v0.8.0 weighted threshold policy, fetched read-only from testnet CDBYLFLU...2LCKE.
pub const WEIGHTED_WASM: &[u8] = include_bytes!("../fixtures/oz_weighted_threshold_v080.wasm");
#[allow(unused_imports)]
pub use doppel_test_wasm::{POLICY_V1_WASM, POLICY_WASM, REGISTRY_WASM};

pub const ACCOUNT_SHA256: &str = "c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1";
pub const VERIFIER_SHA256: &str =
    "60e8798db610bdaf3370d39ebda56ee1dc2c15ce1c3a9e28b528bfa24a06b477";
pub const THRESHOLD_SHA256: &str =
    "f72a11de6e2d5d2495d98fe61e04cd13544e64156a5a3be83ef8c2e403d14a94";
pub const WEIGHTED_SHA256: &str =
    "79b4e299c39c9bfb7a64d03c896b510cee382770714ac9b2f00ee2c9df4c5d13";

/// Upgrade and decoder timelock used by the test deployments (canonical: 17,280).
pub const DELAY: u32 = 100;

/// Test amounts are whole token units; the SAC uses 7 decimals.
pub const UNIT: i128 = 10_000_000;

pub const START: u32 = 1_000;

pub type CheckResult = Result<(), Result<soroban_sdk::Error, InvokeError>>;

/// OZ v0.8.0 `AuthPayload` replica: the account's `__check_auth` signature type.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AuthPayload {
    pub signers: Map<Signer, Bytes>,
    pub context_rule_ids: Vec<u32>,
}

/// OZ v0.8.0 `AuthDigestPreimage` replica: signers sign sha256 of its XDR.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AuthDigestPreimage {
    pub account: Address,
    pub signature_payload: BytesN<32>,
    pub context_rule_ids: Vec<u32>,
}

/// OZ v0.8.0 `SimpleThresholdAccountParams` replica.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct SimpleThresholdAccountParams {
    pub threshold: u32,
}

/// OZ v0.8.0 `WeightedThresholdAccountParams` replica.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct WeightedThresholdAccountParams {
    pub signer_weights: Map<Signer, u32>,
    pub threshold: u32,
}

/// Minimal non-SAC SEP-41 token, for contexts on a contract that is not a Stellar Asset.
#[contract]
pub struct TestToken;

#[contracttype]
enum TKey {
    Bal(Address),
    Allowance(Address, Address),
}

#[contractimpl]
impl TestToken {
    pub fn mint(e: Env, to: Address, amount: i128) {
        let b = Self::balance(e.clone(), to.clone());
        e.storage().persistent().set(&TKey::Bal(to), &(b + amount));
    }

    pub fn balance(e: Env, id: Address) -> i128 {
        e.storage().persistent().get(&TKey::Bal(id)).unwrap_or(0)
    }

    pub fn transfer(e: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        let fb = Self::balance(e.clone(), from.clone());
        assert!(fb >= amount, "insufficient balance");
        let to = to.address();
        let tb = Self::balance(e.clone(), to.clone());
        e.storage()
            .persistent()
            .set(&TKey::Bal(from), &(fb - amount));
        e.storage().persistent().set(&TKey::Bal(to), &(tb + amount));
    }

    pub fn approve(e: Env, from: Address, spender: Address, amount: i128, _live_until: u32) {
        from.require_auth();
        e.storage()
            .persistent()
            .set(&TKey::Allowance(from, spender), &amount);
    }

    pub fn allowance(e: Env, from: Address, spender: Address) -> i128 {
        e.storage()
            .persistent()
            .get(&TKey::Allowance(from, spender))
            .unwrap_or(0)
    }
}

pub struct Key {
    pub sk: SigningKey,
    pub signer: Signer,
}

pub struct Wallet {
    pub addr: Address,
    pub keys: std::vec::Vec<Key>,
}

pub struct World {
    pub e: Env,
    pub verifier: Address,
    pub registry: Address,
    pub policy: Address,
    pub threshold: Address,
    /// A real Stellar Asset Contract; G holders get an account and trustline on first payment.
    pub token: Address,
    pub token_admin: Address,
    asset: xdr::Asset,
    /// A non-SAC token contract.
    pub fake_token: Address,
    pub admin: Address,
    pub attestor: Address,
    nonce: Cell<i64>,
    holders: RefCell<std::collections::BTreeSet<std::string::String>>,
}

pub fn strict() -> DoppelParams {
    DoppelParams {
        require_all_signers: true,
        suffix_rule: true,
        use_registry: true,
        strict: false,
        known: None,
    }
}

impl World {
    pub fn new() -> Self {
        Self::with_policy(POLICY_WASM)
    }

    /// Same world with a specific policy build (for example the demo's v1).
    pub fn with_policy(policy_wasm: &[u8]) -> Self {
        // Default Env: the SDK's mainnet per-invocation limits stay enforced in every test.
        let e = Env::default();
        e.ledger().with_mut(|l| {
            l.sequence_number = START;
            l.min_temp_entry_ttl = 720;
            l.min_persistent_entry_ttl = 120_960;
            l.max_entry_ttl = 3_110_400;
        });
        let admin = Address::generate(&e);
        let attestor = Address::generate(&e);
        let verifier = e.register(VERIFIER_WASM, ());
        let registry = e.register(REGISTRY_WASM, (admin.clone(), attestor.clone(), DELAY));
        let policy = e.register(policy_wasm, (admin.clone(), registry.clone(), DELAY));
        let threshold = e.register(THRESHOLD_WASM, ());
        let token_admin = Address::generate(&e);
        let sac = e.register_stellar_asset_contract_v2(token_admin.clone());
        let fake_token = e.register(TestToken, ());
        World {
            e,
            verifier,
            registry,
            policy,
            threshold,
            token: sac.address(),
            token_admin,
            asset: sac.asset(),
            fake_token,
            admin,
            attestor,
            nonce: Cell::new(1),
            holders: RefCell::new(Default::default()),
        }
    }

    pub fn key(&self, seed: u8) -> Key {
        let sk = SigningKey::from_bytes(&[seed; 32]);
        let pk = Bytes::from_array(&self.e, &sk.verifying_key().to_bytes());
        Key {
            sk,
            signer: Signer::External(self.verifier.clone(), pk),
        }
    }

    /// OZ account with `seeds` as rule-0 signers. `Some(params)` installs the deployed pairing
    /// [threshold(1), Doppel(params)] from the constructor; `None` installs no policy.
    pub fn wallet(&self, seeds: &[u8], params: Option<DoppelParams>) -> Wallet {
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        if let Some(p) = params {
            policies.set(self.threshold.clone(), self.threshold_params(1));
            policies.set(self.policy.clone(), p.into_val(&self.e));
        }
        self.wallet_with(seeds, policies)
    }

    /// OZ account with `seeds` as rule-0 signers and exactly `policies` on rule 0.
    pub fn wallet_with(&self, seeds: &[u8], policies: Map<Address, Val>) -> Wallet {
        let keys: std::vec::Vec<Key> = seeds.iter().map(|s| self.key(*s)).collect();
        let mut signers = Vec::new(&self.e);
        for k in &keys {
            signers.push_back(k.signer.clone());
        }
        let addr = self.e.register(ACCOUNT_WASM, (signers, policies));
        Wallet { addr, keys }
    }

    pub fn threshold_params(&self, threshold: u32) -> Val {
        SimpleThresholdAccountParams { threshold }.into_val(&self.e)
    }

    /// The account's id for `policy` (OZ `get_policy_id`).
    pub fn policy_id(&self, w: &Wallet, policy: &Address) -> u32 {
        self.e.invoke_contract(
            &w.addr,
            &Symbol::new(&self.e, "get_policy_id"),
            Vec::from_array(&self.e, [policy.to_val()]),
        )
    }

    /// Authorizes exactly one policy call `fn_name(args)` by `who` (admin roles only).
    pub fn authorize_policy_call(&self, who: &Address, fn_name: &str, args: Vec<Val>) {
        self.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.policy,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    pub fn advance(&self, ledgers: u32) {
        self.e.ledger().with_mut(|l| l.sequence_number += ledgers);
    }

    /// Proposes `hash` as `who`, waits out the timelock, then executes as `who`.
    /// Returns false if either step is refused.
    pub fn upgrade_as(&self, who: &Address, hash: &BytesN<32>) -> bool {
        self.authorize_policy_call(who, "propose_upgrade", (hash.clone(),).into_val(&self.e));
        if self.policy_client().try_propose_upgrade(hash).is_err() {
            return false;
        }
        self.advance(DELAY);
        self.authorize_policy_call(who, "execute_upgrade", Vec::new(&self.e));
        self.policy_client().try_execute_upgrade().is_ok()
    }

    pub fn policy_client(&self) -> DoppelPolicyClient<'_> {
        DoppelPolicyClient::new(&self.e, &self.policy)
    }

    /// Balance in whole units. A G address without a trustline holds nothing (the SAC traps).
    pub fn balance(&self, id: &Address) -> i128 {
        let is_account = matches!(sc_addr(id), ScAddress::Account(_));
        if is_account && !self.holders.borrow().contains(&id.to_string().to_string()) {
            return 0;
        }
        TokenClient::new(&self.e, &self.token).balance(id) / UNIT
    }

    pub fn allowance(&self, from: &Address, spender: &Address) -> i128 {
        TokenClient::new(&self.e, &self.token).allowance(from, spender)
    }

    /// Gives a G address a classic account and a trustline to the test asset, as the SDK's own
    /// tests do, so the SAC can pay it. Contract addresses need neither.
    pub fn hold(&self, addr: &Address) {
        let ScAddress::Account(account_id) = sc_addr(addr) else {
            return;
        };
        if !self
            .holders
            .borrow_mut()
            .insert(addr.to_string().to_string())
        {
            return;
        }
        let asset = match self.asset.clone() {
            xdr::Asset::Native => xdr::TrustLineAsset::Native,
            xdr::Asset::CreditAlphanum4(a) => xdr::TrustLineAsset::CreditAlphanum4(a),
            xdr::Asset::CreditAlphanum12(a) => xdr::TrustLineAsset::CreditAlphanum12(a),
        };
        let account = xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: account_id.clone(),
            balance: 0,
            flags: 0,
            home_domain: Default::default(),
            inflation_dest: None,
            num_sub_entries: 0,
            seq_num: xdr::SequenceNumber(0),
            thresholds: xdr::Thresholds([1; 4]),
            signers: xdr::VecM::default(),
            ext: xdr::AccountEntryExt::V0,
        });
        let trustline = xdr::LedgerEntryData::Trustline(xdr::TrustLineEntry {
            account_id: account_id.clone(),
            asset: asset.clone(),
            balance: 0,
            limit: i64::MAX,
            flags: xdr::TrustLineFlags::AuthorizedFlag as u32,
            ext: xdr::TrustLineEntryExt::V0,
        });
        let keys = [
            xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
                account_id: account_id.clone(),
            }),
            xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine { account_id, asset }),
        ];
        for (key, data) in keys.into_iter().zip([account, trustline]) {
            let entry = xdr::LedgerEntry {
                data,
                last_modified_ledger_seq: 0,
                ext: xdr::LedgerEntryExt::V0,
            };
            self.e
                .host()
                .add_ledger_entry(&Rc::new(key), &Rc::new(entry), None)
                .expect("add ledger entry");
        }
    }

    /// Makes the base of a G/C/M/W destination able to receive the SAC.
    pub fn hold_val(&self, to: &Val) {
        if let Ok(m) = MuxedAddress::try_from_val(&self.e, to) {
            self.hold(&m.address());
        }
    }

    pub fn g(&self, strkey: &str) -> Address {
        Address::from_str(&self.e, strkey)
    }

    /// Signs `payload` for `rule_ids` with `keys` (any subset of the wallet's keys).
    pub fn auth_payload(
        &self,
        w: &Wallet,
        payload: &BytesN<32>,
        rule_ids: &[u32],
        keys: &[&Key],
    ) -> AuthPayload {
        let ids = Vec::from_slice(&self.e, rule_ids);
        let pre = AuthDigestPreimage {
            account: w.addr.clone(),
            signature_payload: payload.clone(),
            context_rule_ids: ids.clone(),
        };
        let digest = self.e.crypto().sha256(&pre.to_xdr(&self.e)).to_array();
        let mut signers = Map::new(&self.e);
        for k in keys {
            let sig = k.sk.sign(&digest).to_bytes();
            signers.set(k.signer.clone(), Bytes::from_array(&self.e, &sig));
        }
        AuthPayload {
            signers,
            context_rule_ids: ids,
        }
    }

    /// Runs the account's `__check_auth` directly on `ctx`, returning the raw contract error.
    /// Policy writes made here persist even though no call executes.
    pub fn check_with(&self, w: &Wallet, ctx: Context, rule: u32, keys: &[&Key]) -> CheckResult {
        let payload = BytesN::from_array(&self.e, &[9u8; 32]);
        let sig = self.auth_payload(w, &payload, &[rule], keys);
        self.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &w.addr,
            &payload,
            sig.into_val(&self.e),
            &Vec::from_array(&self.e, [ctx]),
        )
    }

    /// `__check_auth` on several contexts at once (all rule 0, every wallet key), as the account
    /// receives them for one signed tree: the first is the call, the rest are declared.
    pub fn check_many(&self, w: &Wallet, ctxs: std::vec::Vec<Context>) -> CheckResult {
        let payload = BytesN::from_array(&self.e, &[9u8; 32]);
        let ids = std::vec![0u32; ctxs.len()];
        let keys: std::vec::Vec<&Key> = w.keys.iter().collect();
        let sig = self.auth_payload(w, &payload, &ids, &keys);
        self.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &w.addr,
            &payload,
            sig.into_val(&self.e),
            &Vec::from_slice(&self.e, &ctxs),
        )
    }

    /// An authorized invocation node for a signed tree.
    pub fn node(&self, contract: &Address, f: &str, args: &[Val]) -> SorobanAuthorizedInvocation {
        SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: sc_addr(contract),
                function_name: f.try_into().expect("symbol"),
                args: args
                    .iter()
                    .map(|v| ScVal::try_from_val(&self.e, v).expect("ScVal"))
                    .collect::<std::vec::Vec<_>>()
                    .try_into()
                    .expect("args"),
            }),
            sub_invocations: Default::default(),
        }
    }

    /// A signed entry for `root` with `subs` declared under it (every context on rule 0).
    pub fn tree_entry(
        &self,
        w: &Wallet,
        mut root: SorobanAuthorizedInvocation,
        subs: std::vec::Vec<SorobanAuthorizedInvocation>,
    ) -> SorobanAuthorizationEntry {
        let e = &self.e;
        let n = 1 + subs.len();
        root.sub_invocations = subs.try_into().expect("subs");
        let nonce = self.nonce.get();
        self.nonce.set(nonce + 1);
        let exp = e.ledger().sequence() + 100;
        let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: exp,
            invocation: root.clone(),
        });
        let bytes = Bytes::from_slice(e, &pre.to_xdr(Limits::none()).expect("xdr"));
        let payload = e.crypto().sha256(&bytes).to_bytes();
        let keys: std::vec::Vec<&Key> = w.keys.iter().collect();
        let sig = self.auth_payload(w, &payload, &std::vec![0u32; n], &keys);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: sc_addr(&w.addr),
                nonce,
                signature_expiration_ledger: exp,
                signature: ScVal::try_from_val(e, &IntoVal::<Env, Val>::into_val(&sig, e))
                    .expect("ScVal"),
            }),
            root_invocation: root,
        }
    }

    /// An account from another OZ account build. `name` is the main-branch constructor's rule
    /// name; v0.8.0 takes none.
    pub fn wallet_on(
        &self,
        wasm: &[u8],
        name: Option<&str>,
        seeds: &[u8],
        params: Option<DoppelParams>,
    ) -> Wallet {
        let keys: std::vec::Vec<Key> = seeds.iter().map(|s| self.key(*s)).collect();
        let mut signers = Vec::new(&self.e);
        for k in &keys {
            signers.push_back(k.signer.clone());
        }
        let mut policies: Map<Address, Val> = Map::new(&self.e);
        if let Some(p) = params {
            policies.set(self.threshold.clone(), self.threshold_params(1));
            policies.set(self.policy.clone(), p.into_val(&self.e));
        }
        let addr = match name {
            Some(n) => self.e.register(
                wasm,
                (soroban_sdk::String::from_str(&self.e, n), signers, policies),
            ),
            None => self.e.register(wasm, (signers, policies)),
        };
        Wallet { addr, keys }
    }

    /// `__check_auth` on rule 0 signed by every wallet key.
    pub fn check(&self, w: &Wallet, ctx: Context) -> CheckResult {
        let keys: std::vec::Vec<&Key> = w.keys.iter().collect();
        self.check_with(w, ctx, 0, &keys)
    }

    /// SAC `transfer(account, to, amount units)` context.
    pub fn transfer_ctx(&self, w: &Wallet, to: Val, amount: i128) -> Context {
        self.call_ctx(
            &self.token,
            "transfer",
            [w.addr.to_val(), to, (amount * UNIT).into_val(&self.e)].into(),
        )
    }

    pub fn call_ctx(&self, contract: &Address, fn_name: &str, args: std::vec::Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.e, fn_name),
            args: Vec::from_slice(&self.e, &args),
        })
    }

    pub fn execute_ctx(
        &self,
        w: &Wallet,
        target: &Address,
        f: &str,
        inner: std::vec::Vec<Val>,
    ) -> Context {
        let inner = Vec::from_slice(&self.e, &inner);
        self.call_ctx(
            &w.addr,
            "execute",
            [
                target.to_val(),
                Symbol::new(&self.e, f).to_val(),
                inner.to_val(),
            ]
            .into(),
        )
    }

    /// A real auth entry for `contract.fn_name(args)` signed by `keys` for `rule_ids`.
    pub fn entry(
        &self,
        w: &Wallet,
        contract: &Address,
        fn_name: &str,
        args: &[Val],
        rule_ids: &[u32],
        keys: &[&Key],
    ) -> SorobanAuthorizationEntry {
        let e = &self.e;
        let inv = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: sc_addr(contract),
                function_name: fn_name.try_into().expect("valid symbol"),
                args: args
                    .iter()
                    .map(|v| ScVal::try_from_val(e, v).expect("ScVal"))
                    .collect::<std::vec::Vec<_>>()
                    .try_into()
                    .expect("args fit"),
            }),
            sub_invocations: Default::default(),
        };
        let nonce = self.nonce.get();
        self.nonce.set(nonce + 1);
        let exp = e.ledger().sequence() + 100;
        let pre = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: exp,
            invocation: inv.clone(),
        });
        let bytes = Bytes::from_slice(e, &pre.to_xdr(Limits::none()).expect("xdr"));
        let payload = e.crypto().sha256(&bytes).to_bytes();
        let sig = self.auth_payload(w, &payload, rule_ids, keys);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: sc_addr(&w.addr),
                nonce,
                signature_expiration_ledger: exp,
                signature: ScVal::try_from_val(e, &IntoVal::<Env, Val>::into_val(&sig, e))
                    .expect("ScVal"),
            }),
            root_invocation: inv,
        }
    }

    /// Signs (all wallet keys, rule 0) and invokes `contract.fn_name(args)`.
    pub fn invoke_signed(
        &self,
        w: &Wallet,
        contract: &Address,
        fn_name: &str,
        args: std::vec::Vec<Val>,
    ) -> Result<Val, Result<soroban_sdk::Error, InvokeError>> {
        let keys: std::vec::Vec<&Key> = w.keys.iter().collect();
        self.invoke_signed_with(w, contract, fn_name, args, &[0], &keys)
    }

    pub fn invoke_signed_with(
        &self,
        w: &Wallet,
        contract: &Address,
        fn_name: &str,
        args: std::vec::Vec<Val>,
        rule_ids: &[u32],
        keys: &[&Key],
    ) -> Result<Val, Result<soroban_sdk::Error, InvokeError>> {
        let entry = self.entry(w, contract, fn_name, &args, rule_ids, keys);
        self.e.set_auths(&[entry]);
        self.e
            .try_invoke_contract::<Val, soroban_sdk::Error>(
                contract,
                &Symbol::new(&self.e, fn_name),
                Vec::from_slice(&self.e, &args),
            )
            .map(|r| r.expect("Val conversion"))
    }

    /// Real token transfer from the wallet, signed by every wallet key on rule 0.
    pub fn pay(
        &self,
        w: &Wallet,
        to: Val,
        amount: i128,
    ) -> Result<Val, Result<soroban_sdk::Error, InvokeError>> {
        self.hold_val(&to);
        let args = [w.addr.to_val(), to, (amount * UNIT).into_val(&self.e)].into();
        self.invoke_signed(w, &self.token, "transfer", args)
    }

    /// `account.execute(target, f, inner)` signed by every wallet key on rule 0.
    pub fn execute(
        &self,
        w: &Wallet,
        target: &Address,
        f: &str,
        inner: std::vec::Vec<Val>,
    ) -> Result<Val, Result<soroban_sdk::Error, InvokeError>> {
        if *target == self.token && f == "transfer" {
            if let Some(to) = inner.get(1) {
                self.hold_val(to);
            }
        }
        let inner = Vec::from_slice(&self.e, &inner);
        let args = [
            target.to_val(),
            Symbol::new(&self.e, f).to_val(),
            inner.to_val(),
        ]
        .into();
        self.invoke_signed(w, &w.addr, "execute", args)
    }

    /// Mints `amount` units to the wallet, authorizing only the asset admin's `mint`.
    pub fn fund(&self, w: &Wallet, amount: i128) {
        let raw = amount * UNIT;
        StellarAssetClient::new(&self.e, &self.token)
            .mock_auths(&[MockAuth {
                address: &self.token_admin,
                invoke: &MockAuthInvoke {
                    contract: &self.token,
                    fn_name: "mint",
                    args: (w.addr.clone(), raw).into_val(&self.e),
                    sub_invokes: &[],
                },
            }])
            .mint(&w.addr, &raw);
    }

    /// Lists `addr` in the registry, authorizing only the attestor's `report` call.
    pub fn report(&self, addr: &Address) {
        let addrs = Vec::from_array(&self.e, [addr.clone()]);
        let (lifetime, variant) = (100_000u32, 1u32);
        RegistryClient::new(&self.e, &self.registry)
            .mock_auths(&[MockAuth {
                address: &self.attestor,
                invoke: &MockAuthInvoke {
                    contract: &self.registry,
                    fn_name: "report",
                    args: (addrs.clone(), lifetime, variant).into_val(&self.e),
                    sub_invokes: &[],
                },
            }])
            .report(&addrs, &lifetime, &variant);
    }

    pub fn rule(&self, w: &Wallet, id: u32) -> ContextRule {
        self.e.invoke_contract(
            &w.addr,
            &Symbol::new(&self.e, "get_context_rule"),
            Vec::from_array(&self.e, [id.into_val(&self.e)]),
        )
    }

    /// Reads a policy storage entry as the policy contract.
    pub fn stored(&self, key: &PKey) -> Option<Address> {
        self.e
            .as_contract(&self.policy, || self.e.storage().persistent().get(key))
    }
}

pub fn contract_err(code: u32) -> CheckResult {
    Err(Ok(soroban_sdk::Error::from_contract_error(code)))
}

pub fn sc_addr(a: &Address) -> ScAddress {
    match ScVal::try_from_val(a.env(), &a.to_val()).expect("address ScVal") {
        ScVal::Address(x) => x,
        _ => unreachable!("address converts to ScVal::Address"),
    }
}

pub fn sha256_hex(e: &Env, wasm: &[u8]) -> String {
    let h = e.crypto().sha256(&Bytes::from_slice(e, wasm)).to_array();
    h.iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Pair {
    pub real: String,
    pub lookalike: String,
    pub expect: String,
    pub source: String,
}

/// Live mainnet census pairs shared with `packages/check`.
pub fn vectors() -> std::vec::Vec<Pair> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/check/vectors.json"
    );
    let raw = std::fs::read_to_string(path).expect("packages/check/vectors.json");
    let v: serde_json::Value = serde_json::from_str(&raw).expect("valid vectors.json");
    let s = |p: &serde_json::Value, k: &str| p[k].as_str().expect(k).to_string();
    v["pairs"]
        .as_array()
        .expect("pairs")
        .iter()
        .map(|p| Pair {
            real: s(p, "real"),
            lookalike: s(p, "lookalike"),
            expect: s(p, "expect"),
            source: s(p, "source"),
        })
        .collect()
}

// Muxed lookalikes ground offline with stellar-strkey 1.0.0 (see contracts/README.md).
pub const REAL_BASE: &str = "GA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIVXV";
pub const M_REAL: &str = "MA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIAAAAAAAAAAD5EJLK";
pub const FAKE_BASE: &str = "GA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3LC5XUQK";
pub const M_FAKE_STRONG: &str =
    "MA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3LC5WAAAAAAAAAPMUEJLK";
pub const C_REAL: &str = "CAFTAVL2T7COSDRTLB62FR7MCE3FXAFFZLXRIOK6QOUM34QXHRQYNRNK";
pub const W_REAL: &str = "WAFTAVL2T7COSDRTLB62FR7MCE3FXAFFZLXRIOK6QOUM34QXHRQYMAAAAAAAAAAH2IQP6";
pub const W_FAKE_STRONG: &str =
    "WAFTAVL2T7COSDRTLB62FR7MCE3FXAFFZLXRIOK6QOUM34QXHQ5XSAAAAAAAAAPITIQP6";
pub const W_FAKE_SUFFIX: &str =
    "WBBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEAAAAAAAAA4MFIQP6";
pub const M_FAKE_SUFFIX: &str =
    "MDT6BNCLMYUDOIFBBTUHTNRUMBWNSNK4ADIV4VDYUYPPW7YESFJOUAAAAAAAAA5W2EJLK";
