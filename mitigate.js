(() => {
  const DEFAULTS = Object.freeze({ steps: 'Auto recovered', howFixed: 'Transient', causedByChange: false, region: 'Global' });
  const CLOSED = new Set(['Mitigated', 'Resolved']);
  const cleanText = value => value.replace(/[\ue000-\uf8ff]/g, '').replace(/\s+/g, ' ').trim();
  const text = element => cleanText(element?.getAttribute('aria-label') || element?.textContent || '');
  const visible = element => !!element && !element.closest('[hidden], [aria-hidden="true"]') && element.ownerDocument.defaultView.getComputedStyle(element).display !== 'none'
    && ![...ancestors(element)].some(parent => parent.ownerDocument.defaultView.getComputedStyle(parent).display === 'none');
  function* ancestors(element) { for (let parent = element.parentElement; parent; parent = parent.parentElement) yield parent; }
  const enabled = element => element && !element.disabled && element.getAttribute('aria-disabled') !== 'true';
  function find(root, selector, name) {
    const matches = [...root.querySelectorAll(selector)].filter(element => visible(element) && text(element) === name && !element.closest('.ico-mitigation'));
    if (matches.length > 1) throw new Error(`More than one ICM ${name} control was found. Complete the action in ICM.`);
    return matches[0];
  }
  const state = doc => doc.querySelector('[data-testid="incident-lifecycle"]')?.textContent.trim();
  function dialogFor(doc) {
    return [...doc.querySelectorAll('[role="dialog"]')].find(dialog => visible(dialog) && [...dialog.querySelectorAll('h1,h2,[role="heading"]')].some(heading => text(heading) === 'Mitigate incident(s)'));
  }
  function assertIncident(doc, id, signal) {
    if (signal?.aborted) throw new Error('Quick Mitigate stopped.');
    const url = new URL(doc.defaultView.location.href);
    if (url.origin !== 'https://portal.microsofticm.com' || url.pathname.match(/^\/imp\/v5\/incidents\/details\/(\d+)(?:\/|$)/)?.[1] !== id) {
      throw new Error('The incident page changed. Quick Mitigate stopped without continuing on another incident.');
    }
    const heading = [...doc.querySelectorAll('h3,[role="heading"]')].find(element => /^Incident\s+\d+\b/.test(text(element)));
    if (!heading || !new RegExp(`^Incident\\s+${id}\\b`).test(text(heading))) throw new Error('Wait for the correct incident to finish loading, then try again.');
  }
  async function waitFor(check, { signal, timeoutMs = 15000, pollMs = 100 } = {}, message = 'ICM did not finish loading. Complete the action in ICM.') {
    const end = Date.now() + timeoutMs;
    do {
      if (signal?.aborted) throw new Error('Quick Mitigate stopped.');
      const value = check(); if (value) return value;
      await new Promise(resolve => setTimeout(resolve, pollMs));
    } while (Date.now() < end);
    throw new Error(message);
  }
  function putText(element, value) {
    const doc = element.ownerDocument;
    element.focus();
    if (element.matches('input,textarea')) {
      const proto = element.matches('textarea') ? doc.defaultView.HTMLTextAreaElement.prototype : doc.defaultView.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value);
      element.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
      element.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
    } else {
      const range = doc.createRange(); range.selectNodeContents(element);
      const selection = doc.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      // ICM's rich-text editor listens for editing events. insertText preserves
      // that path without accessing private React state or an undocumented API.
      if (!doc.execCommand?.('insertText', false, value)) {
        element.textContent = value;
        element.dispatchEvent(new doc.defaultView.InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
      element.blur();
    }
  }
  function regionField(dialog) {
    const label = [...dialog.querySelectorAll('label,span,div')].find(element => /^Impacted region\(s\)\s*\*?$/.test(element.textContent.trim()) && ![...element.children].some(child => /^Impacted region\(s\)\s*\*?$/.test(child.textContent.trim())));
    let parent = label?.parentElement;
    for (let i = 0; parent && parent !== dialog && i < 6; i++, parent = parent.parentElement) {
      if (parent.querySelector('ul,[role="list"]')) return parent;
    }
    return null;
  }
  function hasRegion(field) {
    return !!field && [...field.querySelectorAll('li,[role="listitem"],button[aria-label]')].some(element => /^(?:remove|delete)\s+/i.test(element.getAttribute('aria-label') || '') || (element.matches('li,[role="listitem"]') && text(element) && !element.querySelector('[role="combobox"],button[aria-label="Add"]') && text(element) !== 'Add'));
  }
  function validationError(dialog) {
    const required = [...dialog.querySelectorAll('input[required],textarea[required],select[required]')].find(element => {
      if (element.disabled) return false;
      if (element.type === 'radio') return ![...dialog.querySelectorAll('input[type="radio"]')].some(other => other.name === element.name && other.checked);
      return element.type === 'checkbox' ? !element.checked : !element.value.trim();
    });
    return !!required || [...dialog.querySelectorAll('[aria-invalid="true"],[role="status"]')].some(element => element.getAttribute('aria-invalid') === 'true' || /field is required|invalid value/i.test(element.textContent))
      || !!dialog.querySelector('[role="tab"] [data-icon-name="StatusErrorFull"]');
  }

  async function run(doc, id, options = {}) {
    const defaults = options.defaults || DEFAULTS;
    const step = options.onProgress || (() => {});
    const check = () => {
      assertIncident(doc, id, options.signal);
      if (options.shouldContinue && !options.shouldContinue()) throw new Error('The page or report changed. Mitigation stopped.');
    };
    const click = element => {
      check();
      if (!element?.isConnected || element.ownerDocument !== doc || !enabled(element)) throw new Error('ICM does not allow this action right now.');
      // HTMLElement.click() does not move focus like a user click. Native
      // fields also commit edits on blur, before the next control is activated.
      element.focus();
      check();
      if (!element.isConnected) throw new Error('The ICM control changed. Complete the action in ICM.');
      element.click();
    };
    check();
    if (CLOSED.has(state(doc))) return { status: state(doc), alreadyDone: true };
    if (state(doc) !== 'Active') throw new Error('Quick Mitigate is available only for an Active incident.');
    if ([...doc.querySelectorAll('[role="dialog"]')].some(dialog => visible(dialog) && dialog.textContent.trim() && !dialog.closest('.ico-mitigation'))) throw new Error('Close the existing ICM dialog before using Quick Mitigate.');
    step('Opening the ICM mitigation form…');
    let action = find(doc, 'button,[role="menuitem"]', 'Mitigate');
    if (!action) {
      click(find(doc, 'button', 'More lifecycle actions'));
      action = await waitFor(() => find(doc, '[role="menuitem"]', 'Mitigate'), options);
    }
    click(action);
    const dialog = await waitFor(() => dialogFor(doc), options);
    const tabNames = [...dialog.querySelectorAll('[role="tab"]')].filter(visible).map(text);
    const supportedTabs = ['General', 'Root cause details', 'Agent feedback'];
    if (tabNames[0] !== 'General' || tabNames.some((name, index) => !supportedTabs.includes(name)
      || (index && supportedTabs.indexOf(name) <= supportedTabs.indexOf(tabNames[index - 1])))) {
      throw new Error('ICM requires an additional step. Complete it in the form.');
    }
    const general = find(dialog, '[role="tab"]', 'General');
    if (general.getAttribute('aria-selected') !== 'true') click(general);
    const steps = await waitFor(() => find(dialog, '[role="textbox"],textarea', 'Mitigation steps'), options);
    check(); putText(steps, defaults.steps);
    const howFixedControl = () => find(dialog, '[role="combobox"]', 'How fixed');
    const waitForHowFixed = () => waitFor(() => {
      check();
      const element = howFixedControl();
      const title = element?.querySelector('.ms-Dropdown-title') || element;
      // aria-label names the field, not its selected value. This confirms the
      // visible choice; the native Next button then validates and saves the step.
      return element && element.getAttribute('aria-expanded') !== 'true'
        && element.getAttribute('aria-invalid') !== 'true'
        && !element.querySelector('.ms-Dropdown-titleIsPlaceHolder,[aria-invalid="true"]')
        && cleanText(title.textContent) === defaults.howFixed;
    }, options, `ICM did not keep How fixed = ${defaults.howFixed}. Quick Mitigate stopped. Choose How fixed and complete the form in ICM.`);
    const how = await waitFor(() => {
      const element = howFixedControl();
      return element && !/Loading/.test(element.textContent) && enabled(element) && element;
    }, options);
    step(`Selecting How fixed: ${defaults.howFixed}…`);
    click(how);
    const reason = await waitFor(() => {
      check();
      const control = howFixedControl();
      const listId = control?.getAttribute('aria-controls');
      const list = listId ? doc.getElementById(listId) : find(doc, '[role="listbox"]', 'How fixed');
      return visible(list) && find(list, '[role="option"]', defaults.howFixed);
    }, options, `ICM does not offer ${defaults.howFixed}. Choose How fixed in the form.`);
    click(reason);
    await waitForHowFixed();
    step('Completing General: mitigation details and region…');
    const field = regionField(dialog);
    if (!field) throw new Error('ICM did not show Impacted region(s). Complete the form in ICM.');
    if (!hasRegion(field)) {
      if (!defaults.region) throw new Error('Select Impacted region(s) in ICM, then finish the form. Quick Mitigate has stopped before submission.');
      click(find(field, 'button', 'Add'));
      const picker = await waitFor(() => find(field, '[role="combobox"]', 'picker'), options);
      click(picker);
      click(await waitFor(() => find(doc, '[role="option"]', defaults.region), options));
      await waitFor(() => { check(); return hasRegion(regionField(dialog)); }, options);
    }
    const date = dialog.querySelector('input[placeholder="Select date time..."]');
    if (date && !date.value.trim()) throw new Error('Enter the mitigation time in ICM, then finish the form.');
    for (let index = 1; index < tabNames.length; index++) {
      const previous = tabNames[index - 1], name = tabNames[index];
      step(`Validating ${previous} in ICM…`);
      const next = await waitFor(() => find(dialog, 'button', 'Next'), options);
      check(); next.focus();
      // Give blur-driven form updates a turn before native validation. A
      // rendered dropdown title alone is not proof the wizard saved the value.
      await new Promise(resolve => setTimeout(resolve, options.pollMs || 100));
      check();
      if (previous === 'General') {
        await waitForHowFixed();
        if (!hasRegion(regionField(dialog))) throw new Error('Select Impacted region(s) in ICM, then finish the form.');
      }
      // Follow the wizard's save/validation path instead of jumping between
      // tabs with unfinished General fields and then revisiting stale values.
      click(next);
      await waitFor(() => {
        check();
        return find(dialog, '[role="tab"]', name)?.getAttribute('aria-selected') === 'true';
      }, options, `ICM needs additional required information in ${previous}. Complete the highlighted fields in ICM.`);
      if (name === 'Root cause details') {
        step('Completing Root cause details…');
        const noChange = await waitFor(() => [...dialog.querySelectorAll('input[type="radio"]')].find(input => visible(input) && [...input.labels || []].some(label => text(label) === (defaults.causedByChange ? 'Yes' : 'No'))), options);
        click(noChange);
        if (!noChange.checked) throw new Error('Select whether a change caused the incident in ICM.');
      }
    }
    const submit = await waitFor(() => find(dialog, 'button', 'Submit'), options);
    // Let ICM's field validators settle after changing tabs. Never submit twice
    // or interpret a closed dialog alone as a successful server-side change.
    await new Promise(resolve => setTimeout(resolve, options.pollMs || 100));
    check();
    if (validationError(dialog)) {
      if (general) click(general);
      throw new Error('ICM needs additional required information. Complete the highlighted fields and submit in ICM.');
    }
    if (state(doc) !== 'Active') throw new Error('The incident state changed while preparing mitigation. Check its current state in ICM.');
    step('Submitting mitigation to ICM…', true);
    click(submit);
    const status = await waitFor(() => { check(); return CLOSED.has(state(doc)) && state(doc); }, options,
      'ICM has not confirmed mitigation. Check the incident status before trying again; the request may still be processing.');
    return { status, alreadyDone: false };
  }

  let active, batch;
  const native = IcmNativeMitigation;
  const results = new Map();
  const listeners = new Set();
  const notify = () => listeners.forEach(fn => fn());
  native.subscribe(notify);
  function managedFrame() {
    try { return !!window.frameElement?.classList.contains('ico-mitigation-frame'); } catch { return false; }
  }
  function start(id, options = {}) {
    if (active || native.busy() || (batch && options.batch !== batch)) throw new Error('Finish or close the current Quick Mitigate action first.');
    if (!/^\d{1,20}$/.test(id)) throw new Error('Invalid incident ID.');
    const UI = IcmOncallUI;
    const controller = new AbortController();
    const panel = UI.node('section', 'ico-mitigation'); panel.dataset.busy = 'true';
    panel.setAttribute('role', 'region'); panel.setAttribute('aria-label', `Quick Mitigate incident ${id}`);
    const header = UI.node('div', 'ico-mitigation-header');
    const title = UI.node('strong', '', options.label || `Mitigate incident ${id}`);
    const status = UI.node('span', 'ico-mitigation-status', 'Loading the ICM incident…'); status.setAttribute('role', 'status');
    const open = UI.node('a', 'ico-link', 'Open in ICM ↗'); open.href = IcmOncall.incidentUrl(id); open.target = '_blank'; open.rel = 'noopener noreferrer';
    const close = UI.button('Stop', 'ico-subtle');
    header.append(title, open, close); panel.append(header, status);
    const hint = UI.node('p', 'ico-mitigation-hint', 'Auto recovered · Transient · Not caused by a change · Global if no region is recorded. ICM also applies mitigation to correlated incidents.'); panel.append(hint);
    document.body.append(panel);
    let frame, targetDoc, timer, submitted = false, finish;
    const promise = new Promise(resolve => { finish = resolve; });
    active = { id, panel }; notify();
    const stop = result => {
      controller.abort(); clearInterval(timer); panel.remove(); active = null;
      if (result?.status) {
        results.set(id, result.status);
        // A stale query row may not refresh immediately. Do not retain this
        // hint indefinitely if the incident is later reactivated elsewhere.
        setTimeout(() => { results.delete(id); notify(); }, 60000);
      }
      notify(); finish(result || null);
    };
    close.addEventListener('click', () => {
      if (submitted) UI.toast('Submission was already sent. Check the incident status in ICM.');
      stop(null);
    });
    async function perform() {
      try {
        if (IcmOncall.incidentId(location.href) === id) {
          targetDoc = document;
          panel.classList.add('ico-mitigation-inline');
          if (options.waitForReady) await waitFor(() => {
            if (IcmOncall.incidentId(location.href) !== id || (options.shouldContinue && !options.shouldContinue())) throw new Error('The page or report changed. Mitigation stopped.');
            try { assertIncident(document, id, controller.signal); } catch { return false; }
            return state(document) && (CLOSED.has(state(document)) || find(document, 'button', 'More lifecycle actions') || find(document, 'button,[role="menuitem"]', 'Mitigate'));
          }, { signal: controller.signal, timeoutMs: 30000 }, 'The ICM page could not finish loading. Review it in ICM.');
        } else {
          panel.classList.add('ico-mitigation-window');
          frame = UI.node('iframe', 'ico-mitigation-frame'); frame.title = `Mitigate incident ${id} in ICM`;
          frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox');
          panel.append(frame); frame.src = IcmOncall.incidentUrl(id);
          targetDoc = await waitFor(() => {
            try { const doc = frame.contentDocument; if (doc && state(doc) && IcmOncall.incidentId(doc.defaultView.location.href) === id) return doc; } catch { /* Wait for the same-origin ICM page. */ }
            return null;
          }, { signal: controller.signal, timeoutMs: 30000 }, 'The ICM page could not load. Open it in ICM and try there.');
        }
        const result = await run(targetDoc, id, { signal: controller.signal, shouldContinue: options.shouldContinue, onProgress(message, sent) { status.textContent = message; submitted ||= !!sent; close.textContent = submitted ? 'Close' : 'Stop'; } });
        stop(result); UI.toast(`Incident ${id} is ${result.status.toLowerCase()}.`);
      } catch (error) {
        if (controller.signal.aborted) return;
        panel.dataset.busy = 'false'; panel.dataset.dirty = 'true';
        status.textContent = error.message; status.classList.add('ico-error'); close.textContent = 'Close';
        notify();
        options.onAttention?.();
        // Stop the batch immediately, while leaving this native form available.
        // A later manual completion must not resume the rest of the batch.
        if (options.stopOnError) finish({ error: error.message });
        // Automation stops on validation errors. The user can complete the
        // visible official form; this watcher only observes its final status.
        timer = setInterval(() => {
          try {
            if (targetDoc && IcmOncall.incidentId(targetDoc.defaultView.location.href) === id && CLOSED.has(state(targetDoc))) {
              const status = state(targetDoc); stop({ status, alreadyDone: false }); UI.toast(`Incident ${id} is ${status.toLowerCase()}.`);
            }
          } catch { /* Navigating away never triggers another submission. */ }
        }, 500);
      }
    }
    perform();
    return promise;
  }
  async function startBatch(incidents, options = {}) {
    if (active || batch || native.busy()) throw new Error('Finish or close the current Quick Mitigate action first.');
    if (native.isListPage()) return native.start(incidents, { ...options, onResult: async (id, result) => {
      await options.onResult?.(id, result);
      results.set(id, result.status); notify();
      setTimeout(() => { results.delete(id); notify(); }, 60000);
    } });
    // Detail pages may run a single incident. Multiple incidents always use
    // the native list action, never a sequence of detail pages or iframes.
    if (!Array.isArray(incidents) || incidents.length !== 1 || typeof incidents[0]?.id !== 'string' || !/^\d{1,20}$/.test(incidents[0].id)) throw new Error('Open this batch in the ICM incident list to use native bulk Mitigate.');
    const item = { ...incidents[0] }, outcome = { completed: [], skipped: [], stoppedAt: '', error: '' };
    const context = {}; batch = context; notify();
    try {
      if (options.shouldContinue && !options.shouldContinue()) throw new Error('The page or report changed. Mitigation stopped.');
      const result = await (options.startIncident || start)(item.id, { batch: context, stopOnError: true, waitForReady: true,
        shouldContinue: options.shouldContinue });
      if (!result || result.error || !CLOSED.has(result.status)) throw new Error(result?.error || 'ICM has not confirmed mitigation. Check its status in ICM.');
      (result.alreadyDone ? outcome.skipped : outcome.completed).push(item.id);
      try { await options.onResult?.(item.id, result); }
      catch (error) { throw new Error(`ICM confirmed ${result.status}, but the local update failed: ${error.message}`); }
    } catch (error) { outcome.stoppedAt = item.id; outcome.error = error.message; }
    finally { batch = null; notify(); }
    return outcome;
  }
  globalThis.IcmQuickMitigate = { DEFAULTS, run, start, startBatch, managedFrame, nativeTargets: native.ids, busy: () => !!active || !!batch || native.busy(),
    needsAttention: id => native.needsAttention(id) || active?.id === id && active.panel.dataset.busy === 'false',
    subscribe: fn => listeners.add(fn), result: id => results.get(id), clearResult: id => results.delete(id), active: () => active?.id };
})();
