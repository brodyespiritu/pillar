//! Touch ID for Pillar's lock screen (user, 2026-10-20: "set up fingerprint").
//!
//! The app is a shell around the hosted site, and a web view only offers the
//! web's own fingerprint sign-in (WebAuthn) to apps Apple has entitled as
//! browsers. So the site asks the app instead: these two commands put up the
//! system's own Touch ID prompt through LocalAuthentication and say whether
//! the person at the Mac is one of its enrolled fingers.
//!
//! Nothing is stored here. Which Pillar user may unlock with Touch ID on this
//! Mac is the site's to remember (after they have typed their PIN once).

#[cfg(target_os = "macos")]
mod imp {
    use block2::RcBlock;
    use objc2::runtime::Bool;
    use objc2_foundation::{NSError, NSString};
    use objc2_local_authentication::{LAContext, LAPolicy};
    use std::sync::mpsc;

    const POLICY: LAPolicy = LAPolicy::DeviceOwnerAuthenticationWithBiometrics;

    pub fn available() -> bool {
        let ctx = unsafe { LAContext::new() };
        unsafe { ctx.canEvaluatePolicy_error(POLICY) }.is_ok()
    }

    /// Blocks until the person answers the prompt — call it off the main thread.
    pub fn check(reason: &str) -> Result<bool, String> {
        let ctx = unsafe { LAContext::new() };
        if unsafe { ctx.canEvaluatePolicy_error(POLICY) }.is_err() {
            return Err("Touch ID isn't set up on this Mac.".into());
        }
        let (tx, rx) = mpsc::channel::<bool>();
        let reply = RcBlock::new(move |ok: Bool, _err: *mut NSError| {
            let _ = tx.send(ok.as_bool());
        });
        unsafe {
            ctx.evaluatePolicy_localizedReason_reply(POLICY, &NSString::from_str(reason), &reply);
        }
        // `ctx` lives until the answer is in: dropping it cancels the prompt.
        let ok = rx.recv().unwrap_or(false);
        drop(ctx);
        Ok(ok)
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn available() -> bool { false }
    pub fn check(_reason: &str) -> Result<bool, String> { Err("Touch ID needs a Mac.".into()) }
}

/// Can this Mac read a fingerprint at all (a sensor, and a finger enrolled)?
#[tauri::command]
pub fn touch_id_available() -> bool {
    imp::available()
}

/// Ask for a fingerprint. `reason` finishes the system's sentence
/// "Pillar is trying to …".
#[tauri::command]
pub async fn touch_id(reason: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || imp::check(&reason))
        .await
        .map_err(|e| e.to_string())?
}
