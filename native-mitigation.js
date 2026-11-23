// Open the portal's existing bulk action. The native form owns all field
// validation and submission; this adapter never submits an incident.
(() => {
  const MAX_BATCH = 100;
  const ROWS = '.ms-DetailsRow[role="row"], .searchresults-k-grid .k-grid-content tr[role="row"]';
  const CLOSED = new Set(['Mitigated', 'Resolved']);
  const selected = row => row.getAttribute('aria-selected') === 'true' || row.classList.contains('k-state-selected')
    || [...row.querySelectorAll('input[type="checkbox"]:checked,[role="checkbox"][aria-checked="true"]')].some(node => !node.closest('.ico-row-actions'));
  const visible = node => !!node && !node.closest('[hidden],[aria-hidden="true"]')
    && ![node, ...parents(node)].some(item => getComputedStyle(item).display === 'none');
  function* parents(node) { for (let parent = node.parentElement; parent; parent = parent.parentElement) yield parent; }
  const enabled = node => node && !node.disabled && node.getAttribute('aria-disabled') !== 'true';
  const label = node => (node.getAttribute('aria-label') || node.textContent).replace(/[\ue000-\uf8ff]/g, '').replace(/\s+/g, ' ').trim();
  const isListPage = () => location.origin === 'https://portal.microsofticm.com' && /^\/imp\/v5\/incidents\/(queries|search)(\/|$)/.test(location.pathname);
  const hasOpenDialog = () => [...document.querySelectorAll('[role="dialog"]')].some(visible);
  let active;
  const listeners = new Set();
  const notify = () => listeners.forEach(fn => fn());
  function rows() {
    return [...document.querySelectorAll(ROWS)].map(row => {
      const links = [...row.querySelectorAll('a[href]')].filter(link => IcmOncall.incidentId(link.href));
      const link = row.querySelector('[data-automation-key="Title"] a[href]') || links[0];
      return { row, id: IcmOncall.incidentId(link?.href || ''), status: row.querySelector('[data-automation-key="State"]')?.textContent.trim() };
    });
  }
  function toggle(row) {
    const checkbox = [...row.querySelectorAll('[role="checkbox"][data-selection-toggle="true"],input[type="checkbox"],[role="checkbox"]')]
      .find(node => enabled(node) && !node.closest('.ico-row-actions'));
    if (!checkbox) throw new Error('ICM did not expose a selection checkbox. Select the incidents in the native list.');
    checkbox.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1 }));
    checkbox.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    checkbox.click();
  }
  function nativeForm() {
    return [...document.querySelectorAll('[role="dialog"]')].find(node => visible(node)
      && [...node.querySelectorAll('h1,h2,[role="heading"]')].some(heading => label(heading) === 'Mitigate incident(s)'));
  }
  async function start(incidents, options = {}) {
    if (active) throw new Error('Finish or close the current native mitigation first.');
    if (!Array.isArray(incidents) || !incidents.length || incidents.some(item => typeof item?.id !== 'string' || !/^\d{1,20}$/.test(item.id))) throw new Error('Choose valid incident IDs.');
    const ids = [...new Set(incidents.map(item => item.id))];
    if (ids.length > MAX_BATCH) throw new Error('ICM supports up to 100 incidents from one service per native mitigation.');
    if (!isListPage()) throw new Error('Open the incidents in an ICM query and use the native bulk Mitigate action.');
    if (hasOpenDialog()) throw new Error('Close the existing ICM dialog before opening a bulk mitigation.');
    const UI = IcmOncallUI, initialPath = location.pathname;
    const panel = UI.node('section', 'ico-native-mitigation');
    panel.setAttribute('aria-label', 'Native ICM mitigation');
    const heading = UI.node('strong', '', `Mitigate ${ids.length} incident${ids.length === 1 ? '' : 's'} in ICM`);
    const status = UI.node('span', 'ico-native-mitigation-status'); status.setAttribute('role', 'status');
    const targets = UI.node('input', 'ico-native-mitigation-ids'); targets.readOnly = true; targets.value = ids.join(','); targets.setAttribute('aria-label', 'Incident IDs for native mitigation');
    const copy = UI.button('Copy IDs');
    copy.addEventListener('click', async () => { try { await navigator.clipboard.writeText(targets.value); } catch { targets.focus(); targets.select(); status.textContent = 'Press Ctrl+C to copy the selected incident IDs.'; } });
    const open = UI.button('Open mitigation form');
    const close = UI.button('Close', 'ico-subtle');
    panel.append(heading, status, targets, copy, open, close);
    const anchor = document.querySelector('.ico-toolbar');
    if (anchor) anchor.before(panel); else document.body.prepend(panel);
    const session = { ids, panel, pending: new Set(ids), confirmed: new Set(), skipped: new Set(), form: null, opening: false, attention: false };
    active = session; notify();
    let timer, closedAt;
    const stop = () => { clearInterval(timer); panel.remove(); if (active === session) active = null; notify(); };
    close.addEventListener('click', () => { if (session.pending.size) options.onAttention?.('Native mitigation tracking was closed. Check the incident status in ICM.'); stop(); });
    const check = () => {
      if (active !== session) throw new Error('Native mitigation closed.');
      if (!isListPage() || location.pathname !== initialPath || (options.shouldContinue && !options.shouldContinue())) throw new Error('The page or report changed. Open the native mitigation again from the current selection.');
    };
    const wait = async (read, message) => {
      const end = Date.now() + (options.timeoutMs ?? 15000);
      do { check(); const value = read(); if (value) return value; await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 100)); } while (Date.now() < end);
      throw new Error(message);
    };
    const attention = error => {
      if (active !== session) return;
      clearInterval(timer);
      close.disabled = false;
      session.attention = true; status.textContent = error.message; status.classList.add('ico-error'); notify();
      options.onAttention?.(error.message);
    };
    async function observe() {
      // Read only statuses actually displayed for this frozen set of IDs.
      for (const item of rows()) if (session.pending.has(item.id) && CLOSED.has(item.status)) {
        await options.onResult?.(item.id, { status: item.status, alreadyDone: session.skipped.has(item.id) });
        session.pending.delete(item.id); session.confirmed.add(item.id);
      }
    }
    function assertSelection(expected) {
      const chosen = rows().filter(item => selected(item.row));
      if (chosen.some(item => !item.id || !expected.has(item.id) || !visible(item.row) || item.row.classList.contains('ico-row-hidden'))
        || expected.size !== new Set(chosen.map(item => item.id)).size) throw new Error('The native selection changed. Select only this batch before opening the mitigation form.');
      const bar = document.querySelector('[role="menubar"][aria-label="Bulk actions"]');
      const countText = bar && [bar.textContent, ...[...bar.querySelectorAll('*')].map(node => node.textContent)].join(' ');
      const count = countText?.match(/\b(\d+)\s+(?:incidents?\s+)?selected\b/i);
      if (count && Number(count[1]) !== expected.size) throw new Error('ICM has additional selected incidents. Clear the native selection and select this batch again.');
    }
    async function openForm() {
      check();
      if (session.form || session.opening) return;
      clearInterval(timer);
      session.opening = true; open.disabled = true; session.attention = false; status.classList.remove('ico-error');
      try {
        if (hasOpenDialog()) throw new Error('Close the existing ICM dialog before opening a bulk mitigation.');
        const loaded = rows(), byId = new Map(loaded.filter(item => item.id).map(item => [item.id, item]));
        const missing = ids.filter(id => !byId.has(id));
        if (missing.length) {
          status.textContent = `Load these IDs in the ICM list, then open the mitigation form. ${missing.length} incident(s) are not loaded: ${missing.join(', ')}.`;
          if (options.selectTargets) {
            const end = Date.now() + (options.loadMs ?? 30000);
            timer = setInterval(() => {
              try {
                check();
                const loadedIds = new Set(rows().map(item => item.id));
                if (ids.every(id => loadedIds.has(id))) { clearInterval(timer); openForm().catch(() => {}); }
                else if (Date.now() >= end) clearInterval(timer);
              } catch (error) { clearInterval(timer); attention(error); }
            }, options.pollMs ?? 250);
          }
          return { opened: false, pending: true, completed: [], skipped: [] };
        }
        const expected = new Set(ids.filter(id => !CLOSED.has(byId.get(id).status)));
        for (const id of ids) if (!expected.has(id)) session.skipped.add(id);
        // Dashboard launches use a fresh query tab. Never use Select all, since
        // it can include paginated or virtualized incidents outside the batch.
        for (const item of loaded) {
          if (options.selectTargets ? selected(item.row) !== expected.has(item.id) : selected(item.row) && session.skipped.has(item.id)) toggle(item.row);
        }
        await observe();
        if (!expected.size) { stop(); return { opened: false, completed: [], skipped: [...session.skipped] }; }
        await wait(() => { try { assertSelection(expected); return true; } catch { return false; } }, 'Select only the loaded incidents in this batch, then try opening the native form again.');
        status.textContent = 'Opening the ICM bulk mitigation form…';
        const action = await wait(() => {
          assertSelection(expected);
          const bars = [...document.querySelectorAll('[role="menubar"][aria-label="Bulk actions"]')].filter(visible);
          const matches = bars.flatMap(bar => [...bar.querySelectorAll('button,[role="menuitem"]')]).filter(node => visible(node) && label(node) === 'Mitigate');
          if (matches.length > 1) throw new Error('ICM shows more than one bulk Mitigate action. Use its native action menu.');
          return enabled(matches[0]) && matches[0];
        }, 'ICM has not enabled bulk Mitigate. Select active incidents from one service and use the native action menu.');
        check(); assertSelection(expected);
        if (hasOpenDialog()) throw new Error('Close the existing ICM dialog before opening a bulk mitigation.');
        // Only open the form. No field editing, Next, Submit, or API writes.
        action.click();
        session.form = await wait(nativeForm, 'The ICM mitigation form did not open. Check the native action before trying again.');
        open.hidden = true;
        close.disabled = true; // The native form's Cancel/Submit owns this step.
        status.textContent = 'Review the selected incidents, fill in the required fields, and submit in the ICM form.';
        let reading = false;
        timer = setInterval(async () => {
          if (reading || active !== session) return; reading = true;
          try {
            check(); await observe();
            if (!session.pending.size) { UI.toast(`ICM confirmed all ${ids.length} incidents are mitigated or resolved.`); stop(); }
            else if (!session.form.isConnected || !visible(session.form)) {
              close.disabled = false;
              closedAt ||= Date.now();
              status.textContent = `${session.confirmed.size} confirmed · ${session.pending.size} not yet confirmed. Refresh the native list to check their status.`;
              if (Date.now() - closedAt > (options.confirmationMs ?? 30000)) { clearInterval(timer); attention(new Error(status.textContent)); }
            }
          } catch (error) { clearInterval(timer); attention(error); }
          finally { reading = false; }
        }, options.pollMs ?? 500);
        const result = { opened: true, completed: [], skipped: [...session.skipped] };
        await options.onOpened?.();
        return result;
      } catch (error) { attention(error); throw error; }
      finally { session.opening = false; open.disabled = false; }
    }
    open.addEventListener('click', event => { if (event.isTrusted) openForm().catch(() => {}); });
    try { return await openForm(); }
    catch (error) { if (!session.attention) attention(error); if (!options.selectTargets) stop(); throw error; }
  }
  globalThis.IcmNativeMitigation = { MAX_BATCH, start, isListPage, busy: () => !!active, ids: () => active?.ids || [],
    needsAttention: id => !!active?.attention && active.ids.includes(id), subscribe: fn => listeners.add(fn) };
})();
