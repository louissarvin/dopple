#![no_std]
//! Lookalike Stellar address matcher shared by the Doppel contracts.
//!
//! Mirrors `packages/check` (both run `packages/check/vectors.json`):
//! - STRONG: same kind, not equal, shared prefix >= 4 and shared suffix >= 4 strkey chars.
//! - SUFFIX: same kind, not equal, shared suffix >= 4 strkey chars.
//!
//! The prefix count includes the kind char (`G`, `C`, `M`, `W`).

use soroban_sdk::{Address, BytesN, Env, MuxedAddress, String};

/// Leading strkey chars in a fingerprint.
pub const HEAD: usize = 4;
/// Trailing strkey chars in a fingerprint.
pub const TAIL: usize = 4;
/// Strkey length of `G` and `C` addresses.
pub const PLAIN_LEN: usize = 56;
/// Strkey length of `M` and `W` muxed addresses.
pub const MUXED_LEN: usize = 69;

/// Lookalike tier of a pair of distinct addresses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Shared prefix and suffix (4+4).
    Strong,
    /// Shared suffix only.
    Suffix,
}

/// Number of leading bytes `a` and `b` share.
pub fn shared_prefix(a: &[u8], b: &[u8]) -> usize {
    a.iter().zip(b).take_while(|(x, y)| x == y).count()
}

/// Number of trailing bytes `a` and `b` share.
pub fn shared_suffix(a: &[u8], b: &[u8]) -> usize {
    a.iter()
        .rev()
        .zip(b.iter().rev())
        .take_while(|(x, y)| x == y)
        .count()
}

/// Classifies two strkeys. `None` for equal strkeys, different kinds, or no lookalike.
pub fn classify(a: &[u8], b: &[u8]) -> Option<Verdict> {
    if a.len() != b.len() || a.is_empty() || a[0] != b[0] || a == b {
        return None;
    }
    let pre = shared_prefix(a, b);
    let suf = shared_suffix(a, b);
    if pre >= HEAD && suf >= TAIL {
        Some(Verdict::Strong)
    } else if suf >= TAIL {
        Some(Verdict::Suffix)
    } else {
        None
    }
}

/// Fingerprints of one strkey, used as storage key parts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Prints {
    /// First strkey char (`G`, `C`, `M` or `W`) as a number, so SUFFIX keys stay within one kind.
    pub kind: u32,
    /// First 4 + last 4 strkey chars. Equal fingerprints of distinct same-length keys mean STRONG.
    pub fp: BytesN<8>,
    /// Last 4 strkey chars. Equal suffixes of distinct same-kind keys mean SUFFIX.
    pub suf: BytesN<4>,
}

/// Fingerprints of a raw strkey. `None` unless it is a 56 or 69 char strkey.
pub fn prints_of_strkey(env: &Env, s: &String) -> Option<Prints> {
    let len = s.len() as usize;
    if len != PLAIN_LEN && len != MUXED_LEN {
        return None;
    }
    let mut buf = [0u8; MUXED_LEN];
    s.copy_into_slice(&mut buf[..len]);
    let k = &buf[..len];
    let mut fp = [0u8; HEAD + TAIL];
    fp[..HEAD].copy_from_slice(&k[..HEAD]);
    fp[HEAD..].copy_from_slice(&k[len - TAIL..]);
    let mut suf = [0u8; TAIL];
    suf.copy_from_slice(&k[len - TAIL..]);
    Some(Prints {
        kind: u32::from(k[0]),
        fp: BytesN::from_array(env, &fp),
        suf: BytesN::from_array(env, &suf),
    })
}

/// Fingerprints of a `G` or `C` address (one host strkey call).
pub fn prints(a: &Address) -> Prints {
    // Address strkeys are always 56 chars, so this cannot fail.
    prints_of_strkey(a.env(), &a.to_string()).expect("address strkey is 56 chars")
}

/// Fingerprints of the full `M`/`W` strkey, or `None` for a plain `G`/`C` destination.
pub fn muxed_prints(m: &MuxedAddress) -> Option<Prints> {
    m.id()?;
    prints_of_strkey(m.env(), &m.to_strkey())
}

/// First 4 + last 4 strkey chars of an address.
pub fn fp(a: &Address) -> BytesN<8> {
    prints(a).fp
}

/// Last 4 strkey chars of an address.
pub fn suf(a: &Address) -> BytesN<4> {
    prints(a).suf
}

/// First 4 + last 4 chars of a muxed strkey, `None` when not muxed.
pub fn fp_muxed(m: &MuxedAddress) -> Option<BytesN<8>> {
    muxed_prints(m).map(|p| p.fp)
}

/// Last 4 chars of a muxed strkey, `None` when not muxed.
pub fn suf_muxed(m: &MuxedAddress) -> Option<BytesN<4>> {
    muxed_prints(m).map(|p| p.suf)
}
