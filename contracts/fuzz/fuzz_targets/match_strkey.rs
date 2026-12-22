//! doppel-match: classification is total and symmetric, and fingerprints are exact strkey
//! slices, for raw bytes and for valid G and M strkeys.
#![no_main]

use arbitrary::Arbitrary;
use doppel_match::{classify, muxed_prints, prints, prints_of_strkey, HEAD, TAIL};
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{Address, Env, MuxedAddress, String};
use stellar_strkey::ed25519::{MuxedAccount, PublicKey};

#[derive(Arbitrary, Debug)]
struct Input {
    a: Vec<u8>,
    b: Vec<u8>,
    key: [u8; 32],
    other: [u8; 32],
    id: u64,
}

fuzz_target!(|i: Input| {
    assert_eq!(classify(&i.a, &i.b), classify(&i.b, &i.a));
    assert_eq!(classify(&i.a, &i.a), None);

    let e = Env::default();
    let raw = String::from_bytes(&e, &i.a);
    match prints_of_strkey(&e, &raw) {
        Some(p) => {
            let n = i.a.len();
            assert!(n == 56 || n == 69);
            let fp = p.fp.to_array();
            assert_eq!(&fp[..HEAD], &i.a[..HEAD]);
            assert_eq!(&fp[HEAD..], &i.a[n - TAIL..]);
            assert_eq!(p.kind, u32::from(i.a[0]));
        }
        None => assert!(i.a.len() != 56 && i.a.len() != 69),
    }

    let g = PublicKey(i.key).to_string();
    let h = PublicKey(i.other).to_string();
    let (ga, gb) = (
        Address::from_str(&e, g.as_str()),
        Address::from_str(&e, h.as_str()),
    );
    let (pa, pb) = (prints(&ga), prints(&gb));
    // Equal fingerprints of distinct keys are exactly STRONG.
    let strong = classify(g.as_bytes(), h.as_bytes()) == Some(doppel_match::Verdict::Strong);
    assert_eq!(pa.fp == pb.fp && i.key != i.other, strong);

    let m = MuxedAccount {
        ed25519: i.key,
        id: i.id,
    }
    .to_string();
    let mx = MuxedAddress::from_str(&e, m.as_str());
    let mp = muxed_prints(&mx).expect("M strkey has an id");
    assert_eq!(mp.kind, u32::from(b'M'));
    assert_eq!(&mp.fp.to_array()[..HEAD], &m.as_bytes()[..HEAD]);
    assert_eq!(mx.address(), ga);
});
