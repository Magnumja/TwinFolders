//! Machine-wide folders, asked from Windows. Never from `%ProgramData%` or
//! `%ProgramFiles%`: any account can redefine its own variables and point the
//! app away from what an administrator protected.

use std::path::PathBuf;

#[cfg(windows)]
fn known_folder(id: &windows_sys::core::GUID) -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::SHGetKnownFolderPath;

    let mut text: *mut u16 = std::ptr::null_mut();
    // SAFETY: `id` is a valid GUID, a null token means the current user, and
    // `text` receives a NUL-terminated string that is ours to free (also on
    // failure, when it is null, which CoTaskMemFree accepts).
    unsafe {
        let ok = SHGetKnownFolderPath(id, 0, std::ptr::null_mut(), &mut text) >= 0;
        let path = (ok && !text.is_null()).then(|| {
            let len = (0..).take_while(|i| *text.add(*i) != 0).count();
            std::ffi::OsString::from_wide(std::slice::from_raw_parts(text, len)).into()
        });
        CoTaskMemFree(text.cast());
        path
    }
}

/// `C:\ProgramData`; `None` outside Windows.
pub fn program_data() -> Option<PathBuf> {
    #[cfg(windows)]
    return known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_ProgramData);
    #[cfg(not(windows))]
    None
}

/// `C:\Program Files`; `None` outside Windows.
pub fn program_files() -> Option<PathBuf> {
    #[cfg(windows)]
    return known_folder(&windows_sys::Win32::UI::Shell::FOLDERID_ProgramFiles);
    #[cfg(not(windows))]
    None
}

/// `path` is a real file or folder (not a link) that belongs to SYSTEM or
/// the Administrators group. Standard accounts can create things in
/// ProgramData, but cannot give them to an administrator.
#[cfg(windows)]
pub fn owned_by_admin(path: &std::path::Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
    use windows_sys::Win32::Security::{
        IsWellKnownSid, WinBuiltinAdministratorsSid, WinLocalSystemSid, OWNER_SECURITY_INFORMATION,
    };

    const REPARSE_POINT: u32 = 0x400;
    match std::fs::symlink_metadata(path) {
        Ok(m) if m.file_attributes() & REPARSE_POINT == 0 => {}
        _ => return false,
    }
    let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut owner = std::ptr::null_mut();
    let mut descriptor = std::ptr::null_mut();
    // SAFETY: `name` is NUL-terminated; the null pointers are the optional
    // parts not asked for; `owner` points into `descriptor`, freed after use.
    unsafe {
        let ok = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            &mut owner,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut descriptor,
        ) == 0;
        let trusted = ok
            && !owner.is_null()
            && (IsWellKnownSid(owner, WinBuiltinAdministratorsSid) != 0
                || IsWellKnownSid(owner, WinLocalSystemSid) != 0);
        LocalFree(descriptor);
        trusted
    }
}

#[cfg(not(windows))]
pub fn owned_by_admin(_path: &std::path::Path) -> bool {
    false
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn windows_tells_the_machine_folders() {
        assert!(super::program_data().unwrap().is_dir());
        assert!(super::program_files().unwrap().is_dir());
        // System32 belongs to TrustedInstaller; ProgramData to SYSTEM.
        assert!(super::owned_by_admin(&super::program_data().unwrap()));
        assert!(!super::owned_by_admin(std::path::Path::new(r"C:\none")));
    }
}
