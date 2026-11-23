(() => {
  const M = IcmOncall;
  const LONG_FIELDS = new Set(['rootCause', 'resolution', 'abstract', 'notes', 'errorMessage', 'relatedLinks']);
  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function button(text, className = '') {
    const element = node('button', `ico-button ${className}`, text);
    element.type = 'button';
    return element;
  }
  function tagChip(tag, interactive = false) {
    const chip = interactive ? button(tag.label, 'ico-tag ico-tag-option') : node('span', 'ico-tag', tag.label);
    chip.dataset.tag = tag.id; chip.dataset.tagColor = tag.color; chip.title = tag.description;
    return chip;
  }
  function renderTags(value) {
    const tags = node('span', 'ico-tags');
    const labels = M.tagList(value);
    tags.append(...labels.map(label => tagChip(M.tagDefinition(label))));
    return tags;
  }
  function toast(message, error = false) {
    const element = node('div', `ico-toast${error ? ' ico-error' : ''}`, message);
    element.setAttribute('role', error ? 'alert' : 'status');
    document.body.appendChild(element);
    setTimeout(() => element.remove(), error ? 10000 : 4000);
  }
  function modal(title, subtitle, returnFocus, submitLabel = 'Save', trackChanges = true, onClose = () => {}) {
    const overlay = node('div', 'ico-overlay');
    const panel = node('section', 'ico-editor');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', title);
    const header = node('header', 'ico-editor-header');
    const heading = node('div');
    heading.append(node('h2', '', title), node('p', 'ico-muted', subtitle));
    const close = button('×', 'ico-close');
    close.setAttribute('aria-label', 'Close editor');
    header.append(heading, close);
    const form = node('form', 'ico-editor-form');
    const body = node('div', 'ico-editor-body');
    const footer = node('footer', 'ico-editor-footer');
    const status = node('p', 'ico-form-status');
    status.setAttribute('role', 'status');
    const cancel = button('Cancel');
    const save = button(submitLabel, 'ico-primary');
    save.type = 'submit';
    footer.append(status, cancel, save);
    form.append(body, footer);
    panel.append(header, form);
    overlay.append(panel);
    const controller = new AbortController();
    let dirty = false;
    let busy = false;
    const destroy = () => {
      controller.abort();
      overlay.remove();
      onClose();
      if (returnFocus?.isConnected) returnFocus.focus();
    };
    const dismiss = () => {
      if (busy) return;
      if (dirty && !window.confirm('Discard your unsaved changes?')) return;
      destroy();
    };
    form.addEventListener('input', () => { if (trackChanges) { dirty = true; panel.dataset.dirty = 'true'; } });
    form.addEventListener('change', () => { if (trackChanges) { dirty = true; panel.dataset.dirty = 'true'; } });
    close.addEventListener('click', dismiss);
    cancel.addEventListener('click', dismiss);
    overlay.addEventListener('click', event => { if (event.target === overlay) dismiss(); });
    document.addEventListener('keydown', event => {
      if ([...document.querySelectorAll('.ico-overlay')].at(-1) !== overlay) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismiss();
      } else if (event.key === 'Tab') {
        const items = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], summary')]
          .filter(item => !item.closest('[hidden], [inert]') && (!item.closest('details:not([open])') || item.tagName === 'SUMMARY'));
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
      }
    }, { capture: true, signal: controller.signal });
    for (const name of ['pointerdown', 'mousedown', 'click', 'keydown', 'keyup']) overlay.addEventListener(name, event => event.stopPropagation());
    document.body.appendChild(overlay);
    return { body, form, save, cancel, status, destroy, panel, markClean() { dirty = false; delete panel.dataset.dirty; }, setBusy(value) {
      busy = value;
      panel.dataset.busy = String(value);
      for (const input of form.querySelectorAll('input, textarea, select, .ico-tag-option, .ico-tag-add, .ico-tag-custom, .ico-tag-manage')) input.disabled = value;
      save.disabled = close.disabled = cancel.disabled = value;
      save.textContent = value ? 'Saving…' : submitLabel;
    } };
  }
  function openTagManager({ returnFocus, onChange, onClose }) {
    const editor = modal('Manage tags', 'Shared across all reports. Changes are saved immediately.', returnFocus, 'Save', true, onClose);
    editor.panel.classList.add('ico-tag-manager');
    editor.save.remove(); editor.cancel.textContent = 'Done';
    const undoNotice = node('div', 'ico-tag-undo'); undoNotice.hidden = true;
    const list = node('div', 'ico-tag-list');
    editor.body.append(undoNotice, list);
    editor.form.addEventListener('submit', event => event.preventDefault());
    let db, busy = false;
    const setBusy = value => {
      busy = value; editor.setBusy(value);
      const editing = list.querySelector('[data-editing]');
      for (const control of editor.body.querySelectorAll('button, input')) control.disabled = value || !!editing && !editing.contains(control);
    };
    async function change(type, payload, message) {
      if (busy) return;
      setBusy(true); editor.status.textContent = ''; editor.status.classList.remove('ico-error');
      try {
        const previousUndo = db.tagUndo;
        db = await IcmOncallClient.request(type, payload);
        onChange(db, type === 'undo-tag' ? previousUndo : db.tagUndo, type === 'undo-tag');
        editor.markClean(); render(); editor.status.textContent = message;
      } catch (error) { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); }
      finally { setBusy(false); (list.querySelector('input') || editor.cancel).focus(); }
    }
    function render() {
      list.replaceChildren(); undoNotice.replaceChildren(); undoNotice.hidden = !db.tagUndo;
      if (db.tagUndo) {
        const undo = db.tagUndo;
        const text = undo.target ? `Renamed “${undo.source.label}” to “${undo.target}”.` : `Deleted “${undo.source.label}”.`;
        const restore = button('Undo', 'ico-tag-undo-button');
        restore.addEventListener('click', () => change('undo-tag', { undoId: undo.id }, 'Tag action undone.'));
        undoNotice.append(node('span', '', text), restore);
      }
      const labels = M.savedTags(db);
      if (!labels.length) list.append(node('p', 'ico-muted', 'No saved tags yet. Add a tag to an incident and save it first.'));
      for (const label of labels) {
        const state = M.tagState(db, label);
        const incidents = new Set(state.uses.map(use => use.incidentId)).size;
        const reports = new Set(state.uses.map(use => use.reportId)).size;
        const row = node('div', 'ico-tag-manage-row'); row.dataset.tagKey = M.tagKey(label);
        const info = node('div', 'ico-tag-info');
        info.append(tagChip(M.tagDefinition(label)), node('span', 'ico-muted', incidents ? `${incidents} incident${incidents === 1 ? '' : 's'} · ${reports} report${reports === 1 ? '' : 's'}` : 'Not used'));
        if (M.tagPreset(label)) {
          row.append(info, node('span', 'ico-muted', 'Preset · Remove from individual incidents in Edit notes.'));
          list.append(row); continue;
        }
        const actions = node('div', 'ico-tag-actions');
        const rename = button('Rename'), remove = button('Delete', 'ico-tag-delete');
        rename.setAttribute('aria-label', `Rename ${label}`); remove.setAttribute('aria-label', `Delete ${label}`);
        rename.addEventListener('click', () => {
          // Keep only one rename draft open at a time.
          if (editor.panel.dataset.dirty && !window.confirm('Discard your unsaved tag name?')) return;
          editor.markClean(); render();
          const active = [...list.children].find(item => item.dataset.tagKey === M.tagKey(label));
          active.dataset.editing = 'true';
          const nameField = field('tagName', 'Tag name', label, 40);
          const controls = node('div', 'ico-tag-actions');
          const save = button('Save', 'ico-primary'), cancel = button('Cancel');
          const commit = () => change('rename-tag', { label, name: nameField.input.value, base: state }, 'Tag renamed across all reports.');
          save.addEventListener('click', commit);
          nameField.input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); commit(); } });
          cancel.addEventListener('click', () => { editor.markClean(); render(); editor.cancel.focus(); });
          controls.append(save, cancel); active.replaceChildren(nameField.wrapper, controls);
          setBusy(false);
          nameField.input.focus(); nameField.input.select();
        });
        remove.addEventListener('click', () => {
          if (incidents && !window.confirm(`Delete “${label}”? This will remove it from ${incidents} incident${incidents === 1 ? '' : 's'} across ${reports} report${reports === 1 ? '' : 's'}. You can undo this action in Manage tags.`)) return;
          change('delete-tag', { label, base: state }, 'Tag deleted across all reports.');
        });
        actions.append(rename, remove); row.append(info, actions); list.append(row);
      }
    }
    setBusy(true); editor.status.textContent = 'Loading tags…';
    IcmOncallClient.request('get').then(value => {
      db = value; render(); editor.status.textContent = '';
    }).catch(error => { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); }).finally(() => { setBusy(false); editor.cancel.focus(); });
    return editor;
  }
  function field(key, label, value, limit, type = 'text') {
    const wrapper = node('label', `ico-field${LONG_FIELDS.has(key) ? ' ico-full' : ''}`);
    wrapper.append(node('span', 'ico-field-label', label));
    let input;
    if (key === 'reportedByCustomer') {
      input = node('select', 'ico-input');
      for (const option of ['', 'Yes', 'No']) {
        const element = node('option', '', option); element.value = option; input.append(element);
      }
    } else {
      input = node(LONG_FIELDS.has(key) ? 'textarea' : 'input', 'ico-input');
      if (LONG_FIELDS.has(key)) input.rows = key === 'notes' ? 5 : 3;
      else input.type = type;
      input.maxLength = limit;
    }
    input.name = key; input.value = value || ''; wrapper.append(input);
    return { wrapper, input };
  }
  function openEditor({ report, entry, tagCatalog = M.savedTags({ reports: [report] }), snapshot = {}, ignored = false, onSave, returnFocus }) {
    const base = { ...M.emptyEntry(entry.id), ...entry };
    const metadata = Object.fromEntries(M.METADATA_FIELDS.map(key => [key,
      key === 'day' ? M.createdDay(snapshot.day || entry.day) : M.knownText(entry[key] || snapshot[key])
    ]));
    const adding = !entry.summaryIncidentId && (!entry.tracked || ignored);
    const editor = modal(`${adding ? 'Add to report' : 'Edit notes'} · ${entry.id}`, `${report.name} · Saved only to this extension`, returnFocus, adding ? 'Save & add' : 'Save');
    const context = node('div', 'ico-incident-context');
    const open = node('a', 'ico-link ico-incident-title', metadata.title || 'Open in ICM ↗');
    open.href = M.incidentUrl(entry.id); open.target = '_blank'; open.rel = 'noopener noreferrer';
    open.title = 'Open in ICM';
    context.append(open);
    const facts = [metadata.severity && `Sev ${metadata.severity}`, metadata.status, metadata.day && `Created ${metadata.day}`].filter(Boolean);
    if (facts.length) context.append(node('p', 'ico-incident-metadata', facts.join(' · ')));
    editor.body.append(context);
    if (entry.summaryIncidentId) editor.body.append(node('p', 'ico-muted', `Linked to #${entry.summaryIncidentId}. Notes stay with this incident.`));
    if (ignored) editor.body.append(node('p', 'ico-muted', adding ? 'Saving also restores this ignored incident.' : 'Ignored across reports.'));
    let selectedTags = new Map(M.tagList(base.tags).map(label => [M.tagKey(label), label]));
    let refreshAbstract = () => {};
    const tagField = node('div', 'ico-note-tags');
    const tagOptions = node('div', 'ico-tags'); tagOptions.setAttribute('role', 'group'); tagOptions.setAttribute('aria-label', 'Tags');
    const customButton = button('+ New tag', 'ico-tag-custom'); customButton.setAttribute('aria-expanded', 'false');
    tagOptions.append(customButton);
    const customRow = node('div', 'ico-custom-tag-row'); customRow.hidden = true;
    const customInput = node('input', 'ico-input'); customInput.type = 'text'; customInput.name = 'customTag'; customInput.maxLength = 40;
    customInput.placeholder = 'New or existing tag'; customInput.setAttribute('aria-label', 'Custom tag name');
    const suggestions = node('datalist'); suggestions.id = `ico-tag-suggestions-${entry.id}`; customInput.setAttribute('list', suggestions.id);
    const editorTags = values => [...M.PRESET_TAGS, ...M.tagOptions(values).filter(tag => !M.tagPreset(tag.label))];
    let savedTags = editorTags([...tagCatalog, base.tags || '']);
    suggestions.append(...savedTags.map(tag => { const option = node('option'); option.value = tag.label; return option; }));
    const addTag = button('Add tag', 'ico-tag-add');
    const tagError = node('p', 'ico-tag-error ico-error'); tagError.setAttribute('role', 'status');
    const tagButtons = new Map();
    let draftUndo;
    const manage = button('Manage tags', 'ico-tag-manage');
    manage.addEventListener('click', () => {
      editor.panel.inert = true; editor.panel.setAttribute('aria-hidden', 'true');
      openTagManager({ returnFocus: manage,
        onClose: () => { editor.panel.inert = false; editor.panel.removeAttribute('aria-hidden'); },
        onChange: (db, undo, restoring) => {
          const source = undo.source.label, target = undo.target;
          const use = undo.source.uses.find(use => use.reportId === report.id && use.incidentId === entry.id);
          let selected = [...selectedTags.values()].join(', ');
          if (!restoring) {
            draftUndo = { id: undo.id, selected: selectedTags.get(M.tagKey(source)),
              targetSelected: M.tagKey(target) !== M.tagKey(source) ? selectedTags.get(M.tagKey(target)) : undefined,
              base: M.tagList(base.tags).find(label => M.tagKey(label) === M.tagKey(source)),
              input: M.tagKey(customInput.value) === M.tagKey(source) ? customInput.value : undefined };
            selected = M.replaceTag(selected, source, target);
            base.tags = M.replaceTag(base.tags, source, target);
            if (draftUndo.input !== undefined) customInput.value = target;
          } else {
            const draft = draftUndo?.id === undo.id ? draftUndo : null;
            const selectedLabel = draft ? draft.selected : use?.label;
            const baseLabel = draft ? draft.base : use?.label;
            if (target) {
              // A rename can merge into an unsaved target tag. Undo only the
              // source assignment, retaining that independent draft choice.
              if (selectedLabel && selectedTags.has(M.tagKey(target))) {
                selected = M.replaceTag(selected, target, selectedLabel);
                if (draft?.targetSelected) selected = M.tagList([selected, draft.targetSelected].join(', ')).join(', ');
              }
              if (baseLabel) base.tags = M.replaceTag(base.tags, target, baseLabel);
            } else {
              if (selectedLabel) selected = M.tagList([selected, selectedLabel].join(', ')).join(', ');
              if (baseLabel) base.tags = M.tagList([base.tags, baseLabel].join(', ')).join(', ');
            }
            if (draft?.input !== undefined && M.tagKey(customInput.value) === M.tagKey(target)) customInput.value = draft.input;
            draftUndo = null;
          }
          selectedTags = new Map(M.tagList(selected).map(label => [M.tagKey(label), label]));
          savedTags = editorTags([...M.savedTags(db), ...selectedTags.values()]);
          suggestions.replaceChildren(...savedTags.map(tag => { const option = node('option'); option.value = tag.label; return option; }));
          for (const chip of tagButtons.values()) chip.remove();
          tagButtons.clear();
          for (const tag of savedTags) ensureTag(tag);
          refreshAbstract();
        }
      });
    });
    function ensureTag(tag) {
      const key = M.tagKey(tag.label);
      if (tagButtons.has(key)) return;
      const chip = tagChip(tag, true); chip.setAttribute('aria-pressed', String(selectedTags.has(key)));
      chip.addEventListener('click', () => {
        try { selectTag(tag); tagError.textContent = ''; }
        catch (error) { tagError.textContent = error.message; }
      });
      tagButtons.set(key, chip); tagOptions.insertBefore(chip, customButton);
    }
    function selectTag(tag, force = false) {
      const next = new Map(selectedTags); const key = M.tagKey(tag.label);
      if (!force && next.has(key)) next.delete(key);
      else next.set(key, next.get(key) || tag.label);
      const labels = M.tagList(M.normalizeTags([...next.values()].join(', ')));
      selectedTags = new Map(labels.map(label => [M.tagKey(label), label]));
      ensureTag(tag);
      for (const [key, chip] of tagButtons) chip.setAttribute('aria-pressed', String(selectedTags.has(key)));
      tagOptions.dispatchEvent(new Event('input', { bubbles: true }));
    }
    function addCustomTag() {
      try {
        const label = M.tagLabel(customInput.value);
        const existing = savedTags.find(tag => M.tagKey(tag.label) === M.tagKey(label));
        selectTag(M.tagDefinition(tagButtons.get(M.tagKey(label))?.textContent || existing?.label || label), true);
        customInput.value = ''; tagError.textContent = ''; return true;
      } catch (error) {
        tagError.textContent = error.message; customRow.hidden = false; customButton.setAttribute('aria-expanded', 'true'); customInput.focus(); return false;
      }
    }
    customButton.addEventListener('click', () => {
      customRow.hidden = !customRow.hidden; customButton.setAttribute('aria-expanded', String(!customRow.hidden));
      if (!customRow.hidden) customInput.focus();
    });
    customInput.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); addCustomTag(); }
    });
    addTag.addEventListener('click', () => { if (addCustomTag()) customInput.focus(); });
    for (const tag of savedTags) ensureTag(tag);
    customRow.append(customInput, addTag, suggestions);
    const tagHeading = node('div', 'ico-tag-heading'); tagHeading.append(node('span', 'ico-field-label', 'Tags'), manage);
    tagField.append(tagHeading, tagOptions, node('p', 'ico-muted', 'Preset tags fill a blank Root cause in exports and are then omitted from Notes.'));
    editor.body.append(tagField, customRow, tagError);
    const grid = node('div', 'ico-fields ico-note-primary');
    const details = node('details', 'ico-note-details');
    const extraFields = node('div', 'ico-fields');
    details.append(node('summary', '', 'More handoff fields'), extraFields);
    const inputs = new Map();
    const primaryFields = ['rootCause', 'resolution', 'abstract', 'notes'];
    const ordered = [...primaryFields, 'summaryGroup', 'category', 'reportedByCustomer', 'customersImpacted', 'occurrences', 'errorMessage', 'relatedLinks'];
    for (const key of ordered) {
      const [, label, limit] = M.FIELDS.find(([name]) => name === key);
      const { wrapper, input } = field(key, label, M.knownText(entry[key]), limit);
      if (primaryFields.includes(key)) input.rows = key === 'notes' ? 4 : 2;
      if (key === 'summaryGroup') { wrapper.classList.add('ico-full'); input.placeholder = 'Optional: use the same name to combine related incidents in the export'; }
      if (key === 'relatedLinks') input.placeholder = 'Supporting links, included in Notes; the Bug column links to this incident automatically';
      if (key === 'rootCause') input.placeholder = 'Concise root cause summary; leave blank if not established';
      if (key === 'notes') input.placeholder = 'Analysis, supporting evidence, timestamps and correlation IDs';
      if (key === 'abstract') {
        input.setAttribute('aria-label', 'Abstract');
        input.placeholder = 'Short export summary: key result, uncertainty and follow-up';
        const help = node('span', 'ico-muted', 'Used in the exported Notes column, with tags. Include the key resolution; leave blank to export full notes.');
        const count = node('span', 'ico-muted'); count.id = `ico-abstract-count-${entry.id}`; count.setAttribute('role', 'status');
        input.setAttribute('aria-describedby', count.id);
        refreshAbstract = () => {
          const value = input.value.trim();
          const length = [...M.exportNotes({ abstract: value, tags: [...selectedTags.values()].join(', '), rootCause: inputs.get('rootCause').value })].length;
          count.textContent = value ? `${length} / 200 characters in exported Notes${length > 200 ? ' · Consider shortening' : ''}` : 'No Abstract · Full notes will be exported';
          count.classList.toggle('ico-error', !!value && length > 200);
        };
        input.addEventListener('input', refreshAbstract);
        tagOptions.addEventListener('input', refreshAbstract);
        inputs.get('rootCause').addEventListener('input', refreshAbstract);
        wrapper.append(help, count); refreshAbstract();
      }
      if (key === 'errorMessage') input.placeholder = 'Exception or error message from the logs; leave blank if unavailable';
      inputs.set(key, input); (primaryFields.includes(key) ? grid : extraFields).append(wrapper);
    }
    editor.body.append(grid, details);
    editor.form.addEventListener('submit', async event => {
      event.preventDefault();
      if (editor.save.disabled) return;
      if (customInput.value.trim() && !addCustomTag()) return;
      const patch = {}; const expected = {};
      // Capture available ICM metadata without exposing it as editable notes.
      for (const [key, value] of Object.entries(metadata)) if (value && value !== base[key]) { patch[key] = value; expected[key] = base[key]; }
      for (const [key, input] of inputs) if (input.value.trim() !== base[key]) { patch[key] = input.value.trim(); expected[key] = base[key]; }
      let tags;
      try { tags = M.normalizeTags([...selectedTags.values()].join(', ')); }
      catch (error) { tagError.textContent = error.message; return; }
      if (tags !== M.normalizeTags(base.tags)) { patch.tags = tags; expected.tags = base.tags; }
      if (adding) { patch.tracked = true; expected.tracked = base.tracked; }
      editor.setBusy(true); editor.status.textContent = '';
      try { await onSave(patch, expected); editor.destroy(); toast(adding ? 'Incident added to the report.' : 'Incident notes saved.'); }
      catch (error) { editor.status.textContent = error.message || 'Could not save your notes. Your draft is still here.'; editor.status.classList.add('ico-error'); editor.setBusy(false); }
    });
    inputs.get('rootCause').focus();
    return editor;
  }
  function editReport(report, onSave, returnFocus) {
    const editor = modal(report ? 'Report settings' : 'New on-call report', 'Choose the period covered by this handoff.', returnFocus);
    const fields = [field('name', 'Report name', report?.name || '', 160), field('startDate', 'Start date', report?.startDate, 10, 'date'), field('endDate', 'End date', report?.endDate, 10, 'date')];
    fields[0].input.required = true; editor.body.append(...fields.map(item => item.wrapper));
    editor.form.addEventListener('submit', async event => {
      event.preventDefault(); editor.setBusy(true);
      try { await onSave(Object.fromEntries(fields.map(({ input }) => [input.name, input.value]))); editor.destroy(); }
      catch (error) { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); editor.setBusy(false); }
    });
    fields[0].input.focus();
  }
  function linkPayload(db, reportId, targetId, incidents) {
    return { reportId, targetId, incidents, ...M.triageBase(db, reportId, incidents) };
  }
  function openLinkPicker({ db, reportId, incident, incidents = [incident], onChange, returnFocus }) {
    const report = M.currentReport(db, reportId);
    const single = incidents.length === 1 ? incidents[0] : null;
    const editor = modal('Link to tracked incident', `${single ? `#${single.id}` : `${incidents.length} selected`} · ${report.name}`, returnFocus, 'Save', false);
    editor.save.remove();
    let busy = false;
    const candidates = M.trackedEntries(M.reportForDisplay(db, reportId)).filter(item => item.id !== single?.id && !item.summaryIncidentId);
    const search = node('input', 'ico-input'); search.type = 'search'; search.placeholder = 'Find tracked incident'; search.setAttribute('aria-label', 'Find tracked incident');
    const searchField = node('div', 'ico-field'); searchField.append(search);
    const choices = node('div', 'ico-summary-choices');
    const currentTarget = single && report.entries[single.id]?.summaryIncidentId;
    async function choose(targetId) {
      if (busy) return;
      busy = true; editor.setBusy(true); editor.status.textContent = '';
      try {
        // The selected main incident remains tracked if it is in the batch.
        const sources = incidents.filter(item => item.id !== targetId);
        await onChange(linkPayload(db, reportId, targetId, sources));
        editor.destroy(); toast(targetId ? `Linked ${sources.length} incident${sources.length === 1 ? '' : 's'} to #${targetId}.` : 'Incident unlinked.');
      } catch (error) { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); editor.setBusy(false); busy = false; }
    }
    if (currentTarget) {
      const current = node('div', 'ico-related-item'); const link = node('a', 'ico-link', `#${currentTarget}`); link.href = M.incidentUrl(currentTarget); link.target = '_blank'; link.rel = 'noopener noreferrer';
      const unlink = button('Unlink'); unlink.addEventListener('click', () => choose(''));
      current.append(link, unlink); editor.body.append(current);
    }
    function renderChoices() {
      const query = search.value.toLowerCase().trim();
      const matches = candidates.filter(item => `${item.id} ${item.title} ${item.rootCause}`.toLowerCase().includes(query));
      choices.replaceChildren(...matches.map(item => {
        const choice = button('', 'ico-summary-choice'); choice.dataset.incidentId = item.id;
        choice.append(node('strong', '', `#${item.id} ${item.title || ''}`));
        if (item.rootCause) choice.append(node('span', '', item.rootCause.slice(0, 180)));
        choice.addEventListener('click', () => choose(item.id)); return choice;
      }));
      if (!matches.length) choices.append(node('p', 'ico-muted', candidates.length ? 'No matching tracked incidents.' : 'Track a main incident first.'));
    }
    const selectedIds = new Set(incidents.map(item => item.id));
    if (Object.values(report.entries).some(item => selectedIds.has(item.summaryIncidentId))) {
      editor.body.append(node('p', 'ico-muted', 'Existing related ICMs move with their summary. The summary\'s saved Notes are appended once.'));
    }
    editor.body.append(searchField, choices);
    search.addEventListener('input', renderChoices);
    editor.form.addEventListener('submit', event => event.preventDefault());
    renderChoices(); search.focus();
    return editor;
  }
  function openRelatedIncidents({ db, reportId, incidentId, onChange, returnFocus }) {
    const editor = modal('Related ICMs', `#${incidentId} · ${M.currentReport(db, reportId).name}`, returnFocus, 'Add');
    let currentDb = db, busy = false;
    const list = node('div', 'ico-related-list');
    const wrapper = node('label', 'ico-field'); wrapper.append(node('span', 'ico-field-label', 'Add incident IDs or URLs'));
    const input = node('textarea', 'ico-input'); input.name = 'relatedIncidents'; input.rows = 3; input.maxLength = 20000; input.placeholder = '123456789, 987654321'; wrapper.append(input);
    editor.body.append(list, wrapper, node('p', 'ico-muted', 'Adding a summary also moves its related ICMs. The summary\'s saved Notes are appended once.'));
    function renderList() {
      const report = M.currentReport(currentDb, reportId);
      list.replaceChildren(...M.relatedEntries(report, incidentId).map(entry => {
        const row = node('div', 'ico-related-item');
        const link = node('a', 'ico-link', `#${entry.id}${entry.title ? ` · ${entry.title}` : ''}`); link.href = M.incidentUrl(entry.id); link.target = '_blank'; link.rel = 'noopener noreferrer';
        if (M.isIgnored(currentDb, entry.id)) link.append(node('span', 'ico-muted', ' (Ignored)'));
        const unlink = button('Unlink', 'ico-subtle'); unlink.setAttribute('aria-label', `Unlink incident ${entry.id}`);
        unlink.addEventListener('click', () => update('', [{ id: entry.id }])); row.append(link, unlink); return row;
      }));
      list.hidden = !list.childElementCount;
    }
    async function update(targetId, incidents) {
      if (busy) return;
      busy = true; editor.setBusy(true); editor.status.textContent = ''; editor.status.classList.remove('ico-error');
      try {
        currentDb = await onChange(linkPayload(currentDb, reportId, targetId, incidents));
        if (targetId) { input.value = ''; editor.markClean(); }
        renderList();
      } catch (error) { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); }
      finally { busy = false; editor.setBusy(false); }
    }
    editor.form.addEventListener('submit', event => {
      event.preventDefault();
      try { update(incidentId, M.parseIncidentIds(input.value).map(id => ({ id }))); }
      catch (error) { editor.status.textContent = error.message; editor.status.classList.add('ico-error'); }
    });
    renderList(); input.focus();
    return editor;
  }
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const link = node('a'); link.href = url; link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function copyReport(report, options = {}) {
    const output = M.exportReport(report, options);
    if (!output.count) throw new Error(options.afterIncident?.trim() ? 'No newly tracked incidents after this ICM.' : 'Add at least one incident to the report before exporting.');
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([output.html], { type: 'text/html' }), 'text/plain': new Blob([output.plain], { type: 'text/plain' }) })]);
    } else {
      let copied = false;
      const onCopy = event => { event.clipboardData.setData('text/html', output.html); event.clipboardData.setData('text/plain', output.plain); event.preventDefault(); copied = true; };
      document.addEventListener('copy', onCopy);
      try { document.execCommand('copy'); } finally { document.removeEventListener('copy', onCopy); }
      if (!copied) throw new Error('Copy is unavailable. Download HTML, open the file and copy its table into OneNote.');
    }
    return output;
  }
  globalThis.IcmOncallUI = { node, button, tagChip, renderTags, toast, openEditor, editReport, openLinkPicker, openRelatedIncidents, download, copyReport };
})();
