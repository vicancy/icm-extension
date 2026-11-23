const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const M = require('./model');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');

const entry = (id, trackedAt, fields = {}) => ({ ...M.emptyEntry(id), tracked: true, trackedAt, title: `Incident ${id}`, day: '2026-11-17', ...fields });
const report = entries => ({ name: 'Daily handoff', startDate: '2026-11-16', endDate: '2026-11-22', entries: Object.fromEntries(entries.map(item => [item.id, item])) });
const click = element => element.dispatchEvent(new element.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
const input = (page, id, value) => { const element = page.document.getElementById(id); element.value = value; element.dispatchEvent(new page.window.Event('input')); };

test('headerless exports contain only data rows with the same columns, dates, notes and incident links', t => {
  const source = report([entry('123', 1, { title: '<Incident>', resolution: 'Recovered', notes: 'First line\nSecond line' }),
    entry('456', 2, { tracked: false, summaryIncidentId: '123' })]);
  const output = M.exportReport(source, { includeHeaders: false });
  const dom = new JSDOM(output.html); t.after(() => dom.window.close());
  const d = dom.window.document; const cells = [...d.querySelectorAll('td')];
  assert.equal(d.querySelectorAll('h2, p, thead, th').length, 0);
  assert.equal(d.querySelectorAll('tr').length, 1); assert.equal(cells.length, 11);
  assert.equal(cells[0].textContent, '2026-11-17');
  assert.deepEqual([...cells[8].querySelectorAll('a')].map(link => [link.textContent, link.href]), [['<Incident>', M.incidentUrl('123')], ['456', M.incidentUrl('456')]]);
  assert.match(cells[10].textContent, /Resolution: Recovered/); assert.match(output.html, /First line<br>Second line/);
  assert.equal(output.plain.split('\n').length, 1); assert.equal(output.plain.split('\t').length, 11);
  assert.ok(output.plain.startsWith('2026-11-17\t')); assert.ok(output.csv.startsWith('\uFEFF"2026-11-17",'));
  for (const value of [output.html, output.plain, output.csv]) assert.doesNotMatch(value, /Daily handoff|Reported by customer|2026-11-22/);
  const withHeaders = M.exportReport(source);
  assert.doesNotMatch(withHeaders.html, /<h2>|Daily handoff/);
  assert.doesNotMatch(withHeaders.plain, /Daily handoff/);
  assert.match(withHeaders.html, /Reported by customer/);
  assert.match(withHeaders.html, /2026-11-16 – 2026-11-22/);
});

test('copy-after excludes the anchor and older grouped incidents using tracking order, not numeric IDs', t => {
  const anchor = '31000000000123';
  const source = report([entry('90071992547409931', 1), entry(anchor, 2, { summaryGroup: 'Shared', notes: 'Old analysis' }),
    entry('123', 3, { summaryGroup: 'Shared', notes: 'New analysis' }), entry('122', 4, { summaryGroup: 'Shared' }),
    entry('111', 5, { tracked: false, summaryIncidentId: '123' })]);
  const original = JSON.stringify(source);
  for (const afterIncident of [anchor, `#${anchor}`, M.incidentUrl(anchor)]) {
    const output = M.exportReport(source, { afterIncident, includeHeaders: false });
    assert.equal(output.count, 1); assert.equal(output.incidentCount, 2); assert.equal(output.newestIncidentId, '122');
    const dom = new JSDOM(output.html); t.after(() => dom.window.close());
    assert.deepEqual([...dom.window.document.querySelectorAll('a')].map(link => link.textContent), ['Incident 122', 'Incident 123', '111']);
    for (const value of [output.html, output.plain, output.csv]) {
      assert.doesNotMatch(value, /31000000000123|90071992547409931|Old analysis/);
      assert.match(value, /New analysis/);
    }
  }
  assert.equal(JSON.stringify(source), original);
});

test('copy-after validates report membership and handles an empty range and stable timestamp ties', () => {
  const source = report([entry('123', 1), entry('124', 1), entry('125', 2), entry('999', 3, { tracked: false })]);
  assert.deepEqual(M.exportEntries(source, '124').map(item => item.id), ['125', '123']);
  for (const value of ['missing', 'https://example.com/imp/v5/incidents/details/123']) assert.throws(() => M.exportEntries(source, value), /numeric ICM ID/);
  for (const value of ['456', '999']) assert.throws(() => M.exportEntries(source, value), /not a tracked main incident/);
  assert.equal(M.exportReport(source, { afterIncident: '125' }).count, 0);
  assert.equal(M.exportEntries(source, '  ').length, 3);
});

test('exports sort by creation Day with unknown dates last and retain the tracking cursor', t => {
  const source = report([
    entry('100', 1, { day: '2026-11-01' }),
    entry('101', 5, { day: '2026-11-16', summaryGroup: 'Shared' }),
    entry('102', 4, { day: '2026-11-18', summaryGroup: 'Shared' }),
    entry('103', 3, { day: '2026-11-17' }),
    entry('104', 8, { day: '' }),
    entry('105', 6, { day: '2026-11-17' }),
    entry('106', 7, { day: '2026-02-30' }),
  ]);
  const original = JSON.stringify(source);
  const output = M.exportReport(source, { afterIncident: '100', includeHeaders: false });
  const dom = new JSDOM(output.html); t.after(() => dom.window.close());
  assert.deepEqual([...dom.window.document.querySelectorAll('tbody tr')].map(row => row.cells[8].querySelector('a').textContent),
    ['Incident 101', 'Incident 105', 'Incident 103', 'Incident 104', 'Incident 106']);
  assert.equal(dom.window.document.querySelector('td').innerHTML, '101: 2026-11-16<br><br>102: 2026-11-18');
  for (const value of [output.plain, output.csv]) {
    const positions = ['101', '102', '105', '103', '104', '106'].map(id => value.indexOf(`Incident ${id}`));
    assert.ok(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])));
    assert.doesNotMatch(value, /Incident 100/);
  }
  assert.equal(output.newestIncidentId, '104');
  assert.equal(output.incidentCount, 6);
  assert.equal(M.exportReport(source).newestIncidentId, '104');
  assert.equal(JSON.stringify(source), original);
});

test('exports abbreviate more than four linked incidents without changing saved associations', t => {
  for (const count of [0, 3, 4, 5, 8]) {
    const children = Array.from({ length: count }, (_, i) => entry(String(200 + i), i, { tracked: false, summaryIncidentId: '100' }));
    const source = report([entry('100', 1), ...children]);
    const original = JSON.stringify(source);
    const output = M.exportReport(source, { includeHeaders: false });
    const dom = new JSDOM(output.html); t.after(() => dom.window.close());
    const cell = dom.window.document.querySelectorAll('td')[8];
    const ids = count > 4 ? ['200', '201', '202', String(199 + count)] : children.map(item => item.id);
    assert.deepEqual([...cell.querySelectorAll('a')].map(link => [link.textContent, link.href]),
      [['Incident 100', M.incidentUrl('100')], ...ids.map(id => [id, M.incidentUrl(id)])]);
    assert.equal(cell.innerHTML.includes('<br>...<br>'), count > 4);
    for (const value of [output.plain, output.csv]) {
      assert.equal(value.includes('...'), count > 4);
      for (const id of ids) assert.ok(value.includes(`[${id}](${M.incidentUrl(id)})`));
      for (const child of children.filter(child => !ids.includes(child.id))) assert.ok(!value.includes(M.incidentUrl(child.id)));
    }
    assert.equal(M.relatedEntries(source, '100').length, count);
    assert.equal(JSON.stringify(source), original);
  }
});

async function dashboard(t) {
  const runtime = createRuntime(); const db = await runtime.request('get');
  Object.assign(M.currentReport(db), report([entry('999', 1), entry('31000000000123', 2), entry('123', 3), entry('122', 4)]));
  await runtime.chrome.storage.local.set({ [M.STORAGE_KEY]: db });
  const page = loadPage(runtime, { dashboard: true }); t.after(page.close);
  const copies = [];
  page.document.execCommand = command => {
    assert.equal(command, 'copy'); const copied = {};
    const event = new page.window.Event('copy', { cancelable: true });
    event.clipboardData = { setData(type, value) { copied[type] = value; } };
    page.document.dispatchEvent(event); copies.push(copied); return true;
  };
  await waitFor(() => page.document.querySelectorAll('#incidents tr').length === 4);
  return { runtime, page, copies };
}

test('dashboard Copy applies the header option and exclusive range, independently of search filters', async t => {
  const { page, copies } = await dashboard(t); const d = page.document;
  input(page, 'copy-after', '31000000000123'); input(page, 'search', '999');
  assert.equal(d.querySelectorAll('#incidents tr').length, 1);
  assert.match(d.getElementById('copy-range-status').textContent, /2 rows to copy/);
  for (const includeHeaders of [true, false]) {
    d.getElementById('include-headers').checked = includeHeaders;
    d.getElementById('include-headers').dispatchEvent(new page.window.Event('change'));
    click(d.getElementById('copy')); await waitFor(() => d.getElementById('copy-range-status').textContent.startsWith('Copied'));
    const copied = copies.at(-1); const exported = new page.window.DOMParser().parseFromString(copied['text/html'], 'text/html');
    assert.equal(exported.querySelectorAll('tbody tr').length, 2);
    assert.equal(exported.querySelectorAll('th').length, includeHeaders ? 11 : 0);
    assert.equal(exported.querySelectorAll('h2').length, 0);
    assert.doesNotMatch(copied['text/plain'], /31000000000123|Incident 999/);
    assert.match(copied['text/plain'], /Incident 123/); assert.match(copied['text/plain'], /Incident 122/);
    assert.match(d.getElementById('copy-range-status').textContent, /Next: #122/);
  }
  assert.equal(copies.length, 2);
  input(page, 'copy-after', ''); click(d.getElementById('copy'));
  assert.equal(copies.length, 3); assert.match(copies.at(-1)['text/plain'], /Incident 999/);
});

test('invalid and empty ranges leave the clipboard alone, and switching reports clears the starting ICM', async t => {
  const { runtime, page, copies } = await dashboard(t); const d = page.document;
  for (const value of ['not-an-id', '888', '122']) {
    input(page, 'copy-after', value);
    assert.equal(d.getElementById('copy').disabled, true);
    await assert.rejects(page.window.IcmOncallUI.copyReport(M.currentReport(await runtime.request('get')), { afterIncident: value, includeHeaders: false }));
  }
  assert.equal(copies.length, 0); assert.match(d.getElementById('copy-range-status').textContent, /No newly tracked incidents/);
  input(page, 'copy-after', '999'); assert.equal(d.getElementById('copy').disabled, false);
  assert.equal(d.getElementById('copy-after').hasAttribute('aria-invalid'), false);
  await runtime.request('create-report', { fields: { name: 'Next rotation' } });
  assert.equal(d.getElementById('copy-after').value, ''); assert.equal(d.getElementById('copy').disabled, true);
});

test('rich clipboard failures keep the starting ICM and do not report success', async t => {
  const { page, copies } = await dashboard(t); const d = page.document;
  page.window.ClipboardItem = class { constructor(values) { this.values = values; } };
  Object.defineProperty(page.window.navigator, 'clipboard', { value: { async write() { throw new Error('Clipboard permission denied'); } } });
  input(page, 'copy-after', '31000000000123'); d.getElementById('include-headers').checked = false; click(d.getElementById('copy'));
  await waitFor(() => d.getElementById('copy-range-status').textContent === 'Clipboard permission denied');
  assert.equal(d.getElementById('copy-after').value, '31000000000123'); assert.equal(copies.length, 0);
});
