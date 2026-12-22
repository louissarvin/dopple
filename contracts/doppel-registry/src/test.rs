extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Temporary as _},
        Address as _, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    vec, Error, Event as _, IntoVal,
};

const START: u32 = 1_000;
const DELAY: u32 = 100;
// Testnet state-archival settings, read live on 2026-12-22.
const MIN_TEMP_TTL: u32 = 720;
const MIN_PERSISTENT_TTL: u32 = 120_960;
const MAX_ENTRY_TTL: u32 = 3_110_400;

struct Fx {
    e: Env,
    id: Address,
    admin: Address,
    attestor: Address,
}

impl Fx {
    fn new() -> Self {
        let e = Env::default();
        e.ledger().with_mut(|l| {
            l.sequence_number = START;
            l.min_temp_entry_ttl = MIN_TEMP_TTL;
            l.min_persistent_entry_ttl = MIN_PERSISTENT_TTL;
            l.max_entry_ttl = MAX_ENTRY_TTL;
        });
        let admin = Address::generate(&e);
        let attestor = Address::generate(&e);
        let id = e.register(Registry, (admin.clone(), attestor.clone(), DELAY));
        Fx {
            e,
            id,
            admin,
            attestor,
        }
    }

    fn client(&self) -> RegistryClient<'_> {
        RegistryClient::new(&self.e, &self.id)
    }

    /// Reports as `who`, authorizing exactly this invocation and nothing else.
    fn report_as(
        &self,
        who: &Address,
        addrs: &Vec<Address>,
        lifetime: u32,
        variant: u32,
    ) -> Result<(), Result<Error, soroban_sdk::InvokeError>> {
        let args = (addrs.clone(), lifetime, variant).into_val(&self.e);
        self.client()
            .mock_auths(&[MockAuth {
                address: who,
                invoke: &MockAuthInvoke {
                    contract: &self.id,
                    fn_name: "report",
                    args,
                    sub_invokes: &[],
                },
            }])
            .try_report(addrs, &lifetime, &variant)
            .map(|_| ())
            .map_err(|e| e.map(Error::from))
    }

    fn report(&self, addr: &Address, lifetime: u32) {
        let addrs = vec![&self.e, addr.clone()];
        self.report_as(&self.attestor, &addrs, lifetime, 1)
            .expect("attestor report");
    }

    fn revoke_as(&self, who: &Address, addr: &Address) -> bool {
        self.client()
            .mock_auths(&[MockAuth {
                address: who,
                invoke: &MockAuthInvoke {
                    contract: &self.id,
                    fn_name: "revoke",
                    args: (addr.clone(),).into_val(&self.e),
                    sub_invokes: &[],
                },
            }])
            .try_revoke(addr)
            .is_ok()
    }

    /// Authorizes exactly one call `fn_name(args)` on the registry by `who`.
    fn authorize(&self, who: &Address, fn_name: &str, args: soroban_sdk::Vec<soroban_sdk::Val>) {
        self.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.id,
                fn_name,
                args,
                sub_invokes: &[],
            },
        }]);
    }

    fn ttl(&self, addr: &Address) -> u32 {
        self.e.as_contract(&self.id, || {
            self.e
                .storage()
                .temporary()
                .get_ttl(&RKey::Threat(addr.clone()))
        })
    }

    fn advance(&self, ledgers: u32) {
        self.e.ledger().with_mut(|l| l.sequence_number += ledgers);
    }
}

#[test]
fn reported_address_is_listed_with_metadata() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 10_000);
    let reported = Reported {
        addr: p.clone(),
        expires: START + 10_000,
        variant: 1,
    };
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![reported.to_xdr(&fx.e, &fx.id)]
    );
    assert!(fx.client().is_listed(&p));
    let t = fx.client().threat(&p).unwrap();
    assert_eq!(
        t,
        Threat {
            expires: START + 10_000,
            first_seen: START,
            last_seen: START,
            variant: 1
        }
    );
    assert_eq!(fx.ttl(&p), 10_000);
}

#[test]
fn unreported_address_is_not_listed() {
    let fx = Fx::new();
    assert!(!fx.client().is_listed(&Address::generate(&fx.e)));
}

#[test]
fn is_listed_requires_no_auth() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 100);
    // No auth is mocked or signed here, so any require_auth inside would fail.
    assert!(fx.client().is_listed(&p));
    assert!(fx.e.auths().is_empty());
}

#[test]
fn listing_ends_after_expires_ledger() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 5_000);
    fx.advance(5_000);
    assert!(fx.client().is_listed(&p), "listed through expires");
    fx.advance(1);
    assert!(!fx.client().is_listed(&p));
    assert_eq!(fx.client().threat(&p), None);
}

#[test]
fn lifetime_is_clamped_to_max_ttl_instead_of_trapping() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    let max = fx.e.storage().max_ttl();
    assert_eq!(max, MAX_ENTRY_TTL - 1);
    fx.report(&p, u32::MAX);
    assert_eq!(fx.client().threat(&p).unwrap().expires, START + max);
    assert_eq!(fx.ttl(&p), max);
}

#[test]
fn third_party_ttl_extension_does_not_extend_listing() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 1_000);
    // Anyone can extend a temporary entry (ExtendFootprintTTLOp); emulate that.
    fx.e.as_contract(&fx.id, || {
        fx.e.storage()
            .temporary()
            .extend_ttl(&RKey::Threat(p.clone()), 50_000, 50_000)
    });
    assert_eq!(fx.ttl(&p), 50_000);
    fx.advance(1_001);
    assert!(!fx.client().is_listed(&p), "expires wins over TTL");
}

#[test]
fn expired_entry_is_gone_after_ttl_and_cannot_be_restored() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 1_000);
    fx.advance(1_001);
    let gone = fx.e.as_contract(&fx.id, || {
        !fx.e.storage().temporary().has(&RKey::Threat(p.clone()))
    });
    assert!(gone);
}

#[test]
fn rereport_keeps_first_seen_and_never_shortens_expiry() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 10_000);
    fx.advance(100);
    fx.report(&p, 500);
    let t = fx.client().threat(&p).unwrap();
    assert_eq!(t.first_seen, START);
    assert_eq!(t.last_seen, START + 100);
    assert_eq!(t.expires, START + 10_000);
    fx.report(&p, 20_000);
    assert_eq!(
        fx.client().threat(&p).unwrap().expires,
        START + 100 + 20_000
    );
}

#[test]
fn batch_report_lists_every_address() {
    let fx = Fx::new();
    let a = Address::generate(&fx.e);
    let b = Address::generate(&fx.e);
    let addrs = vec![&fx.e, a.clone(), b.clone()];
    fx.report_as(&fx.attestor, &addrs, 100, 2).unwrap();
    assert!(fx.client().is_listed(&a) && fx.client().is_listed(&b));
}

#[test]
fn report_by_non_attestor_is_rejected() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    let addrs = vec![&fx.e, p.clone()];
    let stranger = Address::generate(&fx.e);
    assert!(fx.report_as(&stranger, &addrs, 100, 1).is_err());
    assert!(fx.report_as(&fx.admin, &addrs, 100, 1).is_err());
    assert!(!fx.client().is_listed(&p));
}

#[test]
fn report_rejects_empty_oversized_and_zero_lifetime() {
    let fx = Fx::new();
    let empty: Vec<Address> = Vec::new(&fx.e);
    assert_eq!(
        fx.report_as(&fx.attestor, &empty, 100, 1),
        Err(Ok(RegistryError::EmptyBatch.into()))
    );
    let mut big = Vec::new(&fx.e);
    for _ in 0..=MAX_BATCH {
        big.push_back(Address::generate(&fx.e));
    }
    assert_eq!(
        fx.report_as(&fx.attestor, &big, 100, 1),
        Err(Ok(RegistryError::BatchTooLarge.into()))
    );
    let one = vec![&fx.e, Address::generate(&fx.e)];
    assert_eq!(
        fx.report_as(&fx.attestor, &one, 0, 1),
        Err(Ok(RegistryError::BadLifetime.into()))
    );
}

#[test]
fn admin_revoke_delists() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 10_000);
    assert!(fx.revoke_as(&fx.admin, &p));
    assert!(!fx.client().is_listed(&p));
}

#[test]
fn revoke_by_non_admin_is_rejected() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 10_000);
    assert!(!fx.revoke_as(&fx.attestor, &p));
    assert!(fx.client().is_listed(&p));
}

#[test]
fn revoke_of_unlisted_address_fails() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    let r = fx
        .client()
        .mock_auths(&[MockAuth {
            address: &fx.admin,
            invoke: &MockAuthInvoke {
                contract: &fx.id,
                fn_name: "revoke",
                args: (p.clone(),).into_val(&fx.e),
                sub_invokes: &[],
            },
        }])
        .try_revoke(&p);
    assert_eq!(r, Err(Ok(RegistryError::NotListed)));
}

#[test]
fn attestor_rotation_waits_for_delay_then_applies() {
    let fx = Fx::new();
    let next = Address::generate(&fx.e);
    fx.authorize(
        &fx.admin,
        "propose_attestor",
        (next.clone(),).into_val(&fx.e),
    );
    fx.client().propose_attestor(&next);
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![AttestorProposed {
            attestor: next.clone(),
            eta: START + DELAY
        }
        .to_xdr(&fx.e, &fx.id)]
    );
    fx.authorize(&fx.admin, "apply_attestor", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_apply_attestor(),
        Err(Ok(RegistryError::Timelocked))
    );
    assert_eq!(fx.client().attestor(), fx.attestor);

    fx.advance(DELAY);
    fx.authorize(&fx.admin, "apply_attestor", soroban_sdk::Vec::new(&fx.e));
    fx.client().apply_attestor();
    assert_eq!(fx.client().attestor(), next);
    let addrs = vec![&fx.e, Address::generate(&fx.e)];
    assert!(fx.report_as(&fx.attestor, &addrs, 100, 1).is_err());
    assert!(fx.report_as(&next, &addrs, 100, 1).is_ok());
}

#[test]
fn attestor_rotation_by_non_admin_is_rejected() {
    let fx = Fx::new();
    let next = Address::generate(&fx.e);
    fx.authorize(
        &fx.attestor,
        "propose_attestor",
        (next.clone(),).into_val(&fx.e),
    );
    assert!(fx.client().try_propose_attestor(&next).is_err());
    assert_eq!(fx.client().pending_attestor(), None);
}

#[test]
fn proposals_expire_after_their_window() {
    let fx = Fx::new();
    let next = Address::generate(&fx.e);
    fx.authorize(
        &fx.admin,
        "propose_attestor",
        (next.clone(),).into_val(&fx.e),
    );
    fx.client().propose_attestor(&next);
    fx.authorize(&fx.admin, "propose_admin", (next.clone(),).into_val(&fx.e));
    fx.client().propose_admin(&next);
    // The window is [eta, eta + delay].
    fx.advance(2 * DELAY + 1);
    fx.authorize(&fx.admin, "apply_attestor", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_apply_attestor(),
        Err(Ok(RegistryError::ProposalExpired))
    );
    fx.authorize(&next, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_accept_admin(),
        Err(Ok(RegistryError::ProposalExpired))
    );
    assert_eq!(fx.client().admin(), fx.admin);
}

#[test]
fn constructor_rejects_delay_above_maximum() {
    let e = Env::default();
    let (admin, attestor) = (Address::generate(&e), Address::generate(&e));
    let ok = e.register(Registry, (admin.clone(), attestor.clone(), MAX_DELAY));
    assert_eq!(RegistryClient::new(&e, &ok).delay(), MAX_DELAY);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        e.register(Registry, (admin, attestor, MAX_DELAY + 1))
    }));
    assert!(r.is_err());
}

#[test]
fn constructor_rejects_delay_below_minimum() {
    let e = Env::default();
    let (admin, attestor) = (Address::generate(&e), Address::generate(&e));
    let ok = e.register(Registry, (admin.clone(), attestor.clone(), MIN_DELAY));
    assert_eq!(RegistryClient::new(&e, &ok).delay(), MIN_DELAY);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        e.register(Registry, (admin, attestor, MIN_DELAY - 1))
    }));
    assert!(r.is_err());
}

#[test]
fn extend_keeps_instance_alive_without_auth() {
    let fx = Fx::new();
    fx.advance(25 * DAY);
    fx.client().extend();
    let ttl =
        fx.e.as_contract(&fx.id, || fx.e.storage().instance().get_ttl());
    assert_eq!(ttl, INSTANCE_EXTEND);
}

#[test]
fn privileged_actions_emit_events() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 100);
    fx.authorize(&fx.admin, "revoke", (p.clone(),).into_val(&fx.e));
    fx.client().revoke(&p);
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![Revoked { addr: p }.to_xdr(&fx.e, &fx.id)]
    );
    let next = Address::generate(&fx.e);
    fx.authorize(
        &fx.admin,
        "propose_attestor",
        (next.clone(),).into_val(&fx.e),
    );
    fx.client().propose_attestor(&next);
    fx.authorize(&fx.admin, "cancel_attestor", soroban_sdk::Vec::new(&fx.e));
    fx.client().cancel_attestor();
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![AttestorCancelled {
            attestor: next.clone()
        }
        .to_xdr(&fx.e, &fx.id)]
    );
    fx.authorize(
        &fx.admin,
        "propose_attestor",
        (next.clone(),).into_val(&fx.e),
    );
    fx.client().propose_attestor(&next);
    fx.advance(DELAY);
    fx.authorize(&fx.admin, "apply_attestor", soroban_sdk::Vec::new(&fx.e));
    fx.client().apply_attestor();
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![AttestorSet { attestor: next }.to_xdr(&fx.e, &fx.id)]
    );
}

#[test]
fn admin_transfer_is_two_step() {
    let fx = Fx::new();
    let next = Address::generate(&fx.e);
    fx.authorize(&fx.admin, "propose_admin", (next.clone(),).into_val(&fx.e));
    fx.client().propose_admin(&next);
    let proposed = AdminProposed {
        admin: fx.admin.clone(),
        pending: next.clone(),
        eta: START + DELAY,
    };
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![proposed.to_xdr(&fx.e, &fx.id)]
    );
    // The nominee must wait out the delay; the old admin keeps full power meanwhile.
    fx.authorize(&next, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_accept_admin(),
        Err(Ok(RegistryError::Timelocked))
    );
    assert_eq!(fx.client().admin(), fx.admin);

    fx.advance(DELAY);
    fx.authorize(&next, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    fx.client().accept_admin();
    let changed = AdminChanged {
        previous: fx.admin.clone(),
        admin: next.clone(),
    };
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![changed.to_xdr(&fx.e, &fx.id)]
    );
    assert_eq!(fx.client().admin(), next);
    assert_eq!(fx.client().pending_admin(), None);

    // The old admin lost revoke and attestor rotation.
    let p = Address::generate(&fx.e);
    fx.report(&p, 100);
    assert!(!fx.revoke_as(&fx.admin, &p));
    assert!(fx.revoke_as(&next, &p));
    let other = Address::generate(&fx.e);
    fx.authorize(
        &fx.admin,
        "propose_attestor",
        (other.clone(),).into_val(&fx.e),
    );
    assert!(fx.client().try_propose_attestor(&other).is_err());
}

#[test]
fn transfer_admin_by_non_admin_is_rejected() {
    let fx = Fx::new();
    let next = Address::generate(&fx.e);
    fx.authorize(
        &fx.attestor,
        "propose_admin",
        (next.clone(),).into_val(&fx.e),
    );
    assert!(fx.client().try_propose_admin(&next).is_err());
    assert_eq!(fx.client().pending_admin(), None);
}

#[test]
fn accept_admin_needs_the_nominee() {
    let fx = Fx::new();
    fx.authorize(&fx.admin, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_accept_admin(),
        Err(Ok(RegistryError::NoPendingAdmin))
    );
    let next = Address::generate(&fx.e);
    fx.authorize(&fx.admin, "propose_admin", (next.clone(),).into_val(&fx.e));
    fx.client().propose_admin(&next);
    fx.advance(DELAY);
    let stranger = Address::generate(&fx.e);
    fx.authorize(&stranger, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    assert!(fx.client().try_accept_admin().is_err());
    assert_eq!(fx.client().admin(), fx.admin);
}

#[test]
fn current_admin_can_cancel_a_stolen_key_handover() {
    let fx = Fx::new();
    let thief = Address::generate(&fx.e);
    fx.authorize(&fx.admin, "propose_admin", (thief.clone(),).into_val(&fx.e));
    fx.client().propose_admin(&thief);
    fx.authorize(&fx.admin, "cancel_admin", soroban_sdk::Vec::new(&fx.e));
    fx.client().cancel_admin();
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![AdminCancelled {
            pending: thief.clone()
        }
        .to_xdr(&fx.e, &fx.id)]
    );
    fx.advance(DELAY);
    fx.authorize(&thief, "accept_admin", soroban_sdk::Vec::new(&fx.e));
    assert_eq!(
        fx.client().try_accept_admin(),
        Err(Ok(RegistryError::NoPendingAdmin))
    );
}

#[test]
fn pause_hides_every_listing_until_unpause() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 10_000);
    fx.authorize(&fx.admin, "pause", soroban_sdk::Vec::new(&fx.e));
    fx.client().pause();
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![PauseSet { paused: true }.to_xdr(&fx.e, &fx.id)]
    );
    assert!(fx.client().is_paused());
    assert!(!fx.client().is_listed(&p));
    assert_eq!(fx.client().threat(&p), None);

    fx.authorize(&fx.admin, "unpause", soroban_sdk::Vec::new(&fx.e));
    fx.client().unpause();
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![PauseSet { paused: false }.to_xdr(&fx.e, &fx.id)]
    );
    assert!(fx.client().is_listed(&p));
}

#[test]
fn pause_by_non_admin_is_rejected() {
    let fx = Fx::new();
    fx.authorize(&fx.attestor, "pause", soroban_sdk::Vec::new(&fx.e));
    assert!(fx.client().try_pause().is_err());
    assert!(!fx.client().is_paused());
}

#[test]
fn revoke_batch_delists_listed_addresses_and_skips_others() {
    let fx = Fx::new();
    let (a, b, c) = (
        Address::generate(&fx.e),
        Address::generate(&fx.e),
        Address::generate(&fx.e),
    );
    fx.report(&a, 1_000);
    fx.report(&b, 1_000);
    let addrs = vec![&fx.e, a.clone(), b.clone(), c.clone()];
    fx.authorize(&fx.admin, "revoke_batch", (addrs.clone(),).into_val(&fx.e));
    assert_eq!(fx.client().revoke_batch(&addrs), 2);
    assert_eq!(
        fx.e.events().all().filter_by_contract(&fx.id),
        std::vec![
            Revoked { addr: a.clone() }.to_xdr(&fx.e, &fx.id),
            Revoked { addr: b.clone() }.to_xdr(&fx.e, &fx.id)
        ]
    );
    assert!(!fx.client().is_listed(&a) && !fx.client().is_listed(&b));
}

#[test]
fn revoke_batch_is_admin_only_and_bounded() {
    let fx = Fx::new();
    let p = Address::generate(&fx.e);
    fx.report(&p, 1_000);
    let one = vec![&fx.e, p.clone()];
    fx.authorize(&fx.attestor, "revoke_batch", (one.clone(),).into_val(&fx.e));
    assert!(fx.client().try_revoke_batch(&one).is_err());
    assert!(fx.client().is_listed(&p));
    let empty: Vec<Address> = Vec::new(&fx.e);
    fx.authorize(&fx.admin, "revoke_batch", (empty.clone(),).into_val(&fx.e));
    assert_eq!(
        fx.client().try_revoke_batch(&empty),
        Err(Ok(RegistryError::EmptyBatch))
    );
    let mut big = Vec::new(&fx.e);
    for _ in 0..=MAX_BATCH {
        big.push_back(Address::generate(&fx.e));
    }
    fx.authorize(&fx.admin, "revoke_batch", (big.clone(),).into_val(&fx.e));
    assert_eq!(
        fx.client().try_revoke_batch(&big),
        Err(Ok(RegistryError::BatchTooLarge))
    );
}

mod props {
    use super::*;
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(64))]

        /// Re-reporting never lowers `expires`, whatever the lifetimes and ledger gaps.
        #[test]
        fn expires_never_decreases_on_rereport(
            steps in proptest::collection::vec((0u32..50_000, 1u32..=u32::MAX), 1..8)
        ) {
            let fx = Fx::new();
            let p = Address::generate(&fx.e);
            let max = fx.e.storage().max_ttl();
            let mut last = 0u32;
            for (gap, lifetime) in steps {
                fx.advance(gap);
                fx.report(&p, lifetime);
                let seq = fx.e.ledger().sequence();
                let expires = fx.e.as_contract(&fx.id, || {
                    fx.e.storage()
                        .temporary()
                        .get::<_, Threat>(&RKey::Threat(p.clone()))
                        .expect("just reported")
                        .expires
                });
                prop_assert!(expires >= last);
                prop_assert!(expires >= seq + lifetime.min(max));
                prop_assert!(fx.client().is_listed(&p));
                last = expires;
            }
        }
    }
}
