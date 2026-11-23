const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const report = entries => ({ name: 'Report', entries: Object.fromEntries(entries.map(entry => [entry.id, entry])) });
const entry = (id, fields) => ({ ...M.emptyEntry(id), tracked: true, title: `Incident ${id}`, ...fields });
const csvCells = csv => [...csv.replace(/^\uFEFF/, '').matchAll(/"((?:[^"]|"")*)"(?:,|$)/g)].map(match => match[1].replace(/""/g, '"'));

test('reason presets fill blank causes in every export format, omitting only the moved tags from Notes', t => {
  for (const [tags, reason, rootCause] of [
    ['Transient', 'Transient', ''],
    ['tRaNsIeNt', 'Transient', '   '],
    ['ByDesign', 'By design', undefined],
    ['by design', 'By design', 'Unknown'],
    ['KnownIssue', 'Known issue', ''],
    ['KNOWN  ISSUE', 'Known issue', 'Not established'],
    ['Transient, By Design, KnownIssue, Known Issue', 'By design, Known issue, Transient', ''],
  ]) {
    for (const abstract of ['', 'Recovered; underlying trigger unconfirmed.']) {
      const source = entry('100', { tags: `${tags}, Watch`, rootCause, abstract,
        notes: 'Manual analysis', resolution: 'Recovered', relatedLinks: 'https://example.com/evidence' });
      const original = JSON.stringify(source);
      const output = M.exportReport(report([source]), { includeHeaders: false });
      const expectedNotes = `Tags: Watch\n\n${abstract || 'Resolution: Recovered\n\nManual analysis\n\nEvidence links:\nhttps://example.com/evidence'}`;
      assert.equal(M.exportNotes(source), expectedNotes);
      const dom = new JSDOM(output.html); t.after(() => dom.window.close());
      const cells = [...dom.window.document.querySelectorAll('td')];
      assert.equal(cells[7].textContent, reason);
      assert.equal(cells[10].textContent, expectedNotes.replace(/\n/g, ''));
      const plain = output.plain.split('\t'), csv = csvCells(output.csv);
      assert.equal(plain[7], reason); assert.equal(csv[7], reason);
      assert.equal(plain[10], expectedNotes.replace(/\s*\n\s*/g, ' / '));
      assert.equal(csv[10], expectedNotes);
      assert.equal(JSON.stringify(source), original);
    }
  }
});

test('explicit causes retain all tags in Notes, and unrelated tag names do not become causes', t => {
  for (const [rootCause, tags] of [
    ['Confirmed cause', 'Transient, ByDesign, KnownIssue, Watch'],
    ['', 'Transient failure, By design review, Known issues'],
  ]) {
    const source = entry('100', { rootCause, tags, notes: 'Manual mention: Transient', abstract: '' });
    const output = M.exportReport(report([source]), { includeHeaders: false });
    const dom = new JSDOM(output.html); t.after(() => dom.window.close());
    const cells = [...dom.window.document.querySelectorAll('td')];
    assert.equal(cells[7].textContent, rootCause);
    assert.equal(M.exportNotes(source), `Tags: ${tags}\n\nManual mention: Transient`);
    assert.equal(csvCells(output.csv)[7], rootCause);
  }
  assert.equal(M.exportNotes({ tags: 'Transient', notes: 'Manual mention: Transient' }), 'Manual mention: Transient');
});

test('grouped exports derive reasons per incident before combining causes and notes', t => {
  const output = M.exportReport(report([
    entry('100', { tags: 'Transient', summaryGroup: 'Group', notes: 'Investigation A' }),
    entry('200', { tags: 'Known Issue', rootCause: 'Confirmed cause', summaryGroup: 'group', abstract: 'Summary B' }),
    entry('300', { tags: 'Transient', summaryGroup: 'Group', notes: 'Investigation C' }),
  ]), { includeHeaders: false });
  const dom = new JSDOM(output.html); t.after(() => dom.window.close());
  const cells = [...dom.window.document.querySelectorAll('td')];
  assert.equal(output.count, 1);
  assert.equal(cells[7].textContent, '100: Transient200: Confirmed cause300: Transient');
  assert.equal(cells[10].textContent, '100: Investigation A200: Tags: Known IssueSummary B300: Investigation C');
  const same = M.exportReport(report([
    entry('100', { tags: 'Transient', summaryGroup: 'Group' }),
    entry('200', { tags: 'transient', summaryGroup: 'Group' }),
  ]), { includeHeaders: false });
  assert.equal(csvCells(same.csv)[7], 'Transient');
});

test('the editor reuses legacy preset aliases and updates the Abstract count when Root cause changes', async t => {
  const runtime = createRuntime(); const reportId = (await runtime.request('get')).activeReportId;
  await runtime.request('save', { reportId, incidentId: '123', patch: {
    tracked: true, tags: 'by design, Known Issue', abstract: 'Recovered', notes: 'Keep analysis',
  } });
  const page = loadPage(runtime); t.after(page.close);
  const d = page.document, $ = selector => d.querySelector(selector);
  await waitFor(() => $('[data-action="notes"]'));
  $('[data-action="notes"]').click();
  assert.deepEqual([...d.querySelectorAll('.ico-editor .ico-tag-option')].map(chip => chip.textContent), ['Transient', 'By design', 'Known issue']);
  assert.equal($('[data-tag="bydesign"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-tag="knownissue"]').getAttribute('aria-pressed'), 'true');
  const counter = $('#ico-abstract-count-123'), cause = $('[name="rootCause"]');
  assert.match(counter.textContent, /^9 \/ 200/);
  cause.value = 'Confirmed cause'; cause.dispatchEvent(new page.window.Event('input'));
  assert.match(counter.textContent, /^39 \/ 200/);
  cause.value = ''; cause.dispatchEvent(new page.window.Event('input'));
  assert.match(counter.textContent, /^9 \/ 200/);
  $('[data-tag="transient"]').click();
  assert.match(counter.textContent, /^9 \/ 200/);
  const custom = $('[name="customTag"]'); custom.value = 'BYDESIGN';
  custom.dispatchEvent(new page.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(d.querySelectorAll('.ico-editor .ico-tag-option').length, 3);
  $('.ico-editor-form').dispatchEvent(new page.window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => !$('.ico-editor'));
  const saved = M.currentReport(await runtime.request('get')).entries['123'];
  assert.equal(saved.tags, 'by design, Known Issue, Transient');
  assert.equal(saved.rootCause, ''); assert.equal(saved.notes, 'Keep analysis');
  assert.equal(saved.abstract, 'Recovered');

  $('[data-action="notes"]').click(); $('.ico-tag-manage').click();
  await waitFor(() => $('.ico-tag-manager')?.dataset.busy === 'false');
  assert.equal(d.querySelectorAll('.ico-tag-manage-row button').length, 0);
  assert.match($('.ico-tag-manager').textContent, /Preset/);
  for (const type of ['rename-tag', 'delete-tag']) {
    await assert.rejects(runtime.request(type, { label: 'ByDesign', name: 'Custom', base: M.tagState(await runtime.request('get'), 'ByDesign') }), /Preset tags cannot/);
  }
});
