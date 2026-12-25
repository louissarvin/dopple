//! Hand-copied from OpenZeppelin stellar-contracts v0.8.0 (MIT),
//! `packages/accounts/src/smart_account/storage.rs`. The OZ crates pin soroban-sdk 28, and these
//! contracts need sdk 30 for CAP-84 muxed contract (W) addresses. Field names must match:
//! the account passes these to the policy as ScVal maps.

use soroban_sdk::{contracttype, Address, Bytes, BytesN, String, Vec};

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Signer {
    Delegated(Address),
    External(Address, Bytes),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContextRuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContextRule {
    pub id: u32,
    pub context_type: ContextRuleType,
    pub name: String,
    pub signers: Vec<Signer>,
    pub signer_ids: Vec<u32>,
    pub policies: Vec<Address>,
    pub policy_ids: Vec<u32>,
    pub valid_until: Option<u32>,
}
