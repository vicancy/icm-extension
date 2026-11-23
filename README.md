# MeOncall

A lightweight Edge extension for ICM on-call work and handoffs.

## Features

- **Track ICMs** — Collect incidents into reports, keep investigation notes, link related cases and ignore noise.
- **Tag** — Organize incidents with custom tags and filter your report.
- **Export** — Copy a formatted handoff to OneNote, or export as HTML or CSV.
- **Search in SignalR Monitor** — Select a resource name or ID, then right-click **Search in SignalR Monitor**.
- **Codex skill** — Let Codex read reports and update local incident notes from any workspace.

Reports and notes are saved locally in your Edge profile.

## Install

1. Clone or download and extract this repository.
2. Open `edge://extensions/`, enable **Developer mode**, choose **Load unpacked**, and select the folder containing `manifest.json`.
3. Refresh your ICM tabs. Click the **MeOncall** extension icon to open the dashboard.

No build or Node.js installation is needed for the extension. After updating, reload the extension and refresh your tabs.

For **Codex integration**, follow the [local service setup](bridge/README.md#install-once), then [install the skill](bridge/README.md#install-the-codex-skill). The local service also enables automatic backups.

[Contributing](CONTRIBUTING.md) · [Apache 2.0](LICENSE)
