const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const entry = (id, fields = {}) => ({ ...M.emptyEntry(id), tracked: true, title: `Incident ${id}`, ...fields });
const report = entries => ({ name: 'Report', entries: Object.fromEntries(entries.map(e => [e.id, e])) });

test('Abstract replaces only exported Notes, preserving tags, source annotations and the export contract', t => {
  const source = entry('100', { notes: 'Detailed investigation', resolution: 'Detailed recovery', relatedLinks: 'https://example.com/evidence',
    abstract: 'Recovered <safely>; cause unconfirmed.', tags: 'Monitoring', rootCause: 'Cause pending', errorMessage: 'ActualException' });
  const original = JSON.stringify(source);
  const output = M.exportReport(report([source]));
  const dom = new JSDOM(output.html); t.after(() => dom.window.close());
  const cells = [...dom.window.document.querySelectorAll('td')];
  assert.deepEqual([...dom.window.document.querySelectorAll('th')].map(c => c.textContent), M.COLUMNS.map(([, title]) => title));
  assert.equal(cells.length, 11);
  assert.equal(cells[7].textContent, 'Cause pending');
  assert.equal(cells[9].textContent, 'ActualException');
  assert.equal(cells[10].textContent, 'Tags: MonitoringRecovered <safely>; cause unconfirmed.');
  assert.equal(cells[10].querySelector('safely'), null);
  for (const value of [output.html, output.plain, output.csv]) {
    assert.doesNotMatch(value, /Detailed investigation|Detailed recovery|example.com\/evidence/);
    assert.match(value, /cause unconfirmed/);
  }
  assert.equal(JSON.stringify(source), original);
  for (const abstract of [undefined, '', '   ']) {
    const fallback = M.exportReport(report([{ ...source, abstract }]));
    for (const value of [fallback.html, fallback.plain, fallback.csv]) {
      assert.match(value, /Detailed investigation/); assert.match(value, /Resolution: Detailed recovery/);
      assert.match(value, /example.com\/evidence/);
    }
  }
});

test('grouped exports independently choose each incident Abstract or full notes without changing grouping', () => {
  const source = report([entry('100', { summaryGroup: 'Shared', abstract: 'Short summary', notes: 'Private detail' }),
    entry('200', { summaryGroup: 'shared', resolution: 'Recovered', notes: 'Full fallback' })]);
  const output = M.exportReport(source);
  assert.equal(output.count, 1); assert.equal(output.incidentCount, 2);
  assert.match(output.plain, /100: Short summary/); assert.match(output.plain, /200: Resolution: Recovered/);
  assert.match(output.plain, /Full fallback/); assert.doesNotMatch(output.plain, /Private detail/);
});

test('local API saves Abstract with conflicts, preserves linked status and round-trips old and new backups', async () => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '100', patch: { tracked: true, notes: 'Manual investigation', resolution: 'Manual resolution' } });
  const saved = await runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '100', fields: { abstract: 'Short summary', tracked: true }, base: { abstract: '' } } });
  assert.equal(saved.officialIcmChanged, false); assert.equal(saved.entry.notes, 'Manual investigation'); assert.equal(saved.entry.resolution, 'Manual resolution');
  await assert.rejects(runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '100', fields: { abstract: 'Stale summary' }, base: { abstract: '' } } }), /changed in another window/);
  const backup = await runtime.request('get');
  assert.equal(M.currentReport(M.validateBackup(backup)).entries['100'].abstract, 'Short summary');
  delete M.currentReport(backup).entries['100'].abstract;
  assert.equal(M.currentReport(M.validateBackup(backup)).entries['100'].abstract, '');
  await runtime.request('save', { reportId, incidentId: '200', patch: { tracked: false, notes: 'Linked detail' } });
  const db = await runtime.request('get'); M.currentReport(db).entries['200'].summaryIncidentId = '100';
  await runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
  const child = await runtime.agentRequest({ method: 'save_incident', params: { reportId, incidentId: '200', fields: { abstract: 'Linked summary', tracked: false }, base: { abstract: '' } } });
  assert.equal(child.entry.tracked, false); assert.equal(child.entry.summaryIncidentId, '100'); assert.equal(child.entry.notes, 'Linked detail');
});

test('dashboard searches and sorts Abstract, and the editor counts tags without truncating or overwriting full notes', async t => {
  const runtime = createRuntime(); const db = await runtime.request('get'); const current = M.currentReport(db);
  Object.assign(current, report([entry('100', { abstract: 'Zulu summary', tags: 'Watch', notes: 'Original detail', resolution: 'Original result' }), entry('200', { abstract: 'Alpha summary' })]));
  await runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
  const page = loadPage(runtime, { dashboard: true }); t.after(page.close);
  const $ = selector => page.document.querySelector(selector);
  await waitFor(() => $('#incidents tr'));
  $('[data-sort="abstract"]').click();
  assert.deepEqual([...page.document.querySelectorAll('#incidents tr')].map(r => r.dataset.incidentId), ['200', '100']);
  $('#search').value = 'Zulu'; $('#search').dispatchEvent(new page.window.Event('input'));
  assert.equal($('#incidents').children.length, 1);
  $('[aria-label="Edit notes for incident 100"]').click();
  const input = $('[name="abstract"]'), counter = $('#ico-abstract-count-100');
  assert.match(counter.textContent, /25 \/ 200/);
  input.value = '😀'.repeat(201); input.dispatchEvent(new page.window.Event('input'));
  assert.match(counter.textContent, /214 \/ 200.*Consider shortening/);
  assert.equal(input.value, '😀'.repeat(201)); assert.ok(input.maxLength > 200);
  const watch = [...page.document.querySelectorAll('.ico-note-tags button')].find(b => b.textContent === 'Watch');
  watch.click(); assert.match(counter.textContent, /201 \/ 200/);
  input.value = 'Saved abstract'; input.dispatchEvent(new page.window.Event('input'));
  $('.ico-editor form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => !$('.ico-editor'));
  const saved = M.currentReport(await runtime.request('get')).entries['100'];
  assert.equal(saved.abstract, 'Saved abstract'); assert.equal(saved.notes, 'Original detail'); assert.equal(saved.resolution, 'Original result');
});
