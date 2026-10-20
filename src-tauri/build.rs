/*
 * The app's own commands, declared so the hosted Pillar site may call them.
 *
 * The window loads the live site, which Tauri treats as a remote origin, and
 * since Tauri 2.10 a remote origin can reach an app's own commands only
 * through permissions an app manifest defines. Without this, every invoke
 * from the site (the mail bridge, Touch ID) was refused with "not allowed by
 * ACL". Each command here gets an `allow-<name>` permission, granted to the
 * site in capabilities/default.json.
 */
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "greet",
            "open_calendar_widget",
            "email_test",
            "email_fetch",
            "email_send",
            "touch_id_available",
            "touch_id",
        ])),
    )
    .expect("failed to run tauri-build");
}
