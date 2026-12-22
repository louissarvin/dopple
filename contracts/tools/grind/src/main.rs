//! `grind`: lookalike keys for the Doppel testnet demo. Secrets go only to the output file.

use doppel_grind::{
    bench, birthday_pair, muxed_lookalike, suffix_lookalike, Found, Key, HEAD, TAIL,
};
use serde_json::{json, Value};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};

const USAGE: &str = "\
usage:
  grind suffix <G-target> [--out FILE] [--force]   suffix-only lookalike (last 4 equal, first 4 differ)
  grind birthday [--out FILE] [--force]            two fresh keys sharing first 4 + last 4 (birthday pair)
  grind muxed <M-target> [--out FILE] [--force]    STRONG M lookalike (fresh key + ground memo id)
  grind bench [--seconds N]                        keys per second on all cores

FILE defaults to proofs/.keys/<mode>.json. Its directory gets a `*` .gitignore and mode 0700;
the file is created with mode 0600 and never overwritten without --force.";

struct Opts {
    positional: Vec<String>,
    out: Option<PathBuf>,
    force: bool,
    seconds: u64,
}

fn parse(args: &[String]) -> Result<Opts, String> {
    let mut o = Opts {
        positional: Vec::new(),
        out: None,
        force: false,
        seconds: 10,
    };
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--out" => o.out = Some(it.next().ok_or("--out needs a path")?.into()),
            "--force" => o.force = true,
            "--seconds" => {
                let v = it.next().ok_or("--seconds needs a number")?;
                o.seconds = v.parse().map_err(|_| format!("bad --seconds {v}"))?;
            }
            flag if flag.starts_with("--") => return Err(format!("unknown flag {flag}")),
            _ => o.positional.push(a.clone()),
        }
    }
    Ok(o)
}

fn key_json(k: &Key) -> Value {
    json!({ "public": k.address(), "secret": k.secret() })
}

fn stats<T>(f: &Found<T>) -> Value {
    json!({
        "tries": f.tries,
        "seconds": f.elapsed.as_secs_f64(),
        "keys_per_second": f.keys_per_second().round(),
    })
}

/// Writes `record` to `path` with owner-only permissions inside a self-ignoring directory.
fn write_secret_file(path: &Path, record: &Value, force: bool) -> Result<(), String> {
    let dir = path
        .parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(dir)
        .map_err(|e| format!("create {}: {e}", dir.display()))?;
    let ignore = dir.join(".gitignore");
    if !ignore.exists() {
        fs::write(&ignore, "*\n").map_err(|e| format!("write {}: {e}", ignore.display()))?;
    }
    let mut opts = OpenOptions::new();
    opts.write(true).mode(0o600);
    if force {
        opts.create(true).truncate(true);
    } else {
        opts.create_new(true);
    }
    let mut file = opts
        .open(path)
        .map_err(|e| format!("open {} (use --force to overwrite): {e}", path.display()))?;
    let body = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
    file.write_all(body.as_bytes())
        .and_then(|_| file.write_all(b"\n"))
        .map_err(|e| format!("write {}: {e}", path.display()))
}

/// Same record with every `secret` field removed, for stdout.
fn redact(v: &Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(k, _)| k.as_str() != "secret")
                .map(|(k, v)| (k.clone(), redact(v)))
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.iter().map(redact).collect()),
        other => other.clone(),
    }
}

fn target(o: &Opts) -> Result<&str, String> {
    match o.positional.get(1) {
        Some(t) if o.positional.len() == 2 => Ok(t.as_str()),
        _ => Err("expected exactly one target address".into()),
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let o = parse(args)?;
    let mode = o.positional.first().ok_or(USAGE)?.as_str();
    let record = match mode {
        "suffix" => {
            let t = target(&o)?;
            let f = suffix_lookalike(t, TAIL).map_err(|e| e.to_string())?;
            json!({
                "mode": "suffix",
                "label": "suffix-only lookalike (last 4 chars equal, first 4 differ)",
                "target": t,
                "keys": [key_json(&f.value)],
                "stats": stats(&f),
            })
        }
        "birthday" => {
            if o.positional.len() != 1 {
                return Err("birthday takes no target".into());
            }
            let f = birthday_pair(HEAD, TAIL);
            json!({
                "mode": "birthday",
                "label": "birthday pair: two fresh keys sharing first 4 + last 4; \
                          not the cost of matching a fixed target",
                "keys": [key_json(&f.value.0), key_json(&f.value.1)],
                "stats": stats(&f),
            })
        }
        "muxed" => {
            let t = target(&o)?;
            let f = muxed_lookalike(t, HEAD, TAIL).map_err(|e| e.to_string())?;
            let (key, id, muxed) = &f.value;
            let mut k = key_json(key);
            k["muxed"] = json!(muxed);
            k["memo_id"] = json!(id.to_string());
            json!({
                "mode": "muxed",
                "label": "STRONG M lookalike: fresh key matched on the prefix, memo id ground for the suffix",
                "target": t,
                "keys": [k],
                "stats": stats(&f),
            })
        }
        "bench" => {
            let f = bench(Duration::from_secs(o.seconds));
            println!(
                "{}",
                json!({ "mode": "bench", "threads": rayon::current_num_threads(), "stats": stats(&f) })
            );
            return Ok(());
        }
        _ => return Err(USAGE.into()),
    };
    let out = o
        .out
        .unwrap_or_else(|| PathBuf::from(format!("proofs/.keys/{mode}.json")));
    write_secret_file(&out, &record, o.force)?;
    let mut public = redact(&record);
    public["out"] = json!(out.display().to_string());
    println!("{public}");
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_strips_nested_secrets() {
        let v = json!({ "keys": [{ "public": "G1", "secret": "S1" }], "secret": "x" });
        assert_eq!(redact(&v), json!({ "keys": [{ "public": "G1" }] }));
    }

    #[test]
    fn secret_file_is_private_ignored_and_not_overwritten() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("grind-test-{}", std::process::id()));
        let path = dir.join(".keys").join("t.json");
        let rec = json!({ "secret": "S" });
        write_secret_file(&path, &rec, false).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(
            fs::read_to_string(path.parent().unwrap().join(".gitignore")).unwrap(),
            "*\n"
        );
        assert!(write_secret_file(&path, &rec, false).is_err());
        assert!(write_secret_file(&path, &rec, true).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn parse_rejects_unknown_flags() {
        assert!(parse(&["suffix".into(), "--nope".into()]).is_err());
        let o = parse(&["bench".into(), "--seconds".into(), "3".into()]).unwrap();
        assert_eq!(o.seconds, 3);
    }
}
