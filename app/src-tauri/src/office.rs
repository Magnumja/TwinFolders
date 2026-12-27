//! Office mode state kept by the app (not by Syncthing): this computer's
//! role, the central a team computer belongs to, and the invites a central
//! has handed out. Stored as JSON in the app's config folder, owner-only.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use twinfolders_core::{invite, lock};

const WORKSPACE: &str = "workspace.json";
const INVITES: &str = "invites.json";
const FORMER: &str = "former_devices.json";

/// How this computer is used: a personal pair, the office's central
/// computer (sees and orchestrates the team's), or a team member's.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    #[default]
    Personal,
    Hub,
    Member,
}

/// A team computer that pasted an invite and waits for the central.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Joining {
    pub code: String,
    /// This computer's device name before it was tagged with the code.
    pub original_name: String,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    #[serde(default)]
    pub role: Role,
    /// Team computer: the central it belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hub_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joining: Option<Joining>,
}

/// An invite handed out by the central.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InviteRecord {
    pub code: String,
    /// The invite's 128-bit secret (base32); empty in older records.
    #[serde(default)]
    pub key: String,
    pub created: u64,
    pub expires: u64,
    /// Folders offered to the computer once it is approved.
    #[serde(default)]
    pub folders: Vec<String>,
    /// Device that used it (single use).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_by: Option<String>,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn read_json<T: for<'de> Deserialize<'de> + Default>(path: &Path) -> T {
    // A file cut short by a power loss must not quietly turn a team computer
    // into a personal one: fall back to the copy of the last write.
    [path.to_path_buf(), path.with_extension("bak")]
        .iter()
        .find_map(|p| serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok())
        .unwrap_or_default()
}

/// Writes `value` readable only by this account (invite codes are bearer
/// secrets while they are valid).
pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("tmp");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        use std::io::Write;
        let mut f = opts.open(&tmp).map_err(|e| e.to_string())?;
        f.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        f.sync_all().map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// [`write_json`] plus the copy `read_json` falls back to.
fn write_with_copy<T: Serialize>(dir: &Path, name: &str, value: &T) -> Result<(), String> {
    let path = dir.join(name);
    write_json(&path, value)?;
    write_json(&path.with_extension("bak"), value)
}

pub fn read_workspace(dir: &Path) -> Workspace {
    read_json(&dir.join(WORKSPACE))
}

/// Installs from before the copy existed get one now.
pub fn ensure_copy(dir: &Path) {
    let main = dir.join(WORKSPACE);
    let bak = main.with_extension("bak");
    if bak.exists() {
        return;
    }
    let good = std::fs::read_to_string(&main)
        .ok()
        .and_then(|s| serde_json::from_str::<Workspace>(&s).ok());
    if let Some(ws) = good {
        let _ = write_json(&bak, &ws);
    }
}

pub fn write_workspace(dir: &Path, ws: &Workspace) -> Result<(), String> {
    write_with_copy(dir, WORKSPACE, ws)
}

/// Saves the owner's password record, or removes it.
pub fn write_lock(dir: &Path, verifier: Option<&str>) -> Result<(), String> {
    let path = dir.join(lock::LOCK_FILE);
    match verifier {
        Some(v) => write_json(
            &path,
            &lock::LockFile {
                verifier: v.into(),
                hub_id: None,
                hub_name: None,
            },
        ),
        None => match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
            _ => Ok(()),
        },
    }
}

/// With an administrator's lock this is a team computer of that central,
/// whatever the file in the person's account says.
pub fn apply_admin_lock(mut ws: Workspace, admin: Option<lock::LockFile>) -> Workspace {
    let Some(l) = admin else { return ws };
    ws.role = Role::Member;
    if l.hub_id.is_some() {
        ws.hub_id = l.hub_id;
        ws.hub_name = l.hub_name.or(ws.hub_name);
    }
    ws
}

/// Names of disconnected computers by short ID, so the activity list still
/// says who made each change.
pub fn read_former(dir: &Path) -> std::collections::BTreeMap<String, String> {
    read_json(&dir.join(FORMER))
}

pub fn remember_former(dir: &Path, short_id: &str, name: &str) -> Result<(), String> {
    let mut all = read_former(dir);
    all.insert(short_id.into(), name.into());
    write_json(&dir.join(FORMER), &all)
}

pub fn read_invites(dir: &Path) -> Vec<InviteRecord> {
    read_json(&dir.join(INVITES))
}

/// Saves the list, dropping invites that expired more than a week ago.
pub fn write_invites(dir: &Path, list: &[InviteRecord]) -> Result<(), String> {
    let cutoff = now().saturating_sub(7 * 24 * 3600);
    let keep: Vec<&InviteRecord> = list.iter().filter(|r| r.expires > cutoff).collect();
    write_with_copy(dir, INVITES, &keep)
}

/// An invite that can still be used: unused and not expired.
pub fn open_invite<'a>(list: &'a [InviteRecord], code: &str, now: u64) -> Option<&'a InviteRecord> {
    list.iter()
        .find(|r| r.code == code && r.used_by.is_none() && now < r.expires)
}

/// (code, key) of the invites that can still be used.
pub fn open_codes(list: &[InviteRecord], now: u64) -> Vec<(&str, &str)> {
    list.iter()
        .filter(|r| r.used_by.is_none() && now < r.expires)
        .map(|r| (r.code.as_str(), r.key.as_str()))
        .collect()
}

/// The name this computer should go back to, if it still advertises an
/// invite (`note-ana [tf:PROOF]`) and no longer has to: the central
/// connected, the person left the team first, or joining failed halfway.
pub fn name_to_restore(ws: &Workspace, my_name: &str, hub_connected: bool) -> Option<String> {
    if let Some(j) = &ws.joining {
        return hub_connected.then(|| j.original_name.clone());
    }
    match invite::parse_tag(my_name) {
        (name, Some(_)) if !name.is_empty() => Some(name),
        _ => None,
    }
}

/// A team computer only pairs and shares with its central. Leaving the
/// team takes the owner's password, when there is one.
pub fn member_guard(ws: &Workspace, device_ids: &[&str]) -> Result<(), String> {
    if ws.role != Role::Member {
        return Ok(());
    }
    let Some(hub) = ws.hub_id.as_deref() else {
        return Ok(());
    };
    if device_ids.iter().all(|d| *d == hub) {
        return Ok(());
    }
    Err(format!(
        "este é um computador do time: ele só se conecta à central{}. Para mudar, troque o papel em Preferências.",
        ws.hub_name
            .as_deref()
            .map(|n| format!(" ({n})"))
            .unwrap_or_default()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> std::path::PathBuf {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let d = std::env::temp_dir().join(format!("tf-office-{tag}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    fn rec(code: &str, created: u64, expires: u64, used: Option<&str>) -> InviteRecord {
        InviteRecord {
            code: code.into(),
            key: String::new(),
            created,
            expires,
            folders: vec![],
            used_by: used.map(str::to_string),
        }
    }

    #[test]
    fn workspace_roundtrip_and_defaults() {
        let d = tmpdir("ws");
        assert_eq!(read_workspace(&d), Workspace::default());
        let ws = Workspace {
            role: Role::Member,
            hub_id: Some("HUB".into()),
            hub_name: Some("mac-ana".into()),
            joining: Some(Joining {
                code: "K7Q2-9XPM".into(),
                original_name: "note-ana".into(),
            }),
        };
        write_workspace(&d, &ws).unwrap();
        assert_eq!(read_workspace(&d), ws);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(d.join(WORKSPACE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o077, 0, "owner-only");
        }
        std::fs::write(d.join(WORKSPACE), "\0\0").unwrap();
        assert_eq!(read_workspace(&d), ws, "damaged file: last good copy");
        // Older files with only the role still load.
        std::fs::write(d.join(WORKSPACE), r#"{"role":"hub"}"#).unwrap();
        assert_eq!(read_workspace(&d).role, Role::Hub);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn owner_lock_is_saved_removed_and_the_admin_copy_wins() {
        let d = tmpdir("lock");
        write_lock(&d, Some("v")).unwrap();
        let f = d.join(lock::LOCK_FILE);
        assert_eq!(lock::read(&f).unwrap().verifier, "v");
        write_lock(&d, None).unwrap();
        write_lock(&d, None).unwrap();
        assert!(lock::read(&f).is_none());
        let _ = std::fs::remove_dir_all(&d);

        assert_eq!(
            apply_admin_lock(Workspace::default(), None).role,
            Role::Personal
        );
        let ws = apply_admin_lock(
            Workspace::default(),
            Some(lock::LockFile {
                verifier: "v".into(),
                hub_id: Some("HUB".into()),
                hub_name: Some("mac-ana".into()),
            }),
        );
        assert_eq!(ws.role, Role::Member);
        assert!(member_guard(&ws, &["OTHER"]).is_err());
    }

    #[test]
    fn invite_tag_never_stays_in_the_name() {
        let tagged = invite::tag_name("note-ana", &invite::new_key(), "ID");
        let mut ws = Workspace {
            role: Role::Member,
            hub_id: Some("HUB".into()),
            hub_name: None,
            joining: Some(Joining {
                code: "K7Q2-9XPM".into(),
                original_name: "note-ana".into(),
            }),
        };
        assert_eq!(name_to_restore(&ws, &tagged, false), None, "still waiting");
        assert_eq!(
            name_to_restore(&ws, &tagged, true).as_deref(),
            Some("note-ana")
        );
        // Left the team before the central approved.
        ws = Workspace::default();
        assert_eq!(
            name_to_restore(&ws, &tagged, false).as_deref(),
            Some("note-ana")
        );
        assert_eq!(name_to_restore(&ws, "note-ana", false), None);
    }

    #[test]
    fn invites_are_single_use_and_expire() {
        let d = tmpdir("inv");
        let t = now();
        let mut list = vec![
            rec("AAAA-BBBB", t, t + 100, None),
            rec("CCCC-DDDD", t, t + 100, Some("X")),
            rec("EEEE-FFFF", t - 200, t - 100, None),
            rec("GGGG-HHHH", 0, 1, None),
        ];
        assert!(open_invite(&list, "AAAA-BBBB", t).is_some());
        assert!(open_invite(&list, "CCCC-DDDD", t).is_none(), "used");
        assert!(open_invite(&list, "EEEE-FFFF", t).is_none(), "expired");
        assert!(open_invite(&list, "ZZZZ-ZZZZ", t).is_none());
        list[0].used_by = Some("NOTE".into());
        write_invites(&d, &list).unwrap();
        let back = read_invites(&d);
        assert_eq!(back.len(), 3, "long-expired invites are dropped");
        assert!(open_invite(&back, "AAAA-BBBB", t).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn team_computers_only_talk_to_their_central() {
        let mut ws = Workspace {
            role: Role::Member,
            hub_id: Some("HUB".into()),
            hub_name: Some("mac-ana".into()),
            joining: None,
        };
        assert!(member_guard(&ws, &["HUB"]).is_ok());
        let e = member_guard(&ws, &["HUB", "OTHER"]).unwrap_err();
        assert!(e.contains("mac-ana"));
        ws.role = Role::Hub;
        assert!(member_guard(&ws, &["OTHER"]).is_ok());
        ws.role = Role::Member;
        ws.hub_id = None;
        assert!(member_guard(&ws, &["OTHER"]).is_ok(), "not joined yet");
    }
}
