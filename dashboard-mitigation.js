// Dashboard launches are kept outside the notes database and local agent API.
// A tab may claim its launch once; reloading or revisiting its URL cannot replay it.
(() => {
  const KEY = 'icm-oncall-dashboard-mitigation';
  const LIST_URL = 'https://portal.microsofticm.com/imp/v5/incidents/queries/my-teams';
  function create({ chrome, model: M, database, observe, enqueue }) {
    const read = async () => (await chrome.storage.session.get(KEY))[KEY] || {};
    const write = jobs => chrome.storage.session.set({ [KEY]: jobs });
    const matchesPage = (url, job) => {
      try { const page = new URL(url); return page.origin === 'https://portal.microsofticm.com'
        && (job.mode === 'native' ? page.pathname === new URL(LIST_URL).pathname : M.incidentId(url) === job.incidents[0].id); }
      catch { return false; }
    };
    const incidentSender = (sender, job) => sender.frameId === 0 && Number.isInteger(sender.tab?.id) && matchesPage(sender.url, job);
    chrome.tabs.onRemoved.addListener(tabId => {
      enqueue(async () => { const jobs = await read(); if (jobs[tabId]) { delete jobs[tabId]; await write(jobs); } }).catch(() => {});
    });
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      // Loading a linked incident's iframe may also change the tab's loading
      // status. Only a changed top-level URL is a navigation signal here.
      if (!change.url) return;
      enqueue(async () => {
        const jobs = await read(), job = jobs[tabId];
        if (job?.claimed && !matchesPage(change.url, job)) {
          job.phase = 'attention'; job.error = 'The ICM page changed. Check its status in ICM before trying again.';
          await write(jobs);
        }
      }).catch(() => {});
    });
    return async function handle(message, sender) {
      if (message.type === 'oncall:mitigation-launch') {
        if (sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('dashboard.html') || sender.frameId !== 0) throw new Error('Start mitigation from the dashboard.');
        M.emptyEntry(message.incidentId);
        const db = await database(), report = M.currentReport(db, message.reportId), entry = report.entries[message.incidentId];
        if (db.activeReportId !== report.id || !entry?.tracked || entry.summaryIncidentId || M.isIgnored(db, entry.id)) throw new Error('The report or incident changed. Refresh the dashboard and try again.');
        const candidates = M.mitigationEntries(M.reportForDisplay(db, report.id), entry.id);
        const ids = message.incidentIds ?? candidates.map(item => item.id);
        if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !/^\d{1,20}$/.test(id))) throw new Error('Choose valid incident IDs for mitigation.');
        const selected = new Set(ids);
        const jobs = await read();
        const existing = Object.entries(jobs).find(([, job]) => job.incidentId === entry.id || job.incidents?.some(item => selected.has(item.id)));
        if (existing) {
          const [tabId] = existing;
          try {
            const tab = await chrome.tabs.update(Number(tabId), { active: true });
            await chrome.windows.update(tab.windowId, { focused: true });
          } catch (error) {
            // Do not replace an uncertain launch with a second submission.
            throw new Error('Could not focus the mitigation tab. Check the incident in ICM before trying again.');
          }
          return { tabId: Number(tabId) };
        }
        // Viewing a frozen launch above does not add work. Validate the current
        // selection only when opening a new batch.
        if (selected.size > 100) throw new Error('Choose at most 100 incidents for one native mitigation batch.');
        if (ids.some(id => id !== entry.id && (!report.entries[id] || report.entries[id].summaryIncidentId !== entry.id || M.isIgnored(db, id)))) throw new Error('The linked incidents changed. Refresh the dashboard and try again.');
        const incidents = candidates.filter(item => selected.has(item.id)).map(item => ({ id: item.id, status: item.status }));
        if (!incidents.length) return { status: entry.status };
        const mode = incidents.length > 1 ? 'native' : 'single';
        const tab = await chrome.tabs.create({ url: mode === 'native' ? LIST_URL : M.incidentUrl(incidents[0].id), active: true });
        jobs[tab.id] = { incidentId: entry.id, mode, incidents, confirmedIds: [], reportId: report.id, runId: crypto.randomUUID(), createdAt: Date.now(), phase: 'opening', claimed: false };
        await write(jobs);
        return { tabId: tab.id };
      }
      if (message.type === 'oncall:mitigation-claim') {
        if (!Number.isInteger(sender.tab?.id) || sender.frameId !== 0) return null;
        const jobs = await read(), job = jobs[sender.tab.id];
        if (!job || !incidentSender(sender, job)) return null;
        if (job.claimed) {
          if (job.documentId !== sender.documentId) {
            job.phase = 'attention'; job.error = 'The ICM page was reloaded. Review the remaining incidents in ICM.';
            await write(jobs);
          }
          return null;
        }
        const db = await database();
        // Consume even expired/cancelled launches so a later navigation cannot retry.
        job.claimed = true; job.documentId = sender.documentId;
        if (Date.now() - job.createdAt > 60000 || !M.mitigationGroupIsCurrent(db, job)) {
          job.phase = 'attention'; job.error = 'The launch expired or the report changed. Review the incident in ICM.';
          await write(jobs); return null;
        }
        job.phase = 'running'; await write(jobs); return job;
      }
      if (message.type === 'oncall:mitigation-result') {
        const jobs = await read(), job = jobs[sender.tab?.id];
        if (!job?.claimed || job.runId !== message.runId || job.documentId !== sender.documentId || !incidentSender(sender, job)) throw new Error('This mitigation launch is no longer current. Check the incident in ICM.');
        if (message.nativeOpened === true) {
          if (job.mode !== 'native' || job.phase === 'attention') throw new Error('This native mitigation launch is no longer current.');
          job.phase = 'native'; await write(jobs); return { stopped: false };
        }
        if (['Mitigated', 'Resolved'].includes(message.status)) {
          const id = message.incidentId || job.incidents[0].id;
          if (!job.incidents.some(item => item.id === id)) throw new Error('This incident is not in the mitigation batch.');
          if (job.confirmedIds.includes(id)) return { stopped: job.phase === 'attention' };
          try { await observe({ reportId: job.reportId, snapshots: [{ id, status: message.status }] }); }
          catch (error) {
            job.phase = 'attention'; job.error = `ICM confirmed ${message.status}, but the local update failed: ${error.message}`;
            await write(jobs); throw new Error(job.error);
          }
          job.confirmedIds.push(id);
          if (job.confirmedIds.length === job.incidents.length) delete jobs[sender.tab.id];
        } else {
          job.phase = 'attention';
          job.error = typeof message.error === 'string' && message.error ? message.error.slice(0, 1500) : 'Mitigation stopped. Review the native form and incident status in ICM.';
        }
        await write(jobs); return { stopped: job.phase === 'attention' };
      }
      throw new Error('Unknown mitigation action.');
    };
  }
  globalThis.IcmDashboardMitigation = { create };
})();
