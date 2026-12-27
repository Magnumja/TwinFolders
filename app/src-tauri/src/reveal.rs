//! Shows a synced folder, or one file inside it, in Finder / Explorer.
//!
//! The folder root always comes from Syncthing's config; the UI only names a
//! path *relative* to it (as the conflict resolver reports it), and that path
//! must stay inside the root after symlinks are resolved.

use std::path::{Component, Path, PathBuf};

use twinfolders_core::service::plain_path;

/// Absolute + canonical existing directory: a path that can never start with
/// '-' and be read as an option by the opener.
pub fn canonical_root(root: &Path) -> Result<PathBuf, String> {
    if !root.is_absolute() {
        return Err(format!(
            "caminho da pasta não é absoluto: {}",
            root.display()
        ));
    }
    std::fs::canonicalize(root)
        .ok()
        .filter(|p| p.is_dir())
        .ok_or_else(|| format!("a pasta não existe neste computador: {}", root.display()))
}

/// `rel` ("docs/report.txt", '/' separated) resolved inside `root`
/// (already canonical). Refuses absolute paths, `..`, and anything a
/// symlink takes outside the folder.
pub fn file_inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    let plain = !rel.is_empty()
        && !rel.starts_with("./")
        && rel_path
            .components()
            .all(|c| matches!(c, Component::Normal(_)));
    if !plain {
        return Err("caminho de arquivo inválido".into());
    }
    let full = std::fs::canonicalize(root.join(rel_path))
        .map_err(|_| format!("“{rel}” não está mais nesta pasta"))?;
    if !full.starts_with(root) {
        return Err("o arquivo fica fora da pasta sincronizada".into());
    }
    Ok(full)
}

/// Opens the folder, or reveals (selects) the file in its folder.
pub fn open(path: &Path, select: bool) -> Result<(), String> {
    let mut cmd;
    if cfg!(target_os = "macos") {
        cmd = std::process::Command::new("open");
        // `open` LAUNCHES a bundle-like folder (`X.app`) and opens a file in
        // its app; with -R it only shows it in Finder.
        if select || path.extension().is_some() {
            cmd.arg("-R");
        }
        cmd.arg(path);
    } else if cfg!(windows) {
        cmd = std::process::Command::new("explorer");
        if select {
            // explorer parses its own command line: `/select,"C:\a b\c.txt"`.
            // Windows paths cannot contain '"', so the quoting is safe.
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.raw_arg(format!("/select,\"{}\"", plain_path(path)));
            }
        } else {
            cmd.arg(plain_path(path));
        }
    } else {
        cmd = std::process::Command::new("xdg-open");
        let dir = if select {
            path.parent().unwrap_or(path)
        } else {
            path
        };
        cmd.arg(dir);
    }
    // One argument per path (no shell): spaces and quotes pass untouched.
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("não foi possível abrir a pasta: {e}"))?;
    // Reap it so no zombie is left (explorer.exe exits 1 even on success,
    // so the status is ignored).
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tf-reveal-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("root/docs")).unwrap();
        std::fs::write(d.join("root/docs/report.txt"), "x").unwrap();
        std::fs::write(d.join("secret.txt"), "x").unwrap();
        d
    }

    #[test]
    fn a_file_inside_the_folder_is_found() {
        let d = tmp("inside");
        let root = canonical_root(&d.join("root")).unwrap();
        let f = file_inside(&root, "docs/report.txt").unwrap();
        assert!(f.starts_with(&root) && f.ends_with(Path::new("docs").join("report.txt")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn paths_that_leave_the_folder_are_refused() {
        let d = tmp("escape");
        let root = canonical_root(&d.join("root")).unwrap();
        for bad in [
            "",
            "../secret.txt",
            "docs/../../secret.txt",
            "/etc/passwd",
            "./docs/report.txt",
        ] {
            assert!(
                file_inside(&root, bad).is_err(),
                "{bad:?} should be refused"
            );
        }
        assert!(file_inside(&root, "docs/missing.txt").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_folder_is_refused() {
        let d = tmp("link");
        std::os::unix::fs::symlink(d.join("secret.txt"), d.join("root/link.txt")).unwrap();
        let root = canonical_root(&d.join("root")).unwrap();
        assert!(file_inside(&root, "link.txt").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_relative_root_is_refused() {
        assert!(canonical_root(Path::new("relative/dir")).is_err());
    }
}
