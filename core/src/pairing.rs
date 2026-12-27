//! Pairing and folder sharing on top of [`crate::client`].
//!
//! Policy encoded here (see SPEC R1/R2/R6):
//! - devices are only added after an explicit user approval, and never with
//!   `autoAcceptFolders`;
//! - every shared/accepted folder gets the default `.stignore` (existing
//!   user files are merged, never overwritten);
//! - versioning is on by default so deletions are recoverable.

use std::fmt;
use std::fs;
use std::io;
use std::path::Path;

use crate::client::{
    self, Folder, FolderDevice, PendingDevice, PendingFolder, SyncthingClient, Versioning,
};
use crate::stignore;

/// Days to keep old versions by default (staggered versioning).
pub const DEFAULT_VERSIONING_DAYS: u32 = 30;
const ID_PREFIX: &str = "twin-";
const MAX_SLUG: usize = 40;

#[derive(Debug)]
pub enum Error {
    Client(client::Error),
    Io(io::Error),
    InvalidPath(String),
    /// A folder with this ID already exists locally; sharing/accepting
    /// never overwrites an existing folder's config.
    AlreadyExists(String),
    /// Sharing needs at least one other computer.
    NoPeers,
    /// The place overlaps a folder that is already synced (its label).
    Overlaps(String),
    /// Accepting would mix the offer with files already there.
    NotEmpty(String),
    /// Not a paired computer (or this computer itself, or listed twice).
    UnknownPeer(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Client(e) => write!(f, "{e}"),
            Error::Io(e) => write!(f, "não foi possível gravar nesse local: {e}"),
            Error::InvalidPath(p) => write!(f, "local de pasta inválido: {p}"),
            Error::AlreadyExists(id) => write!(f, "esta pasta já está neste computador ({id})"),
            Error::Overlaps(l) => write!(
                f,
                "esse local fica dentro (ou em volta) da pasta \"{l}\", que já é sincronizada; escolha outro"
            ),
            Error::NotEmpty(p) => write!(
                f,
                "[existe] Já existe uma pasta com arquivos em {p}. Eles seriam enviados aos outros computadores. Escolha outro local."
            ),
            Error::NoPeers => write!(f, "escolha pelo menos um computador para compartilhar"),
            Error::UnknownPeer(id) => write!(f, "computador não pareado: {id}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<client::Error> for Error {
    fn from(e: client::Error) -> Self {
        Error::Client(e)
    }
}

impl From<io::Error> for Error {
    fn from(e: io::Error) -> Self {
        Error::Io(e)
    }
}

pub type Result<T> = std::result::Result<T, Error>;

fn fold_accent(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ã' | 'ä' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' => 'i',
        'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ñ' => 'n',
        other => other,
    }
}

/// Human-readable folder ID from a label with a random suffix, e.g.
/// "Documentos Pessoais" -> "twin-documentos-pessoais-k7q2x9". Syncthing
/// links folders with the same ID on two computers at once, so two people's
/// unrelated "Documentos" must never get the same one.
pub fn folder_id_for(label: &str) -> String {
    let mut slug = String::new();
    for c in label.to_lowercase().chars().map(fold_accent) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug: String = slug.chars().take(MAX_SLUG).collect();
    let slug = match slug.trim_end_matches('-') {
        "" => "pasta",
        s => s,
    };
    let suffix = crate::invite::new_key()[..8].to_lowercase();
    format!("{ID_PREFIX}{slug}-{suffix}")
}

/// Adds a pending device after the user approved it. `address` is the
/// peer's Tailscale address (e.g. `tcp://100.64.0.2:22000`) or `None` for
/// dynamic discovery.
pub fn approve_device(
    c: &SyncthingClient,
    pending: &PendingDevice,
    address: Option<&str>,
) -> Result<()> {
    let name = if pending.name.is_empty() {
        pending.device_id.chars().take(7).collect()
    } else {
        pending.name.clone()
    };
    // Idempotent: re-approving must not reset an existing device's settings.
    if c.devices()?
        .iter()
        .any(|d| d.device_id == pending.device_id)
    {
        return Ok(());
    }
    let addrs: Vec<&str> = address.into_iter().collect();
    c.add_device(&pending.device_id, &name, &addrs)?;
    Ok(())
}

/// Creates the folder (if needed) and writes the default `.stignore`, or
/// merges defaults and `extra` patterns into an existing one without
/// touching the user's lines.
pub fn prepare_folder_dir(path: &Path, extra: &[&str]) -> Result<()> {
    if !path.is_absolute() {
        return Err(Error::InvalidPath(format!(
            "{} não é um caminho completo",
            path.display()
        )));
    }
    fs::create_dir_all(path)?;
    let file = path.join(".stignore");
    let new = match fs::read_to_string(&file) {
        Ok(existing) => {
            let mut merged = stignore::merge_with_defaults(&existing);
            let have = stignore::parse(&merged);
            let missing: Vec<&str> = extra
                .iter()
                .map(|e| e.trim())
                .filter(|e| !e.is_empty() && !have.iter().any(|h| h == e))
                .collect();
            if !missing.is_empty() {
                if !merged.ends_with('\n') {
                    merged.push('\n');
                }
                for m in missing {
                    merged.push_str(m);
                    merged.push('\n');
                }
            }
            if merged == existing {
                return Ok(());
            }
            merged
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => stignore::render(extra),
        Err(e) => return Err(e.into()),
    };
    fs::write(file, new)?;
    Ok(())
}

fn path_str(path: &Path) -> Result<&str> {
    path.to_str()
        .ok_or_else(|| Error::InvalidPath(format!("{} tem caracteres inválidos", path.display())))
}

/// Validates the ID and refuses IDs that already exist, so a retry or a
/// hostile offer can never replace an existing folder's config.
fn ensure_new_folder(c: &SyncthingClient, id: &str) -> Result<()> {
    client::validate_folder_id(id)?;
    if c.folders()?.iter().any(|f| f.id == id) {
        return Err(Error::AlreadyExists(id.to_string()));
    }
    Ok(())
}

/// `a` and `b` are the same folder, or one is inside the other. Compared by
/// real path when possible (links, letter case), ignoring case as Windows
/// and macOS do.
fn overlaps(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| -> Vec<String> {
        // Resolve the deepest part that exists: the folder may be new.
        let mut rest = Vec::new();
        let mut cur = p;
        let base = loop {
            if let Ok(c) = fs::canonicalize(cur) {
                break c;
            }
            match (cur.parent(), cur.file_name()) {
                (Some(up), Some(n)) => {
                    rest.push(n.to_os_string());
                    cur = up;
                }
                _ => break cur.to_path_buf(),
            }
        };
        base.join(rest.iter().rev().collect::<std::path::PathBuf>())
            .components()
            .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
            .collect()
    };
    let (a, b) = (norm(a), norm(b));
    a.iter().zip(&b).all(|(x, y)| x == y)
}

/// Two synced folders must not contain each other: files would go to
/// computers that should not have them, or loop.
fn ensure_no_overlap(c: &SyncthingClient, path: &Path) -> Result<()> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" });
    for f in c.folders()? {
        let other = match (f.path.strip_prefix('~'), &home) {
            (Some(rest), Some(h)) => Path::new(h).join(rest.trim_start_matches(['/', '\\'])),
            _ => Path::new(&f.path).to_path_buf(),
        };
        if overlaps(path, &other) {
            return Err(Error::Overlaps(if f.label.is_empty() {
                f.id
            } else {
                f.label
            }));
        }
    }
    Ok(())
}

/// A folder name valid on Windows and macOS from a label.
pub fn dir_name_for(label: &str) -> String {
    let s: String = label
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '-'
            } else {
                c
            }
        })
        .take(80)
        .collect();
    // Windows drops dots and spaces at the end of a name.
    let s = s.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let stem = s.split('.').next().unwrap_or("").to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    match s {
        "" => "Pasta".into(),
        s if reserved => format!("{s}-"),
        s => s.into(),
    }
}

/// Where an accepted folder goes when the person picks `place`: a folder of
/// its own inside it, never `place` itself with whatever is there (someone
/// picking "Documentos" must not send all of it to the office). Picking a
/// folder that already has the right name means that one.
pub fn accept_dir(place: &Path, label: &str) -> std::path::PathBuf {
    let name = dir_name_for(label);
    match place.file_name() {
        Some(n) if n.to_string_lossy().to_lowercase() == name.to_lowercase() => place.into(),
        _ => place.join(name),
    }
}

/// Anything besides system leftovers and an old `.stignore`.
fn has_files(dir: &Path) -> io::Result<bool> {
    let entries = match fs::read_dir(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        r => r?,
    };
    for e in entries {
        let n = e?.file_name();
        if !matches!(
            n.to_string_lossy().as_ref(),
            ".stignore" | ".stfolder" | ".DS_Store" | "desktop.ini" | "Thumbs.db"
        ) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub struct ShareRequest<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub path: &'a Path,
    pub local_id: &'a str,
    /// Computers to share with, all already paired.
    pub peer_ids: &'a [&'a str],
    /// The central may add a folder first and offer it by invite later.
    pub allow_no_peers: bool,
    pub extra_ignores: &'a [&'a str],
}

/// Checks that `peer_ids` is non-empty, has no duplicates, excludes this
/// computer and only names paired devices.
fn check_peers(c: &SyncthingClient, local_id: &str, peer_ids: &[&str]) -> Result<()> {
    if peer_ids.is_empty() {
        return Err(Error::NoPeers);
    }
    let known: Vec<String> = c.devices()?.into_iter().map(|d| d.device_id).collect();
    for (i, p) in peer_ids.iter().enumerate() {
        if *p == local_id || !known.iter().any(|k| k == p) || peer_ids[..i].contains(p) {
            return Err(Error::UnknownPeer(p.to_string()));
        }
    }
    Ok(())
}

/// Shares a local folder with one or more paired computers (send-receive,
/// versioned). Each of them gets an offer to accept.
pub fn share_folder(c: &SyncthingClient, r: &ShareRequest<'_>) -> Result<Folder> {
    let path = path_str(r.path)?;
    if !(r.allow_no_peers && r.peer_ids.is_empty()) {
        check_peers(c, r.local_id, r.peer_ids)?;
    }
    ensure_new_folder(c, r.id)?;
    ensure_no_overlap(c, r.path)?;
    prepare_folder_dir(r.path, r.extra_ignores)?;
    let mut ids = vec![r.local_id];
    ids.extend_from_slice(r.peer_ids);
    let folder = Folder::new(r.id, r.label, path, &ids)
        .with_versioning(Versioning::staggered_days(DEFAULT_VERSIONING_DAYS));
    c.put_folder(&folder)?;
    Ok(folder)
}

/// Sets which paired computers an existing folder is shared with. Entries
/// that stay keep their settings; newly added computers get an offer;
/// removed ones stop receiving changes (their copy of the files stays).
pub fn set_folder_peers(
    c: &SyncthingClient,
    folder_id: &str,
    local_id: &str,
    peer_ids: &[&str],
) -> Result<()> {
    check_peers(c, local_id, peer_ids)?;
    let folder = c.folder(folder_id)?;
    let mut devices: Vec<FolderDevice> = folder
        .devices
        .iter()
        .filter(|d| d.device_id == local_id || peer_ids.contains(&d.device_id.as_str()))
        .cloned()
        .collect();
    if !devices.iter().any(|d| d.device_id == local_id) {
        devices.insert(0, FolderDevice::new(local_id));
    }
    for p in peer_ids {
        if !devices.iter().any(|d| d.device_id == *p) {
            devices.push(FolderDevice::new(p));
        }
    }
    c.set_folder_devices(folder_id, &devices)?;
    Ok(())
}

/// Offers `folders` to a computer just approved, keeping whoever already has
/// them. One failure does not stop the others: returns the labels of the
/// folders that could not be offered. Folders that no longer exist here are
/// skipped.
pub fn offer_folders(
    c: &SyncthingClient,
    local_id: &str,
    device_id: &str,
    folders: &[String],
) -> Result<Vec<String>> {
    let existing = c.folders()?;
    let mut failed = Vec::new();
    for f in existing.iter().filter(|f| folders.contains(&f.id)) {
        let mut peers: Vec<&str> = f
            .devices
            .iter()
            .map(|d| d.device_id.as_str())
            .filter(|d| *d != local_id && *d != device_id)
            .collect();
        peers.push(device_id);
        if set_folder_peers(c, &f.id, local_id, &peers).is_err() {
            failed.push(if f.label.is_empty() {
                f.id.clone()
            } else {
                f.label.clone()
            });
        }
    }
    Ok(failed)
}

/// Disconnects a computer: unshares every folder with it, then removes it.
/// Files already on that computer stay there (Syncthing never deletes them),
/// but it receives nothing more from this one. Idempotent.
pub fn remove_device(c: &SyncthingClient, device_id: &str) -> Result<()> {
    for f in c.folders()? {
        if f.devices.iter().any(|d| d.device_id == device_id) {
            let keep: Vec<FolderDevice> = f
                .devices
                .into_iter()
                .filter(|d| d.device_id != device_id)
                .collect();
            c.set_folder_devices(&f.id, &keep)?;
        }
    }
    if c.devices()?.iter().any(|d| d.device_id == device_id) {
        c.remove_device(device_id)?;
    }
    Ok(())
}

/// Accepts a folder the peer offered, storing it at `path` on this machine.
/// A folder that already has files is refused unless `use_existing`: they
/// would be merged and sent to everyone who has the folder.
pub fn accept_folder(
    c: &SyncthingClient,
    offer: &PendingFolder,
    local_id: &str,
    path: &Path,
    use_existing: bool,
) -> Result<Folder> {
    let path_s = path_str(path)?;
    ensure_new_folder(c, &offer.folder_id)?;
    ensure_no_overlap(c, path)?;
    if !use_existing && has_files(path)? {
        return Err(Error::NotEmpty(path.display().to_string()));
    }
    prepare_folder_dir(path, &[])?;
    let label = if offer.label.is_empty() {
        &offer.folder_id
    } else {
        &offer.label
    };
    let folder = Folder::new(
        &offer.folder_id,
        label,
        path_s,
        &[local_id, &offer.offered_by],
    )
    .with_versioning(Versioning::staggered_days(DEFAULT_VERSIONING_DAYS));
    c.put_folder(&folder)?;
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn tmp(name: &str) -> PathBuf {
        let n = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        static C: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let c = C.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::env::temp_dir().join(format!(
            "twinfolders-unit-{name}-{}-{n}-{c}",
            std::process::id()
        ))
    }

    #[test]
    fn ids_are_readable_bounded_and_never_repeat() {
        for (label, want) in [
            ("Documentos Pessoais", "twin-documentos-pessoais-"),
            ("  Música & Vídeos!! ", "twin-musica-videos-"),
            ("日本", "twin-pasta-"),
            ("", "twin-pasta-"),
        ] {
            let id = folder_id_for(label);
            assert!(id.starts_with(want) && id.len() == want.len() + 8, "{id}");
            client::validate_folder_id(&id).unwrap();
            assert_ne!(id, folder_id_for(label));
        }
        client::validate_folder_id(&folder_id_for(&"a".repeat(200))).unwrap();
    }

    #[test]
    fn prepare_creates_dir_with_default_ignore() {
        let d = tmp("new");
        prepare_folder_dir(&d, &["*.psd"]).unwrap();
        let s = fs::read_to_string(d.join(".stignore")).unwrap();
        let p = stignore::parse(&s);
        assert!(p.contains(&"node_modules".to_string()));
        assert!(p.contains(&"*.psd".to_string()));
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn prepare_preserves_user_lines_first_and_is_idempotent() {
        let d = tmp("existing");
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join(".stignore"), "!keep.log\n*.log\n").unwrap();
        prepare_folder_dir(&d, &["*.bak"]).unwrap();
        let once = fs::read_to_string(d.join(".stignore")).unwrap();
        assert!(
            once.starts_with("!keep.log\n*.log\n"),
            "user order first: {once}"
        );
        assert!(stignore::parse(&once).contains(&"*.bak".to_string()));
        prepare_folder_dir(&d, &["*.bak"]).unwrap();
        assert_eq!(fs::read_to_string(d.join(".stignore")).unwrap(), once);
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn accepted_folders_get_their_own_place() {
        let docs = Path::new("/home/ana/Documentos");
        assert_eq!(accept_dir(docs, "Contratos"), docs.join("Contratos"));
        assert_eq!(
            accept_dir(&docs.join("contratos"), "Contratos"),
            docs.join("contratos")
        );
        assert_eq!(accept_dir(docs, "../a/b"), docs.join("-a-b"));
        for (label, want) in [
            ("", "Pasta"),
            ("..", "Pasta"),
            ("NUL", "NUL-"),
            ("com1.txt", "com1.txt-"),
            ("A: B?", "A- B-"),
            ("fim. ", "fim"),
            ("a . .", "a"),
        ] {
            assert_eq!(dir_name_for(label), want, "{label}");
        }
    }

    #[test]
    fn overlap_and_leftovers() {
        let d = tmp("overlap");
        fs::create_dir_all(d.join("a/b")).unwrap();
        assert!(overlaps(&d.join("a"), &d.join("a/b")));
        assert!(overlaps(&d.join("A/B/new"), &d.join("a")));
        assert!(!overlaps(&d.join("a"), &d.join("ab")));
        fs::write(d.join("a/b/.stignore"), "x").unwrap();
        assert!(!has_files(&d.join("a/b")).unwrap() && !has_files(&d.join("none")).unwrap());
        fs::write(d.join("a/b/x.txt"), "x").unwrap();
        assert!(has_files(&d.join("a/b")).unwrap());
        fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn prepare_rejects_relative_paths() {
        assert!(matches!(
            prepare_folder_dir(Path::new("relative/dir"), &[]),
            Err(Error::InvalidPath(_))
        ));
    }
}
