const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

// Representative native controls observed in ICM. No real ICM API is called.
function fixture(t, { id = '123', region = 'Central US', status = 'Active', outcome = 'Mitigated', disabled = false, extraRequired = false,
  reasonDelay = 0, rejectReason = false, rejectGeneral = false, discardGeneral = false, unrelatedReason = false, onReason } = {}) {
  const dom = new JSDOM(`<!doctype html><h3>Incident ${id} created by monitor</h3><span data-testid="incident-lifecycle"></span><button aria-label="More lifecycle actions">More</button>`, { url: M.incidentUrl(id), runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const d = dom.window.document;
  d.querySelector('[data-testid]').textContent = status;
  let submissions = 0, payload;
  const actions = [];
  d.querySelector('button').onclick = () => {
    actions.push('menu');
    const menu = d.createElement('button'); menu.setAttribute('role', 'menuitem'); menu.textContent = 'Mitigate'; menu.disabled = disabled;
    d.body.append(menu);
    menu.onclick = () => {
      actions.push('open'); menu.remove();
      const dialog = d.createElement('section'); dialog.setAttribute('role', 'dialog');
      dialog.innerHTML = `<h1>Mitigate incident(s)</h1>
        <button role="tab" aria-label="General" aria-selected="true">1. General</button><button role="tab" aria-label="Root cause details" aria-selected="false">2. Root cause details</button><button role="tab" aria-label="Agent feedback" aria-selected="false">3. Agent feedback</button>
        <div data-page="General">
          <label>Mitigation steps</label><div role="textbox" aria-label="Mitigation steps" contenteditable="true"></div>
          <label>How fixed</label><div class="elx-hierarchical-dropdown">
            <div id="service-field-howFixed" role="combobox" aria-label="How fixed" aria-haspopup="listbox" aria-expanded="false" tabindex="0">
              <span id="service-field-howFixed-option" class="ms-Dropdown-title ms-Dropdown-titleIsPlaceHolder" aria-invalid="false"></span>
              <span class="ms-Dropdown-caretDownWrapper"><i aria-hidden="true">\ue70d</i></span>
            </div>
          </div>
          <input placeholder="Select date time..." value="2026-11-16 14:34:50 GMT+8">
          <div class="region-field"><label>Impacted region(s) *</label><ul>${region ? `<li>${region}<button aria-label="Remove ${region}">×</button></li>` : ''}<li><button aria-label="Add">Add</button></li></ul></div>
          <div role="textbox" aria-label="Tsg output" contenteditable="true"></div>
          <label><input type="checkbox" aria-label="Customer/SLA impacting">Customer/SLA impacting</label>
          <label><input type="checkbox" aria-label="Noise">Noise</label>
          <label><input type="checkbox" aria-label="Auto resolve">Auto resolve</label>
        </div>
        <div data-page="Root cause details" hidden><p>Was this incident caused by a change?</p>
          <input id="yes" name="change" type="radio" required><label for="yes">Yes</label><input id="no" name="change" type="radio" required><label for="no">No</label>
          <input aria-label="Root cause title"><textarea aria-label="Root cause details"></textarea>
        </div>
        <div data-page="Agent feedback" hidden><input id="feedback" type="radio" name="feedback"><label for="feedback">Helpful</label></div>
        ${extraRequired ? '<label>New required field<input required aria-label="New required field"></label>' : ''}
        <button aria-label="Cancel">Cancel</button><button aria-label="Next">Next</button>`;
      d.body.append(dialog);
      dialog.querySelector('[aria-label="Cancel"]').onclick = () => dialog.remove();
      const submit = dialog.querySelector('[aria-label="Next"]');
      let currentPage = 'General', savedReason = '';
      const showPage = name => {
        currentPage = name; actions.push(name);
        for (const tab of dialog.querySelectorAll('[role="tab"]')) tab.setAttribute('aria-selected', String(tab.getAttribute('aria-label') === name));
        for (const page of dialog.querySelectorAll('[data-page]')) page.hidden = page.dataset.page !== name;
        const label = name === 'Agent feedback' ? 'Submit' : 'Next';
        submit.setAttribute('aria-label', label); submit.textContent = label;
      };
      for (const tab of dialog.querySelectorAll('[role="tab"]')) tab.onclick = () => {
        // Model the reported failure: bypassing the wizard with uncommitted
        // General values leaves the dropdown's display ahead of the form data.
        if (currentPage === 'General' && !savedReason) reason.querySelector('.ms-Dropdown-title').textContent = '';
        showPage(tab.getAttribute('aria-label'));
      };
      const reason = dialog.querySelector('[aria-label="How fixed"]');
      reason.onblur = () => {
        const selected = reason.querySelector('.ms-Dropdown-title').textContent;
        if (selected) savedReason = selected;
      };
      reason.onclick = () => {
        reason.setAttribute('aria-expanded', 'true');
        reason.setAttribute('aria-controls', 'service-field-howFixed-list');
        const list = d.createElement('div'); list.id = 'service-field-howFixed-list';
        list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'How fixed');
        list.innerHTML = '<div class="elx-option-wrap"><button type="button" role="option" aria-selected="false"><span><div><span><span class="highlight"></span>Transient</span></div></span></button></div>';
        d.body.append(list);
        if (unrelatedReason) {
          const other = d.createElement('div'); other.setAttribute('role', 'listbox'); other.setAttribute('aria-label', 'Other field');
          other.innerHTML = '<button role="option">Transient</button>'; d.body.append(other);
          other.onclick = () => actions.push('wrong-option');
        }
        list.querySelector('[role="option"]').onclick = () => {
          actions.push('select-reason');
          onReason?.(dom);
          // Display and form data can settle separately. The native dropdown
          // restores focus to itself; blur commits the choice to the wizard.
          dom.window.setTimeout(() => {
            if (!dialog.isConnected || dialog.querySelector('[data-page="General"]').hidden) return;
            reason.setAttribute('aria-expanded', 'false'); list.remove();
            if (rejectReason) return;
            const title = reason.querySelector('.ms-Dropdown-title');
            title.textContent = 'Transient'; title.classList.remove('ms-Dropdown-titleIsPlaceHolder');
            reason.focus();
          }, reasonDelay);
        };
      };
      dialog.querySelector('[aria-label="Add"]').onclick = event => {
        event.target.hidden = true;
        const picker = d.createElement('button'); picker.setAttribute('role', 'combobox'); picker.setAttribute('aria-label', 'picker'); picker.textContent = 'Select an item';
        event.target.parentElement.append(picker);
        picker.onclick = () => {
          const option = d.createElement('div'); option.setAttribute('role', 'option'); option.textContent = 'Global'; d.body.append(option);
          option.onclick = () => { const chip = d.createElement('li'); chip.textContent = 'Global'; dialog.querySelector('.region-field ul').prepend(chip); picker.remove(); option.remove(); };
        };
      };
      submit.onclick = () => {
        if (submit.getAttribute('aria-label') === 'Next') {
          actions.push(`Next: ${currentPage}`);
          if (extraRequired) return;
          if (currentPage === 'General') {
            if (!savedReason || !dialog.querySelector('.region-field li:not(:last-child)') || rejectGeneral) return;
            showPage('Root cause details');
            if (discardGeneral) {
              dialog.querySelector('[data-page="General"]').remove();
              const error = d.createElement('i'); error.dataset.iconName = 'StatusErrorFull';
              dialog.querySelector('[aria-label="General"]').append(error);
            }
          } else if (dialog.querySelector('#no').checked) showPage('Agent feedback');
          return;
        }
        submissions++;
        payload = {
          steps: dialog.querySelector('[aria-label="Mitigation steps"]').textContent,
          reason: savedReason,
          noChange: dialog.querySelector('#no').checked,
          region: dialog.querySelector('.region-field ul').textContent,
          rootCause: dialog.querySelector('[aria-label="Root cause title"]').value,
          details: dialog.querySelector('[aria-label="Root cause details"]:not([role="tab"])').value,
          flags: [...dialog.querySelectorAll('input[type="checkbox"]')].some(input => input.checked),
          feedback: dialog.querySelector('#feedback').checked
        };
        if (outcome === 'closed-only') dialog.remove();
        else if (outcome !== 'Active') { d.querySelector('[data-testid]').textContent = outcome; dialog.remove(); }
      };
    };
  };
  for (const file of ['model.js', 'ui.js', 'native-mitigation.js', 'mitigate.js']) dom.window.eval(fs.readFileSync(path.join(__dirname, file), 'utf8'));
  return { dom, document: d, api: dom.window.IcmQuickMitigate, actions, get submissions() { return submissions; }, get payload() { return payload; }, run(options = {}) { return dom.window.IcmQuickMitigate.run(d, id, { timeoutMs: 200, pollMs: 1, ...options }); } };
}

test('an uncommitted How fixed selection stops on General without submitting or retrying', async t => {
  const h = fixture(t, { rejectReason: true });
  await assert.rejects(h.run(), /did not keep How fixed.*Transient/);
  assert.equal(h.submissions, 0);
  assert.equal(h.actions.includes('Root cause details'), false);
  assert.equal(h.actions.filter(action => action === 'select-reason').length, 1);
  assert.equal(h.document.querySelector('[data-page="General"]').hidden, false);
});

test('the native Next validator must accept General before automation fills Root cause details', async t => {
  const h = fixture(t, { rejectGeneral: true });
  await assert.rejects(h.run(), /additional required information in General/);
  assert.equal(h.submissions, 0);
  assert.equal(h.actions.includes('Root cause details'), false);
  assert.equal(h.actions.includes('Agent feedback'), false);
  assert.equal(h.actions.filter(action => action === 'Next: General').length, 1);
  assert.equal(h.document.querySelector('[data-page="General"]').hidden, false);
});

test('an invalid prior step is caught even after its native fields are unmounted', async t => {
  const h = fixture(t, { discardGeneral: true });
  await assert.rejects(h.run(), /additional required information/);
  assert.equal(h.submissions, 0);
  assert.equal(h.document.querySelector('[data-page="General"]'), null);
  assert.equal(h.document.querySelector('[aria-label="General"]').getAttribute('aria-selected'), 'true');
});

test('a missing region leaves the official form open if the fallback is explicitly disabled', async t => {
  const h = fixture(t, { region: '' });
  await assert.rejects(h.run({ defaults: { ...h.api.DEFAULTS, region: '' } }), /Select Impacted region/);
  assert.equal(h.submissions, 0); assert.ok(h.document.querySelector('[role="dialog"]'));
  assert.equal(h.document.querySelector('[aria-label="Mitigation steps"]').textContent, 'Auto recovered');
  assert.equal(h.document.querySelector('#no').checked, false);
  assert.equal(h.actions.includes('Root cause details'), false);
});

test('the approved Global default is selected when no region was recorded', async t => {
  const h = fixture(t, { region: '' });
  await h.run();
  assert.match(h.payload.region, /Global/); assert.equal(h.submissions, 1);
});

test('disabled mitigation never acknowledges or changes the incident', async t => {
  const h = fixture(t, { disabled: true });
  await assert.rejects(h.run(), /does not allow/);
  assert.equal(h.submissions, 0); assert.equal(h.actions.includes('open'), false);
});

test('already mitigated and resolved incidents are never reactivated or resubmitted', async t => {
  for (const status of ['Mitigated', 'Resolved']) {
    const h = fixture(t, { status });
    const result = await h.run(); assert.equal(result.status, status); assert.equal(result.alreadyDone, true);
    assert.equal(h.submissions, 0); assert.deepEqual(h.actions, []);
  }
});

test('route changes and user cancellation prevent all subsequent submissions', async t => {
  const moved = fixture(t, { onReason: dom => dom.reconfigure({ url: 'https://portal.microsofticm.com/imp/v5/incidents/details/456/summary' }) });
  await assert.rejects(moved.run(), /incident page changed/); assert.equal(moved.submissions, 0);
  const controller = new AbortController();
  const cancelled = fixture(t, { reasonDelay: 60, onReason: dom => dom.window.setTimeout(() => controller.abort(), 10) });
  await assert.rejects(cancelled.run({ signal: controller.signal }), /stopped/); assert.equal(cancelled.submissions, 0);
});

test('a disappeared dialog or server refusal is an unconfirmed outcome and never automatically retried', async t => {
  for (const outcome of ['closed-only', 'Active']) {
    const h = fixture(t, { outcome });
    await assert.rejects(h.run(), /not confirmed mitigation/); assert.equal(h.submissions, 1);
  }
});

test('list actions disable completed incidents and cannot be triggered by an untrusted page script', async t => {
  const runtime = createRuntime(); const page = loadPage(runtime); t.after(page.close);
  await waitFor(() => page.document.querySelector('[data-action="mitigate"]'));
  const button = page.document.querySelector('[data-action="mitigate"]');
  assert.equal(button.textContent, 'Mitigate'); button.click();
  assert.equal(page.document.querySelector('.ico-mitigation'), null);
  page.document.querySelector('[data-automation-key="State"]').textContent = 'Resolved';
  await waitFor(() => button.disabled); assert.equal(button.textContent, 'Resolved');
  assert.equal(runtime.messages.some(message => /mitigat/.test(message.type) && message.type !== 'oncall:mitigation-claim'), false);
});

test('the progress UI prevents duplicate clicks and records success only after ICM confirms', async t => {
  const h = fixture(t);
  const first = h.api.start('123');
  assert.throws(() => h.api.start('123'), /current Quick Mitigate/);
  const result = await first;
  assert.equal(result.status, 'Mitigated'); assert.equal(h.submissions, 1);
  assert.equal(h.api.active(), undefined); assert.equal(h.api.result('123'), 'Mitigated');
  assert.equal(h.document.querySelector('.ico-mitigation'), null);
});

test('a dashboard launch commits the mitigation defaults and saves only confirmed status', async t => {
  const runtime = createRuntime(), db = await runtime.request('get'), reportId = db.activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: { tracked: true, status: 'Active', notes: 'Private notes', rootCause: 'Private cause', resolution: 'Private resolution' } });
  const { tabId } = await runtime.request('mitigation-launch', { reportId, incidentId: '123' },
    { id: runtime.chrome.runtime.id, frameId: 0, url: runtime.chrome.runtime.getURL('dashboard.html') });
  const h = fixture(t, { reasonDelay: 30, unrelatedReason: true }), window = h.dom.window;
  window.chrome = { ...runtime.chrome, runtime: { ...runtime.chrome.runtime,
    sendMessage: message => runtime.chrome.runtime.sendMessage(message, { id: runtime.chrome.runtime.id,
      tab: { id: tabId }, frameId: 0, documentId: 'native-fixture', url: window.location.href }) } };
  for (const file of ['client.js', 'observations.js', 'content.js']) window.eval(fs.readFileSync(path.join(__dirname, file), 'utf8'));
  await waitFor(() => !runtime.session['icm-oncall-dashboard-mitigation'][tabId]);
  assert.equal(h.submissions, 1);
  const entry = runtime.data[M.STORAGE_KEY].reports[0].entries['123'];
  assert.equal(entry.status, 'Mitigated'); assert.equal(entry.notes, 'Private notes');
  assert.equal(entry.rootCause, 'Private cause'); assert.equal(entry.resolution, 'Private resolution');
  assert.equal(h.payload.steps, 'Auto recovered'); assert.equal(h.payload.reason, 'Transient'); assert.equal(h.payload.noChange, true);
  assert.match(h.payload.region, /Central US/); assert.doesNotMatch(h.payload.region, /Global/);
  assert.equal(h.payload.rootCause, ''); assert.equal(h.payload.details, ''); assert.equal(h.payload.flags, false); assert.equal(h.payload.feedback, false);
  assert.equal(h.actions.includes('wrong-option'), false);
  assert.equal(window.document.querySelector('.ico-mitigation'), null);
});

test('a stopped action shows Needs attention instead of continuing to show Mitigating', async t => {
  const page = loadPage(createRuntime(), { url: 'https://portal.microsofticm.com/imp/v5/incidents/details/123/summary',
    html: '<h3>Incident 123 created by monitor</h3><span data-testid="incident-lifecycle">Active</span><div id="incident-details-container"><div aria-label="action-bar"></div></div>' });
  t.after(page.close);
  const d = page.document, api = page.window.IcmQuickMitigate;
  await waitFor(() => d.querySelector('.ico-detail-actions [data-action="mitigate"]'));
  const draft = d.createElement('section'); draft.setAttribute('role', 'dialog'); draft.textContent = 'Existing native draft'; d.body.append(draft);
  const pending = api.start('123');
  await waitFor(() => d.querySelector('.ico-mitigation')?.dataset.busy === 'false');
  const button = d.querySelector('.ico-detail-actions [data-action="mitigate"]');
  await waitFor(() => button.textContent === 'Needs attention');
  assert.equal(button.disabled, true); assert.equal(button.getAttribute('aria-label'), 'Needs attention for incident 123');
  assert.equal(api.needsAttention('123'), true); assert.equal(api.needsAttention('456'), false);
  assert.match(d.querySelector('.ico-mitigation-status').textContent, /Close the existing ICM dialog/);
  assert.throws(() => api.start('123'), /current Quick Mitigate/);
  d.querySelector('.ico-mitigation-header button').click(); await pending;
  await waitFor(() => button.textContent === 'Mitigate' && !button.disabled);
  assert.equal(draft.textContent, 'Existing native draft');
});

test('a single launch stops at native validation without retrying after manual completion', async t => {
  const h = fixture(t, { extraRequired: true });
  const result = await h.api.startBatch([{ id: '123' }]);
  assert.equal(result.stoppedAt, '123'); assert.match(result.error, /additional required information/);
  assert.equal(h.submissions, 0);
  assert.ok(h.document.querySelector('[role="dialog"]'));
  assert.equal(h.api.active(), '123');
  h.document.querySelector('[data-testid]').textContent = 'Mitigated';
  await waitFor(() => !h.api.active());
  assert.equal(h.document.querySelector('iframe'), null);
  assert.equal(h.submissions, 0);
});

test('a single launch checks its original page/report before every native action', async t => {
  let unchanged = true;
  const h = fixture(t, { onReason: () => { unchanged = false; } });
  const result = await h.api.startBatch([{ id: '123' }], { shouldContinue: () => unchanged });
  assert.equal(result.stoppedAt, '123'); assert.match(result.error, /page or report changed/);
  assert.equal(h.submissions, 0);
});
