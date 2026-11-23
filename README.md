# MeOncall

MeOncall is an Edge extension for keeping track of ICM incidents during an on-call shift and preparing a OneNote handoff. Collect incidents into a report, keep investigation notes, group related cases, and copy a formatted summary when the next shift takes over.

Reports and notes are saved in your Edge profile. They are personal to your browser and are not shared automatically with teammates. Editing notes does not change official ICM fields. **Mitigate is a separate action that can change an incident's official status.**

## Install in Edge

1. Clone or download this repository. If you download a ZIP, extract it to a folder you can keep in place.
2. Open `edge://extensions/` and turn on **Developer mode**.
3. Choose **Load unpacked** and select the folder containing `manifest.json`.
4. Open [My Teams' Incidents](https://portal.microsofticm.com/imp/v5/incidents/queries/my-teams) and refresh the page. Sign in with your usual ICM account.
5. Click the **MeOncall** extension icon to open the dashboard. Pin it in Edge's Extensions menu for easy access.

The extension needs no build, Node.js installation, or local service for normal dashboard use. Node.js is only needed for the optional automatic backup and Codex integration below.

## Create your first handoff

1. In the dashboard, choose **More → + New report** and give it a shift name and optional dates. The selected report is shared across your open tabs; its dates do not automatically select incidents.
2. In ICM, click **Add to report** beside an incident. Add any tags or notes, then **Save & add**. You can also paste an incident ID or URL into the dashboard. Notes can be left blank and filled in later.
3. Use **Edit notes** as the investigation progresses. Record the conclusion in **Root cause**, the recovery or fix in **Resolution**, and analysis and evidence links in **Notes**. **More handoff fields** contains customer impact, error messages and other optional details. Leave unknown values blank.
4. Use **Needs summary** to find incidents missing Root cause or Resolution. When ready, choose **Copy for OneNote** and paste the table into your team's handoff page.

Title, severity, status and creation date are captured from ICM pages you view. Missing metadata stays blank; use ICM's native **Quick view** for incident details.

## Keep the queue manageable

Incidents already added to your report or linked to a main incident are hidden from the ICM query by default. Turn on **Show tracked / linked** to see them again. **Hide mitigated** hides Mitigated incidents; Resolved incidents are unaffected by that filter.

| Action | What it does |
| --- | --- |
| **Ignore** | Hides an incident across reports and excludes it from handoffs. Saved notes are kept. |
| **Ignored → Restore** | Returns an ignored incident to the query without adding it to a report. |
| **Ignored → Add to report** | Opens the editor; **Save & add** restores and includes the incident. |
| Row **More → Remove from report** | Removes the incident from the current report while keeping its notes. |

Search the dashboard by ID, title, notes or related incidents. Click a column heading to sort, or **Reset sort** to return to the newest additions. Press `/` to focus search and Escape to clear it. Query filters and selection apply to loaded rows; ICM's totals and pagination do not change.

### Tags

In **Edit notes**, choose **+ New tag**, enter a name and press Enter or **Add tag**, then **Save**. Saved names can be reused across reports. Click a selected tag to remove it from that incident. Names ignore letter case; each incident can have up to 12 tags, with up to 40 characters per name.

Dashboard tag filters cycle through **Any → Include (+) → Exclude (−)**. Multiple Include filters match any of those tags; Exclude filters take priority. **No tags** matches untagged incidents, and **All tags** clears the filters.

**Manage tags** lets you rename or delete a tag across all reports. These changes save immediately. **Undo** restores the latest tag action while preserving unrelated later edits.

### Related incidents

Use **Link** to place a repeated or related incident under a main incident already in your report. **Related ICMs** lets you review or remove those links. Selecting multiple rows lets you link the whole selection at once; a **Link (N)** button on a selected row applies to that selection.

Linking appends the source's saved Notes to the main incident once. The source keeps its own annotations; Root cause and Resolution are not merged. Later note edits do not sync between the incidents. Linking an existing main incident also moves its related incidents under the new main.

## Copy and export

**Copy for OneNote** includes the report's incidents regardless of search or tag filters, ordered by incident creation date from oldest to newest. Unknown dates come last. Resolution, tags and evidence links appear in **Notes**. Related incident numbers appear below the main incident's title; lists longer than four are abbreviated in the export, while all associations remain saved.

For a shorter handoff, fill in **Abstract** in the notes editor. The exported Notes cell then uses your Abstract plus tags, while the full investigation notes and Resolution stay saved. Include the key outcome and any uncertainty; aim for 200 characters including tags. Leave Abstract blank to export the full notes. The counter is a guide and does not truncate your text.

For an incremental handoff, enter the last copied main incident in **After ICM**. Only incidents added to the report after it are copied. Editing an older incident does not make it a new addition. Clear the field to copy the full report.

Under **More**, you can turn off **Include headers** when appending to an existing table, or download the full report as HTML or CSV. **Summary group**, under **More handoff fields**, combines entries with the same group name into one export row without linking the incidents.

## Mitigate in ICM

Use these actions only when you intend to change official ICM status:

- **Mitigate** on an individual incident uses **Quick Mitigate**: it fills and submits the native form with **Auto recovered**, **Transient**, **Not caused by a change**, and the existing impacted regions or **Global** if none are recorded. Use it when those values fit the incident. ICM may also apply mitigation to correlated incidents.
- **Mitigate all (N)** or mitigation of selected rows opens ICM's native bulk form for up to 100 incidents from one service. Review the selection, fill in the required fields, and submit in ICM. If some IDs are not loaded, use the batch panel's **Copy IDs**, load them in the native list, then choose **Open mitigation form**.
- If a main incident is already closed, **Mitigate linked (N)** handles its remaining open links. **When only one incident remains, the dashboard uses Quick Mitigate with the defaults above.**

**View mitigation** returns to the existing tab. **Needs attention** means you should review the native form and current incident status there. The extension does not retry submissions automatically and only records success after ICM displays Mitigated or Resolved.

## Back up your work

Use **More → Export backup** to save a restorable JSON file, especially before removing the extension or changing Edge profiles. **Import backup** adds copies of the saved reports while preserving current records. OneNote, HTML and CSV handoffs are not restorable backups.

For automatic backups, follow the optional [local service setup](bridge/README.md#install-once). It keeps one latest backup on your computer, outside the Edge profile. Check its status and **Copy backup path** under **More**. It has no history or cloud sync, and unsaved editor drafts are not backed up.

### Install the Codex skill

The optional `$meoncall` skill lets Codex read reports and save local incident notes from other workspaces. Follow the [Codex setup instructions](bridge/README.md#install-the-codex-skill), then try: “Use $meoncall to list my reports.” Official mitigation is not available through the local notes API.

## Other tools and troubleshooting

- **SignalR Monitor:** select a resource name or ID, right-click **Search in SignalR Monitor**, and use the side panel. Choose **Open in new tab** if sign-in or embedding prevents it from loading.
- **After updating:** save open drafts, reload MeOncall in `edge://extensions/`, then refresh open ICM and dashboard tabs.
- **An incident disappeared from the query:** check **Show tracked / linked**, **Show ignored**, and **Hide mitigated**.
- **A save reports a conflict:** your draft stays open. Copy the draft, reopen the editor to load the latest version, and merge your notes before saving.
- **Backups or Codex are disconnected:** keep Edge running and follow the [local service troubleshooting and restart instructions](bridge/README.md#install-once).

When sharing MeOncall with teammates, share the repository or a clean checkout. Do not include generated `bridge-config.js`, the private bridge configuration, or your incident backup files. Each teammate installs their own extension; share a copied or exported handoff when you want to share report content.

For code changes, see [Contributing](CONTRIBUTING.md). Licensed under [Apache 2.0](LICENSE).
