//! TwinFolders desktop app: menu-bar/tray icon + status panel.
//!
//! The app is only a viewer/controller: syncing runs in the background
//! service (slice 3) whether or not the app is open. Closing the window
//! hides it; "Sair" in the tray menu quits.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod alerts;
mod audit;
mod office;
mod reveal;
mod security;

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use office::{Role, Workspace};
use serde::Serialize;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;
use twinfolders_core::client::{FileError, Ignores, PendingDevice, PendingFolder, SyncthingClient};
use twinfolders_core::conflict::Resolution;
use twinfolders_core::overview::{self, Overview, RateSample};
use twinfolders_core::pairing::{self, ShareRequest};
use twinfolders_core::preflight;
use twinfolders_core::resolve::{self, ConflictEntry, Outcome};
use twinfolders_core::service::{self, ServiceConfig};
use twinfolders_core::versioning::Choice;
use twinfolders_core::{activity, invite, lock as owner_lock, machine, setup, stconfig, tailscale};

/// Events that change what the panel shows.
const WATCHED_EVENTS: &[&str] = &[
    "StateChanged",
    "FolderCompletion",
    "FolderSummary",
    "FolderErrors",
    "DeviceConnected",
    "DeviceDisconnected",
    "DevicePaused",
    "DeviceResumed",
    "ConfigSaved",
    "PendingDevicesChanged",
    "PendingFoldersChanged",
];

/// Locks a mutex, recovering from poisoning: one panicked command must not
/// make every later command panic too.
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Max directory entries walked per folder when looking for conflicts.
const CONFLICT_SCAN_LIMIT: usize = 200_000;
const CONFLICT_POLL: Duration = Duration::from_secs(60);

#[derive(Default)]
struct AppState {
    client: Mutex<Option<SyncthingClient>>,
    rates: Mutex<Option<RateSample>>,
    /// `folder_id/conflict_path` already notified, so each conflict
    /// produces one notification.
    notified: Mutex<BTreeSet<String>>,
    /// Last overview and when it was taken. Polls and event-driven refreshes
    /// can land milliseconds apart; reusing a fresh result avoids transfer
    /// rates computed over a near-zero interval (spikes or zeros).
    last: Mutex<Option<(Instant, Overview)>>,
    /// The app's config folder (role, invites, SSH users), set at startup.
    config_dir: Mutex<Option<PathBuf>>,
    /// Whether the owner's password was typed recently (team computers).
    session: Mutex<owner_lock::Session>,
    /// Newest recorded change per folder ID, for "última mudança".
    last_change: Mutex<std::collections::HashMap<String, String>>,
}

impl AppState {
    fn dir(&self) -> Result<PathBuf, String> {
        lock(&self.config_dir)
            .clone()
            .ok_or_else(|| "pasta de configuração indisponível".into())
    }

    fn note_changes(&self, entries: &[activity::Entry]) {
        let mut map = lock(&self.last_change);
        for e in entries {
            let cur = map.get(&e.folder_id).map(String::as_str);
            if let Some(t) = overview::newest(cur, Some(&e.time)) {
                map.insert(e.folder_id.clone(), t);
            }
        }
    }

    /// Records an action done through the app (best effort).
    fn audit(&self, action: &str, detail: &str) {
        if let Ok(dir) = self.dir() {
            audit::record(&dir, office::now(), action, detail);
        }
    }

    /// This computer's role. An administrator's lock wins over the file in
    /// the person's own account.
    fn workspace(&self) -> Workspace {
        let ws = self
            .dir()
            .map(|d| office::read_workspace(&d))
            .unwrap_or_default();
        office::apply_admin_lock(ws, owner_lock::admin_lock())
    }

    /// The owner's password record in force here, and whether it is the
    /// administrator's copy.
    fn owner_lock(&self) -> Option<(owner_lock::LockFile, bool)> {
        owner_lock::admin_lock().map(|l| (l, true)).or_else(|| {
            let dir = self.dir().ok()?;
            owner_lock::read(&dir.join(owner_lock::LOCK_FILE)).map(|l| (l, false))
        })
    }

    fn is_locked(&self) -> bool {
        // Not "is a member": a lost role file must not open the computer.
        self.workspace().role != Role::Hub
            && self.owner_lock().is_some_and(|(l, _)| {
                lock(&self.session)
                    .remaining(&l.verifier, Instant::now())
                    .is_none()
            })
    }

    /// Call first in every command that changes or stops syncing. The UI
    /// recognises the prefix and asks for the password.
    fn require_unlocked(&self) -> Result<(), String> {
        if self.is_locked() {
            return Err("[bloqueado] Esta mudança pede a senha da central.".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct FolderConflicts {
    folder_id: String,
    label: String,
    conflicts: Vec<ConflictEntry>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct VersioningView {
    /// `None` = a type the app does not manage (e.g. external): shown
    /// read-only, never overwritten by accident.
    choice: Option<Choice>,
    kind: String,
}

/// Folder root from Syncthing's own config (never from the UI), with
/// Syncthing's `~` expansion.
fn folder_root(c: &SyncthingClient, folder_id: &str) -> Result<PathBuf, String> {
    let f = c.folder(folder_id).map_err(|e| e.to_string())?;
    let p = &f.path;
    let rest = if p == "~" {
        Some("")
    } else {
        p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\"))
    };
    if let Some(rest) = rest {
        // Same variable Syncthing uses for `~` on each OS (Git Bash may
        // set HOME on Windows to something else).
        let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
        let home = std::env::var_os(var).ok_or("pasta pessoal desconhecida")?;
        return Ok(PathBuf::from(home).join(rest));
    }
    Ok(PathBuf::from(p))
}

/// Peer-offered folder labels end up in OS notifications: drop control and
/// invisible/bidi characters and cap the length.
fn clean_label(s: &str) -> String {
    clean_text(s, 80)
}

fn clean_text(s: &str, max: usize) -> String {
    let cleaned: String = s
        .chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(c, '\u{00AD}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
        })
        .collect();
    let mut out: String = cleaned.trim().chars().take(max).collect();
    if cleaned.trim().chars().count() > max {
        out.push('…');
    }
    out
}

fn scan_all_conflicts(c: &SyncthingClient) -> Result<Vec<FolderConflicts>, String> {
    let mut out = Vec::new();
    for f in c.folders().map_err(|e| e.to_string())? {
        let Ok(root) = folder_root(c, &f.id) else {
            continue;
        };
        // A folder whose path is missing/unreadable is reported by the
        // overview as an error; skip it here.
        let Ok(r) = resolve::scan(&root, CONFLICT_SCAN_LIMIT) else {
            continue;
        };
        out.push(FolderConflicts {
            label: if f.label.is_empty() {
                f.id.clone()
            } else {
                f.label.clone()
            },
            folder_id: f.id,
            conflicts: r.conflicts,
            truncated: r.truncated,
        });
    }
    Ok(out)
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
enum Snapshot {
    Ok { overview: Box<Overview> },
    NotInstalled { message: String },
    NotRunning { message: String },
}

/// Syncthing home: the service's standard location, or `TWINFOLDERS_HOME`
/// for development against a throwaway instance (key then read from its
/// config.xml instead of the OS credential store).
fn home() -> Result<(PathBuf, bool), String> {
    if let Some(h) = std::env::var_os("TWINFOLDERS_HOME") {
        return Ok((PathBuf::from(h), true));
    }
    ServiceConfig::for_current_user(PathBuf::new())
        .map(|c| (c.home, false))
        .map_err(|e| e.to_string())
}

fn connect() -> Result<SyncthingClient, Snapshot> {
    let not_installed = |message: String| Snapshot::NotInstalled { message };
    let (home, _dev) = home().map_err(not_installed)?;
    let xml = std::fs::read_to_string(home.join("config.xml")).map_err(|_| {
        not_installed(format!(
            "O serviço em segundo plano ainda não foi ligado neste computador ({} não existe).",
            home.display()
        ))
    })?;
    let gui = stconfig::read_gui(&xml).map_err(|e| not_installed(e.to_string()))?;
    let gui_port = gui
        .address
        .rsplit(':')
        .next()
        .and_then(|p| p.parse::<u16>().ok())
        .ok_or_else(|| {
            not_installed(format!("endereço inválido no config.xml: {}", gui.address))
        })?;
    // config.xml (owner-only, written by the service install) is the source
    // of truth for the key; the OS credential store only mirrors it. Reading
    // the store from the app would trigger a Keychain prompt on macOS (the
    // item belongs to the CLI binary that created it) and block the first
    // connection until someone answers it, without adding any protection.
    let key = gui.api_key.clone();
    if key.is_empty() {
        return Err(not_installed(
            "config.xml sem chave da API; reinstale o serviço com `twinfolders service install`"
                .into(),
        ));
    }
    let cfg = ServiceConfig {
        syncthing_bin: PathBuf::new(),
        home,
        log_dir: PathBuf::new(),
        gui_port,
        listen_port: 0,
    };
    service::client_for(&cfg, &key).map_err(|e| not_installed(e.to_string()))
}

fn cached_client(st: &AppState) -> Result<SyncthingClient, Snapshot> {
    let mut slot = lock(&st.client);
    if let Some(c) = slot.as_ref() {
        return Ok(c.clone());
    }
    let c = connect()?;
    *slot = Some(c.clone());
    Ok(c)
}

const MIN_SNAPSHOT_GAP: Duration = Duration::from_secs(1);

fn snapshot(st: &AppState) -> Snapshot {
    // Held for the whole snapshot: serializes concurrent refreshes.
    let mut last = lock(&st.last);
    if let Some((at, ov)) = last.as_ref() {
        if at.elapsed() < MIN_SNAPSHOT_GAP {
            return Snapshot::Ok {
                overview: Box::new(ov.clone()),
            };
        }
    }
    let client = match cached_client(st) {
        Ok(c) => c,
        Err(s) => return s,
    };
    let prev = lock(&st.rates).clone();
    match overview::collect(&client, prev.as_ref()) {
        Ok((mut ov, sample)) => {
            for f in &mut ov.folders {
                let here = lock(&st.last_change).get(&f.id).cloned();
                f.last_sync = overview::newest(f.last_sync.as_deref(), here.as_deref());
            }
            finish_join(st, &client, &ov);
            *lock(&st.rates) = Some(sample);
            *last = Some((Instant::now(), ov.clone()));
            Snapshot::Ok {
                overview: Box::new(ov),
            }
        }
        Err(e) => {
            // Reconnect next time (daemon restarted, key rotated, ...).
            *lock(&st.client) = None;
            *lock(&st.rates) = None;
            *last = None;
            Snapshot::NotRunning {
                message: format!("Não foi possível falar com o Syncthing local: {e}"),
            }
        }
    }
}

#[tauri::command]
async fn get_overview(state: State<'_, Arc<AppState>>) -> Result<Snapshot, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || snapshot(&st))
        .await
        .map_err(|e| e.to_string())
}

/// Runs `f` with the connected client on a worker thread.
async fn with_client<T: Send + 'static>(
    state: &Arc<AppState>,
    f: impl FnOnce(&SyncthingClient) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let st = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let c = cached_client(&st).map_err(|s| match s {
            Snapshot::NotInstalled { message } | Snapshot::NotRunning { message } => message,
            Snapshot::Ok { .. } => unreachable!(),
        })?;
        f(&c)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    /// OS account name, for the greeting/avatar. Never leaves this machine.
    user: String,
    os: &'static str,
    version: String,
}

#[tauri::command]
fn get_profile(app: AppHandle) -> Profile {
    let user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_default();
    Profile {
        user,
        os: std::env::consts::OS,
        version: app.package_info().version.to_string(),
    }
}

/* ---------- first-run setup ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Setup {
    os: &'static str,
    /// Where Syncthing was found, if anywhere.
    syncthing: Option<String>,
    /// Package manager that can install it (`brew` / `winget`), if present.
    package_manager: Option<setup::PackageManager>,
    /// The install command, shown so the person can also run it themself.
    install_command: Option<String>,
    /// `None` when Tailscale is running; otherwise what to do, in pt-BR.
    tailscale_problem: Option<String>,
}

#[tauri::command]
async fn get_setup() -> Result<Setup, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let pm = setup::package_manager();
        Setup {
            os: std::env::consts::OS,
            syncthing: setup::find_syncthing().map(|p| p.display().to_string()),
            package_manager: pm.as_ref().map(|(k, _)| *k),
            install_command: pm
                .as_ref()
                .map(|(k, bin)| setup::syncthing_install_words(*k, bin).join(" ")),
            tailscale_problem: match tailscale::status() {
                Ok(s) if s.running() => None,
                Ok(_) => Some("o Tailscale está instalado, mas não está conectado.".into()),
                Err(e) => Some(e),
            },
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Opens a terminal running the package manager's "install Syncthing"
/// command, so the person sees the progress and any password prompt.
/// The command is built here from fixed words, never taken from the UI.
#[tauri::command]
async fn install_syncthing() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (pm, bin) = setup::package_manager().ok_or(
            "nenhum instalador de programas encontrado (Homebrew no Mac, winget no Windows)",
        )?;
        let words = setup::syncthing_install_words(pm, &bin);
        let refs: Vec<&str> = words.iter().map(String::as_str).collect();
        let (prog, args) = setup::terminal_command(&refs)?;
        let mut child = std::process::Command::new(prog)
            .args(args)
            .spawn()
            .map_err(|e| format!("não foi possível abrir o terminal: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Installs and starts the background service (same as
/// `twinfolders service install`): per-user, no administrator rights.
/// Returns this computer's device ID.
#[tauri::command]
async fn install_service(state: State<'_, Arc<AppState>>) -> Result<String, String> {
    if owner_lock::admin_lock().is_some() {
        return Err("o administrador deste computador cuida da sincronização; reinicie o computador e, se não voltar, chame a central".into());
    }
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bin = setup::find_syncthing()
            .ok_or("o Syncthing ainda não está instalado neste computador")?;
        let cfg = ServiceConfig::for_current_user(bin).map_err(|e| e.to_string())?;
        let id = service::install(&cfg).map_err(|e| e.to_string())?;
        // Next snapshot connects to the new instance.
        *lock(&st.client) = None;
        *lock(&st.last) = None;
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ---------- remote access (SSH over Tailscale) ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteMachine {
    device_id: String,
    name: String,
    /// MagicDNS name or tailnet IP; `None` when not found in the tailnet.
    host: Option<String>,
    online: bool,
    os: String,
    /// Account to log in as on that computer (saved, or this account's name).
    user: String,
    /// Tailnet IPv4, for the reachability check only.
    #[serde(skip)]
    ip: Option<std::net::Ipv4Addr>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteAccess {
    /// Plain-language problem with Tailscale here, if any.
    problem: Option<String>,
    machines: Vec<RemoteMachine>,
}

fn remote_file(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("remote.json"))
}

fn load_users(app: &AppHandle) -> std::collections::BTreeMap<String, String> {
    remote_file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn local_user() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_default()
}

fn remote_access(c: &SyncthingClient, app: &AppHandle) -> Result<RemoteAccess, String> {
    let users = load_users(app);
    let my_id = c.my_id().map_err(|e| e.to_string())?;
    let conns = c.connections().map_err(|e| e.to_string())?;
    let (problem, peers) = match tailscale::status() {
        Ok(s) if s.running() => (None, s.peers),
        Ok(_) => (
            Some("o Tailscale está instalado, mas desconectado. Abra o app do Tailscale e entre na sua conta.".into()),
            Vec::new(),
        ),
        Err(e) => (Some(e), Vec::new()),
    };
    let machines = c
        .devices()
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|d| d.device_id != my_id)
        .map(|d| {
            let live = conns
                .get(&d.device_id)
                .map(|x| x.address.clone())
                .unwrap_or_default();
            let mut addrs: Vec<&str> = vec![live.as_str()];
            addrs.extend(d.addresses.iter().map(String::as_str));
            let peer = tailscale::match_device(&peers, &addrs);
            RemoteMachine {
                user: users.get(&d.device_id).cloned().unwrap_or_else(local_user),
                host: peer.and_then(|p| p.host()),
                online: peer.is_some_and(|p| p.online),
                os: peer.map(|p| p.os.clone()).unwrap_or_default(),
                ip: peer.and_then(|p| p.ipv4()),
                name: d.name,
                device_id: d.device_id,
            }
        })
        .collect();
    Ok(RemoteAccess { problem, machines })
}

#[tauri::command]
async fn get_remote_access(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
) -> Result<RemoteAccess, String> {
    with_client(state.inner(), move |c| remote_access(c, &app)).await
}

/// Saves which account to use on the other computer.
#[tauri::command]
fn set_ssh_user(app: AppHandle, device_id: String, user: String) -> Result<(), String> {
    let user = user.trim().to_string();
    if !tailscale::valid_user(&user) {
        return Err(
            "nome de usuário inválido: use só letras, números, ponto, _ ou - (sem espaços)".into(),
        );
    }
    let path = remote_file(&app).ok_or("pasta de configuração do app indisponível")?;
    let mut users = load_users(&app);
    users.insert(device_id, user);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(
        &path,
        serde_json::to_string_pretty(&users).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

/// What "Acessar" can do right now, checked for real before the click.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteCheck {
    /// This computer's own Tailscale problem, if any.
    problem: Option<String>,
    name: String,
    /// Found in the tailnet at all.
    found: bool,
    online: bool,
    os: String,
    user: String,
    /// Remote Desktop / Screen Sharing port answered (None: not checked).
    screen: Option<bool>,
    /// SSH port answered (None: not checked).
    terminal: Option<bool>,
    /// The app that shows a Windows screen is installed here (None: not needed).
    viewer: Option<bool>,
}

fn port_open(ip: std::net::Ipv4Addr, port: u16) -> bool {
    let addr = std::net::SocketAddr::from((ip, port));
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(2500)).is_ok()
}

/// Windows App (or the older Microsoft Remote Desktop) on a Mac.
fn rdp_viewer_installed() -> bool {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    ["Windows App.app", "Microsoft Remote Desktop.app"]
        .iter()
        .any(|app| {
            PathBuf::from("/Applications").join(app).exists()
                || home
                    .as_ref()
                    .is_some_and(|h| h.join("Applications").join(app).exists())
        })
}

/// Checks, before connecting, whether the other computer can be reached
/// from wherever this one is: on the tailnet, online, screen and SSH ports
/// answering over Tailscale, and the viewer app installed here.
#[tauri::command]
async fn check_remote(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    device_id: String,
) -> Result<RemoteCheck, String> {
    if state.workspace().role == Role::Member {
        return Err(
            "este é um computador do time: o acesso a outros computadores é feito pela central."
                .into(),
        );
    }
    with_client(state.inner(), move |c| {
        let access = remote_access(c, &app)?;
        let m = access
            .machines
            .into_iter()
            .find(|m| m.device_id == device_id)
            .ok_or("computador não encontrado")?;
        let reach = |port: Option<u16>| -> Option<bool> {
            match (m.online, m.ip, port) {
                (true, Some(ip), Some(p)) => Some(port_open(ip, p)),
                _ => None,
            }
        };
        // Both probes at once: a closed port answers fast, a silent one waits.
        let screen_port = tailscale::screen_port(&m.os);
        let (screen, terminal) = std::thread::scope(|s| {
            let a = s.spawn(|| reach(screen_port));
            let b = s.spawn(|| reach(Some(tailscale::SSH_PORT)));
            (a.join().unwrap_or(None), b.join().unwrap_or(None))
        });
        let viewer = (cfg!(target_os = "macos") && m.os.eq_ignore_ascii_case("windows"))
            .then(rdp_viewer_installed);
        Ok(RemoteCheck {
            problem: access.problem,
            found: m.host.is_some(),
            online: m.online,
            os: m.os,
            user: m.user,
            name: m.name,
            screen,
            terminal,
            viewer,
        })
    })
    .await
}

/// Opens the system terminal running `ssh user@host` for a paired computer.
/// Host and user are resolved here (tailnet + saved settings), never taken
/// from the UI, and validated before reaching the command line.
#[tauri::command]
async fn open_terminal(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    device_id: String,
) -> Result<(), String> {
    if state.workspace().role == Role::Member {
        return Err("este é um computador do time: ele não abre terminal em outro computador. Isso é feito pela central.".into());
    }
    with_client(state.inner(), move |c| {
        let access = remote_access(c, &app)?;
        if let Some(p) = access.problem {
            return Err(p);
        }
        let m = access
            .machines
            .into_iter()
            .find(|m| m.device_id == device_id)
            .ok_or("computador não encontrado")?;
        let host = m.host.ok_or_else(|| {
            format!(
                "{} não aparece no seu Tailscale. Instale e entre com a mesma conta nos dois.",
                m.name
            )
        })?;
        let target = tailscale::ssh_target(&m.user, &host)?;
        let (prog, args) = tailscale::terminal_command(&target)?;
        let mut child = std::process::Command::new(prog)
            .args(args)
            .spawn()
            .map_err(|e| format!("não foi possível abrir o terminal: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    })
    .await
}

/// Shows the other computer's screen: Remote Desktop to a Windows PC
/// (Windows App on the Mac, mstsc on Windows), Screen Sharing to a Mac.
/// Host, user and OS come from the tailnet and saved settings, never from
/// the UI; everything is validated before reaching a file or command.
#[tauri::command]
async fn open_screen(
    state: State<'_, Arc<AppState>>,
    app: AppHandle,
    device_id: String,
) -> Result<(), String> {
    if state.workspace().role == Role::Member {
        return Err("este é um computador do time: ele não vê a tela de outro computador. Isso é feito pela central.".into());
    }
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let st = state.inner().clone();
    with_client(state.inner(), move |c| {
        let access = remote_access(c, &app)?;
        if let Some(p) = access.problem {
            return Err(p);
        }
        let m = access
            .machines
            .into_iter()
            .find(|m| m.device_id == device_id)
            .ok_or("computador não encontrado")?;
        let host = m.host.ok_or_else(|| {
            format!("{} não aparece no seu Tailscale. Instale e entre com a mesma conta nos dois.", m.name)
        })?;
        let (prog, args) = match tailscale::screen_command(std::env::consts::OS, &m.os, &host, &m.user)? {
            tailscale::Screen::Command { program, args } => (program, args),
            tailscale::Screen::RdpFile { name, contents } => {
                std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
                let path = cache.join(name);
                let mut opts = std::fs::OpenOptions::new();
                opts.write(true).create(true).truncate(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    opts.mode(0o600);
                }
                use std::io::Write;
                opts.open(&path)
                    .and_then(|mut f| f.write_all(contents.as_bytes()))
                    .map_err(|e| e.to_string())?;
                ("open".to_string(), vec![path.to_string_lossy().into_owned()])
            }
        };
        let mut child = std::process::Command::new(&prog)
            .args(&args)
            .spawn()
            .map_err(|e| format!("não foi possível abrir a tela remota: {e}"))?;
        let wait = std::thread::spawn(move || child.wait());
        // `open` on a .rdp without the Windows App installed fails fast:
        // explain where to get it instead of failing silently.
        if prog == "open" && args.iter().any(|a| a.ends_with(".rdp")) {
            if let Ok(Ok(status)) = wait.join() {
                if !status.success() {
                    return Err("instale o app Windows App (da Microsoft, grátis na App Store) para ver a tela de um PC Windows".into());
                }
            }
        }
        st.audit("Tela remota aberta", &m.name);
        Ok(())
    })
    .await
}

/// Adds the other computer by its ID (as pasted) and optional address.
/// The other side then gets a pairing request to approve. Returns the
/// canonical ID.
#[tauri::command]
async fn add_device(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    name: String,
    address: String,
) -> Result<String, String> {
    state.require_unlocked()?;
    if let Ok(id) = twinfolders_core::peer::normalize_device_id(&device_id) {
        office::member_guard(&state.workspace(), &[&id])?;
    }
    with_client(state.inner(), move |c| {
        twinfolders_core::peer::add_peer(
            c,
            &device_id,
            &name,
            &address,
            service::DEFAULT_LISTEN_PORT,
        )
        .map_err(|e| e.to_string())
    })
    .await
}

/// Explicit user approval of a device that asked to pair.
#[tauri::command]
async fn approve_device(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    name: String,
) -> Result<(), String> {
    state.require_unlocked()?;
    let note = format!("{} ({})", invite::parse_tag(&name).0, short(&device_id));
    let ws = state.workspace();
    office::member_guard(&ws, &[&device_id])?;
    let dir = state.dir()?;
    let failed = with_client(state.inner(), move |c| {
        // An invited computer shows `name [tf:CODE]`: save the clean name,
        // use up the invite and offer the folders chosen for it.
        let (clean, proof) = invite::parse_tag(&name);
        let pending = PendingDevice {
            device_id: device_id.clone(),
            name: clean,
            address: String::new(),
            time: String::new(),
        };
        pairing::approve_device(c, &pending, None).map_err(|e| e.to_string())?;
        let Some(proof) = proof else {
            return Ok(Vec::new());
        };
        let mut list = office::read_invites(&dir);
        let now = office::now();
        let codes = office::open_codes(&list, now);
        let Some(code) = invite::match_code(&codes, &device_id, &proof).map(str::to_string) else {
            return Ok(Vec::new());
        };
        let Some(folders) = office::open_invite(&list, &code, now).map(|r| r.folders.clone())
        else {
            return Ok(Vec::new());
        };
        if let Some(r) = list.iter_mut().find(|r| r.code == code) {
            r.used_by = Some(device_id.clone());
        }
        office::write_invites(&dir, &list)?;
        let my_id = c.my_id().map_err(|e| e.to_string())?;
        pairing::offer_folders(c, &my_id, &device_id, &folders).map_err(|e| e.to_string())
    })
    .await?;
    // Approved either way: record it before reporting folders left out.
    state.audit("Computador aprovado", &note);
    if failed.is_empty() {
        return Ok(());
    }
    Err(format!(
        "o computador foi aprovado, mas estas pastas não foram oferecidas a ele: {}. Compartilhe-as em Pastas.",
        failed.join(", ")
    ))
}

/// Pre-share check of a local folder (Windows-invalid names, case
/// collisions, cloud-only placeholders, symlinks).
#[tauri::command]
async fn scan_folder(path: String) -> Result<preflight::Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        preflight::scan(std::path::Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Shares a local folder with one paired device. Returns the folder ID.
#[tauri::command]
async fn share_folder(
    state: State<'_, Arc<AppState>>,
    path: String,
    label: String,
    peer_ids: Vec<String>,
    extra_ignores: Vec<String>,
) -> Result<String, String> {
    state.require_unlocked()?;
    let note = format!("\"{label}\" com {} computador(es)", peer_ids.len());
    let refs: Vec<&str> = peer_ids.iter().map(String::as_str).collect();
    let ws = state.workspace();
    office::member_guard(&ws, &refs)?;
    let hub = ws.role == Role::Hub;
    with_client(state.inner(), move |c| {
        let local_id = c.my_id().map_err(|e| e.to_string())?;
        let id = pairing::folder_id_for(&label);
        let peers: Vec<&str> = peer_ids.iter().map(String::as_str).collect();
        let extras: Vec<&str> = extra_ignores.iter().map(String::as_str).collect();
        pairing::share_folder(
            c,
            &ShareRequest {
                id: &id,
                label: &label,
                path: std::path::Path::new(&path),
                local_id: &local_id,
                peer_ids: &peers,
                allow_no_peers: hub,
                extra_ignores: &extras,
            },
        )
        .map_err(|e| e.to_string())?;
        Ok(id)
    })
    .await
    .inspect(|_| state.audit("Pasta compartilhada", &note))
}

/// Sets which paired computers a folder is shared with.
#[tauri::command]
async fn set_folder_peers(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    peer_ids: Vec<String>,
) -> Result<(), String> {
    state.require_unlocked()?;
    let note = format!("{folder_id}: agora com {} computador(es)", peer_ids.len());
    let refs: Vec<&str> = peer_ids.iter().map(String::as_str).collect();
    office::member_guard(&state.workspace(), &refs)?;
    with_client(state.inner(), move |c| {
        let local_id = c.my_id().map_err(|e| e.to_string())?;
        let peers: Vec<&str> = peer_ids.iter().map(String::as_str).collect();
        pairing::set_folder_peers(c, &folder_id, &local_id, &peers).map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Compartilhamento alterado", &note))
}

/// Disconnects a computer: unshares every folder with it and removes it.
/// Its files stay where they are.
#[tauri::command]
async fn remove_device(state: State<'_, Arc<AppState>>, device_id: String) -> Result<(), String> {
    state.require_unlocked()?;
    let role = state.workspace().role;
    if role == Role::Member {
        return Err("num computador do time, só a central desconecta computadores".into());
    }
    let dir = state.dir()?;
    let id = device_id.clone();
    let name = with_client(state.inner(), move |c| {
        let name = c
            .devices()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|d| d.device_id == id)
            .map(|d| d.name)
            .unwrap_or_default();
        pairing::remove_device(c, &id).map_err(|e| e.to_string())?;
        if !name.is_empty() {
            // The activity list still has to say who it was.
            let _ = office::remember_former(&dir, &short(&id), &name);
        }
        if role == Role::Hub {
            // It keeps trying to connect: don't ask the owner every time.
            let _ = c.ignore_device(&id, &name);
        }
        Ok(name)
    })
    .await?;
    state.audit(
        "Computador desconectado",
        format!("{name} ({})", short(&device_id)).trim(),
    );
    Ok(())
}

/// Refuses a computer that asked to connect; it stops appearing until the
/// central makes a new invite.
#[tauri::command]
async fn refuse_device(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    name: String,
) -> Result<(), String> {
    state.require_unlocked()?;
    let clean = clean_label(&invite::parse_tag(&name).0);
    let note = format!("{clean} ({})", short(&device_id));
    let id = twinfolders_core::peer::normalize_device_id(&device_id).map_err(|e| e.to_string())?;
    with_client(state.inner(), move |c| {
        c.ignore_device(&id, &clean).map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Pedido recusado", &note))
}

/// Names of computers no longer connected, by short ID.
#[tauri::command]
fn get_former_devices(
    state: State<'_, Arc<AppState>>,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    Ok(office::read_former(&state.dir()?))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SavedVersion {
    path: String,
    /// Syncthing's key for this version, sent back to restore it.
    version_time: String,
    mod_time: String,
    size: u64,
    /// No file is in that place now: it was deleted or renamed.
    deleted: bool,
}

#[derive(Serialize)]
struct SavedVersions {
    items: Vec<SavedVersion>,
    /// How many there are; `items` holds the newest ones.
    total: usize,
}

const VERSIONS_LIMIT: usize = 20_000;

/// Versions kept on this computer, newest first.
#[tauri::command]
async fn list_versions(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
) -> Result<SavedVersions, String> {
    with_client(state.inner(), move |c| {
        let root = folder_root(c, &folder_id)?;
        let all = c.folder_versions(&folder_id).map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for (path, versions) in all.as_object().into_iter().flatten() {
            let deleted = !root.join(path).exists();
            for v in versions.as_array().into_iter().flatten() {
                let text = |k: &str| v[k].as_str().unwrap_or_default().to_string();
                out.push(SavedVersion {
                    path: path.clone(),
                    version_time: text("versionTime"),
                    mod_time: text("modTime"),
                    size: v["size"].as_u64().unwrap_or(0),
                    deleted,
                });
            }
        }
        out.sort_by_cached_key(|v| {
            std::cmp::Reverse(overview::to_unix(&v.version_time).unwrap_or(0))
        });
        let total = out.len();
        out.truncate(VERSIONS_LIMIT);
        Ok(SavedVersions { items: out, total })
    })
    .await
}

/// Puts a kept version back. What is there now is archived first.
#[tauri::command]
async fn restore_version(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    path: String,
    version_time: String,
) -> Result<(), String> {
    let note = format!("{folder_id}: {path}");
    with_client(state.inner(), move |c| {
        c.restore_version(&folder_id, &path, &version_time)
            .map_err(|e| e.to_string())?;
        let _ = c.scan(&folder_id);
        Ok(())
    })
    .await
    .inspect(|_| state.audit("Arquivo recuperado", &note))
}

/// Names another computer after the person who uses it ("Bruno
/// (estagiário)"). Only this computer's view changes: Syncthing keeps the
/// name in the local config, and the other side never sees it.
#[tauri::command]
async fn rename_device(
    state: State<'_, Arc<AppState>>,
    device_id: String,
    name: String,
) -> Result<String, String> {
    state.require_unlocked()?;
    if state.workspace().role == Role::Member {
        return Err(
            "num computador do time, os nomes dos computadores são definidos pela central".into(),
        );
    }
    let name = clean_label(name.trim());
    if name.trim().is_empty() {
        return Err("escreva um nome".into());
    }
    let note = format!("{} → {name}", short(&device_id));
    let saved = name.clone();
    with_client(state.inner(), move |c| {
        if c.my_id().map_err(|e| e.to_string())? == device_id {
            return Err("este é o próprio computador, não um do time".into());
        }
        c.set_device_name(&device_id, &name)
            .map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Computador renomeado", &note))
    .map(|_| saved)
}

/* ---------- role of this computer and office invites ---------- */

#[tauri::command]
fn get_workspace(state: State<'_, Arc<AppState>>) -> Workspace {
    state.workspace()
}

/// Office computers open the app at login: alerts and the activity record
/// need it running (best effort). The mark remembers it was done, so a later
/// "off" in Preferences stays off.
fn start_with_computer(app: &AppHandle, dir: &std::path::Path) {
    let _ = app.autolaunch().enable();
    let _ = std::fs::write(dir.join(AUTOSTART_SET), "");
}
const AUTOSTART_SET: &str = "autostart-set";

#[tauri::command]
fn set_role(app: AppHandle, state: State<'_, Arc<AppState>>, role: Role) -> Result<(), String> {
    state.require_unlocked()?;
    let dir = state.dir()?;
    if role != Role::Member && owner_lock::admin_lock().is_some() {
        return Err("este computador foi protegido pelo administrador do Windows; tire essa proteção antes de mudar o papel (guia do escritório)".into());
    }
    let mut ws = office::read_workspace(&dir);
    ws.role = role;
    if role != Role::Member {
        // Leaving the team: forget the central and any pending join.
        ws.hub_id = None;
        ws.hub_name = None;
        ws.joining = None;
    }
    office::write_workspace(&dir, &ws)?;
    if role == Role::Personal {
        // The password belonged to the team this computer just left.
        office::write_lock(&dir, None)?;
    }
    if role != Role::Personal {
        start_with_computer(&app, &dir);
    }
    state.audit("Papel alterado", &format!("{role:?}"));
    Ok(())
}

/* ---------- owner password (team computers) ---------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LockView {
    has_password: bool,
    locked: bool,
    /// Unix seconds, while unlocked.
    unlocked_until: Option<u64>,
    by_admin: bool,
    can_protect: bool,
}

fn lock_view(st: &AppState) -> LockView {
    let found = st.owner_lock();
    let member = st.workspace().role != Role::Hub;
    let by_admin = found.as_ref().is_some_and(|(_, admin)| *admin);
    let left = found
        .as_ref()
        .and_then(|(l, _)| lock(&st.session).remaining(&l.verifier, Instant::now()));
    LockView {
        has_password: found.is_some(),
        locked: member && found.is_some() && left.is_none(),
        unlocked_until: left
            .filter(|_| member && found.is_some())
            .map(|d| office::now() + d.as_secs()),
        by_admin,
        can_protect: cfg!(windows) && member && found.is_some() && !by_admin,
    }
}

#[tauri::command]
fn get_lock(state: State<'_, Arc<AppState>>) -> LockView {
    lock_view(&state)
}

/// Runs a password check off the UI thread. The session stays held while it
/// hashes, so guesses cannot run in parallel.
async fn with_session<T: Send + 'static>(
    state: &Arc<AppState>,
    f: impl FnOnce(&AppState, &mut owner_lock::Session) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let st = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut session = lock(&st.session);
        f(&st, &mut session)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn unlock(state: State<'_, Arc<AppState>>, password: String) -> Result<LockView, String> {
    let r = with_session(state.inner(), move |st, session| match st.owner_lock() {
        Some((l, _)) => session.unlock(&l.verifier, &password, Instant::now()),
        None => Ok(()),
    })
    .await;
    match r {
        Ok(()) => state.audit("Desbloqueado com a senha da central", ""),
        Err(e) => {
            state.audit("Tentativa de desbloqueio recusada", &e);
            return Err(e);
        }
    }
    Ok(lock_view(&state))
}

#[tauri::command]
fn relock(state: State<'_, Arc<AppState>>) -> LockView {
    lock(&state.session).relock();
    lock_view(&state)
}

/// Creates, changes (`current` is then required) or removes the password
/// that new invites carry. A team computer only gets it from an invite:
/// otherwise whoever sits at one without a password could create it.
#[tauri::command]
async fn set_owner_password(
    state: State<'_, Arc<AppState>>,
    current: Option<String>,
    password: Option<String>,
) -> Result<LockView, String> {
    let dir = state.dir()?;
    if state.workspace().role == Role::Member {
        return Err(
            "num computador do time, a senha vem da central: cole aqui um convite novo".into(),
        );
    }
    let removing = password.is_none();
    with_session(state.inner(), move |st, session| {
        if let Some((l, _)) = st.owner_lock() {
            // Same limit on guesses as unlocking.
            session.unlock(&l.verifier, &current.unwrap_or_default(), Instant::now())?;
        }
        let verifier = password
            .as_deref()
            .map(owner_lock::new_verifier)
            .transpose()?;
        office::write_lock(&dir, verifier.as_deref())
    })
    .await?;
    state.audit(
        if removing {
            "Senha da central removida"
        } else {
            "Senha da central definida"
        },
        "",
    );
    Ok(lock_view(&state))
}

/// Opens Windows' administrator prompt to put the lock, the program and its
/// task out of reach of this account (`scripts/protect-windows.ps1`).
#[tauri::command]
async fn protect_computer(app: AppHandle, state: State<'_, Arc<AppState>>) -> Result<(), String> {
    state.require_unlocked()?;
    let dir = state.dir()?;
    let script = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("scripts")
        .join("protect-windows.ps1");
    // Never run as administrator a script this account could have edited.
    // Real paths on both sides, so a link cannot pass for Program Files.
    let real = |p: PathBuf| std::fs::canonicalize(p).ok();
    let inside = match (
        real(script.clone()),
        machine::program_files().and_then(real),
    ) {
        (Some(s), Some(p)) => s.starts_with(p),
        _ => false,
    };
    if !inside {
        return Err("o TwinFolders não foi instalado para todos os usuários deste PC. Instale pelo arquivo .msi e tente de novo.".into());
    }
    if !script.is_file() {
        return Err("arquivo de proteção não encontrado; reinstale o TwinFolders".into());
    }
    tauri::async_runtime::spawn_blocking(move || service::protect(&script, &dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            format!("o Windows não abriu a janela de administrador, ou ela foi recusada: {e}")
        })?;
    // The owner checks next that their own password still opens it.
    lock(&state.session).relock();
    state.audit("Proteção do Windows iniciada", "");
    Ok(())
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, state: State<'_, Arc<AppState>>, on: bool) -> Result<(), String> {
    if on {
        return app.autolaunch().enable().map_err(|e| e.to_string());
    }
    state.require_unlocked()?;
    app.autolaunch().disable().map_err(|e| e.to_string())
}

/// This computer's name as the other side sees it.
fn my_device_name(c: &SyncthingClient, my_id: &str) -> String {
    c.devices()
        .ok()
        .and_then(|ds| ds.into_iter().find(|d| d.device_id == my_id))
        .map(|d| d.name)
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| my_id.chars().take(7).collect())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenInvite {
    code: String,
    expires: u64,
    folders: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Invites {
    open: Vec<OpenInvite>,
    /// Pending device ID -> code of the open invite it carries.
    matches: std::collections::BTreeMap<String, String>,
}

/// Creates a one-time invite (24 h) for a team computer. `folders` are
/// offered to it as soon as the central approves it. Returns the text to
/// send to the person at that computer.
#[tauri::command]
async fn create_invite(
    state: State<'_, Arc<AppState>>,
    folders: Vec<String>,
) -> Result<String, String> {
    let note = format!("{} pasta(s) oferecida(s)", folders.len());
    let dir = state.dir()?;
    with_client(state.inner(), move |c| {
        let my_id = c.my_id().map_err(|e| e.to_string())?;
        let known: Vec<String> = c
            .folders()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|f| f.id)
            .collect();
        if let Some(f) = folders.iter().find(|f| !known.contains(f)) {
            return Err(format!("pasta desconhecida: {f}"));
        }
        // The central's Tailscale address helps a computer on another
        // network find it; on the same network discovery does it alone.
        let addrs: Vec<String> = tailscale::status()
            .ok()
            .and_then(|s| s.me)
            .and_then(|me| me.ips.into_iter().find(|ip| ip.contains('.')))
            .map(|ip| vec![format!("tcp://{ip}:{}", service::DEFAULT_LISTEN_PORT)])
            .unwrap_or_default();
        // Someone refused before may be the one being invited now.
        let _ = c.clear_ignored_devices();
        let now = office::now();
        let code = invite::new_code();
        let key = invite::new_key();
        let mut inv = invite::Invite::new(
            &my_id,
            &my_device_name(c, &my_id),
            addrs,
            code.clone(),
            key.clone(),
            now,
        );
        inv.lock = owner_lock::read(&dir.join(owner_lock::LOCK_FILE)).map(|l| l.verifier);
        if inv
            .lock
            .as_deref()
            .is_some_and(|l| !owner_lock::valid_verifier(l))
        {
            return Err(
                "o registro da senha do time está danificado; crie a senha de novo em Preferências"
                    .into(),
            );
        }
        let mut list = office::read_invites(&dir);
        list.push(office::InviteRecord {
            code,
            key,
            created: now,
            expires: inv.exp,
            folders,
            used_by: None,
        });
        office::write_invites(&dir, &list)?;
        Ok(inv.encode())
    })
    .await
    .inspect(|_| state.audit("Convite criado", &note))
}

#[tauri::command]
async fn list_invites(state: State<'_, Arc<AppState>>) -> Result<Invites, String> {
    let dir = state.dir()?;
    with_client(state.inner(), move |c| {
        let now = office::now();
        let list = office::read_invites(&dir);
        let codes = office::open_codes(&list, now);
        let mut matches = std::collections::BTreeMap::new();
        for p in c.pending_devices().map_err(|e| e.to_string())? {
            if let (_, Some(proof)) = invite::parse_tag(&p.name) {
                if let Some(code) = invite::match_code(&codes, &p.device_id, &proof) {
                    matches.insert(p.device_id, code.to_string());
                }
            }
        }
        // Two requests claiming the same invite: mark neither as invited.
        let mut seen = std::collections::BTreeMap::<String, usize>::new();
        for code in matches.values() {
            *seen.entry(code.clone()).or_default() += 1;
        }
        matches.retain(|_, code| seen.get(code) == Some(&1));
        let open = list
            .iter()
            .filter(|r| r.used_by.is_none() && now < r.expires)
            .map(|r| OpenInvite {
                code: r.code.clone(),
                expires: r.expires,
                folders: r.folders.clone(),
            })
            .collect();
        Ok(Invites { open, matches })
    })
    .await
}

#[tauri::command]
fn cancel_invite(state: State<'_, Arc<AppState>>, code: String) -> Result<(), String> {
    let dir = state.dir()?;
    let list: Vec<office::InviteRecord> = office::read_invites(&dir)
        .into_iter()
        .filter(|r| r.code != code)
        .collect();
    office::write_invites(&dir, &list)?;
    state.audit("Convite cancelado", &code);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InvitePreview {
    hub_id: String,
    hub_name: String,
    expires: u64,
    /// Joining puts the owner's password on this computer.
    protected: bool,
}

/// Reads an invite without doing anything, so the person can confirm
/// which central they are joining.
#[tauri::command]
fn read_invite(text: String) -> Result<InvitePreview, String> {
    let inv = invite::Invite::decode(&text, office::now()).map_err(|e| e.to_string())?;
    Ok(InvitePreview {
        hub_id: inv.hub,
        hub_name: inv.name,
        expires: inv.exp,
        protected: inv.lock.is_some(),
    })
}

/// Team computer: joins the central from an invite. Adds the central,
/// marks this computer as a team member and advertises the invite code in
/// its name until the central approves it.
#[tauri::command]
async fn join_with_invite(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    text: String,
) -> Result<String, String> {
    state.require_unlocked()?;
    let dir = state.dir()?;
    with_client(state.inner(), move |c| {
        let inv = invite::Invite::decode(&text, office::now()).map_err(|e| e.to_string())?;
        let my_id = c.my_id().map_err(|e| e.to_string())?;
        if inv.hub == my_id {
            return Err(
                "este convite foi criado neste computador; use-o no computador do time".into(),
            );
        }
        if let Some(l) = owner_lock::admin_lock() {
            if l.hub_id.as_deref() != Some(inv.hub.as_str()) {
                return Err("o administrador deste computador o ligou a outra central; tire essa proteção antes (guia do escritório)".into());
            }
            if inv.lock.as_deref() != Some(l.verifier.as_str()) {
                return Err("a senha deste computador foi fixada pelo administrador do Windows. Para trocá-la, tire essa proteção antes (guia do escritório)".into());
            }
        }
        let before = office::read_workspace(&dir);
        let lock_before = owner_lock::read(&dir.join(owner_lock::LOCK_FILE));
        let original = match &before.joining {
            Some(j) => j.original_name.clone(),
            None => invite::parse_tag(&my_device_name(c, &my_id)).0,
        };
        // Saved before the name is tagged, so `finish_join` knows the tag is
        // wanted; undone if a later step fails (it then cleans the name).
        office::write_workspace(
            &dir,
            &Workspace {
                role: Role::Member,
                hub_id: Some(inv.hub.clone()),
                hub_name: Some(inv.name.clone()),
                joining: Some(office::Joining {
                    code: inv.code.clone(),
                    original_name: original.clone(),
                }),
            },
        )?;
        let request = || -> Result<(), String> {
            // The team's password, or none: never one left from other use.
            office::write_lock(&dir, inv.lock.as_deref())?;
            c.set_device_name(&my_id, &invite::tag_name(&original, &inv.key, &my_id))
                .map_err(|e| e.to_string())?;
            let known = c.devices().map_err(|e| e.to_string())?;
            let addr = inv.addrs.first().cloned().unwrap_or_default();
            if known.iter().any(|d| d.device_id == inv.hub) {
                // A newer invite may bring an address the first one lacked.
                if !addr.is_empty() {
                    c.add_device_address(&inv.hub, &addr)
                        .map_err(|e| e.to_string())?;
                }
            } else {
                twinfolders_core::peer::add_peer(
                    c,
                    &inv.hub,
                    &inv.name,
                    &addr,
                    service::DEFAULT_LISTEN_PORT,
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(())
        };
        if let Err(e) = request() {
            let _ = office::write_workspace(&dir, &before);
            let _ = office::write_lock(&dir, lock_before.as_ref().map(|l| l.verifier.as_str()));
            return Err(e);
        }
        start_with_computer(&app, &dir);
        Ok(inv.name)
    })
    .await
    .inspect(|r| {
        lock(&state.session).relock();
        state.audit("Entrou no time", &format!("central {r}"))
    })
}

/// Puts this computer's real name back once it no longer needs to show the
/// invite (see [`office::name_to_restore`]), and forgets the invite.
fn finish_join(st: &AppState, c: &SyncthingClient, ov: &Overview) {
    let Ok(dir) = st.dir() else { return };
    let mut ws = office::read_workspace(&dir);
    let hub_connected = ov
        .devices
        .iter()
        .any(|d| d.connected && ws.hub_id.as_deref() == Some(d.id.as_str()));
    let Some(name) = office::name_to_restore(&ws, &ov.my_name, hub_connected) else {
        return;
    };
    if c.set_device_name(&ov.my_id, &name).is_ok() && ws.joining.take().is_some() {
        let _ = office::write_workspace(&dir, &ws);
    }
}

/// Accepts a folder offered by a paired device. `path` is the place the
/// person picked: the folder gets its own directory there. `use_existing`
/// accepts one that already has files (a replaced computer); they go to
/// everyone who has the folder, so a team computer needs the password.
/// Returns where it was stored.
#[tauri::command]
async fn accept_folder(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    offered_by: String,
    label: String,
    path: String,
    use_existing: bool,
) -> Result<String, String> {
    if use_existing {
        state.require_unlocked()?;
    }
    let note = format!("\"{label}\" de {}", short(&offered_by));
    office::member_guard(&state.workspace(), &[&offered_by])?;
    with_client(state.inner(), move |c| {
        let local_id = c.my_id().map_err(|e| e.to_string())?;
        let offer = PendingFolder {
            folder_id,
            offered_by,
            label,
            time: String::new(),
        };
        let name = if offer.label.is_empty() {
            &offer.folder_id
        } else {
            &offer.label
        };
        let dir = pairing::accept_dir(std::path::Path::new(&path), name);
        pairing::accept_folder(c, &offer, &local_id, &dir, use_existing)
            .map(|_| dir.display().to_string())
            .map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Pasta aceita", &note))
}

/// Stops syncing a folder. Files on disk are kept.
#[tauri::command]
async fn remove_folder(state: State<'_, Arc<AppState>>, folder_id: String) -> Result<(), String> {
    state.require_unlocked()?;
    let note = folder_id.clone();
    with_client(state.inner(), move |c| {
        c.remove_folder(&folder_id).map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Parou de sincronizar", &note))
}

/// Pauses or resumes syncing one folder.
#[tauri::command]
async fn set_folder_paused(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    paused: bool,
) -> Result<(), String> {
    // Resuming is always welcome; pausing stops the owner's copy.
    if paused {
        state.require_unlocked()?;
    }
    let note = folder_id.clone();
    with_client(state.inner(), move |c| {
        c.set_folder_paused(&folder_id, paused)
            .map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| {
        state.audit(
            if paused {
                "Pasta pausada"
            } else {
                "Pasta retomada"
            },
            &note,
        )
    })
}

/// The files of a folder that failed, with Syncthing's reason for each.
#[tauri::command]
async fn get_folder_errors(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
) -> Result<Vec<FileError>, String> {
    with_client(state.inner(), move |c| {
        c.folder_errors(&folder_id).map_err(|e| e.to_string())
    })
    .await
}

/// Tries a folder again now, after the person fixed what was wrong.
#[tauri::command]
async fn retry_folder(state: State<'_, Arc<AppState>>, folder_id: String) -> Result<(), String> {
    with_client(state.inner(), move |c| {
        c.retry_folder(&folder_id).map_err(|e| e.to_string())
    })
    .await
}

/// Opens a synced folder in Finder / Explorer. The path comes from
/// Syncthing's config (never from the UI) and must be an existing directory.
#[tauri::command]
async fn reveal_folder(state: State<'_, Arc<AppState>>, folder_id: String) -> Result<(), String> {
    with_client(state.inner(), move |c| {
        let root = reveal::canonical_root(&folder_root(c, &folder_id)?)?;
        reveal::open(&root, false)
    })
    .await
}

/// Shows one file of a synced folder selected in Finder / Explorer (after
/// "Manter as duas", so both versions can be found). `path` is relative to
/// the folder and must stay inside it.
#[tauri::command]
async fn reveal_file(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    path: String,
) -> Result<(), String> {
    with_client(state.inner(), move |c| {
        let root = reveal::canonical_root(&folder_root(c, &folder_id)?)?;
        reveal::open(&reveal::file_inside(&root, &path)?, true)
    })
    .await
}

#[tauri::command]
async fn get_ignores(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
) -> Result<Ignores, String> {
    with_client(state.inner(), move |c| {
        c.ignores(&folder_id).map_err(|e| e.to_string())
    })
    .await
}

/// Saves `.stignore` text; Syncthing validates it (see `error` in result).
#[tauri::command]
async fn set_ignores(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    text: String,
) -> Result<Ignores, String> {
    state.require_unlocked()?;
    with_client(state.inner(), move |c| {
        let lines: Vec<&str> = text.lines().collect();
        c.set_ignores(&folder_id, &lines).map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn list_conflicts(state: State<'_, Arc<AppState>>) -> Result<Vec<FolderConflicts>, String> {
    with_client(state.inner(), scan_all_conflicts).await
}

/// Resolves one conflict copy. `tag` is the local time `YYYYMMDD-HHMMSS`
/// (from the UI clock) used to name the archived copy like Syncthing does.
#[tauri::command]
async fn resolve_conflict(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    conflict_path: String,
    resolution: Resolution,
    tag: String,
) -> Result<Outcome, String> {
    let note = format!("{folder_id}: {conflict_path}");
    with_client(state.inner(), move |c| {
        let root = folder_root(c, &folder_id)?;
        let out =
            resolve::resolve(&root, &conflict_path, resolution, &tag).map_err(|e| e.to_string())?;
        // Pick the change up now instead of waiting for the watcher.
        let _ = c.scan(&folder_id);
        Ok(out)
    })
    .await
    .inspect(|_| state.audit("Conflito resolvido", &note))
}

#[tauri::command]
async fn get_versioning(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
) -> Result<VersioningView, String> {
    with_client(state.inner(), move |c| {
        let v = c.folder(&folder_id).map_err(|e| e.to_string())?.versioning;
        Ok(VersioningView {
            choice: Choice::from_versioning(&v),
            kind: v.kind,
        })
    })
    .await
}

#[tauri::command]
async fn set_versioning(
    state: State<'_, Arc<AppState>>,
    folder_id: String,
    choice: Choice,
) -> Result<(), String> {
    state.require_unlocked()?;
    let note = folder_id.clone();
    with_client(state.inner(), move |c| {
        let cur = c.folder(&folder_id).map_err(|e| e.to_string())?.versioning;
        // A type configured outside the app (e.g. external) is shown
        // read-only; never overwrite it from here.
        if Choice::from_versioning(&cur).is_none() {
            return Err(format!(
                "esta pasta usa um versionamento personalizado ({}); altere-o no painel do Syncthing",
                cur.kind
            ));
        }
        c.set_folder_versioning(&folder_id, &choice.apply(&cur))
            .map_err(|e| e.to_string())
    })
    .await
    .inspect(|_| state.audit("Versionamento alterado", &note))
}

/// Periodically looks for new conflict copies; notifies once per conflict
/// and tells the UI to refresh its list.
fn watch_conflicts(app: AppHandle, st: Arc<AppState>) {
    std::thread::spawn(move || loop {
        if let Ok(c) = cached_client(&st) {
            if let Ok(all) = scan_all_conflicts(&c) {
                let key = |f: &FolderConflicts, x: &ConflictEntry| {
                    format!("{}/{}", f.folder_id, x.conflict_path)
                };
                let scanned: BTreeSet<&str> = all.iter().map(|f| f.folder_id.as_str()).collect();
                let current: BTreeSet<String> = all
                    .iter()
                    .flat_map(|f| f.conflicts.iter().map(move |x| key(f, x)))
                    .collect();
                let mut notified = lock(&st.notified);
                let fresh: Vec<(&FolderConflicts, &ConflictEntry)> = all
                    .iter()
                    .flat_map(|f| f.conflicts.iter().map(move |x| (f, x)))
                    .filter(|(f, x)| !notified.contains(&key(f, x)))
                    .collect();
                let changed = notified
                    .iter()
                    .filter(|k| scanned.iter().any(|id| k.starts_with(&format!("{id}/"))))
                    .cloned()
                    .collect::<BTreeSet<_>>()
                    != current;
                if let Some((f, x)) = fresh.first() {
                    let body = if fresh.len() == 1 {
                        format!(
                            "Possível conflito em \"{}\" ({}). Abra o TwinFolders para escolher qual versão manter.",
                            clean_label(&x.original_path),
                            clean_label(&f.label)
                        )
                    } else {
                        format!(
                            "{} novos possíveis conflitos: escolha qual versão manter.",
                            fresh.len()
                        )
                    };
                    let _ = app
                        .notification()
                        .builder()
                        .title("Possível conflito de sincronização")
                        .body(body)
                        .show();
                }
                // Keep entries of folders that could not be scanned this
                // round, so their conflicts do not notify again later.
                notified.retain(|k| !scanned.iter().any(|id| k.starts_with(&format!("{id}/"))));
                notified.extend(current.iter().cloned());
                let count = current.len();
                drop(notified);
                if changed || !fresh.is_empty() {
                    let _ = app.emit("conflicts-changed", count);
                }
            }
        }
        std::thread::sleep(CONFLICT_POLL);
    });
}

/// Long-polls Syncthing events and tells the UI to refresh. Survives daemon
/// restarts: on error it reconnects and restarts from event 0. A restart that
/// does not break the connection would leave `since` ahead of the new IDs
/// until they catch up; the UI's 3 s poll covers that gap.
fn short(id: &str) -> String {
    id.chars().take(7).collect()
}

/* ---------- activity, action log and security checks ---------- */

/// Newest first, at most `limit`.
#[tauri::command]
fn get_activity(
    state: State<'_, Arc<AppState>>,
    limit: usize,
) -> Result<Vec<activity::Entry>, String> {
    let dir = state.dir()?;
    let mut all = activity::read(&dir.join("activity.jsonl"));
    all.reverse();
    all.truncate(limit.clamp(1, activity::KEEP));
    Ok(all)
}

#[tauri::command]
fn get_audit(state: State<'_, Arc<AppState>>) -> Result<Vec<audit::AuditEntry>, String> {
    let mut all = audit::read(&state.dir()?);
    all.reverse();
    Ok(all)
}

#[tauri::command]
async fn get_security() -> Result<Vec<security::Check>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let gui = home()
            .ok()
            .and_then(|(h, _)| std::fs::read_to_string(h.join("config.xml")).ok())
            .and_then(|xml| stconfig::read_gui(&xml).ok());
        security::build(&security::Inputs {
            os: std::env::consts::OS,
            disk_encrypted: security::disk_encrypted(),
            gui_loopback: gui.as_ref().map(|g| security::is_loopback(&g.address)),
            gui_protected: gui
                .as_ref()
                .map(|g| g.tls && g.has_password && !g.user.is_empty()),
            tailscale_running: match tailscale::status() {
                Ok(s) => Some(s.running()),
                Err(e) if e.contains("não está conectado") => Some(false),
                Err(_) => None,
            },
        })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Keeps the activity log: Syncthing's disk events (changes in synced
/// folders, here and on the other computers) appended to activity.jsonl.
/// On (re)connect it replays Syncthing's buffer; duplicates are skipped.
fn watch_activity(app: AppHandle, st: Arc<AppState>) {
    std::thread::spawn(move || {
        let Ok(dir) = st.dir() else { return };
        let path = dir.join("activity.jsonl");
        let old = activity::read(&path);
        st.note_changes(&old);
        let mut seen: std::collections::HashSet<String> =
            old.iter().map(activity::Entry::key).collect();
        loop {
            let Ok(client) = connect() else {
                std::thread::sleep(Duration::from_secs(5));
                continue;
            };
            let mut since = 0;
            loop {
                match client.events(since, 50, activity::EVENT_TYPES) {
                    Ok(evs) => {
                        if let Some(last) = evs.last() {
                            since = last.id;
                        }
                        let entries: Vec<activity::Entry> =
                            evs.iter().filter_map(activity::from_event).collect();
                        st.note_changes(&entries);
                        if matches!(activity::append(&path, &entries, &mut seen), Ok(n) if n > 0) {
                            let _ = app.emit("activity-changed", ());
                        }
                    }
                    Err(_) => {
                        std::thread::sleep(Duration::from_secs(3));
                        break;
                    }
                }
            }
        }
    });
}

/// Once a minute: tells about problems and requests without the window open,
/// and shows how many there are on the tray icon.
fn watch_alerts(app: AppHandle, st: Arc<AppState>) {
    std::thread::spawn(move || {
        let Ok(dir) = st.dir() else { return };
        let mut announced = alerts::read_announced(&dir);
        let mut saved: Option<(Instant, Vec<String>)> = None;
        let mut previous = BTreeSet::new();
        loop {
            std::thread::sleep(Duration::from_secs(60));
            let Snapshot::Ok { overview } = snapshot(&st) else {
                continue;
            };
            let recent = activity::read(&dir.join("activity.jsonl"));
            let at = office::now() as i64;
            let now = alerts::build(&overview, &st.workspace(), &recent, at);
            let texts = alerts::due(&now, &previous, &mut announced, at);
            // The times move on every check: written hourly is enough.
            let keys: Vec<String> = announced.keys().cloned().collect();
            if saved
                .as_ref()
                .is_none_or(|(t, k)| *k != keys || t.elapsed() > Duration::from_secs(3600))
            {
                alerts::write_announced(&dir, &announced);
                saved = Some((Instant::now(), keys));
            }
            previous = now.keys().cloned().collect();
            if let Some(first) = texts.first() {
                let body = match texts.len() {
                    1 => first.clone(),
                    n => format!("{first} E mais {}.", n - 1),
                };
                let _ = app
                    .notification()
                    .builder()
                    .title("TwinFolders")
                    .body(clean_text(&body, 240))
                    .show();
            }
            if let Some(tray) = app.tray_by_id("main") {
                let tip = match now.len() {
                    0 => "TwinFolders".to_string(),
                    1 => "TwinFolders: 1 aviso".to_string(),
                    n => format!("TwinFolders: {n} avisos"),
                };
                let _ = tray.set_tooltip(Some(tip));
            }
        }
    });
}

fn watch_events(app: AppHandle) {
    std::thread::spawn(move || {
        let mut since: u64 = 0;
        loop {
            let client = match connect() {
                Ok(c) => c,
                Err(_) => {
                    std::thread::sleep(Duration::from_secs(5));
                    continue;
                }
            };
            loop {
                match client.events(since, 30, WATCHED_EVENTS) {
                    Ok(evs) => {
                        if let Some(last) = evs.last() {
                            since = last.id;
                            let _ = app.emit("sync-changed", ());
                        }
                    }
                    Err(_) => {
                        since = 0;
                        let _ = app.emit("sync-changed", ());
                        std::thread::sleep(Duration::from_secs(3));
                        break;
                    }
                }
            }
        }
    });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// The Mac's menu bar. Tauri's default has a Quit that cannot be refused;
/// this one goes through the same check as the tray's.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::{PredefinedMenuItem as P, Submenu};
    let quit = MenuItem::with_id(app, "quit", "Sair do TwinFolders", true, Some("Cmd+Q"))?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "TwinFolders",
                true,
                &[
                    &P::hide(app, Some("Ocultar TwinFolders"))?,
                    &P::hide_others(app, Some("Ocultar outros"))?,
                    &P::separator(app)?,
                    &quit,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Editar",
                true,
                &[
                    &P::undo(app, Some("Desfazer"))?,
                    &P::redo(app, Some("Refazer"))?,
                    &P::separator(app)?,
                    &P::cut(app, Some("Recortar"))?,
                    &P::copy(app, Some("Copiar"))?,
                    &P::paste(app, Some("Colar"))?,
                    &P::select_all(app, Some("Selecionar tudo"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Janela",
                true,
                &[
                    &P::minimize(app, Some("Minimizar"))?,
                    &P::close_window(app, Some("Fechar janela"))?,
                ],
            )?,
        ],
    )
}

fn main() {
    let state = Arc::new(AppState::default());
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu);
    builder
        // Must be first: a second launch focuses the running instance.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .manage(state.clone())
        // Tray icon and, on the Mac, the menu bar.
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show_main(app),
            "quit" if app.state::<Arc<AppState>>().is_locked() => {
                show_main(app);
                let _ = app.emit("lock-needed", ());
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            get_overview,
            get_profile,
            get_setup,
            install_syncthing,
            install_service,
            get_remote_access,
            set_ssh_user,
            open_terminal,
            open_screen,
            check_remote,
            approve_device,
            add_device,
            scan_folder,
            share_folder,
            set_folder_peers,
            remove_device,
            refuse_device,
            get_former_devices,
            list_versions,
            restore_version,
            rename_device,
            get_workspace,
            set_role,
            get_lock,
            unlock,
            relock,
            set_owner_password,
            protect_computer,
            get_autostart,
            set_autostart,
            create_invite,
            list_invites,
            cancel_invite,
            read_invite,
            join_with_invite,
            get_activity,
            get_audit,
            get_security,
            accept_folder,
            remove_folder,
            set_folder_paused,
            reveal_folder,
            reveal_file,
            get_folder_errors,
            retry_folder,
            get_ignores,
            set_ignores,
            list_conflicts,
            resolve_conflict,
            get_versioning,
            set_versioning
        ])
        .setup(move |app| {
            *lock(&state.config_dir) = app.path().app_config_dir().ok();
            if let Ok(dir) = state.dir() {
                office::ensure_copy(&dir);
                // Office computers set up before this version.
                if state.workspace().role != Role::Personal && !dir.join(AUTOSTART_SET).exists() {
                    start_with_computer(app.handle(), &dir);
                }
            }
            let open = MenuItem::with_id(app, "open", "Abrir painel", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Sair do TwinFolders", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            TrayIconBuilder::with_id("main")
                .icon(icon)
                .icon_as_template(true)
                .tooltip("TwinFolders")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            if std::env::args().any(|a| a == "--minimized") {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.hide();
                }
            }
            watch_alerts(app.handle().clone(), state.clone());
            watch_events(app.handle().clone());
            watch_conflicts(app.handle().clone(), state.clone());
            watch_activity(app.handle().clone(), state.clone());
            Ok(())
        })
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e {
                // Keep running in the tray; syncing never depends on the app.
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running TwinFolders");
}
