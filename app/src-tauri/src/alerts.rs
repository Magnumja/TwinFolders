//! What deserves a notification without opening the app: pure rules over an
//! overview, so they can be tested. The caller remembers which keys were
//! already announced: a problem that comes and goes (a PC switched off every
//! night) is news once, not every morning.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use twinfolders_core::activity::Entry;
use twinfolders_core::overview::{to_unix, FolderHealth, Overview};

use crate::office::{Role, Workspace};

/// Longer than a weekend (Friday evening to Monday morning).
const SILENT_AFTER_SECS: i64 = 3 * 24 * 3600;
const DELETIONS: usize = 20;
const DELETIONS_WINDOW_SECS: i64 = 15 * 60;
const FILE: &str = "alerts.json";

/// Key (stable while the problem lasts) -> text.
pub type Alerts = BTreeMap<String, String>;

/// The activity record uses the separator of the computer it runs on.
fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

pub fn build(ov: &Overview, ws: &Workspace, recent: &[Entry], now: i64) -> Alerts {
    let mut out = Alerts::new();
    let hub = ws.role == Role::Hub;
    let name = |id: &str| {
        ov.devices
            .iter()
            .find(|d| d.id.starts_with(id))
            .map(|d| d.name.clone())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| id.chars().take(7).collect())
    };

    for d in ov.devices.iter().filter(|d| !d.connected && !d.paused) {
        let watched = match ws.role {
            Role::Hub => true,
            Role::Member => ws.hub_id.as_deref() == Some(d.id.as_str()),
            Role::Personal => false,
        };
        let silent = d
            .last_seen
            .as_deref()
            .and_then(to_unix)
            .map(|t| now - t)
            .filter(|s| *s >= SILENT_AFTER_SECS);
        if let (true, Some(s)) = (watched, silent) {
            let days = s / 86_400;
            out.insert(
                format!("silent|{}", d.id),
                if hub {
                    format!(
                        "{} está sem contato há {days} dias. Veja se está ligado e com internet.",
                        name(&d.id)
                    )
                } else {
                    format!("Sem contato com a central há {days} dias. Os arquivos deste computador ainda não chegaram lá.")
                },
            );
        }
    }

    for f in &ov.folders {
        if let FolderHealth::Error { files, .. } = &f.health {
            out.insert(
                format!("error|{}", f.id),
                if *files > 0 {
                    format!(
                        "Alguns arquivos de \"{}\" não sincronizam neste computador.",
                        f.label
                    )
                } else {
                    format!("\"{}\" parou de sincronizar neste computador.", f.label)
                },
            );
        }
        if hub {
            for p in f.peers.iter().filter(|p| p.paused || p.stalled) {
                let what = if p.paused {
                    "está pausada"
                } else {
                    "parou de avançar"
                };
                out.insert(
                    format!("stuck|{}|{}", f.id, p.device_id),
                    format!(
                        "\"{}\" {what} em {}. Abra o TwinFolders nesse computador para ver o motivo.",
                        f.label,
                        name(&p.device_id)
                    ),
                );
            }
        }
    }

    // A team computer only decides about folders its central offers.
    if ws.role != Role::Member {
        for p in &ov.pending_devices {
            let (n, _) = twinfolders_core::invite::parse_tag(&p.name);
            let n = if n.is_empty() {
                p.device_id.chars().take(7).collect()
            } else {
                n
            };
            out.insert(
                format!("device|{}", p.device_id),
                format!("{n} pediu para se conectar. Abra Pendências para decidir."),
            );
        }
    }
    for p in &ov.pending_folders {
        if ws.role == Role::Member && ws.hub_id.as_deref() != Some(p.offered_by.as_str()) {
            continue;
        }
        let label = if p.label.is_empty() {
            &p.folder_id
        } else {
            &p.label
        };
        out.insert(
            format!("folder|{}|{}", p.folder_id, p.offered_by),
            format!(
                "Você recebeu a pasta \"{label}\". Abra Pendências para escolher onde guardar."
            ),
        );
    }

    if hub {
        let mut dels: BTreeMap<(&str, &str), usize> = BTreeMap::new();
        let fresh: Vec<&Entry> = recent
            .iter()
            .filter(|e| {
                e.kind == "file"
                    && to_unix(&e.time)
                        .is_some_and(|t| (0..=DELETIONS_WINDOW_SECS).contains(&(now - t)))
            })
            .collect();
        // Moving a folder is a deletion here and the same names there.
        let kept: BTreeSet<(&str, &str)> = fresh
            .iter()
            .filter(|e| e.action != "deleted")
            .map(|e| (e.folder_id.as_str(), base_name(&e.path)))
            .collect();
        for e in fresh.iter().filter(|e| {
            e.action == "deleted" && !kept.contains(&(e.folder_id.as_str(), base_name(&e.path)))
        }) {
            if let Some(by) = e.by.as_deref() {
                *dels.entry((&e.folder_id, by)).or_default() += 1;
            }
        }
        for ((folder, by), n) in dels.into_iter().filter(|(_, n)| *n >= DELETIONS) {
            let label = ov
                .folders
                .iter()
                .find(|f| f.id == folder)
                .map_or(folder, |f| &f.label);
            out.insert(
                format!("deleted|{folder}|{by}"),
                format!(
                    "{} apagou ou renomeou {n} arquivos em \"{label}\". Se foi engano, use Recuperar arquivo no menu da pasta.",
                    name(by)
                ),
            );
        }
    }
    out
}

/// Alert key -> when it was last seen (Unix seconds).
pub type Announced = BTreeMap<String, i64>;

/// How long an announced alert must be gone before it is news again. Longer
/// than a weekend for what disappears while a PC is off, and than a night
/// for requests, which Syncthing forgets when it restarts.
fn quiet_for(key: &str) -> i64 {
    match key.split('|').next() {
        Some("deleted") => 3600,
        Some("device" | "folder") => 24 * 3600,
        _ => SILENT_AFTER_SECS,
    }
}

/// Which alerts to announce now: present on two checks in a row (a blip is
/// not news) and not announced lately.
pub fn due(
    now: &Alerts,
    previous: &BTreeSet<String>,
    announced: &mut Announced,
    at: i64,
) -> Vec<String> {
    announced.retain(|k, seen| {
        if now.contains_key(k) {
            *seen = at;
        }
        at - *seen < quiet_for(k)
    });
    now.iter()
        .filter(|(k, _)| previous.contains(*k) && announced.insert((*k).clone(), at).is_none())
        .map(|(_, text)| text.clone())
        .collect()
}

pub fn read_announced(dir: &Path) -> Announced {
    std::fs::read_to_string(dir.join(FILE))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn write_announced(dir: &Path, keys: &Announced) {
    let _ = crate::office::write_json(&dir.join(FILE), keys);
}

#[cfg(test)]
mod tests {
    use super::*;
    use twinfolders_core::client::{PendingDevice, PendingFolder};
    use twinfolders_core::overview::{DeviceView, FolderView, PeerProgress};

    const NOW: &str = "2026-11-16T12:00:00Z";

    fn office() -> Overview {
        Overview {
            my_id: "ME".into(),
            my_name: "mac".into(),
            devices: vec![DeviceView {
                id: "BRUNOID-1".into(),
                name: "Bruno".into(),
                connected: false,
                paused: false,
                address: String::new(),
                last_seen: Some("2026-11-11T12:00:00Z".into()),
                in_rate: 0.0,
                out_rate: 0.0,
            }],
            folders: vec![FolderView {
                id: "f".into(),
                label: "Contratos".into(),
                path: "/x".into(),
                health: FolderHealth::UpToDate,
                need_bytes: 0,
                global_bytes: 0,
                peers: vec![PeerProgress {
                    device_id: "BRUNOID-1".into(),
                    name: "Bruno".into(),
                    connected: true,
                    completion: Some(97.0),
                    accepted: true,
                    paused: false,
                    stalled: true,
                }],
                last_sync: None,
            }],
            pending_devices: vec![PendingDevice {
                device_id: "NEWPC-1".into(),
                name: "Recepção".into(),
                address: String::new(),
                time: String::new(),
            }],
            pending_folders: vec![PendingFolder {
                folder_id: "g".into(),
                offered_by: "STRANGER".into(),
                label: "Outra".into(),
                time: String::new(),
            }],
        }
    }

    fn ws(role: Role, hub: Option<&str>) -> Workspace {
        Workspace {
            role,
            hub_id: hub.map(Into::into),
            ..Default::default()
        }
    }

    #[test]
    fn the_central_hears_about_its_team() {
        let del = |i: i64| Entry {
            time: "2026-11-16T11:58:00Z".into(),
            folder_id: "f".into(),
            folder_label: "Contratos".into(),
            path: format!("{i}.txt"),
            action: "deleted".into(),
            kind: "file".into(),
            by: Some("BRUNOID".into()),
        };
        let dels: Vec<Entry> = (0..20).map(del).collect();
        let now = to_unix(NOW).unwrap();
        let a = build(&office(), &ws(Role::Hub, None), &dels, now);
        let all = a.values().cloned().collect::<Vec<_>>().join("\n");
        for want in [
            "Bruno está sem contato há 5 dias",
            "\"Contratos\" parou de avançar em Bruno",
            "Recepção pediu para se conectar",
            "Bruno apagou ou renomeou 20 arquivos em \"Contratos\"",
        ] {
            assert!(all.contains(want), "{want}\n{all}");
        }
        let later = build(&office(), &ws(Role::Hub, None), &dels, now + 3600);
        assert!(!later.keys().any(|k| k.starts_with("deleted")));
        // The same names somewhere else: the folder was moved.
        let mut moved = dels.clone();
        moved.extend(dels.iter().map(|e| Entry {
            action: "modified".into(),
            path: format!("novo/{}", e.path),
            ..e.clone()
        }));
        let a = build(&office(), &ws(Role::Hub, None), &moved, now);
        assert!(!a.keys().any(|k| k.starts_with("deleted")));
        // A weekend is not news.
        let a = build(&office(), &ws(Role::Hub, None), &[], now - 3 * 86_400);
        assert!(!a.keys().any(|k| k.starts_with("silent")));
    }

    #[test]
    fn an_employee_only_hears_about_their_own_computer() {
        let now = to_unix(NOW).unwrap();
        let mut ov = office();
        let member = ws(Role::Member, Some("CENTRAL"));
        assert!(build(&ov, &member, &[], now).is_empty());
        ov.pending_folders[0].offered_by = "CENTRAL".into();
        ov.folders[0].health = FolderHealth::Error {
            message: String::new(),
            files: 0,
        };
        assert_eq!(build(&ov, &member, &[], now).len(), 2);
    }

    #[test]
    fn announces_once_after_two_checks_and_not_every_morning() {
        let on: Alerts = [("stuck|f|d".to_string(), "texto".to_string())].into();
        let off = Alerts::new();
        let seen: BTreeSet<String> = on.keys().cloned().collect();
        let none = BTreeSet::new();
        let mut done = Announced::new();
        const DAY: i64 = 86_400;
        assert!(due(&on, &none, &mut done, 0).is_empty(), "blip");
        assert_eq!(due(&on, &seen, &mut done, 60), ["texto"]);
        // Off every night, and the app restarted in between.
        for day in 0..5 {
            assert!(due(&off, &seen, &mut done, day * DAY + 40_000).is_empty());
            assert!(due(&on, &none, &mut done, day * DAY + 80_000).is_empty());
            assert!(due(&on, &seen, &mut done, day * DAY + 80_060).is_empty());
        }
        // Solved for good, then back.
        due(&off, &none, &mut done, 9 * DAY);
        assert!(done.is_empty());
        assert_eq!(due(&on, &seen, &mut done, 9 * DAY), ["texto"]);
    }
}
