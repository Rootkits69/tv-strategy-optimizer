# 1.4.0 beta workspace

The desktop now includes the generated teal/violet S mark (electron/assets/logo.png), Windows app/installer icon (app.ico), Overview dashboard, guided setup, progress cards, and a searchable timestamped Activity console with severity filters, view pause and expand controls.

Diagnostics are local only. No telemetry uploads or automatic issue submissions occur. Main exceptions, unhandled main promises, renderer crashes, unresponsive windows, child-process errors, setup/run output and interface errors are recorded. Common credentials, long key-like strings, home paths and URLs are redacted before logging. Reports may still contain strategy labels and metrics; review before sharing manually.

Logs: Electron userData/diagnostics/events.jsonl, four rotated backups (about 5 MB total plus at most one entry). Memory buffers: 800 activity events, 32 KB per visible run log, 200 recent diagnostic entries, 30 recent run summaries. Diagnostic export saves up to five reports. Normal shutdown is marked clean; an unclean prior session shows a recovery notice. Saved result CSVs remain separate. Run history restores unfinished runs as interrupted, not completed; restarting does not automatically rerun them.

Setup > Diagnostics via the sidebar: Refresh health, Save beta report, or Open log folder. Reports stay local; share only after reviewing them. A renderer crash offers a manual interface reload, reconnecting to main-process task state. An unrecoverable main exception logs a fatal event, stops child tasks, shows a restart message and exits; it does not silently continue in an unknown state.

Run progress comes from structured runner IPC, including phase, completed/total trials and failures. A failed-trial batch exits nonzero. Stops are distinguished from failures. No recent activity for 60 seconds shows an informational waiting message; long calculations are not automatically killed.

Logo prompt and asset provenance: electron/assets/BRAND.md. Built-in image generation was used; ICO is only a format/size conversion.
