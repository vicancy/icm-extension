(() => {
  const M = IcmOncall; const UI = IcmOncallUI; const request = IcmOncallClient.request;
  const $ = id => document.getElementById(id);
  let db, editor, copyReportId, backupPath = '';
  let bridgeStatus = { state: 'disconnected' }, checkingAgent = false;
  let sortKey = '', sortDirection = 'ascending';
  const includedTags = new Map(), excludedTags = new Map();
  let tagFilterUndo;
  function updateTagFilters(next) {
    const action = next.tagUndo;
    if (action && action.id !== db?.tagUndo?.id) {
      const key = M.tagKey(action.source.label);
      tagFilterUndo = { id: action.id, included: includedTags.get(key), excluded: excludedTags.get(key) };
      for (const filters of [includedTags, excludedTags]) {
        if (!filters.has(key)) continue;
        filters.delete(key);
        if (action.target) filters.set(M.tagKey(action.target), action.target);
      }
    } else if (!action && db?.tagUndo) {
      const undo = db.tagUndo;
      for (const [filters, name] of [[includedTags, 'included'], [excludedTags, 'excluded']]) {
        if (undo.target && filters.has(M.tagKey(undo.target))) {
          filters.delete(M.tagKey(undo.target)); filters.set(M.tagKey(undo.source.label), undo.source.label);
        } else if (!undo.target && tagFilterUndo?.id === undo.id && tagFilterUndo[name]) {
          filters.set(M.tagKey(undo.source.label), tagFilterUndo[name]);
        }
      }
      tagFilterUndo = null;
    }
  }
  const noTagsKey = Symbol('no-tags');
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const sortButtons = [...document.querySelectorAll('.column-sort')];
  const detailFields = M.FIELDS.filter(([key]) => key !== 'tags' && !sortButtons.some(button => button.dataset.sort === key));
  const tagFilters = new Map();
  const mitigationKey = 'icm-oncall-dashboard-mitigation', launchingMitigations = new Set();
  let mitigationJobs;
  const initialControls = [...document.querySelectorAll('button, input, select')];
  initialControls.forEach(control => { control.disabled = true; });
  const current = () => M.reportForDisplay(db);
  const failure = error => { $('status').textContent = error.message; $('status').classList.add('ico-error'); };
  const filename = ext => `${current().name.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '') || 'oncall-report'}.${ext}`;
  function refreshMitigations() {
    if (!db) return;
    const report = current();
    for (const button of document.querySelectorAll('[data-action="mitigate"]')) {
      const id = button.closest('tr').dataset.incidentId;
      const status = report.entries[id]?.status || '';
      const pending = M.mitigationEntries(report, id);
      const job = Object.values(mitigationJobs || {}).find(job => job.incidentId === id || job.incidents?.some(item => pending.some(entry => entry.id === item.id)));
      const hasLinked = pending.some(entry => entry.id !== id);
      button.disabled = (!pending.length && !job) || launchingMitigations.has(id);
      button.textContent = launchingMitigations.has(id) ? 'Opening ICM…' : job ? job.phase === 'attention' ? 'Needs attention' : 'View mitigation'
        : !pending.length ? status : hasLinked ? `Mitigate ${pending.some(entry => entry.id === id) ? 'all' : 'linked'} (${pending.length})` : 'Mitigate';
      button.setAttribute('aria-label', `${button.textContent} for incident ${id}`);
      button.title = job?.error || (job ? 'View the mitigation in ICM. This does not submit again.'
        : pending.length > 1 ? `Open ${pending.map(entry => `#${entry.id}`).join(', ')} in the native ICM bulk mitigation form. Up to 100 incidents from one service. Complete and submit the form in ICM.`
        : `Mitigate ${pending.map(entry => `#${entry.id}`).join(', ')} in ICM. Auto recovered / Transient / Not caused by a change / Global if no region is recorded. Correlated incidents may also be affected.`);
    }
  }
  function excerpt(value, terms = []) {
    if (value.length <= 220) return value;
    const lower = value.toLowerCase();
    const matches = terms.map(term => lower.indexOf(term)).filter(index => index >= 0);
    const start = matches.length ? Math.max(0, Math.min(...matches) - 60) : 0;
    return (start ? '…' : '') + value.slice(start, start + 217) + (start + 217 < value.length ? '…' : '');
  }
  function createHighlighter(terms) {
    const pattern = terms.length ? new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|'), 'gi') : null;
    return (element, value) => {
      if (!pattern) { element.textContent = value; return element; }
      let offset = 0;
      for (const match of value.matchAll(pattern)) {
        element.append(document.createTextNode(value.slice(offset, match.index)), UI.node('mark', '', match[0]));
        offset = match.index + match[0].length;
      }
      element.append(document.createTextNode(value.slice(offset)));
      return element;
    };
  }
  function compareEntries(a, b) {
    const left = a[sortKey].trim(), right = b[sortKey].trim();
    if (!left || !right) return left ? -1 : right ? 1 : 0;
    return collator.compare(left, right) * (sortDirection === 'ascending' ? 1 : -1);
  }
  function filterTagKeys(entry) {
    const keys = M.tagList(entry.tags).map(M.tagKey);
    return keys.length ? keys : [noTagsKey];
  }
  function editEntry(entry, anchor, onSaved = () => {}) {
    if (editor?.panel.isConnected) return;
    const report = M.currentReport(db); const ignored = M.isIgnored(db, entry.id);
    editor = UI.openEditor({ report, entry, tagCatalog: M.savedTags(db), ignored, snapshot: { title: db.ignoredIncidents?.[entry.id]?.title }, returnFocus: anchor,
      onSave: async (patch, base) => {
        await request('save', { reportId: report.id, incidentId: entry.id, patch, base, restoreIgnored: ignored, baseIgnored: ignored });
        onSaved();
      } });
  }
  function renderCopyRange() {
    if (!db) return;
    const status = $('copy-range-status');
    status.classList.remove('ico-error'); $('copy-after').removeAttribute('aria-invalid');
    let count = 0;
    try {
      const report = current(); const entries = M.exportEntries(report, $('copy-after').value);
      count = entries.length;
      const rows = M.groups(report, entries).length;
      status.textContent = count ? `${count === rows ? '' : `${count} incidents · `}${rows} row${rows === 1 ? '' : 's'} to copy`
        : $('copy-after').value.trim() ? 'No newly tracked incidents after this ICM.' : 'Add an incident to this report to copy a table.';
    } catch (error) {
      status.textContent = error.message; status.classList.add('ico-error'); $('copy-after').setAttribute('aria-invalid', 'true');
    }
    $('copy').disabled = count === 0;
    $('copy').title = `Copy for OneNote ${$('include-headers').checked ? 'with' : 'without'} headers · ${status.textContent}`;
    $('copy-after').title = `Copy incidents tracked after this ICM. Leave blank for all.\n${status.textContent}`;
  }
  function render() {
    if (!db) return;
    initialControls.forEach(control => { control.disabled = false; });
    const report = current();
    const related = M.relatedIndex(report);
    if (copyReportId !== report.id) { $('copy-after').value = ''; copyReportId = report.id; }
    $('reports').replaceChildren(...db.reports.map(item => { const option = UI.node('option', '', item.name); option.value = item.id; return option; }));
    $('reports').value = report.id;
    $('ignored').textContent = `Ignored (${M.ignoredEntries(db).length})`;
    $('reports').title = [report.name, [report.startDate, report.endDate].filter(Boolean).join(' → ')].filter(Boolean).join(' · ');
    const entries = M.trackedEntries(report).map(entry => ({ ...entry,
      ...Object.fromEntries(M.FIELDS.map(([key]) => [key, key === 'day' ? M.createdDay(entry.day) : key === 'tags' ? entry.tags || '' : M.knownText(entry[key])])),
    }));
    const incomplete = entries.filter(entry => !entry.rootCause || !entry.resolution).length;
    const entryTags = new Map(entries.map(entry => [entry.id, filterTagKeys(entry)])), tagCounts = new Map();
    for (const keys of entryTags.values()) for (const key of keys) tagCounts.set(key, (tagCounts.get(key) || 0) + 1);
    const selectedTagLabels = [...includedTags, ...excludedTags].filter(([key]) => key !== noTagsKey).map(([, label]) => label);
    const filterTags = [{ label: '' }, { key: noTagsKey, id: 'no-tags', label: 'No tags', color: 'slate', description: 'Incidents without tags' },
      ...M.tagOptions([...entries.map(entry => entry.tags), ...selectedTagLabels])];
    const filterKeys = new Set(filterTags.map(tag => tag.key ?? M.tagKey(tag.label)));
    for (const [key, chip] of tagFilters) if (!filterKeys.has(key)) { chip.remove(); tagFilters.delete(key); }
    for (const [index, tag] of filterTags.entries()) {
      const key = tag.key ?? M.tagKey(tag.label);
      const filterLabel = key === noTagsKey ? 'Untagged incidents' : tag.label;
      if (!tagFilters.has(key)) {
        const chip = tag.label ? UI.tagChip(tag, true) : UI.button('All tags', 'ico-tag');
        chip.addEventListener('click', () => {
          if (!tag.label) { includedTags.clear(); excludedTags.clear(); }
          else if (includedTags.has(key)) { includedTags.delete(key); excludedTags.set(key, filterLabel); }
          else if (excludedTags.has(key)) excludedTags.delete(key);
          else includedTags.set(key, filterLabel);
          render();
        });
        chip.setAttribute('aria-controls', 'incidents');
        tagFilters.set(key, chip);
      }
      const chip = tagFilters.get(key);
      const count = tag.label ? tagCounts.get(key) || 0 : entries.length;
      if (tag.label) {
        const state = includedTags.has(key) ? 'include' : excludedTags.has(key) ? 'exclude' : 'any';
        const stateLabel = { any: 'Any', include: 'Include', exclude: 'Exclude' }[state];
        const nextAction = (key === noTagsKey
          ? { any: 'Show untagged incidents', include: 'Hide untagged incidents', exclude: 'Clear the no-tags filter' }
          : { any: 'Include this tag', include: 'Exclude this tag', exclude: 'Clear this tag filter' })[state];
        chip.dataset.filterState = state;
        chip.setAttribute('aria-label', `${filterLabel}: ${stateLabel}. ${nextAction}.`);
        chip.setAttribute('aria-describedby', 'tag-filter-help');
        chip.title = `${filterLabel}: ${stateLabel}. Click to ${nextAction.toLowerCase()}.`;
        const symbol = UI.node('span', 'tag-filter-symbol', { any: '○', include: '+', exclude: '−' }[state]);
        symbol.setAttribute('aria-hidden', 'true');
        chip.replaceChildren(symbol, UI.node('span', 'tag-filter-name', tag.label), UI.node('span', 'tag-filter-count', `(${count})`));
      } else {
        chip.setAttribute('aria-label', 'Show all tags');
        chip.title = 'Clear all tag filters';
        chip.textContent = `All tags (${count})`;
        chip.setAttribute('aria-pressed', String(!includedTags.size && !excludedTags.size));
      }
      const position = $('tag-filters').children[index];
      if (position !== chip) $('tag-filters').insertBefore(chip, position || null);
    }
    $('filter').querySelector('[value="all"]').textContent = `All tracked (${entries.length})`;
    $('filter').querySelector('[value="incomplete"]').textContent = `Needs summary (${incomplete})`;
    const query = $('search').value.toLowerCase().trim();
    const terms = [...new Set(query.split(/\s+/).filter(Boolean).map(term => M.incidentId(term.replace(/^#/, '')) || term))];
    const highlight = createHighlighter(terms);
    const visible = entries.filter(entry => {
      if ($('filter').value !== 'all' && entry.rootCause && entry.resolution) return false;
      const tagKeys = entryTags.get(entry.id);
      if (tagKeys.some(key => excludedTags.has(key))) return false;
      if (includedTags.size && !tagKeys.some(key => includedTags.has(key))) return false;
      const text = [`#${entry.id}`, ...M.FIELDS.map(([key]) => entry[key]), entry.severity && `Sev ${entry.severity}`, ...(related.get(entry.id) || []).flatMap(item => [`#${item.id}`, item.title])].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
    if (sortKey) visible.sort(compareEntries);
    for (const button of sortButtons) {
      const active = button.dataset.sort === sortKey;
      button.closest('th').setAttribute('aria-sort', active ? sortDirection : 'none');
      button.querySelector('.sort-indicator').textContent = active ? sortDirection === 'ascending' ? '↑' : '↓' : '↕';
      button.setAttribute('aria-label', `Sort by ${button.querySelector('.sort-label').textContent}, ${active && sortDirection === 'ascending' ? 'descending' : 'ascending'}`);
    }
    $('clear-search').disabled = !$('search').value;
    $('reset-sort').disabled = !sortKey;
    const rows = visible.map(entry => {
      const row = UI.node('tr'); row.dataset.incidentId = entry.id;
      const dateCell = UI.node('td', 'incident-created');
      if (entry.day) { const time = highlight(UI.node('time'), entry.day); time.dateTime = entry.day; dateCell.append(time); }
      const severityCell = UI.node('td', 'incident-severity');
      if (entry.severity) severityCell.append(highlight(UI.node('span', 'severity'), `Sev ${entry.severity}`));
      const idCell = UI.node('td', 'incident-number');
      const id = highlight(UI.node('a', 'incident-id'), `#${entry.id}`); id.href = M.incidentUrl(entry.id); id.target = '_blank'; id.rel = 'noopener noreferrer'; idCell.append(id);
      const titleCell = UI.node('td', 'incident-title');
      titleCell.append(highlight(UI.node('div', entry.title ? '' : 'missing'), entry.title || 'Title not recorded'));
      if (entry.tags) titleCell.append(UI.renderTags(entry.tags));
      const relatedIncidents = related.get(entry.id) || [];
      if (relatedIncidents.length) {
        const links = UI.node('div', 'related-incident-links'); links.append(UI.node('span', '', 'Related: '));
        const matchingRelated = relatedIncidents.filter(item => terms.some(term => `#${item.id} ${item.title}`.toLowerCase().includes(term)));
        const shownRelated = matchingRelated.length ? matchingRelated : relatedIncidents.slice(0, 5);
        for (const item of shownRelated) {
          const link = highlight(UI.node('a'), `#${item.id}`); link.href = M.incidentUrl(item.id); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.title = item.title || `Incident ${item.id}`; links.append(link, document.createTextNode(' '));
          if (terms.some(term => item.title?.toLowerCase().includes(term))) titleCell.append(highlight(UI.node('div', 'search-detail'), `Related #${item.id}: ${excerpt(item.title, terms)}`));
        }
        if (relatedIncidents.length > shownRelated.length) links.append(UI.node('span', '', `+${relatedIncidents.length - shownRelated.length}`));
        titleCell.append(links);
      }
      for (const [key, label] of detailFields) {
        if (terms.some(term => entry[key].toLowerCase().includes(term))) titleCell.append(highlight(UI.node('div', 'search-detail'), `${label}: ${excerpt(entry[key], terms)}`));
      }
      const state = highlight(UI.node('td', 'state-label'), entry.status);
      row.append(dateCell, severityCell, idCell, titleCell, state);
      for (const key of ['rootCause', 'resolution', 'abstract', 'notes', 'summaryGroup']) {
        const cell = highlight(UI.node('td', entry[key] ? 'summary-text' : 'missing'), entry[key] ? excerpt(entry[key], terms) : key === 'summaryGroup' ? '—' : 'Not recorded'); cell.title = entry[key]; row.append(cell);
      }
      const actions = UI.node('td', 'row-buttons'); const edit = UI.button('Edit notes'); edit.setAttribute('aria-label', `Edit notes for incident ${entry.id}`);
      edit.addEventListener('click', () => editEntry(report.entries[entry.id], edit));
      const quick = UI.button('Mitigate', 'ico-mitigate-button'); quick.dataset.action = 'mitigate';
      quick.addEventListener('click', async event => {
        if (!event.isTrusted || quick.disabled || launchingMitigations.has(entry.id)) return;
        launchingMitigations.add(entry.id); refreshMitigations();
        const incidentIds = M.mitigationEntries(current(), entry.id).map(item => item.id);
        try { await request('mitigation-launch', { reportId: report.id, incidentId: entry.id, incidentIds }); }
        catch (error) { failure(error); }
        finally { launchingMitigations.delete(entry.id); refreshMitigations(); }
      });
      const relatedButton = UI.button(`Related ICMs (${relatedIncidents.length})`, 'ico-subtle'); relatedButton.setAttribute('aria-label', `Related ICMs for incident ${entry.id}`);
      relatedButton.addEventListener('click', () => {
        if (editor?.panel.isConnected) return;
        editor = UI.openRelatedIncidents({ db, reportId: report.id, incidentId: entry.id, returnFocus: relatedButton,
          onChange: payload => request('link-incidents', payload) });
      });
      const linkTo = UI.button('Link to…', 'ico-subtle'); linkTo.setAttribute('aria-label', `Link incident ${entry.id} to another tracked incident`);
      linkTo.addEventListener('click', () => {
        if (editor?.panel.isConnected) return;
        editor = UI.openLinkPicker({ db, reportId: report.id, incident: { id: entry.id }, returnFocus: linkTo,
          onChange: payload => request('link-incidents', payload) });
      });
      const untrack = UI.button('Remove from report', 'ico-subtle'); untrack.setAttribute('aria-label', `Remove incident ${entry.id} from report`);
      untrack.addEventListener('click', async () => {
        untrack.disabled = true;
        try { await request('save', { reportId: report.id, incidentId: entry.id, patch: { tracked: false } }); UI.toast('Removed from this report. Your notes are kept.'); }
        catch (error) { failure(error); untrack.disabled = false; }
      });
      const ignore = UI.button('Ignore', 'ico-subtle'); ignore.setAttribute('aria-label', `Ignore incident ${entry.id}`);
      ignore.addEventListener('click', async () => {
        ignore.disabled = true;
        try { await request('ignore', { reportId: report.id, incidentId: entry.id, ignored: true, title: entry.title }); UI.toast('Ignored across reports. Your notes are kept.'); }
        catch (error) { failure(error); ignore.disabled = false; }
      });
      const more = UI.node('details', 'row-more'); more.append(UI.node('summary', '', 'More'), untrack, ignore);
      actions.append(edit, quick, relatedButton, linkTo, more); row.append(actions); return row;
    });
    $('incidents').replaceChildren(...rows); $('empty').hidden = entries.length !== 0;
    refreshMitigations();
    $('no-results').hidden = !entries.length || visible.length !== 0;
    $('status').classList.remove('ico-error');
    const order = sortKey ? `Sorted by ${sortButtons.find(button => button.dataset.sort === sortKey).querySelector('.sort-label').textContent} ${sortDirection === 'ascending' ? '↑' : '↓'}` : 'Newest tracked first';
    const tagStatus = (includedTags.size ? ` · Include any: ${[...includedTags.values()].join(', ')}` : '')
      + (excludedTags.size ? ` · Exclude: ${[...excludedTags.values()].join(', ')}` : '');
    $('status').textContent = entries.length ? `${visible.length} of ${entries.length} incidents${tagStatus} · ${order}` : '';
    for (const id of ['html', 'csv']) $(id).disabled = entries.length === 0;
    renderCopyRange();
    renderBackup(bridgeStatus);
  }
  $('reports').addEventListener('change', () => request('select-report', { reportId: $('reports').value }).catch(failure));
  $('ignored').addEventListener('click', () => request('open-ignored').catch(failure));
  async function checkAgent() {
    if (checkingAgent) return;
    checkingAgent = true;
    try {
      const result = await request('bridge-status');
      bridgeStatus = result;
      renderBackup(result);
    } catch { bridgeStatus = { state: 'disconnected' }; renderBackup(bridgeStatus); }
    finally { checkingAgent = false; }
  }
  function renderBackup(result) {
    const backup = result.backup || { state: result.state === 'not-installed' ? 'not-installed' : 'offline' };
    const labels = { saved: 'Backup saved', saving: 'Backing up…', pending: 'Backup pending', ready: 'Backup pending',
      offline: 'Backup offline', error: 'Backup needs attention', conflict: 'Backup recovery available' };
    const lastSaved = backup.lastSavedAt ? `Last saved: ${new Date(backup.lastSavedAt).toLocaleString()}` : '';
    $('auto-backup-info').hidden = backup.state === 'not-installed';
    $('auto-backup-status').textContent = labels[backup.state] || labels.offline;
    $('auto-backup-status').dataset.state = backup.state;
    $('auto-backup-detail').textContent = [backup.error, lastSaved].filter(Boolean).join('\n');
    $('auto-backup-detail').hidden = !$('auto-backup-detail').textContent;
    const attention = ['offline', 'error', 'conflict'].includes(backup.state);
    $('more').dataset.attention = String(attention);
    $('more').title = attention ? $('auto-backup-status').textContent : 'More actions';
    if (backup.path) backupPath = backup.path;
    $('copy-backup-path').title = backupPath;
    $('copy-backup-path').hidden = $('copy-backup-path').disabled = !backupPath;
    $('backup-now').hidden = $('backup-now').disabled = result.state !== 'connected' || ['not-installed', 'conflict', 'saving'].includes(backup.state);
    $('restore-backup').hidden = $('restore-backup').disabled = backup.state !== 'conflict' || result.state !== 'connected';
  }
  $('more').addEventListener('click', checkAgent);
  $('dashboard-menu').addEventListener('click', event => {
    if (['settings', 'new-report', 'html', 'csv', 'backup', 'import'].includes(event.target.closest('button')?.id)) $('dashboard-menu').hidePopover?.();
  }, true);
  $('copy-backup-path').addEventListener('click', async () => {
    if (!backupPath) return;
    try { await navigator.clipboard.writeText(backupPath); UI.toast('Backup file path copied.'); }
    catch { failure(new Error(`Could not copy the backup path: ${backupPath}`)); }
  });
  $('backup-now').addEventListener('click', async () => {
    try { bridgeStatus = await request('backup-now'); renderBackup(bridgeStatus); } catch (error) { failure(error); }
  });
  $('restore-backup').addEventListener('click', async () => {
    $('restore-backup').disabled = true;
    try { await request('restore-backup'); UI.toast('Backup restored as separate reports. Your current notes are kept.'); }
    catch (error) { failure(error); }
    finally { checkAgent(); }
  });
  checkAgent();
  setInterval(checkAgent, 3000);
  $('new-report').addEventListener('click', () => UI.editReport(null, fields => request('create-report', { fields }), $('more')));
  $('settings').addEventListener('click', () => { const report = current(); UI.editReport(report, fields => request('edit-report', { reportId: report.id, fields }), $('more')); });
  $('search').addEventListener('input', render); $('filter').addEventListener('change', render);
  $('clear-search').addEventListener('click', () => { $('search').value = ''; render(); $('search').focus(); });
  $('search').addEventListener('keydown', event => {
    if (event.key === 'Escape' && $('search').value) { event.preventDefault(); $('clear-search').click(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.defaultPrevented
      && !editor?.panel.isConnected && !event.target.closest('input, textarea, select, [contenteditable], [role="dialog"]')) {
      event.preventDefault(); $('search').focus(); $('search').select();
    }
  });
  for (const button of sortButtons) button.addEventListener('click', () => {
    sortDirection = sortKey === button.dataset.sort && sortDirection === 'ascending' ? 'descending' : 'ascending';
    sortKey = button.dataset.sort; render();
  });
  $('reset-sort').addEventListener('click', () => { sortKey = ''; sortDirection = 'ascending'; render(); });
  $('add-form').addEventListener('submit', async event => {
    event.preventDefault(); const id = M.incidentId($('add-id').value);
    if (!id) { failure(new Error('Enter a numeric incident ID or a portal.microsofticm.com incident URL.')); return; }
    editEntry(M.currentReport(db).entries[id] || M.emptyEntry(id), $('add-id'), () => { $('add-id').value = ''; });
  });
  $('copy-after').addEventListener('input', renderCopyRange);
  $('include-headers').addEventListener('change', renderCopyRange);
  $('copy').addEventListener('click', async () => {
    const includeHeaders = $('include-headers').checked;
    try {
      const output = await UI.copyReport(current(), { includeHeaders, afterIncident: $('copy-after').value });
      $('copy-range-status').classList.remove('ico-error');
      $('copy-range-status').textContent = `Copied ${output.count} row${output.count === 1 ? '' : 's'}${includeHeaders ? '' : ' without headers'}. Next: #${output.newestIncidentId}.`;
      UI.toast(includeHeaders ? 'Table copied. Paste it into OneNote.' : 'Data rows copied. Paste them into your existing table.');
    } catch (error) { $('copy-range-status').textContent = error.message; $('copy-range-status').classList.add('ico-error'); UI.toast(error.message, true); }
  });
  $('html').addEventListener('click', () => UI.download(filename('html'), `<!doctype html><html lang="en"><meta charset="utf-8"><title>${M.escapeHtml(current().name)}</title><body>${M.exportReport(current()).html}</body></html>`, 'text/html;charset=utf-8'));
  $('csv').addEventListener('click', () => UI.download(filename('csv'), M.exportReport(current()).csv, 'text/csv;charset=utf-8'));
  $('backup').addEventListener('click', () => UI.download('oncall-workspace-backup.json', JSON.stringify(db, null, 2), 'application/json'));
  $('import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files[0]; if (!file) return;
    try {
      if (file.size > M.MAX_BACKUP_BYTES) throw new Error('Choose a backup smaller than 32 MB.');
      await request('import', { data: JSON.parse(await file.text()) }); UI.toast('Backup imported as separate reports. Existing reports are unchanged.');
    } catch (error) { failure(error); }
    $('import-file').value = '';
  });
  // Storage events render both local and cross-tab saves exactly once. Request
  // responses still return the saved report to editors without rendering it again.
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[M.STORAGE_KEY]?.newValue) { updateTagFilters(changes[M.STORAGE_KEY].newValue); db = changes[M.STORAGE_KEY].newValue; render(); } });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[mitigationKey]) { mitigationJobs = changes[mitigationKey].newValue || {}; refreshMitigations(); }
  });
  chrome.storage.session?.get(mitigationKey).then(values => {
    if (!mitigationJobs) { mitigationJobs = values[mitigationKey] || {}; refreshMitigations(); }
  }).catch(failure);
  request('get').then(value => { if (!db) { db = value; render(); } }).catch(failure);
})();
