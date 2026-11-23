const M = require('../model');

const nativeListHtml = (ids = ['123', '456'], statuses = {}) => `<div class="ms-DetailsList" role="grid"><div class="ms-DetailsHeader" role="row"></div>${ids.map(id => `<div class="ms-DetailsRow" role="row" aria-selected="false" data-id="${id}"><div role="checkbox" data-selection-toggle="true" aria-checked="false" tabindex="0"></div><div role="gridcell" data-automation-key="Title"><a href="${M.incidentUrl(id)}">Incident ${id}</a></div><div data-automation-key="State">${statuses[id] || 'Active'}</div></div>`).join('')}</div><div class="ms-Stack"><div role="menubar" aria-label="Bulk actions"><span id="native-selected">0 selected</span><button role="menuitem" id="native-mitigate">Mitigate</button></div></div>`;

function bindNativeList(page, { selected = [], asyncSelection = false, disabled = false } = {}) {
  const d = page.document, model = new Set(selected), opened = [];
  let submissions = 0;
  const rows = () => [...d.querySelectorAll('.ms-DetailsRow')];
  function render() {
    for (const row of rows()) {
      row.setAttribute('aria-selected', String(model.has(row.dataset.id)));
      row.querySelector('[role="checkbox"]').setAttribute('aria-checked', String(model.has(row.dataset.id)));
    }
    d.querySelector('#native-selected').textContent = `${model.size} selected`;
  }
  function bindRows() {
    for (const row of rows()) row.querySelector('[role="checkbox"]').onclick = () => {
      if (model.has(row.dataset.id)) model.delete(row.dataset.id); else model.add(row.dataset.id);
      if (asyncSelection) page.window.setTimeout(render, 0); else render();
    };
    render();
  }
  const action = d.querySelector('#native-mitigate'); action.disabled = disabled;
  action.onclick = () => {
    const ids = [...model]; opened.push(ids);
    const form = d.createElement('section'); form.setAttribute('role', 'dialog');
    form.innerHTML = '<h1>Mitigate incident(s)</h1><label>Required mitigation details<input required></label><button id="native-submit">Submit</button><button id="native-cancel">Cancel</button>';
    form.querySelector('#native-submit').onclick = () => { submissions++; form.remove(); };
    form.querySelector('#native-cancel').onclick = () => form.remove();
    d.body.append(form);
  };
  bindRows();
  return { model, opened, action, bindRows, render, get submissions() { return submissions; },
    status(id, value) { d.querySelector(`[data-id="${id}"] [data-automation-key="State"]`).textContent = value; } };
}
module.exports = { nativeListHtml, bindNativeList };
