const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const id = '31000000000123';
const url = M.incidentUrl(id);
const entry = runtime => runtime.data[M.STORAGE_KEY].reports[0].entries[id];
const submit = page => page.document.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));

test('generic detail tab titles never replace a known incident title or its annotations', async t => {
  for (const title of [`Incident-${id} Details`, `Incident ${id} Details - IcM`, `Incident ${id} - IcM`, 'IcM', 'Incident Queries - IcM']) {
    await t.test(title, async t => {
      const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
      await runtime.request('save', { reportId, incidentId: id, patch: { tracked: true, title: 'Actual incident title', notes: 'Manual analysis', rootCause: 'Confirmed cause', resolution: 'Follow-up', tags: 'Review' } });
      const page = loadPage(runtime, { url, html: `<title>${title}</title><span data-testid="incident-lifecycle">Active</span>` });
      t.after(page.close);
      await waitFor(() => entry(runtime).status === 'Active');
      assert.equal(entry(runtime).title, 'Actual incident title');
      assert.equal(entry(runtime).notes, 'Manual analysis');
      assert.equal(entry(runtime).rootCause, 'Confirmed cause');
      assert.equal(entry(runtime).resolution, 'Follow-up');
      assert.equal(entry(runtime).tags, 'Review');
      assert.ok(runtime.messages.filter(message => message.type === 'oncall:observe').every(message => message.snapshots.every(snapshot => !('title' in snapshot))));
    });
  }
});

test('adding from a generic tab leaves title unknown, then captures a real title when it loads', async t => {
  const runtime = createRuntime();
  const page = loadPage(runtime, { url, html: `<title>Incident-${id} Details</title>` });
  t.after(page.close);
  await waitFor(() => page.document.querySelector('.ico-detail-actions'));
  page.document.querySelector('[data-action="notes"]').click();
  assert.equal(page.document.querySelector('.ico-incident-title').textContent, 'Open in ICM ↗');
  submit(page);
  await waitFor(() => entry(runtime)?.tracked);
  assert.equal(entry(runtime).title, '');
  page.document.title = `Incident ${id} : Actual incident title - IcM`;
  await waitFor(() => entry(runtime).title === 'Actual incident title');
  page.document.title = `Incident-${id} Details`;
  page.document.body.insertAdjacentHTML('beforeend', '<span data-testid="incident-lifecycle">Mitigated</span>');
  await waitFor(() => entry(runtime).status === 'Mitigated');
  assert.equal(entry(runtime).title, 'Actual incident title');
});

test('hyphenated detail titles do not copy the previous incident metadata after SPA navigation', async t => {
  const runtime = createRuntime();
  const page = loadPage(runtime, { url, html: `<title>Incident-${id} Details</title><span data-testid="incident-lifecycle">Active</span><div><h3>Incident created</h3><h3><time>2026-11-20 09:00 GMT+8</time></h3></div>` });
  t.after(page.close);
  await waitFor(() => page.document.querySelector('.ico-detail-actions'));
  page.window.history.pushState({}, '', '/imp/v5/incidents/details/456/summary');
  await waitFor(() => page.document.querySelector('[data-action="notes"]').getAttribute('aria-label') === 'Add to report for incident 456');
  page.document.querySelector('[data-action="notes"]').click(); submit(page);
  await waitFor(() => runtime.data[M.STORAGE_KEY].reports[0].entries['456']);
  const next = runtime.data[M.STORAGE_KEY].reports[0].entries['456'];
  assert.equal(next.title, ''); assert.equal(next.status, ''); assert.equal(next.day, '');
});
