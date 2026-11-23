const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const submit = page => page.document.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
const tag = (page, id) => page.document.querySelector(`.ico-editor [data-tag="${id}"]`);
const customTag = (page, label) => tag(page, M.tagDefinition(label).id);
const typeTag = (page, label) => {
  const input = page.document.querySelector('[name="customTag"]');
  input.value = label; input.dispatchEvent(new page.window.Event('input', { bubbles: true }));
  return input;
};
const enterTag = (page, label) => typeTag(page, label).dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

test('custom tags validate, preserve notes, round-trip in backups and export only in Notes', async t => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  const saved = await runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '123', fields: {
    tags: 'Needs PR, Fixing, following, Customer  Update, customer update, <img src=x onerror=alert(1)>, Rollout 🚀, NEEDS PR', notes: 'Manual analysis\nEvidence preserved.', status: 'Resolved',
  } } });
  const expected = '<img src=x onerror=alert(1)>, Customer Update, Fixing, following, Needs PR, Rollout 🚀';
  assert.equal(saved.entry.tags, expected);
  for (const tags of [['Fixing'], 'A'.repeat(41), 'line\nbreak', 'line\u2028break', Array.from({ length: 13 }, (_, i) => `Tag ${i}`).join(', ')]) {
    await assert.rejects(runtime.request('save', { reportId, incidentId: '123', patch: { tags } }), /[Tt]ag/);
  }
  await assert.rejects(runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '123', fields: { tags: 'Needs RCA' } } }), /base value/);
  const backup = M.validateBackup(await runtime.request('get'));
  const entry = M.currentReport(backup, reportId).entries['123'];
  assert.equal(entry.tags, expected); assert.equal(entry.notes, saved.entry.notes);
  const output = M.exportReport(M.currentReport(backup, reportId));
  const dom = new JSDOM(output.html); t.after(() => dom.window.close());
  const cells = [...dom.window.document.querySelectorAll('td')];
  assert.equal(cells.length, 11); assert.equal(cells[4].textContent, 'Resolved');
  assert.ok(cells[10].textContent.includes(`Tags: ${expected}`));
  assert.equal(dom.window.document.querySelector('img'), null);
  for (const cell of cells.slice(0, 10)) assert.doesNotMatch(cell.textContent, /Fixing|Needs PR|Following|Customer Update/);
  for (const format of [output.csv, output.plain]) assert.ok(format.includes(`Tags: ${expected}`));
  await runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '123', fields: { tags: '' }, base: { tags: entry.tags } } });
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'].notes, entry.notes);
  delete backup.reports[0].entries['123'].tags;
  assert.equal(M.validateBackup(backup).reports[0].entries['123'].tags, '');
  const standalone = M.patchEntry(M.emptyEntry('456'), { tracked: true, tags: 'Unknown' });
  assert.match(M.exportReport({ ...backup.reports[0], entries: { 456: standalone } }).plain, /Tags: Unknown/);
});

test('the combined editor adds only on save and keeps tag drafts after storage failures', async t => {
  const runtime = createRuntime(); const page = loadPage(runtime); t.after(page.close); const d = page.document;
  await waitFor(() => d.querySelector('[data-action="notes"]'));
  assert.equal(d.querySelector('[data-action="track"]'), null);
  d.querySelector('[data-action="notes"]').click();
  assert.equal(d.querySelector('[name="tracked"]'), null);
  assert.equal(d.querySelector('.ico-editor-footer [type="submit"]').textContent, 'Save & add');
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'], undefined);
  d.querySelector('[aria-label="Close editor"]').click();
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'], undefined);
  d.querySelector('[data-action="notes"]').click();
  assert.deepEqual([...d.querySelectorAll('.ico-editor .ico-tag-option')].map(chip => chip.textContent), ['Transient', 'By design', 'Known issue']);
  d.querySelector('.ico-tag-custom').click();
  enterTag(page, 'Customer Update');
  enterTag(page, 'Fixing'); enterTag(page, 'Monitoring'); // All labels are independent custom tags.
  typeTag(page, 'Rollout'); // Save includes the unfinished custom-tag input.
  runtime.failWrites(); submit(page);
  assert.equal(customTag(page, 'Customer Update').disabled, true);
  await waitFor(() => d.querySelector('.ico-form-status').textContent.includes('quota'));
  assert.equal(customTag(page, 'Customer Update').disabled, false);
  assert.equal(customTag(page, 'Customer Update').getAttribute('aria-pressed'), 'true');
  assert.equal(customTag(page, 'Rollout').getAttribute('aria-pressed'), 'true');
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'], undefined);
  assert.deepEqual((await runtime.request('get')).tagCatalog, []);
  runtime.failWrites(false); submit(page); await waitFor(() => !d.querySelector('.ico-editor'));
  const entry = M.currentReport(await runtime.request('get')).entries['123'];
  assert.equal(entry.tracked, true); assert.equal(entry.notes, ''); assert.equal(entry.tags, 'Customer Update, Fixing, Monitoring, Rollout');
  assert.equal(entry.title, 'A sample incident'); assert.equal(entry.severity, '3');
  assert.equal(d.querySelector('[data-action="notes"]').textContent, 'Edit notes');
});

test('tag conflicts retain the draft and unrelated saves preserve newer tags', async t => {
  const runtime = createRuntime(), db = await runtime.request('get'), reportId = db.activeReportId;
  // Older backups may contain unsorted tags and no catalog.
  M.currentReport(db).entries['123'] = { ...M.emptyEntry('123'), tracked: true, tags: 'Following, Customer Update', notes: 'Manual note' };
  delete db.tagCatalog;
  await runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
  const page = loadPage(runtime); t.after(page.close); const d = page.document;
  await waitFor(() => d.querySelector('[data-action="notes"]'));
  d.querySelector('[data-action="notes"]').click();
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: 'Rollout' }, base: { tags: 'Following, Customer Update' } });
  d.querySelector('[name="notes"]').value = 'Manual note\nNew evidence';
  submit(page); await waitFor(() => !d.querySelector('.ico-editor'));
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'].tags, 'Rollout');
  d.querySelector('[data-action="notes"]').click(); enterTag(page, 'Needs RCA');
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: 'Needs Help' }, base: { tags: 'Rollout' } });
  submit(page); await waitFor(() => d.querySelector('.ico-form-status').textContent.includes('another window'));
  assert.equal(customTag(page, 'Needs RCA').getAttribute('aria-pressed'), 'true');
  assert.equal(customTag(page, 'Rollout').getAttribute('aria-pressed'), 'true');
  await runtime.request('observe', { reportId, snapshots: [{ id: '123', status: 'Resolved' }] });
  const entry = M.currentReport(await runtime.request('get')).entries['123'];
  assert.equal(entry.tags, 'Needs Help'); assert.equal(entry.notes, 'Manual note\nNew evidence'); assert.equal(entry.status, 'Resolved');
});

test('custom tags reuse catalog names and deduplicate case', async t => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  const other = await runtime.request('create-report', { fields: { name: 'Earlier on-call', startDate: '', endDate: '' } });
  await runtime.request('save', { reportId: other.activeReportId, incidentId: '900', patch: { tags: 'Customer Update' } });
  await runtime.request('save', { reportId: other.activeReportId, incidentId: '900', patch: { tags: '' }, base: { tags: 'Customer Update' } });
  await runtime.request('select-report', { reportId });
  const page = loadPage(runtime); t.after(page.close); const d = page.document;
  await waitFor(() => d.querySelector('[data-action="notes"]'));
  d.querySelector('[data-action="notes"]').click(); d.querySelector('.ico-tag-custom').click();
  assert.equal(d.querySelectorAll('.ico-editor .ico-tag-option').length, 4);
  assert.equal(customTag(page, 'Customer Update').getAttribute('aria-pressed'), 'false');
  assert.ok([...d.querySelectorAll('datalist option')].some(option => option.value === 'Customer Update'));
  enterTag(page, ' customer   update ');
  assert.equal(customTag(page, 'Customer Update').textContent, 'Customer Update');
  enterTag(page, 'CUSTOMER UPDATE');
  assert.equal(customTag(page, 'Customer Update').getAttribute('aria-pressed'), 'true');
  assert.equal(d.querySelectorAll('.ico-editor [data-tag^="custom-"]').length, 1);
  enterTag(page, 'Rollout 🚀'); customTag(page, 'Rollout 🚀').click(); enterTag(page, 'ROLLOUT 🚀');
  assert.equal(customTag(page, 'Rollout 🚀').textContent, 'Rollout 🚀');
  submit(page); await waitFor(() => !d.querySelector('.ico-editor'));
  const saved = M.currentReport(await runtime.request('get'), reportId).entries['123'];
  assert.equal(saved.tags, 'Customer Update, Rollout 🚀');
});

test('custom tag validation preserves the input and notes until a valid save', async t => {
  const runtime = createRuntime(); const page = loadPage(runtime); t.after(page.close); const d = page.document;
  await waitFor(() => d.querySelector('[data-action="notes"]'));
  d.querySelector('[data-action="notes"]').click(); d.querySelector('.ico-tag-custom').click();
  d.querySelector('[name="notes"]').value = 'Keep this analysis';
  typeTag(page, 'One, Two'); submit(page);
  assert.match(d.querySelector('.ico-tag-error').textContent, /without commas/);
  assert.equal(d.querySelector('[name="customTag"]').value, 'One, Two');
  assert.equal(d.querySelector('[name="notes"]').value, 'Keep this analysis');
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'], undefined);
  enterTag(page, '<img src=x onerror=alert(1)>');
  assert.equal(d.querySelector('.ico-editor img'), null);
  typeTag(page, 'Rollout 🚀').dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
  assert.equal(customTag(page, 'Rollout 🚀'), null);
  assert.equal(d.querySelector('[name="customTag"]').value, 'Rollout 🚀');
  submit(page); await waitFor(() => !d.querySelector('.ico-editor'));
  assert.equal(M.currentReport(await runtime.request('get')).entries['123'].notes, 'Keep this analysis');
});

test('editing a linked incident keeps it linked and leaves the main incident tags alone', async t => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '900', patch: { tracked: true, tags: 'Fixing' } });
  await runtime.request('link-incidents', { reportId, targetId: '900', incidents: [{ id: '123' }], baseTargets: { 123: '' }, baseTracked: { 123: false }, baseIgnored: { 123: false } });
  const page = loadPage(runtime); t.after(page.close); const d = page.document;
  await waitFor(() => d.querySelector('[data-action="notes"]'));
  d.querySelector('[data-action="notes"]').click(); enterTag(page, 'Needs RCA'); submit(page);
  await waitFor(() => !d.querySelector('.ico-editor'));
  const report = M.currentReport(await runtime.request('get'));
  assert.equal(report.entries['123'].tracked, false); assert.equal(report.entries['123'].summaryIncidentId, '900');
  assert.equal(report.entries['123'].tags, 'Needs RCA'); assert.equal(report.entries['900'].tags, 'Fixing');
});

test('the tag catalog survives clearing all uses, restarts and backup imports, and merges concurrent additions', async () => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  await Promise.all(['Customer Update', 'Rollout'].map((tags, i) => runtime.request('save', { reportId, incidentId: String(123 + i), patch: { tags } })));
  await Promise.all(['Customer Update', 'Rollout'].map((tags, i) => runtime.request('save', { reportId, incidentId: String(123 + i), patch: { tags: '' }, base: { tags } })));
  const db = await runtime.request('get');
  assert.deepEqual(db.tagCatalog, ['Customer Update', 'Rollout']);
  const restarted = createRuntime({ [M.STORAGE_KEY]: db });
  assert.deepEqual((await restarted.request('get')).tagCatalog, db.tagCatalog);
  const imported = M.validateBackup({ ...db, tagCatalog: ['Deployment', 'CUSTOMER UPDATE'] });
  await restarted.request('import', { data: imported });
  assert.deepEqual((await restarted.request('get')).tagCatalog, ['Customer Update', 'Deployment', 'Rollout']);
  assert.deepEqual(M.validateBackup(await restarted.request('get')).tagCatalog, ['Customer Update', 'Deployment', 'Rollout']);
  const legacy = { ...db }; delete legacy.tagCatalog;
  legacy.reports[0].entries['123'].tags = 'Legacy label';
  assert.deepEqual(M.validateBackup(legacy).tagCatalog, ['Legacy label']);
  for (const tagCatalog of ['bad', ['bad,name'], [null]]) assert.throws(() => M.validateBackup({ ...db, tagCatalog }), /tag/);
});
