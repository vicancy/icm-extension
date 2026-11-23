# MeOncall local agent API

Read and update the installed extension's local incident annotations. Saves appear in the dashboard and leave official IcM fields unchanged.

## Install once

With Node.js installed, run these commands from the root of your MeOncall checkout:

```powershell
npm install
node bridge/install.cjs
```

Reload the unpacked extension in `edge://extensions/` once and refresh the dashboard. The installer generates an ignored `bridge-config.js` and a private token file at `~/.icm-oncall-workspace/bridge.json`. Do not commit or share either file. The extension adds `alarms` and access to the loopback address `127.0.0.1`.

The CLI starts the local bridge as a hidden background process when needed. It binds only to `127.0.0.1:4176`. The Windows installer also adds `ICM On-call Workspace.vbs` to the current user's Startup folder; this starts Node hidden at sign-in. Keep the extension folder and Node.js in place. If upgrading a running bridge, stop the old Node process for `bridge/server.cjs`, then run `node bridge/cli.cjs status` to start the new version. Keep Edge running; the extension reconnects automatically. There is no report-import step and no requirement to keep the dashboard tab open. If multiple Edge profiles load the same configured extension, the first authenticated profile owns the connection; other profiles are refused rather than silently switching the write target.

## Install the Codex skill

After installing the local service above, run `node bridge/cli.cjs status` and verify `connected: true` with Edge running. From the checkout's root, copy the skill into your Codex skills folder:

```powershell
$meoncallCodexHome = $env:CODEX_HOME
if (-not $meoncallCodexHome) { $meoncallCodexHome = Join-Path $env:USERPROFILE '.codex' }
$meoncallSkillDir = Join-Path $meoncallCodexHome 'skills/meoncall'
if (Test-Path -LiteralPath $meoncallSkillDir) { throw 'MeOncall skill already exists; compare and update the installed copy, preserving personal changes.' }
New-Item -ItemType Directory -Path $meoncallSkillDir -Force | Out-Null
Copy-Item -LiteralPath './skills/meoncall/SKILL.md' -Destination $meoncallSkillDir
```

Start a new Codex chat and try: "Use $meoncall to list my reports."

The installer saves the checkout location in `~/.icm-oncall-workspace/bridge.json` for the skill to discover from other workspaces. If the checkout moves, rerun the installer there and follow the restart/reload instructions above. After pulling skill updates, merge them into your installed copy, preserving local customizations.

## Automatic local backup

The installer enables a single latest JSON backup at `~/.icm-oncall-workspace/backup/oncall-workspace-backup.json`, outside the Edge profile. Successful browser saves trigger a backup, and reconnecting backs up any changes made while the bridge was unavailable. The dashboard's **More** menu shows the last success and any failure; **Copy backup path** provides the file path and **Back up now** retries when connected. The backup includes all reports, annotations, Ignore/Restore decisions and list preferences. It never includes the bridge token/config, and it is not uploaded to a remote service.

The service validates the snapshot, writes and flushes a temporary file in the same folder, then replaces the existing backup. Short-lived Windows file locks are retried up to four times; persistent failures are reported without deleting or truncating the previous backup. It keeps no history. A new workspace identity after reinstall/profile reset cannot replace the old backup. **Restore saved backup** adds the old reports, preserves current records and known Ignore/Restore decisions, and resumes backup for the combined workspace. The JSON is also compatible with **Import backup**. Local storage remains the source of truth; unsaved editor drafts are not backed up.

This protects against extension/profile removal, not loss of the same computer or disk. Do not delete the backup when uninstalling the extension if you need to recover it. To disable sign-in startup, remove only `ICM On-call Workspace.vbs` from `%APPDATA%/Microsoft/Windows/Start Menu/Programs/Startup`; the current bridge process keeps running until stopped. Non-Windows installations need their own process startup configuration.

## Agent workflow

For Codex, [install the `$meoncall` skill](#install-the-codex-skill).

For manual CLI use from any working directory, replace the example checkout path below with your own. JSON file paths are relative to your current working directory:

```powershell
$meoncallRoot = 'C:\path\to\icm-extension'
$meoncallCli = Join-Path $meoncallRoot 'bridge/cli.cjs'
node $meoncallCli status
node $meoncallCli call list_reports
node $meoncallCli call read_incident read.json
node $meoncallCli call save_incident save.json
```

`read.json`:

```json
{"incidentId":"123456789","reportId":"ID returned by list_reports"}
```

`save.json`:

```json
{
  "reportId": "ID returned by list_reports",
  "incidentId": "123456789",
  "fields": {
    "notes": "Existing notes.\nNew evidence and follow-up."
  },
  "base": {"notes": "Existing notes."}
}
```

Choose the active report from `list_reports`, read the incident, then save. Writes require an explicit `reportId`, so switching reports in another tab cannot redirect the save. They track the incident by default and update the same record on repeated calls. Omitted fields are preserved. Replacing a populated field requires its exact previous value in `base`, for example `"base":{"notes":"Previous note"}`; stale base values are rejected. Preserve existing manual notes when composing an update. A successful response is sent only after extension storage succeeds. On a timeout or disconnect, read the record before retrying because the write may already have completed.

For handoff fields, set `day` only from the actual ICM incident creation date (`YYYY-MM-DD`, matching the page's displayed timezone), never the alert/source creation or tracking date. Set `rootCause` to a concise cause summary, `notes` to analysis and evidence (including query links), and `errorMessage` to actual log exceptions/errors. Leave unknown/unestablished fields empty. The exported Bug column automatically links each incident title to its ICM URL; do not put evidence queries there. Legacy `relatedLinks` are exported in Notes. Preserve confidence limits and missing evidence in the analysis.

`read_incident` also returns `ignored`. An ignored incident cannot be implicitly retracked by `save_incident`. To save authorized notes while keeping it ignored, explicitly include `"tracked": false` in `fields`; the user can **Restore** or **Add to report** through **Ignored incidents**. Ignore/Restore and official mitigation are not exposed by this local notes API. `list_reports` counts exclude ignored incidents.

`abstract` is an optional local summary for the exported Notes column. A nonempty Abstract replaces the full Resolution/Notes/evidence text in the export while retaining automatically included tags. Include key outcomes and uncertainty; aim for 200 characters including the tag prefix and spacing. Empty Abstract restores the full export. Save with `base.abstract` when replacing an existing value; the original annotations and official IcM fields stay unchanged.

`read_incident` returns `relatedIncidentIds` for a main summary and `entry.summaryIncidentId` for a related incident. Use `"tracked": false` when saving linked incidents' notes. Manage links through **Link** / **Related ICMs** in the dashboard; see [linking behavior](../CONTRIBUTING.md#storage-and-concurrent-edits) for summary merges and Notes handling.

`tags` is a comma-separated string of local labels, for example `"tags": "Customer Update, Rollout"`. The editor offers Transient, By design and Known issue presets alongside custom tags; none are selected automatically or mutually exclusive. Use `"tags": ""` to clear that incident's assignments. Each name is limited to 40 characters without commas or line breaks, with up to 12 tags per incident. Labels are deduplicated ignoring case and sorted alphabetically; preset aliases also ignore spaces (`ByDesign` and `KnownIssue` are supported). Successful saves remember names in the shared `tagCatalog` so other incidents can select them even after their last assignment is cleared; the catalog is included in backups and merged on import. Supply `base.tags` with its last-read string when replacing existing tags. ICM status changes do not clear tags. When Root cause is blank, exports use selected reason presets there and omit them from Notes; all other tags remain in Notes. Saved annotations are unchanged.

## HTTP contract

- `GET /v1/status`: connected extension, local-only scope and backup path/last file write time. The dashboard additionally knows whether the latest browser changes have been acknowledged.
- `POST /v1/call`: `{"method":"list_reports|read_incident|save_incident","params":{...}}`.
- Both require `Authorization: Bearer <local token>`. The CLI reads it without printing it.
- Requests from web origins, unsupported methods and invalid fields are rejected. No shell execution, arbitrary URL fetching, report deletion or official mitigation operation is exposed.
- The extension uses an authenticated WebSocket with a heartbeat to keep its MV3 worker available. The notes API relays requests; the extension remains the source of truth. Backup read/write messages on that authenticated connection access only the configured backup file; clients cannot choose an arbitrary filesystem path.

The note's local status field is still a snapshot. Record an official `Mitigated` state only when the operator confirms it or it has been observed. Completing a cleanup action does not itself assert that the official IcM transition or alert clearance has occurred.
