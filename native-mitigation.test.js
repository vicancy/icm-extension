const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime, loadPage, waitFor } = require('./test/runtime');
const { nativeListHtml, bindNativeList } = require('./test/native-mitigation-fixture');

async function fixture(t, options = {}) {
  const ids = options.ids || ['123', '456'];
  const page = loadPage(createRuntime(), { html: nativeListHtml(ids, options.statuses) }); t.after(page.close);
  const native = bindNativeList(page, { selected: ids, ...options });
  await waitFor(() => page.document.querySelector('.ico-toolbar'));
  const api = page.window.IcmQuickMitigate;
  return { page, native, run: (items = ids.map(id => ({ id })), config = {}) => api.startBatch(items, { timeoutMs: 100, pollMs: 1, confirmationMs: 30, ...config }) };
}

test('a cancelled native form never reports mitigation or retries', async t => {
  const h = await fixture(t), confirmed = [], attention = [];
  await h.run(undefined, { onResult: id => confirmed.push(id), onAttention: message => attention.push(message) });
  h.page.document.querySelector('#native-cancel').click();
  await waitFor(() => attention.length === 1);
  assert.deepEqual(confirmed, []); assert.equal(h.native.submissions, 0); assert.equal(h.native.opened.length, 1);
  assert.match(attention[0], /0 confirmed.*2 not yet confirmed/);
});

test('the adapter waits for native enablement and excludes live closed incidents using native checkbox events', async t => {
  const h = await fixture(t, { statuses: { 456: 'Resolved' }, disabled: true, asyncSelection: true }), saved = [];
  h.page.window.setTimeout(() => { h.native.action.disabled = false; }, 15);
  const result = await h.run(undefined, { onResult: async (id, value) => saved.push([id, value.status]) });
  assert.deepEqual(h.native.opened, [['123']]); assert.deepEqual([...h.native.model], ['123']);
  assert.deepEqual(Array.from(result.skipped), ['456']); assert.deepEqual(saved, [['456', 'Resolved']]);
  assert.equal(h.native.submissions, 0);
});

test('unknown, extra and offscreen selections cannot silently expand a native batch', async t => {
  for (const scenario of ['extra row', 'native count']) await t.test(scenario, async t => {
    const h = await fixture(t, { ids: ['123', '456', '789'] });
    if (scenario === 'native count') { h.native.model.delete('789'); h.native.render(); h.page.document.querySelector('#native-selected').textContent = '3 selected'; }
    await assert.rejects(h.run([{ id: '123' }, { id: '456' }]), /Select only/);
    assert.equal(h.native.opened.length, 0); assert.equal(h.native.submissions, 0);
  });
});

test('native limits and disabled mixed-service actions fail before opening or submitting', async t => {
  const h = await fixture(t, { disabled: true });
  await assert.rejects(h.run(Array.from({ length: 101 }, (_, i) => ({ id: String(1000 + i) }))), /up to 100/);
  await assert.rejects(h.run(), /not enabled.*one service/);
  assert.equal(h.native.opened.length, 0); assert.equal(h.native.submissions, 0);
});

test('a local result-save failure stops observation without resubmitting the native operation', async t => {
  const h = await fixture(t), attempts = [], attention = [];
  await h.run(undefined, { onResult: id => { attempts.push(id); throw new Error('Storage quota'); }, onAttention: error => attention.push(error) });
  h.page.document.querySelector('#native-submit').click(); h.native.status('123', 'Mitigated'); h.native.status('456', 'Mitigated');
  await waitFor(() => attention.length === 1);
  assert.deepEqual(attempts, ['123']); assert.equal(h.native.opened.length, 1); assert.equal(h.native.submissions, 1);
  assert.match(attention[0], /Storage quota/);
});

test('a dialog opened while dashboard targets load is preserved before native selection or mitigation', async t => {
  const h = await fixture(t, { ids: ['123'], selected: [] }), d = h.page.document, attention = [];
  await h.run([{ id: '123' }, { id: '456' }], { selectTargets: true, onAttention: message => attention.push(message) });
  const draft = d.createElement('section'); draft.setAttribute('role', 'dialog'); draft.textContent = 'Unsaved native draft'; d.body.append(draft);
  const container = d.createElement('div'); container.innerHTML = nativeListHtml(['456']);
  d.querySelector('[role="grid"]').append(container.querySelector('.ms-DetailsRow')); h.native.bindRows();
  await waitFor(() => attention.length === 1);
  assert.match(attention[0], /Close the existing ICM dialog/);
  assert.equal(draft.textContent, 'Unsaved native draft');
  assert.deepEqual([...h.native.model], []);
  assert.equal(h.native.opened.length, 0); assert.equal(h.native.submissions, 0);
});
