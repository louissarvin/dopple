#![no_std]
//! Doppel threat registry: destinations seen in address-poisoning campaigns.
//!
//! Entries live in temporary storage so an expired threat can never be restored (archived
//! persistent entries are auto-restored by simulation). Each entry also carries an explicit
//! `expires` ledger, because anyone can extend a temporary entry's TTL.
//!
//! Attestor rotation and admin handover wait `delay` ledgers (fixed at deployment, at least
//! `MIN_DELAY`) and expire `delay` ledgers after that. `pause` is instant for emergencies.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, Vec,
};

// SEP-49 binary version.
soroban_sdk::contractmeta!(key = "binver", val = "0.2.0");

/// Max addresses per `report` call, keeps one call well inside the footprint limits.
pub const MAX_BATCH: u32 = 50;
const DAY: u32 = 17_280;
const INSTANCE_THRESHOLD: u32 = 7 * DAY;
const INSTANCE_EXTEND: u32 = 30 * DAY;
/// Smallest accepted `delay`, in ledgers (about 50 s). Canonical deployments use 17,280.
pub const MIN_DELAY: u32 = 10;
/// Largest accepted `delay` (about 31 days), so a proposal can always execute.
pub const MAX_DELAY: u32 = 535_680;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RKey {
    Admin,
    PendingAdmin,
    Attestor,
    PendingAttestor,
    Delay,
    Paused,
    Threat(Address),
}

/// A listed destination.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Threat {
    /// Last ledger (inclusive) on which the address counts as listed.
    pub expires: u32,
    pub first_seen: u32,
    pub last_seen: u32,
    /// Detector-defined campaign variant (for example STRONG, SUFFIX, MUXED).
    pub variant: u32,
}

/// A key change waiting for its delay.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pending {
    pub addr: Address,
    /// First ledger at which it can be applied; it expires `delay` ledgers later.
    pub eta: u32,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RegistryError {
    /// Report or revoke with no addresses.
    EmptyBatch = 1,
    /// More addresses than allowed in one call.
    BatchTooLarge = 2,
    /// Report with a lifetime of zero ledgers.
    BadLifetime = 3,
    /// Revoke of an address that is not listed.
    NotListed = 4,
    /// Accept or cancel an admin handover when none is proposed.
    NoPendingAdmin = 5,
    /// Apply or cancel an attestor rotation when none is proposed.
    NoPendingChange = 6,
    /// The proposal's delay has not passed yet.
    Timelocked = 7,
    /// The proposal's execution window has passed.
    ProposalExpired = 8,
    /// The constructor's delay is below the minimum.
    DelayTooShort = 9,
    /// The constructor's delay is above the maximum.
    DelayTooLong = 10,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reported {
    #[topic]
    pub addr: Address,
    pub expires: u32,
    pub variant: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Revoked {
    #[topic]
    pub addr: Address,
}

/// `paused: true` makes `is_listed` false for everyone (fails open: blocking is the harm).
#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PauseSet {
    pub paused: bool,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Configured {
    pub admin: Address,
    pub attestor: Address,
    pub delay: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttestorProposed {
    pub attestor: Address,
    pub eta: u32,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttestorCancelled {
    pub attestor: Address,
}

#[contractevent]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttestorSet {
    pub attestor: Address,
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
pub struct AdminChanged {
    pub previous: Address,
    pub admin: Address,
}

#[contract]
pub struct Registry;

#[contractimpl]
impl Registry {
    /// `delay` (ledgers, `MIN_DELAY..=MAX_DELAY`) is immutable.
    pub fn __constructor(e: Env, admin: Address, attestor: Address, delay: u32) {
        if delay < MIN_DELAY {
            panic_with_error!(&e, RegistryError::DelayTooShort);
        }
        if delay > MAX_DELAY {
            panic_with_error!(&e, RegistryError::DelayTooLong);
        }
        let inst = e.storage().instance();
        inst.set(&RKey::Admin, &admin);
        inst.set(&RKey::Attestor, &attestor);
        inst.set(&RKey::Delay, &delay);
        extend_instance(&e);
        Configured {
            admin,
            attestor,
            delay,
        }
        .publish(&e);
    }

    /// Lists `addrs` for `lifetime` ledgers (clamped to the network max TTL). Attestor only.
    /// Re-reporting never shortens an existing listing.
    pub fn report(
        e: Env,
        addrs: Vec<Address>,
        lifetime: u32,
        variant: u32,
    ) -> Result<(), RegistryError> {
        Self::attestor(e.clone()).require_auth();
        if addrs.is_empty() {
            return Err(RegistryError::EmptyBatch);
        }
        if addrs.len() > MAX_BATCH {
            return Err(RegistryError::BatchTooLarge);
        }
        if lifetime == 0 {
            return Err(RegistryError::BadLifetime);
        }
        let seq = e.ledger().sequence();
        let max = e.storage().max_ttl();
        // Temporary extend_ttl traps above the network max, so the clamp is mandatory.
        let ttl = lifetime.min(max);
        let store = e.storage().temporary();
        for addr in addrs.iter() {
            let key = RKey::Threat(addr.clone());
            let prev: Option<Threat> = store.get(&key);
            let expires = prev
                .as_ref()
                .map_or(0, |p| p.expires)
                .max(seq.saturating_add(ttl));
            let threat = Threat {
                expires,
                first_seen: prev.map_or(seq, |p| p.first_seen),
                last_seen: seq,
                variant,
            };
            store.set(&key, &threat);
            let live = (expires - seq).min(max);
            store.extend_ttl(&key, live, live);
            Reported {
                addr,
                expires,
                variant,
            }
            .publish(&e);
        }
        extend_instance(&e);
        Ok(())
    }

    /// Delists `addr` before it expires. Admin only.
    pub fn revoke(e: Env, addr: Address) -> Result<(), RegistryError> {
        Self::admin(e.clone()).require_auth();
        let key = RKey::Threat(addr.clone());
        if !e.storage().temporary().has(&key) {
            return Err(RegistryError::NotListed);
        }
        e.storage().temporary().remove(&key);
        Revoked { addr }.publish(&e);
        Ok(())
    }

    /// Delists up to `MAX_BATCH` addresses, skipping ones not listed. Returns how many were
    /// removed. Admin only.
    pub fn revoke_batch(e: Env, addrs: Vec<Address>) -> Result<u32, RegistryError> {
        Self::admin(e.clone()).require_auth();
        if addrs.is_empty() {
            return Err(RegistryError::EmptyBatch);
        }
        if addrs.len() > MAX_BATCH {
            return Err(RegistryError::BatchTooLarge);
        }
        let store = e.storage().temporary();
        let mut removed = 0u32;
        for addr in addrs.iter() {
            let key = RKey::Threat(addr.clone());
            if store.has(&key) {
                store.remove(&key);
                removed += 1;
                Revoked { addr }.publish(&e);
            }
        }
        Ok(removed)
    }

    /// Emergency switch for a leaked attestor key: while paused nothing is listed. Admin only.
    pub fn pause(e: Env) {
        Self::set_paused(&e, true);
    }

    /// Ends a pause; listings that have not expired count again. Admin only.
    pub fn unpause(e: Env) {
        Self::set_paused(&e, false);
    }

    pub fn is_paused(e: Env) -> bool {
        e.storage().instance().get(&RKey::Paused).unwrap_or(false)
    }

    /// True while `addr` is listed. Read-only and auth-free: the policy calls it from
    /// inside `__check_auth`, where any `require_auth` would re-enter the account.
    pub fn is_listed(e: Env, addr: Address) -> bool {
        Self::threat(e, addr).is_some()
    }

    /// The live listing for `addr`, if any. `None` while paused.
    pub fn threat(e: Env, addr: Address) -> Option<Threat> {
        if Self::is_paused(e.clone()) {
            return None;
        }
        let seq = e.ledger().sequence();
        e.storage()
            .temporary()
            .get::<_, Threat>(&RKey::Threat(addr))
            .filter(|t| seq <= t.expires)
    }

    /// Nominates a new attestor, applied after `delay` ledgers. Admin only. Delayed so the
    /// admin's power to list addresses (by rotating to its own key) is visible in advance.
    pub fn propose_attestor(e: Env, attestor: Address) {
        Self::admin(e.clone()).require_auth();
        let eta = eta(&e);
        let pending = Pending {
            addr: attestor.clone(),
            eta,
        };
        e.storage().instance().set(&RKey::PendingAttestor, &pending);
        AttestorProposed { attestor, eta }.publish(&e);
    }

    /// Applies the nominated attestor inside its window. Admin only.
    pub fn apply_attestor(e: Env) -> Result<(), RegistryError> {
        Self::admin(e.clone()).require_auth();
        let pending: Pending = e
            .storage()
            .instance()
            .get(&RKey::PendingAttestor)
            .ok_or(RegistryError::NoPendingChange)?;
        ready(&e, pending.eta)?;
        e.storage().instance().set(&RKey::Attestor, &pending.addr);
        e.storage().instance().remove(&RKey::PendingAttestor);
        AttestorSet {
            attestor: pending.addr,
        }
        .publish(&e);
        Ok(())
    }

    /// Drops an attestor nomination. Admin only.
    pub fn cancel_attestor(e: Env) -> Result<(), RegistryError> {
        Self::admin(e.clone()).require_auth();
        let pending: Pending = e
            .storage()
            .instance()
            .get(&RKey::PendingAttestor)
            .ok_or(RegistryError::NoPendingChange)?;
        e.storage().instance().remove(&RKey::PendingAttestor);
        AttestorCancelled {
            attestor: pending.addr,
        }
        .publish(&e);
        Ok(())
    }

    pub fn pending_attestor(e: Env) -> Option<Pending> {
        e.storage().instance().get(&RKey::PendingAttestor)
    }

    /// Step 1 of an admin handover: the current admin nominates `pending`, who can accept only
    /// after `delay` ledgers. A later call replaces the nomination.
    pub fn propose_admin(e: Env, pending: Address) {
        let admin = Self::admin(e.clone());
        admin.require_auth();
        let eta = eta(&e);
        let next = Pending {
            addr: pending.clone(),
            eta,
        };
        e.storage().instance().set(&RKey::PendingAdmin, &next);
        AdminProposed {
            admin,
            pending,
            eta,
        }
        .publish(&e);
    }

    /// Step 2: the nominee accepts inside its window, proving it controls the new key.
    pub fn accept_admin(e: Env) -> Result<(), RegistryError> {
        let pending: Pending = e
            .storage()
            .instance()
            .get(&RKey::PendingAdmin)
            .ok_or(RegistryError::NoPendingAdmin)?;
        pending.addr.require_auth();
        ready(&e, pending.eta)?;
        let previous = Self::admin(e.clone());
        e.storage().instance().set(&RKey::Admin, &pending.addr);
        e.storage().instance().remove(&RKey::PendingAdmin);
        AdminChanged {
            previous,
            admin: pending.addr,
        }
        .publish(&e);
        Ok(())
    }

    /// The current admin drops a nomination before it is accepted.
    pub fn cancel_admin(e: Env) -> Result<(), RegistryError> {
        Self::admin(e.clone()).require_auth();
        let pending: Pending = e
            .storage()
            .instance()
            .get(&RKey::PendingAdmin)
            .ok_or(RegistryError::NoPendingAdmin)?;
        e.storage().instance().remove(&RKey::PendingAdmin);
        AdminCancelled {
            pending: pending.addr,
        }
        .publish(&e);
        Ok(())
    }

    pub fn pending_admin(e: Env) -> Option<Pending> {
        e.storage().instance().get(&RKey::PendingAdmin)
    }

    pub fn delay(e: Env) -> u32 {
        e.storage()
            .instance()
            .get(&RKey::Delay)
            .expect("delay set in constructor")
    }

    pub fn admin(e: Env) -> Address {
        e.storage()
            .instance()
            .get(&RKey::Admin)
            .expect("admin set in constructor")
    }

    pub fn attestor(e: Env) -> Address {
        e.storage()
            .instance()
            .get(&RKey::Attestor)
            .expect("attestor set in constructor")
    }

    /// Instance TTL keepalive, callable by anyone.
    pub fn extend(e: Env) {
        extend_instance(&e);
    }
}

impl Registry {
    fn set_paused(e: &Env, paused: bool) {
        Self::admin(e.clone()).require_auth();
        e.storage().instance().set(&RKey::Paused, &paused);
        PauseSet { paused }.publish(e);
    }
}

/// First ledger at which a change proposed now can be applied.
fn eta(e: &Env) -> u32 {
    e.ledger()
        .sequence()
        .saturating_add(Registry::delay(e.clone()))
}

/// A change applies from `eta` through `eta + delay`, then expires.
fn ready(e: &Env, eta: u32) -> Result<(), RegistryError> {
    let now = e.ledger().sequence();
    if now < eta {
        return Err(RegistryError::Timelocked);
    }
    if now > eta.saturating_add(Registry::delay(e.clone())) {
        return Err(RegistryError::ProposalExpired);
    }
    Ok(())
}

fn extend_instance(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(INSTANCE_THRESHOLD, INSTANCE_EXTEND);
}

#[cfg(test)]
mod test;
