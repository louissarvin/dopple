//! Property tests for the matcher over valid `G` strkeys built with stellar-strkey.

use doppel_match::{classify, prints, shared_suffix, Verdict};
use proptest::prelude::*;
use soroban_sdk::{Address, Env};
use stellar_strkey::ed25519::PublicKey;

const G_VERSION: u8 = 6 << 3;

fn strkey(key: [u8; 32]) -> String {
    PublicKey(key).to_string().as_str().to_owned()
}

/// CRC16-XMODEM, the strkey checksum.
fn crc16(data: &[u8]) -> u16 {
    let mut crc = 0u16;
    for &b in data {
        crc ^= u16::from(b) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x1021
            } else {
                crc << 1
            };
        }
    }
    crc
}

fn crc_of_key(key: &[u8; 32]) -> u16 {
    let mut msg = [0u8; 33];
    msg[0] = G_VERSION;
    msg[1..].copy_from_slice(key);
    crc16(&msg)
}

/// Copy of `key` with bytes 2..=28 xored by `delta`, then bytes 29..=30 chosen so the checksum is
/// unchanged. The first 4 chars cover key bits 0..11 and the last 4 cover bits 252..255 plus the
/// checksum, so both stay equal while the middle differs.
fn middle_changed(key: [u8; 32], delta: [u8; 27]) -> [u8; 32] {
    let mut out = key;
    for (i, d) in delta.iter().enumerate() {
        out[2 + i] ^= d;
    }
    let target = crc_of_key(&key);
    for fix in 0..=u16::MAX {
        let [hi, lo] = fix.to_be_bytes();
        let mut cand = out;
        cand[29] ^= hi;
        cand[30] ^= lo;
        if crc_of_key(&cand) == target {
            return cand;
        }
    }
    unreachable!("two free bytes always reach any CRC16 value")
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn middle_changes_keep_a_strong_match(key in any::<[u8; 32]>(), delta in any::<[u8; 27]>()) {
        prop_assume!(delta.iter().any(|d| *d != 0));
        let (a, b) = (strkey(key), strkey(middle_changed(key, delta)));
        prop_assert_ne!(&a, &b);
        prop_assert_eq!(&a[..4], &b[..4]);
        prop_assert_eq!(&a[52..], &b[52..]);
        prop_assert_eq!(classify(a.as_bytes(), b.as_bytes()), Some(Verdict::Strong));
        // The host accepts both as valid strkeys and the fingerprints agree.
        let e = Env::default();
        let (pa, pb) = (prints(&Address::from_str(&e, &a)), prints(&Address::from_str(&e, &b)));
        prop_assert_eq!(pa.fp, pb.fp);
    }

    #[test]
    fn an_address_never_matches_itself(key in any::<[u8; 32]>()) {
        let a = strkey(key);
        prop_assert_eq!(classify(a.as_bytes(), a.as_bytes()), None);
    }

    #[test]
    fn short_suffix_is_never_a_match(
        key in any::<[u8; 32]>(),
        keep in 0usize..32,
        tail in any::<[u8; 32]>(),
    ) {
        // Share up to `keep` leading key bytes, so long shared prefixes are covered too.
        let mut other = key;
        other[keep..].copy_from_slice(&tail[keep..]);
        let (a, b) = (strkey(key), strkey(other));
        prop_assume!(shared_suffix(a.as_bytes(), b.as_bytes()) < 4);
        prop_assert_eq!(classify(a.as_bytes(), b.as_bytes()), None);
    }
}
