const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const entry = (db, reportId, id = '123') => M.currentReport(db, reportId).entries[id];
const change = async (runtime, type, label, extra = {}) => runtime.request(type, { label, base: M.tagState(await runtime.request('get'), label), ...extra });
const undo = (runtime, db) => runtime.request('undo-tag', { undoId: db.tagUndo.id });
const manager = page => page.document.querySelector('.ico-tag-manager');
const row = (page, label) => [...manager(page).querySelectorAll('.ico-tag-manage-row')].find(row => row.dataset.tagKey === M.tagKey(label));
const click = (container, text) => [...container.querySelectorAll('button')].find(button => button.textContent === text).click();
const type = (page, input, text) => { input.value = text; input.dispatchEvent(new page.window.Event('input', { bubbles: true })); };
async function openManager(page) {
  page.document.querySelector('.ico-tag-manage').click();
  await waitFor(() => manager(page)?.dataset.busy === 'false');
}
async function setup(t, tags = 'Monitroing, Other', dashboard = false) {
  const runtime = createRuntime(), reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: { tracked: true, tags, notes: 'Saved note', rootCause: 'Cause', resolution: 'Resolution' } });
  const page = loadPage(runtime, { dashboard }); t.after(page.close);
  await waitFor(() => page.document.querySelector(dashboard ? '[data-incident-id="123"]' : '[data-action="notes"]'));
  if (dashboard) click(page.document.querySelector('[data-incident-id="123"]'), 'Edit notes');
  else page.document.querySelector('[data-action="notes"]').click();
  return { runtime, reportId, page, d: page.document };
}

test('rename spans reports and every incident state in one write; undo preserves later unrelated edits after restart', async () => {
  const runtime = createRuntime(), first = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId: first, incidentId: '123', patch: { tracked: true, tags: 'Monitroing, Other', notes: 'Manual note', rootCause: 'Cause', resolution: 'Resolution' } });
  await runtime.request('save', { reportId: first, incidentId: '124', patch: { tags: 'MONITROING', notes: 'Child note' } });
  await runtime.request('link-incidents', { reportId: first, targetId: '123', incidents: [{ id: '124' }], baseTargets: { 124: '' }, baseTracked: { 124: false }, baseIgnored: { 124: false } });
  const second = (await runtime.request('create-report', { fields: { name: 'Earlier' } })).activeReportId;
  await runtime.request('save', { reportId: second, incidentId: '123', patch: { tags: 'monitroing', notes: 'Other report' } });
  await runtime.request('save', { reportId: second, incidentId: '125', patch: { tags: 'Monitroing' } });
  await runtime.request('ignore', { reportId: second, incidentId: '125', ignored: true });
  const before = await runtime.request('get'), writes = runtime.writes.length;
  const renamed = await change(runtime, 'rename-tag', 'Monitroing', { name: 'Monitoring' });
  assert.equal(runtime.writes.length, writes + 1);
  assert.equal(M.tagState(renamed, 'Monitroing').label, '');
  assert.equal(M.tagState(renamed, 'Monitoring').uses.length, 4);
  for (const report of before.reports) for (const original of Object.values(report.entries)) {
    const actual = entry(renamed, report.id, original.id);
    const { tags, updatedAt, ...rest } = original;
    const { tags: newTags, updatedAt: newTime, ...newRest } = actual;
    assert.deepEqual(newRest, rest);
  }
  await runtime.request('save', { reportId: first, incidentId: '123', patch: { notes: 'New evidence', tags: 'Monitoring, Other, Later' }, base: { notes: entry(renamed, first).notes, tags: entry(renamed, first).tags } });
  const restarted = createRuntime({ [M.STORAGE_KEY]: await runtime.request('get') });
  const restored = await undo(restarted, renamed);
  assert.equal(entry(restored, first).notes, 'New evidence');
  assert.equal(entry(restored, first).tags, 'Later, Monitroing, Other');
  assert.equal(entry(restored, first, '124').tags, 'MONITROING');
  assert.equal(entry(restored, second).tags, 'monitroing');
  assert.equal(restored.tagUndo, undefined);
  assert.ok(!M.savedTags(restored).includes('Monitoring'));
});

test('delete removes used and unused catalog labels durably; undo is scoped and stale changes fail atomically', async () => {
  const runtime = createRuntime(), reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: 'Typo, Other', notes: 'Keep' } });
  const stale = M.tagState(await runtime.request('get'), 'Typo');
  await runtime.request('save', { reportId, incidentId: '124', patch: { tags: 'typo' } });
  await assert.rejects(runtime.request('delete-tag', { label: 'Typo', base: stale }), /changed in another window/);
  const deleted = await change(runtime, 'delete-tag', 'Typo');
  assert.equal(entry(deleted, reportId).tags, 'Other');
  assert.equal(entry(deleted, reportId, '124').tags, '');
  assert.ok(!M.savedTags(deleted).includes('Typo'));
  assert.ok(!M.savedTags(M.validateBackup(deleted)).includes('Typo'));
  await runtime.request('save', { reportId, incidentId: '123', patch: { notes: 'Later note', tags: 'Other, Added' }, base: { notes: 'Keep', tags: 'Other' } });
  const restored = await undo(runtime, deleted);
  assert.equal(entry(restored, reportId).tags, 'Added, Other, Typo');
  assert.equal(entry(restored, reportId).notes, 'Later note');
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: 'Other' } });
  await runtime.request('save', { reportId, incidentId: '124', patch: { tags: '' } });
  const unused = await change(runtime, 'delete-tag', 'Typo');
  assert.equal(unused.tagUndo.source.uses.length, 0);
  assert.ok(!M.savedTags(await createRuntime({ [M.STORAGE_KEY]: unused }).request('get')).includes('Typo'));
  await runtime.request('save', { reportId, incidentId: '125', patch: { tags: 'Typo' } });
  const beforeUndo = await runtime.request('get');
  await assert.rejects(undo(runtime, unused), /newer changes/);
  assert.deepEqual(await runtime.request('get'), beforeUndo);
});

test('rename validates collisions and names, supports casing changes, and failed storage or undo never partially saves', async () => {
  const runtime = createRuntime(), reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: 'Typo, Other' } });
  for (const name of ['', 'OTHER', 'Transient', 'BYDESIGN', 'Known Issue', 'One, Two', 'Line\nbreak', 'a'.repeat(41), 'Typo']) {
    await assert.rejects(change(runtime, 'rename-tag', 'Typo', { name }));
  }
  await assert.rejects(runtime.request('delete-tag', { label: 'Typo' }), /changed/);
  const before = await runtime.request('get');
  runtime.failWrites();
  await assert.rejects(change(runtime, 'rename-tag', 'Typo', { name: 'Correct' }), /quota/);
  assert.deepEqual(await runtime.request('get'), before);
  runtime.failWrites(false);
  const casing = await change(runtime, 'rename-tag', 'typo', { name: 'TYPO' });
  assert.equal(M.tagState(casing, 'Typo').label, 'TYPO');
  assert.equal(entry(casing, reportId).tags, 'Other, TYPO');
  await undo(runtime, casing);
  const removed = await change(runtime, 'delete-tag', 'Typo');
  await runtime.request('save', { reportId, incidentId: '123', patch: { tags: Array.from({ length: 12 }, (_, i) => `Tag ${i}`).join(', ') } });
  const full = await runtime.request('get');
  await assert.rejects(undo(runtime, removed), /12 tags/);
  assert.deepEqual(await runtime.request('get'), full);
});

test('manager rename preserves drafts through storage failure and rebases them after saving', async t => {
  const { runtime, reportId, page, d } = await setup(t);
  type(page, d.querySelector('[name="notes"]'), 'Unsaved manual note');
  d.querySelector('.ico-tag-custom').click();
  type(page, d.querySelector('[name="customTag"]'), 'Draft tag');
  d.querySelector('.ico-tag-add').click();
  await openManager(page);
  assert.match(row(page, 'Monitroing').textContent, /1 incident · 1 report/);
  assert.equal(d.querySelector('.ico-editor:not(.ico-tag-manager)').inert, true);
  click(row(page, 'Monitroing'), 'Rename');
  type(page, manager(page).querySelector('input'), 'Monitoring'); runtime.failWrites();
  click(row(page, 'Monitroing'), 'Save');
  await waitFor(() => manager(page).querySelector('.ico-form-status').textContent.includes('quota'));
  assert.equal(manager(page).querySelector('input').value, 'Monitoring');
  assert.equal(entry(await runtime.request('get'), reportId).notes, 'Saved note');
  runtime.failWrites(false); click(row(page, 'Monitroing'), 'Save');
  await waitFor(() => row(page, 'Monitoring'));
  page.window.document.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(manager(page), null);
  assert.equal(d.querySelectorAll('.ico-editor').length, 1);
  assert.equal(d.activeElement, d.querySelector('.ico-tag-manage'));
  assert.equal(d.querySelector('[name="notes"]').value, 'Unsaved manual note');
  assert.equal(d.querySelector(`[data-tag="${M.tagDefinition('Monitoring').id}"]`).getAttribute('aria-pressed'), 'true');
  d.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => !d.querySelector('.ico-editor'));
  const saved = entry(await runtime.request('get'), reportId);
  assert.equal(saved.tags, 'Draft tag, Monitoring, Other');
  assert.equal(saved.notes, 'Unsaved manual note');
});

test('delete confirms real usage, removes parent chips, and Undo survives reopening without losing later draft tags', async t => {
  const { runtime, reportId, page, d } = await setup(t);
  const second = (await runtime.request('create-report', { fields: { name: 'Earlier' } })).activeReportId;
  await runtime.request('save', { reportId: second, incidentId: '123', patch: { tags: 'Monitroing' } });
  await runtime.request('save', { reportId, incidentId: '900', patch: { tags: 'Unused' } });
  await runtime.request('save', { reportId, incidentId: '900', patch: { tags: '' } });
  await openManager(page);
  assert.match(row(page, 'Monitroing').textContent, /1 incident · 2 reports/);
  let prompt = '';
  page.window.confirm = text => { prompt = text; return false; };
  click(row(page, 'Monitroing'), 'Delete');
  assert.match(prompt, /1 incident across 2 reports/);
  assert.ok(row(page, 'Monitroing'));
  page.window.confirm = () => true;
  click(row(page, 'Monitroing'), 'Delete'); await waitFor(() => !row(page, 'Monitroing'));
  click(manager(page), 'Done');
  assert.equal(d.querySelector(`[data-tag="${M.tagDefinition('Monitroing').id}"]`), null);
  d.querySelector('.ico-tag-custom').click(); type(page, d.querySelector('[name="customTag"]'), 'Later draft'); d.querySelector('.ico-tag-add').click();
  await openManager(page); click(manager(page), 'Undo'); await waitFor(() => row(page, 'Monitroing'));
  page.window.confirm = () => { throw new Error('Unused tags need no confirmation'); };
  click(row(page, 'Unused'), 'Delete'); await waitFor(() => !row(page, 'Unused'));
  click(manager(page), 'Done');
  assert.equal(d.querySelector(`[data-tag="${M.tagDefinition('Monitroing').id}"]`).getAttribute('aria-pressed'), 'true');
  assert.equal(d.querySelector(`[data-tag="${M.tagDefinition('Later draft').id}"]`).getAttribute('aria-pressed'), 'true');
  d.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => !d.querySelector('.ico-editor'));
  assert.equal(entry(await runtime.request('get'), reportId).tags, 'Later draft, Monitroing, Other');
});

test('dashboard active filters follow rename, delete and undo', async t => {
  const { runtime, page, d } = await setup(t, 'Monitroing', true);
  click(d.querySelector('.ico-editor'), 'Cancel');
  const filter = label => d.querySelector(`#tag-filters [data-tag="${M.tagDefinition(label).id}"]`);
  assert.ok(filter('Monitroing'));
  filter('Monitroing').click();
  await change(runtime, 'rename-tag', 'Monitroing', { name: 'Monitoring' });
  assert.equal(filter('Monitroing'), null);
  assert.ok(filter('Monitoring'));
  assert.match(d.querySelector('#incidents').textContent, /123/);
  const removed = await change(runtime, 'delete-tag', 'Monitoring');
  assert.equal(filter('Monitoring'), null);
  assert.match(d.querySelector('#incidents').textContent, /123/);
  await undo(runtime, removed);
  assert.ok(filter('Monitoring'));
  assert.match(d.querySelector('#incidents').textContent, /123/);
});

test('undoing a rename preserves a target tag that already existed in the unsaved draft', async t => {
  for (const tags of ['Monitroing, Other', 'Other']) await t.test(tags, async t => {
    const { runtime, reportId, page, d } = await setup(t, tags);
    await runtime.request('save', { reportId, incidentId: '900', patch: { tags: 'Monitroing' } });
    type(page, d.querySelector('[name="notes"]'), 'Unsaved analysis');
    d.querySelector('.ico-tag-custom').click();
    type(page, d.querySelector('[name="customTag"]'), 'Monitoring');
    d.querySelector('.ico-tag-add').click();
    const selectedTags = () => [...d.querySelectorAll('.ico-editor:not(.ico-tag-manager) .ico-tag-option[aria-pressed="true"]')].map(chip => chip.textContent).sort();
    const before = selectedTags();
    await openManager(page);
    click(row(page, 'Monitroing'), 'Rename');
    type(page, manager(page).querySelector('input'), 'Monitoring');
    click(row(page, 'Monitroing'), 'Save');
    await waitFor(() => row(page, 'Monitoring'));
    click(manager(page), 'Undo');
    await waitFor(() => row(page, 'Monitroing'));
    click(manager(page), 'Done');
    assert.deepEqual(selectedTags(), before);
    assert.equal(d.querySelector('[name="notes"]').value, 'Unsaved analysis');
    d.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => !d.querySelector('.ico-editor'));
    assert.equal(entry(await runtime.request('get'), reportId).tags, M.normalizeTags(before.join(', ')));
  });
});

test('undo retains an oversized tag draft and shows validation until an assignment is removed', async t => {
  const { runtime, reportId, page, d } = await setup(t, 'Monitroing');
  const chip = label => d.querySelector(`.ico-editor:not(.ico-tag-manager) [data-tag="${M.tagDefinition(label).id}"]`);
  await openManager(page);
  click(row(page, 'Monitroing'), 'Delete');
  await waitFor(() => !row(page, 'Monitroing'));
  click(manager(page), 'Done');
  d.querySelector('.ico-tag-custom').click();
  for (let i = 0; i < 12; i++) {
    type(page, d.querySelector('[name="customTag"]'), `Draft ${i}`);
    d.querySelector('.ico-tag-add').click();
  }
  type(page, d.querySelector('[name="notes"]'), 'Unsaved analysis');
  await openManager(page);
  click(manager(page), 'Undo');
  await waitFor(() => row(page, 'Monitroing'));
  click(manager(page), 'Done');
  const submit = () => d.querySelector('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  submit();
  assert.match(d.querySelector('.ico-tag-error').textContent, /12 tags/);
  assert.equal(d.querySelectorAll('.ico-tag-option[aria-pressed="true"]').length, 13);
  assert.equal(entry(await runtime.request('get'), reportId).notes, 'Saved note');
  chip('Draft 0').click(); submit();
  await waitFor(() => !d.querySelector('.ico-editor'));
  const saved = entry(await runtime.request('get'), reportId);
  assert.equal(saved.notes, 'Unsaved analysis');
  assert.equal(M.tagList(saved.tags).length, 12);
  assert.ok(M.tagList(saved.tags).includes('Monitroing'));
});
