const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');
const { nativeListHtml, bindNativeList } = require('./test/native-mitigation-fixture');
const KEY = 'icm-oncall-dashboard-mitigation';

async function fixture(t) {
  const runtime = createRuntime();
  const reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: { tracked: true, status: 'Active', notes: 'Manual analysis', rootCause: 'Recorded cause', resolution: 'Recorded fix' } });
  const sender = { id: runtime.chrome.runtime.id, url: runtime.chrome.runtime.getURL('dashboard.html'), frameId: 0 };
  const launch = () => runtime.request('mitigation-launch', { reportId, incidentId: '123' }, sender);
  const incidentSender = tabId => ({ id: runtime.chrome.runtime.id, tab: { id: tabId }, frameId: 0, documentId: 'document-one', url: runtime.tabs[tabId - 1].url });
  const entry = () => runtime.data[M.STORAGE_KEY].reports.find(report => report.id === reportId).entries['123'];
  t.after(() => runtime.stop());
  return { runtime, reportId, sender, launch, incidentSender, entry };
}

test('dashboard launches once in a visible ICM tab, focuses duplicates and only updates confirmed status', async t => {
  const h = await fixture(t), before = structuredClone(h.entry());
  const launches = await Promise.all([h.launch(), h.launch()]);
  assert.equal(launches[0].tabId, launches[1].tabId);
  assert.deepEqual(structuredClone(h.runtime.tabs), [{ url: M.incidentUrl('123'), active: true }]);
  assert.deepEqual(h.entry(), before);
  const sender = h.incidentSender(launches[0].tabId);
  const job = await h.runtime.request('mitigation-claim', {}, sender);
  assert.equal(job.reportId, h.reportId); assert.equal(job.incidentId, '123');
  assert.equal(await h.runtime.request('mitigation-claim', {}, sender), null);
  await h.runtime.request('mitigation-result', { runId: job.runId }, sender);
  assert.equal(h.entry().status, 'Active');
  assert.equal(h.runtime.session[KEY][sender.tab.id].phase, 'attention');
  await h.launch(); assert.equal(h.runtime.tabs.length, 1);
  await h.runtime.request('mitigation-result', { runId: job.runId, status: 'Mitigated' }, sender);
  assert.equal(h.entry().status, 'Mitigated');
  for (const field of ['notes', 'rootCause', 'resolution']) assert.equal(h.entry()[field], before[field]);
  assert.deepEqual(h.runtime.session[KEY], {});
  await h.launch(); assert.equal(h.runtime.tabs.length, 1);
});

test('only the dashboard can launch and only the assigned top-frame incident document can claim or finish', async t => {
  for (const mode of ['single', 'native']) await t.test(mode, async t => {
    const h = await fixture(t);
    if (mode === 'native') await addLinked(h, [{ id: '456' }]);
    for (const sender of [{ ...h.sender, url: M.incidentUrl('123') }, { ...h.sender, frameId: 1 }, { id: h.sender.id }]) {
      await assert.rejects(h.runtime.request('mitigation-launch', { reportId: h.reportId, incidentId: '123' }, sender), /from the dashboard/);
    }
    await assert.rejects(h.runtime.agentRequest({ method: 'mitigation-launch', params: { incidentId: '123' } }), /Unknown local notes/);
    assert.equal(h.runtime.tabs.length, 0);
    const { tabId } = await h.launch(), sender = h.incidentSender(tabId);
    for (const wrong of [{ ...sender, frameId: 1 }, { ...sender, tab: { id: tabId + 1 } }, { ...sender, url: M.incidentUrl('456') }, { ...sender, url: 'https://example.com/imp/v5/incidents/details/123' }]) {
      assert.equal(await h.runtime.request('mitigation-claim', {}, wrong), null);
    }
    const job = await h.runtime.request('mitigation-claim', {}, sender);
    for (const wrong of [{ ...sender, documentId: 'reloaded' }, { ...sender, frameId: 1 }, { ...sender, url: M.incidentUrl('456') }]) {
      await assert.rejects(h.runtime.request('mitigation-result', { runId: job.runId, status: 'Mitigated' }, wrong), /no longer current/);
    }
    await assert.rejects(h.runtime.request('mitigation-result', { runId: 'wrong', status: 'Mitigated' }, sender), /no longer current/);
    assert.equal(h.entry().status, 'Active');
  });
});

test('expired launches and report changes are consumed without submitting; navigation cannot replay a claim', async t => {
  const h = await fixture(t);
  let { tabId } = await h.launch(), sender = h.incidentSender(tabId);
  h.runtime.session[KEY][tabId].createdAt -= 61000;
  assert.equal(await h.runtime.request('mitigation-claim', {}, sender), null);
  assert.equal(h.runtime.session[KEY][tabId].phase, 'attention');
  assert.equal(await h.runtime.request('mitigation-claim', {}, sender), null);
  h.runtime.closeTab(tabId); await h.runtime.request('get');
  assert.deepEqual(h.runtime.session[KEY], {});
  ({ tabId } = await h.launch()); sender = h.incidentSender(tabId);
  await h.runtime.request('create-report', { fields: { name: 'Another shift' } });
  assert.equal(await h.runtime.request('mitigation-claim', {}, sender), null);
  await h.runtime.request('select-report', { reportId: h.reportId });
  assert.equal(await h.runtime.request('mitigation-claim', {}, sender), null);
  h.runtime.closeTab(tabId); await h.runtime.request('get');
  ({ tabId } = await h.launch()); sender = h.incidentSender(tabId);
  await h.runtime.request('mitigation-claim', {}, sender);
  h.runtime.updateTab(tabId, { status: 'loading' }); await h.runtime.request('get');
  assert.equal(h.runtime.session[KEY][tabId].phase, 'running');
  assert.equal(await h.runtime.request('mitigation-claim', {}, { ...sender, documentId: 'reloaded' }), null);
  assert.equal(h.runtime.session[KEY][tabId].phase, 'attention');
  assert.equal(h.entry().status, 'Active');
});

test('confirmed results stay bound to the original report and local save failures never start a second launch', async t => {
  const h = await fixture(t), { tabId } = await h.launch(), sender = h.incidentSender(tabId);
  const job = await h.runtime.request('mitigation-claim', {}, sender);
  const other = await h.runtime.request('create-report', { fields: { name: 'Other report' } });
  await h.runtime.request('save', { reportId: other.activeReportId, incidentId: '123', patch: { tracked: true, status: 'Active', notes: 'Other analysis' } });
  h.runtime.failWrites();
  await assert.rejects(h.runtime.request('mitigation-result', { runId: job.runId, status: 'Resolved' }, sender), /ICM confirmed Resolved.*Storage quota/);
  assert.equal(h.entry().status, 'Active'); assert.equal(h.runtime.tabs.length, 1);
  assert.equal(h.runtime.session[KEY][tabId].phase, 'attention');
  h.runtime.failWrites(false);
  await h.runtime.request('mitigation-result', { runId: job.runId, status: 'Resolved' }, sender);
  assert.equal(h.entry().status, 'Resolved');
  assert.equal(M.currentReport(h.runtime.data[M.STORAGE_KEY]).entries['123'].status, 'Active');
  assert.equal(M.currentReport(h.runtime.data[M.STORAGE_KEY]).entries['123'].notes, 'Other analysis');
});

test('dashboard buttons require a trusted click, survive rerenders and show active, attention and closed states', async t => {
  const h = await fixture(t), clicks = new WeakMap();
  const page = loadPage(h.runtime, { dashboard: true, beforeScripts(window) {
    const add = window.EventTarget.prototype.addEventListener;
    window.EventTarget.prototype.addEventListener = function(type, listener, options) {
      if (type === 'click' && this.dataset?.action === 'mitigate') clicks.set(this, listener);
      return add.call(this, type, listener, options);
    };
  } }); t.after(page.close);
  const button = () => page.document.querySelector('[data-action="mitigate"]');
  await waitFor(() => button());
  button().click(); button().focus(); button().dispatchEvent(new page.window.MouseEvent('mouseover'));
  assert.equal(h.runtime.tabs.length, 0); assert.equal(button().textContent, 'Mitigate');
  await clicks.get(button())({ isTrusted: true });
  assert.equal(h.runtime.tabs.length, 1); assert.equal(button().textContent, 'View mitigation');
  page.document.querySelector('#search').dispatchEvent(new page.window.Event('input'));
  assert.equal(button().textContent, 'View mitigation');
  await clicks.get(button())({ isTrusted: true }); assert.equal(h.runtime.tabs.length, 1);
  const sender = h.incidentSender(1), job = await h.runtime.request('mitigation-claim', {}, sender);
  await h.runtime.request('mitigation-result', { runId: job.runId }, sender);
  assert.equal(button().textContent, 'Needs attention'); assert.equal(button().disabled, false);
  await h.runtime.request('mitigation-result', { runId: job.runId, status: 'Mitigated' }, sender);
  assert.equal(button().textContent, 'Mitigated'); assert.equal(button().disabled, true);
  assert.equal(page.document.querySelector('.state-label').textContent, 'Mitigated');
});

test('the assigned ICM page waits for native readiness, stops on report changes and never restarts on reload', async t => {
  const h = await fixture(t), { tabId } = await h.launch();
  const page = loadPage(h.runtime, { tabId, url: M.incidentUrl('123'), html: '<h3>Loading…</h3>' }); t.after(page.close);
  await waitFor(() => page.document.querySelector('.ico-mitigation'));
  assert.equal(page.document.querySelector('.ico-mitigation').dataset.busy, 'true');
  await h.runtime.request('create-report', { fields: { name: 'New report' } });
  await waitFor(() => page.document.querySelector('.ico-mitigation').dataset.busy === 'false');
  assert.match(page.document.querySelector('.ico-mitigation-status').textContent, /page or report changed/);
  await waitFor(() => h.runtime.session[KEY][tabId].phase === 'attention');
  page.document.querySelector('.ico-mitigation-header button').click();
  const reloaded = loadPage(h.runtime, { tabId, url: M.incidentUrl('123'), html: '<h3>Incident 123</h3><span data-testid="incident-lifecycle">Active</span>' }); t.after(reloaded.close);
  await h.runtime.request('get');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(reloaded.document.querySelector('.ico-mitigation'), null);
  assert.equal(h.entry().status, 'Active');
});

async function addLinked(h, entries) {
  const db = await h.runtime.request('get'), report = M.currentReport(db, h.reportId);
  for (const item of entries) report.entries[item.id] = { ...M.emptyEntry(item.id), status: 'Active', notes: `Notes for ${item.id}`,
    rootCause: `Cause for ${item.id}`, resolution: `Resolution for ${item.id}`, summaryIncidentId: '123', ...item };
  await h.runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
}

test('a native group freezes IDs, skips closed/ignored links and records per-incident results in any order', async t => {
  const h = await fixture(t);
  await addLinked(h, [{ id: '456' }, { id: '789' }, { id: '500', status: 'Resolved' }, { id: '600' }, { id: '900', tracked: true, summaryIncidentId: '', summaryGroup: 'Shared name' }]);
  await h.runtime.request('ignore', { reportId: h.reportId, incidentId: '600', ignored: true });
  const ids = M.mitigationEntries(M.reportForDisplay(await h.runtime.request('get')), '123').map(item => item.id);
  assert.deepEqual(ids, ['123', '456', '789']);
  await addLinked(h, [{ id: '888' }]);
  const { tabId } = await h.runtime.request('mitigation-launch', { reportId: h.reportId, incidentId: '123', incidentIds: [...ids, '456'] }, h.sender);
  const sender = h.incidentSender(tabId), job = await h.runtime.request('mitigation-claim', {}, sender);
  assert.deepEqual(Array.from(job.incidents, item => item.id), ids);
  assert.equal(h.runtime.tabs[0].url, 'https://portal.microsofticm.com/imp/v5/incidents/queries/my-teams');
  assert.equal(job.mode, 'native');
  await assert.rejects(h.runtime.request('mitigation-result', { runId: job.runId, incidentId: '888', status: 'Mitigated' }, sender), /not in the mitigation batch/);
  await h.runtime.request('mitigation-result', { runId: job.runId, nativeOpened: true }, sender);
  assert.equal(h.entry().status, 'Active');
  for (const incidentId of ['789', '789', '456', '123']) await h.runtime.request('mitigation-result', { runId: job.runId, incidentId, status: 'Mitigated' }, sender);
  assert.deepEqual(h.runtime.session[KEY], {});
  const report = M.currentReport(await h.runtime.request('get'));
  for (const id of ids) assert.equal(report.entries[id].status, 'Mitigated');
  for (const id of ['888', '900', '600']) assert.equal(report.entries[id].status, 'Active');
  assert.equal(report.entries['500'].status, 'Resolved');
  for (const id of ['456', '789']) {
    assert.equal(report.entries[id].notes, `Notes for ${id}`);
    assert.equal(report.entries[id].rootCause, `Cause for ${id}`);
    assert.equal(report.entries[id].resolution, `Resolution for ${id}`);
  }
});

test('a closed main keeps its dashboard action enabled for pending linked ICMs and skips the main', async t => {
  const h = await fixture(t);
  await addLinked(h, [{ id: '456' }, { id: '789', status: 'Resolved' }]);
  const page = loadPage(h.runtime, { dashboard: true }); t.after(page.close);
  const button = () => page.document.querySelector('[data-action="mitigate"]');
  await waitFor(() => button()); assert.equal(button().textContent, 'Mitigate all (2)');
  await h.runtime.request('save', { reportId: h.reportId, incidentId: '123', patch: { status: 'Mitigated' }, base: { status: 'Active' } });
  assert.equal(button().textContent, 'Mitigate linked (1)'); assert.equal(button().disabled, false);
  assert.match(button().title, /#456/); assert.doesNotMatch(button().title, /#123|#789/);
  const { tabId } = await h.launch();
  assert.equal(h.runtime.tabs[tabId - 1].url, M.incidentUrl('456'));
  const incidentPage = loadPage(h.runtime, { tabId, url: h.runtime.tabs[tabId - 1].url, html: '<h3>Loading…</h3>' }); t.after(incidentPage.close);
  await waitFor(() => incidentPage.document.querySelector('.ico-mitigation-inline'));
  assert.equal(incidentPage.document.querySelector('iframe'), null);
  const job = h.runtime.session[KEY][tabId], sender = { ...h.incidentSender(tabId), documentId: job.documentId };
  assert.deepEqual(job.incidents.map(item => item.id), ['456']);
  await assert.rejects(h.runtime.request('mitigation-result', { runId: job.runId, incidentId: '456', status: 'Resolved' },
    { ...sender, url: M.incidentUrl('123') }), /no longer current/);
  await h.runtime.request('mitigation-result', { runId: job.runId, incidentId: '456', status: 'Resolved' }, sender);
  assert.equal(button().disabled, true); assert.equal(button().textContent, 'Mitigated');
});

test('a changed link or an oversized group is rejected before opening a mitigation tab', async t => {
  const h = await fixture(t); await addLinked(h, [{ id: '456', summaryIncidentId: '' }]);
  await assert.rejects(h.runtime.request('mitigation-launch', { reportId: h.reportId, incidentId: '123', incidentIds: ['123', '456'] }, h.sender), /linked incidents changed/);
  await addLinked(h, Array.from({ length: 200 }, (_, index) => ({ id: String(1000 + index) })));
  await assert.rejects(h.launch(), /at most 100/);
  assert.equal(h.runtime.tabs.length, 0);
});

test('viewing an existing launch still works after new links exceed the batch limit', async t => {
  const h = await fixture(t); await addLinked(h, [{ id: '456' }]);
  const opened = await h.launch();
  await addLinked(h, Array.from({ length: 100 }, (_, index) => ({ id: String(1000 + index) })));
  assert.deepEqual(await h.launch(), opened);
  assert.equal(h.runtime.tabs.length, 1);
  assert.deepEqual(h.runtime.session[KEY][opened.tabId].incidents.map(item => item.id), ['123', '456']);
});

test('the dashboard opens one native form for its frozen main and linked IDs, and saves only observed results', async t => {
  const h = await fixture(t); await addLinked(h, [{ id: '456' }, { id: '789' }]);
  const before = M.currentReport(await h.runtime.request('get'));
  const { tabId } = await h.launch();
  const page = loadPage(h.runtime, { tabId, url: h.runtime.tabs[0].url, html: nativeListHtml(['123', '456', '789', '900'], { 456: 'Resolved' }) }); t.after(page.close);
  const native = bindNativeList(page, { selected: ['900'], asyncSelection: true });
  await waitFor(() => h.runtime.session[KEY][tabId]?.phase === 'native');
  assert.deepEqual(native.opened, [['123', '789']]); assert.equal(native.submissions, 0);
  assert.equal(page.document.querySelector('[role="dialog"] input').value, '');
  assert.equal(page.document.querySelector('iframe'), null);
  await assert.rejects(page.window.IcmQuickMitigate.startBatch([{ id: '900' }]), /current Quick Mitigate/);
  assert.throws(() => page.window.IcmQuickMitigate.start('900'), /current Quick Mitigate/);
  assert.equal(h.entry().status, 'Active');
  assert.equal(M.currentReport(await h.runtime.request('get')).entries['456'].status, 'Resolved');
  await addLinked(h, [{ id: '888' }]); await h.launch();
  assert.equal(h.runtime.tabs.length, 1); assert.equal(native.opened.length, 1);
  page.document.querySelector('#native-submit').click();
  native.status('789', 'Mitigated');
  await waitFor(() => M.currentReport(h.runtime.data[M.STORAGE_KEY]).entries['789'].status === 'Mitigated');
  assert.equal(h.entry().status, 'Active');
  native.status('123', 'Mitigated');
  await waitFor(() => !h.runtime.session[KEY][tabId]);
  assert.equal(native.submissions, 1);
  const after = M.currentReport(await h.runtime.request('get'));
  for (const id of ['123', '456', '789']) for (const field of ['notes', 'rootCause', 'resolution']) assert.equal(after.entries[id][field], before.entries[id][field]);
  assert.equal(after.entries['888'].status, 'Active');
});

test('dashboard targets can finish loading without opening any individual incident page', async t => {
  const h = await fixture(t); await addLinked(h, [{ id: '456' }]);
  const { tabId } = await h.launch();
  const page = loadPage(h.runtime, { tabId, url: h.runtime.tabs[0].url, html: nativeListHtml(['123']) }); t.after(page.close);
  const native = bindNativeList(page);
  await waitFor(() => page.document.querySelector('.ico-native-mitigation-status')?.textContent.includes('not loaded: 456'));
  assert.equal(page.document.querySelector('.ico-native-mitigation-ids').value, '123,456');
  assert.equal(native.opened.length, 0);
  const temp = page.document.createElement('div'); temp.innerHTML = nativeListHtml(['456']);
  page.document.querySelector('[role="grid"]').append(temp.querySelector('.ms-DetailsRow')); native.bindRows();
  await waitFor(() => native.opened.length === 1);
  assert.deepEqual(native.opened, [['123', '456']]);
  assert.equal(page.document.querySelector('iframe'), null); assert.equal(native.submissions, 0);
});

test('unlinking, ignoring, changing report or navigating while targets load stops the native action', async t => {
  for (const change of ['unlink', 'ignore', 'report', 'navigate']) await t.test(change, async t => {
    const h = await fixture(t); await addLinked(h, [{ id: '456' }]);
    const { tabId } = await h.launch();
    const page = loadPage(h.runtime, { tabId, url: h.runtime.tabs[0].url, html: nativeListHtml(['123']) }); t.after(page.close);
    const native = bindNativeList(page);
    await waitFor(() => page.document.querySelector('.ico-native-mitigation'));
    if (change === 'unlink') await h.runtime.request('link-incidents', { reportId: h.reportId, targetId: '', incidents: [{ id: '456' }], baseTargets: { 456: '123' } });
    if (change === 'ignore') await h.runtime.request('ignore', { reportId: h.reportId, incidentId: '456', ignored: true });
    if (change === 'report') await h.runtime.request('create-report', { fields: { name: 'Next shift' } });
    if (change === 'navigate') { page.dom.reconfigure({ url: M.incidentUrl('900') }); h.runtime.updateTab(tabId, { url: M.incidentUrl('900') }); }
    await waitFor(() => h.runtime.session[KEY][tabId].phase === 'attention');
    assert.equal(native.opened.length, 0); assert.equal(native.submissions, 0);
    assert.equal(page.document.querySelector('iframe'), null);
  });
});
