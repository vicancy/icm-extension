const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

async function dashboard(t, entries) {
  const runtime = createRuntime(); const db = await runtime.request('get');
  const report = M.currentReport(db);
  report.entries = Object.fromEntries(entries.map((entry, index) => [entry.id, { ...M.emptyEntry(entry.id), tracked: true, trackedAt: index + 1, ...entry }]));
  await runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
  const page = loadPage(runtime, { dashboard: true }); t.after(page.close);
  await waitFor(() => !page.document.getElementById('search').disabled);
  const $ = selector => page.document.querySelector(selector);
  const ids = () => [...page.document.querySelectorAll('#incidents tr')].map(row => row.dataset.incidentId);
  const input = value => { $('#search').value = value; $('#search').dispatchEvent(new page.window.Event('input')); };
  const sort = key => $(`[data-sort="${key}"]`).click();
  const tag = label => $(`#tag-filters [data-tag="${M.tagDefinition(label).id}"]`);
  return { runtime, reportId: report.id, page, $, ids, input, sort, tag };
}

test('dashboard sorts columns naturally, keeps unknown values last and restores tracking order without saving', async t => {
  const { runtime, $, ids, sort } = await dashboard(t, [
    { id: '90071992547409933', day: '2026-11-18', severity: '10', title: 'worker 10' },
    { id: '90071992547409932', day: '2026-11-09', severity: '2', title: 'Worker 2' },
    { id: '9', day: 'Unknown', severity: 'Unknown', title: '' }
  ]);
  const writes = runtime.writes.length;
  assert.deepEqual(ids(), ['9', '90071992547409932', '90071992547409933']);
  for (const key of ['day', 'severity', 'title']) {
    sort(key);
    assert.deepEqual(ids(), ['90071992547409932', '90071992547409933', '9']);
    assert.equal($(`[data-sort="${key}"]`).closest('th').getAttribute('aria-sort'), 'ascending');
    sort(key);
    assert.deepEqual(ids(), ['90071992547409933', '90071992547409932', '9']);
    assert.equal($(`[data-sort="${key}"]`).closest('th').getAttribute('aria-sort'), 'descending');
  }
  sort('id'); assert.deepEqual(ids(), ['9', '90071992547409932', '90071992547409933']);
  sort('id'); assert.deepEqual(ids(), ['90071992547409933', '90071992547409932', '9']);
  assert.equal($('#incidents tr:last-child .incident-created').textContent, '');
  $('#reset-sort').click();
  assert.deepEqual(ids(), ['9', '90071992547409932', '90071992547409933']);
  assert.equal(runtime.writes.length, writes);
});

test('full-text search finds multiple keywords, safe literal matches and related incidents beyond the preview limit', async t => {
  const { $, ids, input } = await dashboard(t, [
    { id: '100', title: 'Worker <img src=x onerror=alert(1)> failure', notes: 'Background context. '.repeat(30) + 'Retry failed with (Timeout+)', day: '2026-11-18', errorMessage: 'SocketClosed' },
    { id: '200', title: 'Deployment failure', notes: 'Timeout' },
    ...Array.from({ length: 6 }, (_, index) => ({ id: String(301 + index), tracked: false, summaryIncidentId: '100', title: index === 5 ? 'Rotated credential' : '' }))
  ]);
  input(' WORKER   (timeout+) 2026-11-18 ');
  assert.deepEqual(ids(), ['100']);
  assert.match($('#incidents .summary-text').textContent, /\(Timeout\+\)/);
  assert.equal($('#incidents img'), null);
  assert.ok([...$('#incidents').querySelectorAll('mark')].some(mark => mark.textContent === '(Timeout+)'));
  input('worker SocketClosed'); assert.deepEqual(ids(), ['100']);
  assert.match($('#incidents .search-detail').textContent, /Error message: SocketClosed/);
  for (const value of ['#306', '#306 worker', M.incidentUrl('306'), 'worker rotated']) {
    input(value); assert.deepEqual(ids(), ['100']);
    assert.equal($('#incidents .related-incident-links a').textContent, '#306');
  }
  input(`${M.incidentUrl('306')} worker`); assert.deepEqual(ids(), ['100']);
  input(`${M.incidentUrl('306')} deployment`); assert.deepEqual(ids(), []);
  input('['); assert.deepEqual(ids(), []); assert.equal($('#no-results').hidden, false);
  $('#clear-search').click(); assert.deepEqual(ids(), ['200', '100']); assert.equal($('#no-results').hidden, true);
});

test('search, Needs summary and sorting survive cross-tab updates and preserve the editor target', async t => {
  const { runtime, reportId, page, $, ids, input, sort } = await dashboard(t, [
    { id: '100', title: 'Worker B', rootCause: '', notes: 'Existing manual notes' },
    { id: '200', title: 'Worker A', rootCause: 'Confirmed', resolution: 'Recovered' },
    { id: '300', title: 'Other incident' },
    { id: '400', title: 'Worker C' }
  ]);
  sort('title'); input('worker');
  $('#filter').value = 'incomplete'; $('#filter').dispatchEvent(new page.window.Event('change'));
  assert.deepEqual(ids(), ['100', '400']);
  await runtime.request('save', { reportId, incidentId: '400', patch: { title: 'Worker A' } });
  assert.deepEqual(ids(), ['400', '100']); assert.equal($('#search').value, 'worker');
  $('[aria-label="Edit notes for incident 100"]').click();
  assert.match($('.ico-editor[role="dialog"]').textContent, /100/);
  assert.equal($('[name="notes"]').value, 'Existing manual notes');
  assert.equal($('#search').value, 'worker');
});

test('search shortcuts focus and clear the report search without interfering with typing', async t => {
  const { page, $, input } = await dashboard(t, [{ id: '100', title: 'Worker' }]);
  const key = (target, value) => target.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  key(page.document.body, '/'); assert.equal(page.document.activeElement, $('#search'));
  input('worker'); key($('#search'), 'Escape'); assert.equal($('#search').value, '');
  $('#add-id').focus(); key($('#add-id'), '/'); assert.equal(page.document.activeElement, $('#add-id'));
});

test('tag filters cycle through any, include and exclude with exclusion priority and no saved changes', async t => {
  const { runtime, reportId, page, $, ids, input, tag } = await dashboard(t, [
    { id: '100', title: 'Worker one', tags: 'Fixing, Needs PR', notes: 'Manual notes' },
    { id: '200', title: 'Worker two', tags: 'Monitoring, Needs PR' },
    { id: '300', title: 'Other incident' },
    { id: '400', title: 'Worker done', tags: 'Monitoring', rootCause: 'Confirmed', resolution: 'Recovered' },
    { id: '500', title: 'Worker review', tags: 'Needs PR review' },
  ]);
  const writes = runtime.writes.length;
  assert.deepEqual(ids(), ['500', '400', '300', '200', '100']);
  assert.equal($('[aria-label="Show all tags"]').getAttribute('aria-pressed'), 'true');
  tag('Fixing').focus(); tag('Fixing').click(); assert.deepEqual(ids(), ['100']);
  assert.equal(page.document.activeElement, tag('Fixing'));
  assert.match(tag('Fixing').getAttribute('aria-label'), /Fixing: Include\. Exclude this tag/);
  tag('Needs PR').click(); assert.deepEqual(ids(), ['200', '100']);
  tag('Monitoring').click(); assert.deepEqual(ids(), ['400', '200', '100']);
  tag('Fixing').click(); assert.deepEqual(ids(), ['400', '200']);
  assert.match(tag('Fixing').getAttribute('aria-label'), /Fixing: Exclude\. Clear this tag filter/);
  tag('Needs PR').click(); assert.deepEqual(ids(), ['400']);
  tag('Monitoring').click(); assert.deepEqual(ids(), ['500', '300']);
  assert.equal($('[aria-label="Show all tags"]').getAttribute('aria-pressed'), 'false');
  assert.match($('#status').textContent, /Exclude: Fixing, Needs PR, Monitoring/);
  assert.equal(tag('Needs PR').querySelector('.tag-filter-count').textContent, '(2)');
  tag('Fixing').click(); tag('Needs PR').click(); tag('Monitoring').click();
  assert.deepEqual(ids(), ['500', '400', '300', '200', '100']);
  assert.match(tag('Fixing').getAttribute('aria-label'), /Fixing: Any\. Include this tag/);
  assert.equal($('[aria-label="Show all tags"]').getAttribute('aria-pressed'), 'true');
  tag('Needs PR').click(); tag('Monitoring').click(); tag('Fixing').click(); tag('Fixing').click();
  assert.deepEqual(ids(), ['400', '200']);
  assert.match($('#status').textContent, /Include any: Needs PR, Monitoring · Exclude: Fixing/);
  assert.match($('#copy-range-status').textContent, /5 rows to copy/);
  input('worker'); assert.deepEqual(ids(), ['400', '200']);
  $('#filter').value = 'incomplete'; $('#filter').dispatchEvent(new page.window.Event('change'));
  assert.deepEqual(ids(), ['200']);
  input('one'); assert.deepEqual(ids(), []); assert.equal($('#no-results').hidden, false);
  assert.equal(runtime.writes.length, writes);
  await runtime.request('save', { reportId, incidentId: '100', patch: { tags: 'Monitoring, Needs Help' }, base: { tags: 'Fixing, Needs PR' } });
  assert.deepEqual(ids(), ['100']); assert.equal($('#no-results').hidden, true);
  assert.equal(tag('Needs PR').querySelector('.tag-filter-count').textContent, '(1)');
  assert.equal(tag('Fixing').querySelector('.tag-filter-count').textContent, '(0)');
  $('[aria-label="Show all tags"]').click(); assert.deepEqual(ids(), ['100']);
  assert.equal(tag('Fixing'), null);
  assert.doesNotMatch($('#status').textContent, /Include any:|Exclude:/);
  input('needs help'); assert.deepEqual(ids(), ['100']);
  const report = M.currentReport(await runtime.request('get'), reportId);
  assert.equal(report.entries['100'].notes, 'Manual notes');
  assert.equal(M.exportReport(report).incidentCount, 5);
  assert.equal(runtime.writes.length, writes + 1);
});

test('No tags filters untagged incidents independently of named tags and updates after tags are saved', async t => {
  const { runtime, reportId, $, ids, tag } = await dashboard(t, [
    { id: '100', title: 'Worker untagged', notes: 'Keep these notes' },
    { id: '200', title: 'Worker fixing', tags: 'Fixing' },
    { id: '300', title: 'Other untagged', tags: ' ,  ', rootCause: 'Confirmed', resolution: 'Recovered' },
    { id: '400', title: 'A custom tag named No tags', tags: 'No tags' },
    { id: '500', title: 'Not in the report', tracked: false },
  ]);
  const noTags = $('#tag-filters [data-tag="no-tags"]');
  const count = () => noTags.querySelector('.tag-filter-count').textContent;
  assert.equal(count(), '(2)');
  noTags.click(); assert.deepEqual(ids(), ['300', '100']);
  assert.match(noTags.getAttribute('aria-label'), /Untagged incidents: Include/);
  tag('Fixing').click(); assert.deepEqual(ids(), ['300', '200', '100']);
  tag('Fixing').click(); assert.deepEqual(ids(), ['300', '100']);
  noTags.click(); assert.deepEqual(ids(), ['400']);
  noTags.click(); assert.deepEqual(ids(), ['400', '300', '100']);
  $('[aria-label="Show all tags"]').click(); assert.deepEqual(ids(), ['400', '300', '200', '100']);
  tag('No tags').click(); assert.deepEqual(ids(), ['400']);
  noTags.click(); assert.deepEqual(ids(), ['400', '300', '100']);
  $('[aria-label="Show all tags"]').click(); noTags.click();
  await runtime.request('save', { reportId, incidentId: '100', patch: { tags: 'Fixing' }, base: { tags: '' } });
  assert.deepEqual(ids(), ['300']); assert.equal(count(), '(1)');
  await runtime.request('save', { reportId, incidentId: '300', patch: { tags: 'Following' }, base: { tags: ' ,  ' } });
  assert.deepEqual(ids(), []); assert.equal(count(), '(0)');
  assert.equal($('#no-results').hidden, false);
  $('[aria-label="Show all tags"]').click(); assert.deepEqual(ids(), ['400', '300', '200', '100']);
});

test('custom tag filters match case-insensitively and follow tags added or removed in other tabs', async t => {
  const { runtime, reportId, $, ids, tag } = await dashboard(t, [
    { id: '100', title: 'Worker one', tags: 'Following, Customer Update' },
    { id: '200', title: 'Worker two', tags: 'customer update' },
    { id: '300', title: 'Other incident', tags: 'Unknown' },
  ]);
  const selector = `[data-tag="${M.tagDefinition('Customer Update').id}"]`;
  assert.equal(tag('Unknown').querySelector('.tag-filter-count').textContent, '(1)');
  $(selector).click(); assert.deepEqual(ids(), ['200', '100']);
  $(selector).click(); assert.deepEqual(ids(), ['300']);
  assert.equal($(selector).querySelector('.tag-filter-count').textContent, '(2)');
  await runtime.request('save', { reportId, incidentId: '100', patch: { tags: 'Following, Rollout 🚀' }, base: { tags: 'Following, Customer Update' } });
  assert.deepEqual(ids(), ['300', '100']);
  tag('Rollout 🚀').click(); assert.deepEqual(ids(), ['100']);
  await runtime.request('save', { reportId, incidentId: '100', patch: { tags: 'Following' }, base: { tags: 'Following, Rollout 🚀' } });
  assert.deepEqual(ids(), []);
  assert.equal(tag('Rollout 🚀').querySelector('.tag-filter-count').textContent, '(0)');
  await runtime.request('save', { reportId, incidentId: '200', patch: { tags: '' }, base: { tags: 'customer update' } });
  assert.deepEqual(ids(), []);
  assert.equal($(selector).querySelector('.tag-filter-count').textContent, '(0)');
  tag('Rollout 🚀').click(); assert.deepEqual(ids(), ['300', '200', '100']);
  $('[aria-label="Show all tags"]').click();
  assert.equal($(selector), null);
  assert.equal(tag('Rollout 🚀'), null);
  assert.deepEqual(ids(), ['300', '200', '100']);
  const name = '<img src=x onerror=alert(1)>';
  await runtime.request('save', { reportId, incidentId: '200', patch: { tags: name }, base: { tags: '' } });
  const filter = $(`#tag-filters [data-tag="${M.tagDefinition(name).id}"]`);
  assert.equal(filter.querySelector('.tag-filter-name').textContent, name);
  assert.equal(filter.querySelector('.tag-filter-count').textContent, '(1)');
  assert.equal($('#tag-filters img'), null); assert.equal($('#incidents img'), null);
  filter.click(); assert.deepEqual(ids(), ['200']);
});
