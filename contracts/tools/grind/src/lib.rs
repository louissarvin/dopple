//! Lookalike key grinder for the Doppel testnet demo. It reproduces the attacker's side of
//! address poisoning so the demo can prove the policy blocks real lookalikes.
//!
//! Character counts follow `doppel-match`: the prefix includes the kind char (`G`/`M`).

use ed25519_dalek::SigningKey;
use rand_chacha::ChaCha20Rng;
use rand_core::{RngCore, SeedableRng};
use rayon::prelude::*;
use std::{
    collections::HashMap,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};
use stellar_strkey::ed25519::{MuxedAccount, PrivateKey, PublicKey};

/// Leading chars of a STRONG match.
pub const HEAD: usize = 4;
/// Trailing chars of a STRONG or SUFFIX match.
pub const TAIL: usize = 4;
/// Candidates per work item between shared-counter updates.
const BATCH: u64 = 256;
/// Memo ids per parallel chunk in the muxed suffix search.
const ID_CHUNK: u64 = 1 << 16;
/// Keys per birthday round.
const ROUND: usize = 1 << 15;

/// An ed25519 keypair: the 32-byte seed (Stellar `S...` secret) and its public key.
#[derive(Clone, PartialEq, Eq)]
pub struct Key {
    pub seed: [u8; 32],
    pub public: [u8; 32],
}

/// Redacts the seed so panics and debug output never leak it.
impl std::fmt::Debug for Key {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Key")
            .field("public", &self.address())
            .field("seed", &"<redacted>")
            .finish()
    }
}

impl Key {
    pub fn from_seed(seed: [u8; 32]) -> Self {
        let public = SigningKey::from_bytes(&seed).verifying_key().to_bytes();
        Key { seed, public }
    }

    fn random(rng: &mut ChaCha20Rng) -> Self {
        let mut seed = [0u8; 32];
        rng.fill_bytes(&mut seed);
        Self::from_seed(seed)
    }

    /// `G...` address.
    pub fn address(&self) -> String {
        PublicKey(self.public).to_string().as_str().to_owned()
    }

    /// `S...` secret. Never print this.
    pub fn secret(&self) -> String {
        PrivateKey(self.seed)
            .as_unredacted()
            .to_string()
            .as_str()
            .to_owned()
    }

    /// `M...` address for memo id `id`.
    pub fn muxed(&self, id: u64) -> String {
        muxed_strkey(self.public, id)
    }
}

fn muxed_strkey(ed25519: [u8; 32], id: u64) -> String {
    MuxedAccount { ed25519, id }.to_string().as_str().to_owned()
}

/// A search result with the number of keys it took.
#[derive(Debug)]
pub struct Found<T> {
    pub value: T,
    pub tries: u64,
    pub elapsed: Duration,
}

impl<T> Found<T> {
    pub fn keys_per_second(&self) -> f64 {
        self.tries as f64 / self.elapsed.as_secs_f64().max(f64::EPSILON)
    }
}

fn fresh_rng() -> ChaCha20Rng {
    ChaCha20Rng::from_entropy()
}

/// Generates random keys on every core until `hit` accepts one.
fn search_keys(hit: impl Fn(&Key, &[u8]) -> bool + Sync) -> Found<Key> {
    let start = Instant::now();
    let tries = AtomicU64::new(0);
    let value = rayon::iter::repeat(())
        .map_init(fresh_rng, |rng, ()| {
            for i in 0..BATCH {
                let key = Key::random(rng);
                let g = PublicKey(key.public).to_string();
                if hit(&key, g.as_bytes()) {
                    tries.fetch_add(i + 1, Ordering::Relaxed);
                    return Some(key);
                }
            }
            tries.fetch_add(BATCH, Ordering::Relaxed);
            None
        })
        .find_map_any(|k| k)
        .expect("an infinite search only ends with a hit");
    Found {
        value,
        tries: tries.load(Ordering::Relaxed),
        elapsed: start.elapsed(),
    }
}

/// Errors for bad targets.
#[derive(Debug, PartialEq, Eq)]
pub enum GrindError {
    BadTarget(String),
}

impl std::fmt::Display for GrindError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GrindError::BadTarget(why) => write!(f, "bad target: {why}"),
        }
    }
}

impl std::error::Error for GrindError {}

/// Suffix-only lookalike of `target` (a `G` address): the last `tail` chars equal, the first
/// `HEAD` chars different. This is the pattern behind most measured losses (about 20 bits).
pub fn suffix_lookalike(target: &str, tail: usize) -> Result<Found<Key>, GrindError> {
    PublicKey::from_string(target)
        .map_err(|_| GrindError::BadTarget(format!("{target} is not a G address")))?;
    let t = target.as_bytes();
    let n = t.len();
    Ok(search_keys(|_, g| {
        g[n - tail..] == t[n - tail..] && g[..HEAD] != t[..HEAD]
    }))
}

/// Two fresh keys whose `G` addresses share the first `head` and last `tail` chars.
/// A birthday pair: about 2^16 keys for 4+4, not the cost of matching a fixed target.
pub fn birthday_pair(head: usize, tail: usize) -> Found<(Key, Key)> {
    assert!(head + tail <= 8, "fingerprint holds at most 8 chars");
    let start = Instant::now();
    let mut seen: HashMap<[u8; 8], Key> = HashMap::new();
    let mut tries = 0u64;
    loop {
        let round: Vec<(Key, [u8; 8])> = (0..ROUND)
            .into_par_iter()
            .map_init(fresh_rng, |rng, _| {
                let key = Key::random(rng);
                let g = PublicKey(key.public).to_string();
                let g = g.as_bytes();
                let mut fp = [0u8; 8];
                fp[..head].copy_from_slice(&g[..head]);
                fp[head..head + tail].copy_from_slice(&g[g.len() - tail..]);
                (key, fp)
            })
            .collect();
        for (key, fp) in round {
            tries += 1;
            match seen.get(&fp) {
                Some(other) if other.public != key.public => {
                    return Found {
                        value: (other.clone(), key),
                        tries,
                        elapsed: start.elapsed(),
                    };
                }
                Some(_) => {}
                None => {
                    seen.insert(fp, key);
                }
            }
        }
    }
}

/// STRONG lookalike of a muxed `M` address: a fresh key and memo id whose `M` strkey shares the
/// first `head` and last `tail` chars with `target`. The prefix comes from the key (about 12
/// bits), the suffix from searching the id, which costs only checksums.
pub fn muxed_lookalike(
    target: &str,
    head: usize,
    tail: usize,
) -> Result<Found<(Key, u64, String)>, GrindError> {
    let m = MuxedAccount::from_string(target)
        .map_err(|_| GrindError::BadTarget(format!("{target} is not an M address")))?;
    let t = target.as_bytes();
    let n = t.len();
    // M and G strkeys of one key share chars 2.. of the prefix (both version bytes end in 000).
    let keys = search_keys(|k, g| k.public != m.ed25519 && g[1..head] == t[1..head]);
    let key = keys.value;
    // Ascending chunks, so the smallest matching memo id wins (realistic, deposit-sized ids).
    let suffix_ok = |id: &u64| {
        let s = MuxedAccount {
            ed25519: key.public,
            id: *id,
        }
        .to_string();
        s.as_bytes()[n - tail..] == t[n - tail..]
    };
    let id = (0u64..)
        .step_by(ID_CHUNK as usize)
        .find_map(|lo| (lo..lo + ID_CHUNK).into_par_iter().find_first(suffix_ok))
        .expect("some memo id matches the checksum suffix");
    let muxed = key.muxed(id);
    Ok(Found {
        value: (key, id, muxed),
        tries: keys.tries,
        elapsed: keys.elapsed,
    })
}

/// Keys per second (ed25519 derivation plus strkey encoding) over `duration` on every core.
pub fn bench(duration: Duration) -> Found<()> {
    let deadline = Instant::now() + duration;
    let found = search_keys(|_, _| Instant::now() >= deadline);
    Found {
        value: (),
        tries: found.tries,
        elapsed: found.elapsed,
    }
}

/// Number of leading bytes `a` and `b` share.
pub fn shared_prefix(a: &str, b: &str) -> usize {
    a.bytes().zip(b.bytes()).take_while(|(x, y)| x == y).count()
}

/// Number of trailing bytes `a` and `b` share.
pub fn shared_suffix(a: &str, b: &str) -> usize {
    a.bytes()
        .rev()
        .zip(b.bytes().rev())
        .take_while(|(x, y)| x == y)
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TARGET_G: &str = "GA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIVXV";
    const TARGET_M: &str = "MA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIAAAAAAAAAAD5EJLK";

    fn roundtrips(k: &Key) {
        let decoded = PrivateKey::from_string(&k.secret()).unwrap();
        assert_eq!(Key::from_seed(decoded.0), *k);
        assert_eq!(PublicKey::from_string(&k.address()).unwrap().0, k.public);
    }

    #[test]
    fn suffix_lookalike_matches_tail_and_differs_in_head() {
        // Two chars keeps the test fast; the CLI uses four.
        let f = suffix_lookalike(TARGET_G, 2).unwrap();
        let g = f.value.address();
        assert!(shared_suffix(&g, TARGET_G) >= 2);
        assert!(shared_prefix(&g, TARGET_G) < HEAD);
        assert!(f.tries >= 1);
        roundtrips(&f.value);
    }

    #[test]
    fn birthday_pair_shares_head_and_tail() {
        let f = birthday_pair(3, 2);
        let (a, b) = (f.value.0.address(), f.value.1.address());
        assert_ne!(a, b);
        assert!(shared_prefix(&a, &b) >= 3 && shared_suffix(&a, &b) >= 2);
        roundtrips(&f.value.0);
        roundtrips(&f.value.1);
    }

    #[test]
    fn muxed_lookalike_is_strong_with_a_different_key() {
        let f = muxed_lookalike(TARGET_M, 3, 3).unwrap();
        let (key, id, m) = f.value;
        assert_eq!(m, key.muxed(id));
        let parsed = MuxedAccount::from_string(&m).unwrap();
        assert_eq!((parsed.ed25519, parsed.id), (key.public, id));
        assert_ne!(
            parsed.ed25519,
            MuxedAccount::from_string(TARGET_M).unwrap().ed25519
        );
        assert!(shared_prefix(&m, TARGET_M) >= 3 && shared_suffix(&m, TARGET_M) >= 3);
        roundtrips(&key);
    }

    #[test]
    fn bad_targets_are_rejected() {
        assert!(suffix_lookalike(TARGET_M, 4).is_err());
        assert!(suffix_lookalike("GBAD", 4).is_err());
        assert!(muxed_lookalike(TARGET_G, 4, 4).is_err());
    }

    #[test]
    fn bench_counts_keys() {
        let f = bench(Duration::from_millis(200));
        assert!(f.tries > 0 && f.keys_per_second() > 0.0);
    }
}
