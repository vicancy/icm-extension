# Contributing to MeOncall

Read [AGENTS.md](AGENTS.md) before changing the extension. The [README](README.md) is the user guide; keep implementation details here and local service/API instructions in [bridge/README.md](bridge/README.md).

## Development

Use Node.js 24 LTS or later. The extension is plain JavaScript, HTML and CSS with Manifest V3; no build is required.

```powershell
npm ci
npm test
npm run preview
```

The preview serves synthetic, in-memory data at `http://127.0.0.1:4175`: `/dashboard.html`, `/fixture-list.html`, and `/report.html`. Restarting resets it. For installed-extension checks, reload in `edge://extensions/` and refresh existing tabs after saving drafts.

## Code map

| Files | Responsibility |
| --- | --- |
| `model.js` | Schema, field conflicts, tags, report/link queries, exports and backup validation. |
| `background.js` | Service worker; serializes mutations, commits storage and schedules backups. |
| `client.js`, `ui.js` | Messaging, shared editors, tag management, link pickers, clipboard and downloads. |
| `content.js`, `content.css`, `observations.js` | ICM metadata, row actions, filtering, native selection and observation reconciliation. |
| `dashboard.*`, `ignored.*` | Report management, filtering, exports, Ignore/Restore. |
| `mitigate.js` | Single-incident native mitigation workflow. |
| `native-mitigation.js` | Native bulk selection, form opening and result observation; no submission. |
| `dashboard-mitigation.js` | Single-use dashboard launches bound to a tab, document, report and incident set. |
| `monitor.js`, `monitor-panel.*` | SignalR Monitor context menu and side panel. |
| `agent-api.js`, `bridge-client.js`, `bridge/` | Local notes API, loopback transport, backup and startup. |
| `test/runtime.js`, `*.test.js` | Worker/UI tests with mocked Chrome APIs and JSDOM. |

## Storage and concurrent edits

The source of truth is `chrome.storage.local['icm-oncall-workspace-v1']`: `workspaceId`, `activeReportId`, `reports[]`, global `ignoredIncidents`, `listPreferences`, and shared `tagCatalog`. Each report owns incident entries keyed by ID. The active report is shared across tabs; report dates are labels, not membership rules.

All mutations pass through the worker queue and commit atomically. Editors send only changed fields with field-level `base` values. Keep their original `reportId`, retain drafts on failure, and read back uncertain writes before retrying. Metadata observations must preserve manual annotations and newer cross-tab observations.

Links use `summaryIncidentId` and `tracked: false`. A target must be tracked, non-ignored and not itself linked. Linking a main incident moves its children directly to the target. Append the source main's Notes once, without appending its children's Notes again; see AGENTS.md for the full merge contract. Unlinking retains annotations and does not remove previously appended Notes.

Tag rename/delete applies across all reports in one write. `tagUndo` records affected labels and assignments so Undo can preserve unrelated edits and reject newer changes to those tags. Catalog names survive removal of their last assignment. Backups and imports preserve and merge the catalog; open editor drafts remain local to the page.

Transient, By design and Known issue are fixed presets, always offered in the editor. Matching ignores case and spaces (including legacy ByDesign / KnownIssue labels), without migrating saved annotations. Presets can be removed from individual incidents, but cannot be renamed or deleted from Manage tags.

Dashboard mitigation jobs live in `chrome.storage.session`, outside the notes database and agent API. IDs are frozen at launch. Claims are single-use, expire after a minute if unclaimed, and are bound to the assigned top-frame document. Report or relationship changes stop further actions. Confirmed results update the original report without retrying official submissions after a local save failure.

## ICM integration

- Use native Quick view. Do not load incident pages or date cards on hover/focus or to fill missing metadata. The explicit Quick Mitigate action is separate.
- Support Fluent and legacy Search rows, recycled nodes and SPA navigation. Filtering must collapse the Fluent cell wrapper as well as the row. Derive action layout from injected controls, not transient native cell classes.
- Native selection drives bulk Link/Ignore (up to 200 loaded IDs) and Mitigate (up to 100). Clear filtered selections through native checkbox events, never ARIA-only changes. If deselection fails, leave the row visible and block native bulk actions.
- Keep query controls above the native toolbar and detail controls in page flow above the action bar. Wait for anchors during remounts; never overlay native form footers. Narrow layouts should scroll rather than wrap the action bars.
- Quick Mitigate must follow native Next validation and focus/blur commits. Preserve existing native drafts, submit at most once, and confirm the displayed final status. Bulk mitigation only opens the native form; the user fills and submits it.
- Do not submit production incidents to test the integration. SignalR Monitor queries stay in browser-session storage, outside reports and backups.

## Export contract

Keep these OneNote/HTML/plain text/CSV columns in order:

```text
Day | RP/Runtime | Reported by customer | Severity | Status | # of customers impacted | # of occurrence | Root cause | Bug and/or ICM to external team | Error msg | Notes
```

Day is the displayed ICM creation date: list `data-automation-key="CreatedDate"`, or the native Duration card's **Incident created** value. Never substitute source, impact, alert or tracking dates. Unknown values stay blank.

Bug links the main title and its related incident numbers. More than four related incidents are abbreviated to the first three, `...`, and the last in exports, without changing saved associations. Notes includes tags, Resolution and legacy evidence links. Escape HTML and neutralize spreadsheet formulas in CSV.

A nonempty `abstract` replaces the full Resolution/Notes/evidence portion of exported Notes while retaining tags. Preserve the full original annotations. The editor's 200-character target counts tags and spacing using the same export formatter; it is guidance, not automatic truncation. Blank Abstract falls back to the full Notes export.

For each incident with a blank Root cause, export its selected reason presets (Transient, By design, Known issue) in Root cause and omit those tags from exported Notes, including Abstract exports. Keep other tags in Notes. An existing Root cause takes precedence and leaves all tags in Notes. Multiple reason presets are comma-separated; apply the fallback before combining summary groups. Do not write derived values back to saved fields.

OneNote/HTML exports carry default column widths on the table, columns and individual cells, including headerless copies: Root cause 280 px, Bug 300 px, Error msg 240 px and Notes 360 px. The first five columns use 4 px horizontal padding: Day 76 px (a 10-character date), RP/Runtime 96 px, Reported by customer 72 px, Severity 56 px and Status 68 px. Day, RP/Runtime, Severity and Status use no-wrap styles and HTML attributes on headers and cells. Other short fields use 80–88 px; narrative text wraps without clipping. A new pasted table uses these width hints; rows pasted into an existing OneNote table may inherit that table's widths. HTML and plain-text exports omit the report-name heading; copies with headers retain the optional date range. CSV/plain text carry no layout.

Exports ignore dashboard filters. Apply the **After ICM** tracking cursor first, then sort by creation Day with unknown dates last. Preserve tracking order on date ties and use the newest tracked incident for the next-copy cursor. Summary groups match names case-insensitively, use their earliest known Day, deduplicate equal values and label differing values by incident ID; they do not sum counts or create links.

## Verification

Run the relevant `*.test.js` files while changing code, then `npm test` before committing a code change. Cover behavior and meaningful failure cases; reuse integration coverage instead of duplicating the same flow at every layer.

| Area | Tests |
| --- | --- |
| Linking and selection | `related`, `bulk`, `selection`, `triage` |
| ICM metadata and UI | `content`, `titles`, `dashboard` |
| Tags and Undo | `tags`, `reason-tags`, `tag-management` |
| Persistence and exports | `model`, `copy`, `abstract`, `agent-api`, `bridge`, `backup` |
| Official action adapters | `mitigate`, `native-mitigation`, `dashboard-mitigation` |
| Monitor | `monitor` |

JSDOM checks do not establish live ICM layout or production mitigation success. Verify changed layouts and OneNote paste in Edge using appropriate test data. Never commit generated bridge credentials, incident backups, `node_modules`, or local diagnostic logs.
