//! Owner password for team computers.
//!
//! The central picks a password; invites carry only a salted slow hash of
//! it (a "verifier"), which the team computer keeps in `lock.json`. While
//! it is there, the app asks for the password before anything that changes
//! or stops syncing.
//!
//! What this is: a lock on TwinFolders' own controls. The files live in the
//! person's own account, so someone technical can still edit them. On
//! Windows `scripts/protect-windows.ps1`, run by an administrator, puts a
//! copy under `%ProgramData%` that a standard account cannot change; it
//! wins over everything in the person's account.

use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::machine;

/// The app's identifier: names its config folder.
const APP_ID: &str = "dev.twinfolders.app";
pub const LOCK_FILE: &str = "lock.json";
pub const MIN_PASSWORD: usize = 8;
/// OWASP's recommendation for PBKDF2-HMAC-SHA256.
const ITERATIONS: u32 = 600_000;
/// Accepted when reading: a hostile invite must neither weaken the hash nor
/// freeze the computer.
const ITERATION_RANGE: std::ops::RangeInclusive<u32> = 100_000..=2_000_000;
/// Wrong passwords allowed before each new try has to wait.
const FREE_TRIES: u32 = 5;
const MAX_WAIT: Duration = Duration::from_secs(300);
pub const UNLOCK_FOR: Duration = Duration::from_secs(600);

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    if s.len() != N * 2 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

fn parse(v: &str) -> Option<(NonZeroU32, [u8; 16], [u8; 32])> {
    let mut p = v.split('$');
    if p.next()? != "pbkdf2-sha256" {
        return None;
    }
    let iterations: u32 = p.next()?.parse().ok()?;
    let salt = unhex::<16>(p.next()?)?;
    let hash = unhex::<32>(p.next()?)?;
    if p.next().is_some() || !ITERATION_RANGE.contains(&iterations) {
        return None;
    }
    Some((NonZeroU32::new(iterations)?, salt, hash))
}

pub fn valid_verifier(v: &str) -> bool {
    parse(v).is_some()
}

/// `pbkdf2-sha256$<iterations>$<salt>$<hash>` with a fresh random salt.
pub fn new_verifier(password: &str) -> Result<String, String> {
    if password.chars().count() < MIN_PASSWORD {
        return Err(format!(
            "a senha precisa ter pelo menos {MIN_PASSWORD} caracteres"
        ));
    }
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| e.to_string())?;
    let mut hash = [0u8; 32];
    ring::pbkdf2::derive(
        ring::pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(ITERATIONS).expect("non-zero"),
        &salt,
        password.as_bytes(),
        &mut hash,
    );
    Ok(format!(
        "pbkdf2-sha256${ITERATIONS}${}${}",
        hex(&salt),
        hex(&hash)
    ))
}

/// Slow on purpose (tenths of a second): never call it on the UI thread.
pub fn password_matches(verifier: &str, password: &str) -> bool {
    parse(verifier).is_some_and(|(n, salt, hash)| {
        ring::pbkdf2::verify(
            ring::pbkdf2::PBKDF2_HMAC_SHA256,
            n,
            &salt,
            password.as_bytes(),
            &hash,
        )
        .is_ok()
    })
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LockFile {
    pub verifier: String,
    /// Only in the administrator's copy: the central this computer obeys.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_name: Option<String>,
}

impl LockFile {
    /// Locked, and no password opens it.
    fn damaged() -> Self {
        LockFile {
            verifier: String::new(),
            hub_id: None,
            hub_name: None,
        }
    }
}

/// Reads a lock file. `None` only when it does not exist: a damaged or
/// unreadable one still counts as a lock (that no password opens).
pub fn read(path: &Path) -> Option<LockFile> {
    match std::fs::read_to_string(path) {
        Ok(s) => Some(
            serde_json::from_str(s.trim_start_matches('\u{feff}'))
                .unwrap_or_else(|_| LockFile::damaged()),
        ),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => Some(LockFile::damaged()),
    }
}

/// The copy an administrator installed (Windows only). If Windows cannot say
/// where that would be, the computer counts as locked.
pub fn admin_lock() -> Option<LockFile> {
    if !cfg!(windows) {
        return None;
    }
    match machine::program_data() {
        Some(d) => {
            let dir = d.join("TwinFolders");
            let file = dir.join(LOCK_FILE);
            // Anyone can create this folder before the administrator does:
            // one of theirs must neither lock the computer nor pass for the
            // administrator's.
            (machine::owned_by_admin(&dir) && machine::owned_by_admin(&file))
                .then(|| read(&file))
                .flatten()
        }
        None => Some(LockFile::damaged()),
    }
}

/// The app's config folder, for programs other than the app (the CLI).
pub fn app_config_dir() -> Option<PathBuf> {
    if cfg!(windows) {
        std::env::var_os("APPDATA").map(|d| PathBuf::from(d).join(APP_ID))
    } else {
        std::env::var_os("HOME").map(|h| {
            PathBuf::from(h)
                .join("Library/Application Support")
                .join(APP_ID)
        })
    }
}

/// Whether this is a team computer protected by the owner's password.
pub fn is_protected(config_dir: &Path) -> bool {
    if admin_lock().is_some() {
        return true;
    }
    // The central keeps the team's password too, but is not locked by it. A
    // damaged role file must not open a team computer.
    // (The app keeps a copy of it for that case.)
    let hub = ["workspace.json", "workspace.bak"]
        .iter()
        .find_map(|f| {
            let s = std::fs::read_to_string(config_dir.join(f)).ok()?;
            serde_json::from_str::<serde_json::Value>(&s).ok()
        })
        .is_some_and(|v| v["role"] == "hub");
    !hub && read(&config_dir.join(LOCK_FILE)).is_some()
}

/// The open/closed state while the app runs. Lives only in memory: closing
/// the app locks again.
#[derive(Default, Debug)]
pub struct Session {
    /// Until when, and with which verifier: replacing it locks again.
    open: Option<(Instant, String)>,
    failures: u32,
    wait_until: Option<Instant>,
}

impl Session {
    pub fn remaining(&self, verifier: &str, now: Instant) -> Option<Duration> {
        self.open
            .as_ref()
            .filter(|(_, v)| v == verifier)
            .and_then(|(t, _)| t.checked_duration_since(now))
            .filter(|d| !d.is_zero())
    }

    pub fn relock(&mut self) {
        self.open = None;
    }

    /// Tries `password`; wrong ones in a row make the next try wait longer.
    pub fn unlock(&mut self, verifier: &str, password: &str, now: Instant) -> Result<(), String> {
        if let Some(wait) = self
            .wait_until
            .and_then(|t| t.checked_duration_since(now))
            .filter(|d| !d.is_zero())
        {
            return Err(format!(
                "muitas tentativas: espere {} s e tente de novo",
                wait.as_secs() + 1
            ));
        }
        if !valid_verifier(verifier) {
            return Err("o registro da senha está danificado neste computador; veja \"Se esquecer a senha\" no guia do escritório".into());
        }
        if password_matches(verifier, password) {
            *self = Session {
                open: Some((now + UNLOCK_FOR, verifier.to_string())),
                ..Default::default()
            };
            return Ok(());
        }
        self.failures += 1;
        if self.failures >= FREE_TRIES {
            let wait = Duration::from_secs(15 << (self.failures - FREE_TRIES).min(5)).min(MAX_WAIT);
            self.wait_until = Some(now + wait);
        }
        Err("senha incorreta".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_roundtrip_and_strength() {
        assert!(new_verifier("curta").is_err());
        let v = new_verifier("senha do escritório").unwrap();
        assert!(valid_verifier(&v) && !v.contains("senha"));
        assert!(password_matches(&v, "senha do escritório"));
        assert!(!password_matches(&v, "senha do escritorio"));
        assert_ne!(v, new_verifier("senha do escritório").unwrap(), "salted");
    }

    #[test]
    fn rejects_malformed_weak_and_endless_hashes() {
        let (salt, hash) = ("ab".repeat(16), "cd".repeat(32));
        assert!(valid_verifier(&format!(
            "pbkdf2-sha256$600000${salt}${hash}"
        )));
        for bad in [
            String::new(),
            format!("pbkdf2-sha256$1${salt}${hash}"),
            format!("pbkdf2-sha256$4000000000${salt}${hash}"),
            format!("md5$600000${salt}${hash}"),
            format!("pbkdf2-sha256$600000${salt}${hash}$x"),
            format!("pbkdf2-sha256$600000$é{}${hash}", "a".repeat(30)),
        ] {
            assert!(!valid_verifier(&bad), "{bad}");
            assert!(!password_matches(&bad, ""));
        }
    }

    #[test]
    fn session_opens_expires_and_slows_guessing() {
        let v = new_verifier("12345678").unwrap();
        let t = Instant::now();
        let mut s = Session::default();
        s.unlock(&v, "12345678", t).unwrap();
        assert!(s.remaining(&v, t).is_some());
        assert!(s.remaining("other", t).is_none(), "password replaced");
        assert!(s.remaining(&v, t + UNLOCK_FOR).is_none());
        s.relock();
        assert!(s.remaining(&v, t).is_none());
        for _ in 0..FREE_TRIES {
            assert!(s.unlock(&v, "x", t).unwrap_err().contains("incorreta"));
        }
        assert!(s.unlock(&v, "12345678", t).unwrap_err().contains("espere"));
        s.unlock(&v, "12345678", t + Duration::from_secs(16))
            .unwrap();
    }

    #[test]
    fn damaged_files_stay_locked_and_the_central_is_not() {
        let d = std::env::temp_dir().join(format!("tf-lock-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(read(&d.join(LOCK_FILE)), None);
        std::fs::write(d.join("workspace.json"), r#"{"role":"member"}"#).unwrap();
        assert!(!is_protected(&d));
        std::fs::write(d.join(LOCK_FILE), "{").unwrap();
        assert!(is_protected(&d));
        let broken = read(&d.join(LOCK_FILE)).unwrap();
        assert!(Session::default()
            .unlock(&broken.verifier, "", Instant::now())
            .is_err());
        std::fs::write(d.join("workspace.json"), "").unwrap();
        assert!(is_protected(&d));
        std::fs::write(d.join("workspace.json"), r#"{"role":"hub"}"#).unwrap();
        assert!(!is_protected(&d));
        let _ = std::fs::remove_dir_all(&d);
    }
}
