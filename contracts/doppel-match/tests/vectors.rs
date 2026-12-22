use doppel_match::{
    classify, fp, fp_muxed, muxed_prints, prints, shared_prefix, shared_suffix, suf, suf_muxed,
    Verdict,
};
use soroban_sdk::{
    testutils::{Address as _, MuxedAddress as _},
    Address, Env, MuxedAddress,
};

struct Pair {
    real: String,
    lookalike: String,
    pre: usize,
    suf: usize,
    expect: String,
    source: String,
}

fn vectors() -> Vec<Pair> {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/check/vectors.json"
    );
    let raw = std::fs::read_to_string(path).expect("packages/check/vectors.json");
    let v: serde_json::Value = serde_json::from_str(&raw).expect("valid vectors.json");
    let s = |p: &serde_json::Value, k: &str| p[k].as_str().expect(k).to_string();
    let n = |p: &serde_json::Value, k: &str| p[k].as_u64().expect(k) as usize;
    v["pairs"]
        .as_array()
        .expect("pairs")
        .iter()
        .map(|p| Pair {
            real: s(p, "real"),
            lookalike: s(p, "lookalike"),
            pre: n(p, "pre"),
            suf: n(p, "suf"),
            expect: s(p, "expect"),
            source: s(p, "source"),
        })
        .collect()
}

fn expected(p: &Pair) -> Verdict {
    match p.expect.as_str() {
        "STRONG" => Verdict::Strong,
        "SUFFIX" => Verdict::Suffix,
        other => panic!("unknown expectation {other}"),
    }
}

// Ground offline with stellar-strkey 1.0.0 by searching the muxed id (see contracts/README.md).
pub const REAL_BASE: &str = "GA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIVXV";
pub const M_REAL: &str = "MA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3KPSIAAAAAAAAAAD5EJLK";
pub const FAKE_BASE: &str = "GA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3LC5XUQK";
pub const M_FAKE_STRONG: &str =
    "MA22MHPWUODDYFSQMQ3I6BJAHEJCDLEPOIYG5RP47LLIO3YV3LC5WAAAAAAAAAPMUEJLK";
pub const M_FAKE_SUFFIX: &str =
    "MDT6BNCLMYUDOIFBBTUHTNRUMBWNSNK4ADIV4VDYUYPPW7YESFJOUAAAAAAAAA5W2EJLK";

#[test]
fn all_census_pairs_classify_as_labeled() {
    let pairs = vectors();
    assert_eq!(pairs.len(), 59, "vectors.json pair count changed");
    for p in &pairs {
        let (a, b) = (p.real.as_bytes(), p.lookalike.as_bytes());
        assert_eq!(shared_prefix(a, b), p.pre, "pre {}", p.lookalike);
        assert_eq!(shared_suffix(a, b), p.suf, "suf {}", p.lookalike);
        assert_eq!(classify(a, b), Some(expected(p)), "{}", p.lookalike);
        assert_eq!(
            classify(b, a),
            Some(expected(p)),
            "symmetry {}",
            p.lookalike
        );
    }
}

#[test]
fn census_pairs_through_host_strkeys_match_fingerprints() {
    let e = Env::default();
    for p in vectors() {
        let real = Address::from_str(&e, &p.real);
        let fake = Address::from_str(&e, &p.lookalike);
        let (pr, pf) = (prints(&real), prints(&fake));
        assert_eq!(pr.kind, u32::from(b'G'));
        // fp equality is exactly STRONG, suffix equality is STRONG or SUFFIX.
        assert_eq!(
            pr.fp == pf.fp,
            expected(&p) == Verdict::Strong,
            "{}",
            p.lookalike
        );
        assert_eq!(pr.suf, pf.suf, "{}", p.lookalike);
        assert_eq!(fp(&real), pr.fp);
        assert_eq!(suf(&fake), pf.suf);
    }
}

#[test]
fn loss_pairs_are_suffix_only_and_rejected_by_suffix_tier() {
    let losses: Vec<Pair> = vectors()
        .into_iter()
        .filter(|p| p.source.starts_with("census-loss"))
        .collect();
    assert_eq!(losses.len(), 5);
    for p in losses {
        assert!(p.pre < 4, "loss pair {} is not suffix-only", p.lookalike);
        assert_eq!(
            classify(p.real.as_bytes(), p.lookalike.as_bytes()),
            Some(Verdict::Suffix)
        );
    }
}

#[test]
fn equal_addresses_never_match() {
    for p in vectors() {
        assert_eq!(classify(p.real.as_bytes(), p.real.as_bytes()), None);
    }
}

#[test]
fn kind_mismatch_never_matches() {
    let g = REAL_BASE.as_bytes();
    let mut c = g.to_vec();
    c[0] = b'C';
    assert_eq!(classify(g, &c), None);

    let e = Env::default();
    let contract = Address::generate(&e);
    let account = Address::from_str(&e, REAL_BASE);
    let (pc, pa) = (prints(&contract), prints(&account));
    assert_eq!(pc.kind, u32::from(b'C'));
    assert_ne!(pc.kind, pa.kind);
    assert_ne!(pc.fp, pa.fp);
}

#[test]
fn length_mismatch_never_matches() {
    assert_eq!(classify(REAL_BASE.as_bytes(), M_REAL.as_bytes()), None);
    assert_eq!(classify(b"", b""), None);
    assert_eq!(classify(b"GABC", b"GABCD"), None);
}

#[test]
fn unrelated_random_pairs_do_not_match() {
    let e = Env::default();
    for _ in 0..200 {
        let a = Address::generate(&e).to_string().to_string();
        let b = Address::generate(&e).to_string().to_string();
        assert_eq!(classify(a.as_bytes(), b.as_bytes()), None, "{a} vs {b}");
    }
    let pairs = vectors();
    for w in pairs.windows(2) {
        if w[0].real != w[1].real {
            assert_eq!(classify(w[0].real.as_bytes(), w[1].real.as_bytes()), None);
        }
    }
}

#[test]
fn muxed_m_lookalikes_classify() {
    assert_eq!(
        classify(M_REAL.as_bytes(), M_FAKE_STRONG.as_bytes()),
        Some(Verdict::Strong)
    );
    assert_eq!(
        classify(M_REAL.as_bytes(), M_FAKE_SUFFIX.as_bytes()),
        Some(Verdict::Suffix)
    );
    // The bases themselves are not lookalikes, only the full M strkeys are.
    assert_eq!(classify(REAL_BASE.as_bytes(), FAKE_BASE.as_bytes()), None);
}

#[test]
fn muxed_prints_use_full_strkey_and_base() {
    let e = Env::default();
    let real = MuxedAddress::from_str(&e, M_REAL);
    let fake = MuxedAddress::from_str(&e, M_FAKE_STRONG);
    assert_eq!(real.address(), Address::from_str(&e, REAL_BASE));
    assert_eq!(fake.address(), Address::from_str(&e, FAKE_BASE));
    assert_eq!(real.id(), Some(1001));
    let (pr, pf) = (muxed_prints(&real).unwrap(), muxed_prints(&fake).unwrap());
    assert_eq!(pr.kind, u32::from(b'M'));
    assert_eq!(pr.fp, pf.fp);
    assert_ne!(fp(&real.address()), fp(&fake.address()));
    assert_eq!(suf_muxed(&real), suf_muxed(&fake));
}

#[test]
fn plain_destination_has_no_muxed_prints() {
    let e = Env::default();
    let plain = MuxedAddress::from(Address::from_str(&e, REAL_BASE));
    assert_eq!(fp_muxed(&plain), None);
    assert_eq!(suf_muxed(&plain), None);
}

#[test]
fn w_muxed_contract_prints_and_kind() {
    let e = Env::default();
    let c = Address::generate(&e);
    let w = MuxedAddress::new(c.clone(), 42);
    let s = w.to_strkey().to_string();
    assert!(s.starts_with('W'), "{s}");
    let p = muxed_prints(&w).unwrap();
    assert_eq!(p.kind, u32::from(b'W'));
    // M and W never match each other, and a W never matches its own base C.
    let m = MuxedAddress::from_str(&e, M_REAL).to_strkey().to_string();
    assert_eq!(classify(s.as_bytes(), m.as_bytes()), None);
    assert_eq!(
        classify(s.as_bytes(), c.to_string().to_string().as_bytes()),
        None
    );
    // Same base, another id: same kind, different strkey.
    let w2 = MuxedAddress::new(c, 43).to_strkey().to_string();
    assert_eq!(&s[..4], &w2[..4]);
}

pub const W_REAL: &str = "WAFTAVL2T7COSDRTLB62FR7MCE3FXAFFZLXRIOK6QOUM34QXHRQYMAAAAAAAAAAH2IQP6";
pub const W_FAKE_STRONG: &str =
    "WAFTAVL2T7COSDRTLB62FR7MCE3FXAFFZLXRIOK6QOUM34QXHQ5XSAAAAAAAAAPITIQP6";
pub const W_FAKE_SUFFIX: &str =
    "WBBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEQSCIJBEEAAAAAAAAA4MFIQP6";

#[test]
fn muxed_w_lookalikes_classify_and_parse_as_muxed_address() {
    assert_eq!(
        classify(W_REAL.as_bytes(), W_FAKE_STRONG.as_bytes()),
        Some(Verdict::Strong)
    );
    assert_eq!(
        classify(W_REAL.as_bytes(), W_FAKE_SUFFIX.as_bytes()),
        Some(Verdict::Suffix)
    );
    let e = Env::default();
    let real = MuxedAddress::from_str(&e, W_REAL);
    let fake = MuxedAddress::from_str(&e, W_FAKE_STRONG);
    assert_eq!(real.id(), Some(2002));
    // Different contract bases, and the bases themselves are not lookalikes.
    let (rb, fb) = (real.address(), fake.address());
    assert_ne!(rb, fb);
    assert_eq!(prints(&rb).kind, u32::from(b'C'));
    assert_ne!(prints(&rb).suf, prints(&fb).suf);
    assert_eq!(fp_muxed(&real), fp_muxed(&fake));
}
