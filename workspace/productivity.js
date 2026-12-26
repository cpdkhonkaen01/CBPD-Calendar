const workspaceProductivity = (() => {
  const node = id => document.getElementById(id);
  const form = node('note-form'), editor = node('note-content'), noteList = node('note-list');
  const detail = node('note-detail'), browser = node('note-browser'), search = node('global-search');
  const results = node('global-search-results'), notificationForm = node('notification-form');
  const status = node('board-status');
  const labels = { notes: 'บันทึก', tasks: 'ภาระงาน', events: 'นัดหมายส่วนตัว', projects: 'โครงการ', group: 'ปฏิทินกลุ่มและไฟล์แนบ' };
  const noteKinds = { note: 'บันทึก', meeting: 'บันทึกการประชุม', sticky: 'โน้ตเตือนใจ' };
  const notifyKinds = { daily: 'สรุปรายวัน', weekly: 'สรุปรายสัปดาห์', deadline: 'กำหนดส่ง', overdue: 'เกินกำหนด',
    event: 'นัดหมาย', project: 'โครงการ', test: 'ทดสอบ', assigned: 'งานที่มอบหมาย' };
  const timestamp = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
  let generation = 0, noteRequest = 0, searchRequest = 0, notifyRequest = 0, taskPage = 0, notificationPage = 0;
  let autoTimer, searchTimer, edit, currentNote, directory, notificationSettingsLoaded = false;
  let writes = Promise.resolve();

  function el(tag, text, style) {
    const result = document.createElement(tag);
    if (text != null) result.textContent = text;
    if (style) result.className = style;
    return result;
  }

  function button(label, onClick) {
    const result = el('button', label);
    result.type = 'button';
    result.addEventListener('click', onClick);
    return result;
  }

  function actions(...items) {
    const row = el('div', null, 'account-actions');
    row.append(...items);
    return row;
  }

  function link(path, title) {
    const element = el('a', title);
    element.href = path;
    return element;
  }

  async function apply(control, command, data, after, message) {
    const stamp = generation;
    control.disabled = true;
    status.textContent = '';
    try {
      const result = await workspaceClient.call(command, data, true);
      if (stamp !== generation) return;
      await after(result);
      if (message && stamp === generation) status.textContent = message;
    } catch (error) {
      if (stamp === generation) status.textContent = error.message;
    } finally {
      control.disabled = false;
    }
  }

  function inline(block, value) {
    const regex = /(\*\*[^*]+\*\*|\*[^*]+\*)/g;
    let start = 0;
    for (const match of value.matchAll(regex)) {
      block.append(document.createTextNode(value.slice(start, match.index)));
      const bold = match[0].startsWith('**');
      block.append(el(bold ? 'strong' : 'em', match[0].slice(bold ? 2 : 1, bold ? -2 : -1)));
      start = match.index + match[0].length;
    }
    block.append(document.createTextNode(value.slice(start)));
  }

  function renderNoteText(target, value, checkChange) {
    target.replaceChildren();
    const lines = value.split('\n');
    let list;
    for (const [index, line] of lines.entries()) {
      const heading = /^#{1,3}\s+(.+)$/.exec(line);
      const bullet = /^-\s+(.+)$/.exec(line);
      const task = /^-\s+\[([ xX])\]\s*(.*)$/.exec(line);
      if (bullet) {
        if (!list) { list = el('ul'); target.append(list); }
        const entry = el('li');
        if (task) {
          const caption = el('label', null, 'checkbox');
          const checkbox = el('input');
          checkbox.type = 'checkbox';
          checkbox.checked = !!task[1].trim();
          checkbox.disabled = !checkChange;
          if (checkChange) checkbox.addEventListener('change', () => {
            const latest = editor.value.split('\n');
            latest[index] = '- [' + (checkbox.checked ? 'x' : ' ') + '] ' + task[2];
            editor.value = latest.join('\n');
            draftChanged();
          });
          const text = el('span');
          inline(text, task[2]);
          caption.append(checkbox, text);
          entry.append(caption);
        } else inline(entry, bullet[1]);
        list.append(entry);
      } else {
        list = undefined;
        const block = el(heading ? 'h4' : 'p');
        inline(block, heading?.[1] || line || '\u00a0');
        target.append(block);
      }
    }
  }

  function closeNoteEdit() {
    clearTimeout(autoTimer);
    edit = null;
    form.reset();
    form.hidden = true;
    for (const key of ['project_id', 'task_id']) form.elements.namedItem(key).replaceChildren(new Option('ไม่เชื่อม', ''));
    node('note-preview').replaceChildren();
    node('note-save-status').textContent = '';
    node('note-link-editor').open = false;
  }

  function collectNote() {
    const data = Object.fromEntries(new FormData(form));
    return { ...data, pinned: form.elements.namedItem('pinned').checked,
      tags: data.tags.split(',').map(tag => tag.trim()).filter(Boolean) };
  }

  function saveNote(explicit = false) {
    const draft = edit;
    if (!draft || (!explicit && !draft.updated_at)) return Promise.resolve(null);
    const stamp = generation, data = collectNote();
    if (!data.title.trim() || data.tags.length > 15 || data.tags.some(tag => tag.length > 40)) {
      node('note-save-status').textContent = 'กรุณากรอกชื่อ และใช้แท็กไม่เกิน 15 รายการ รายการละ 40 ตัวอักษร';
      return Promise.resolve(null);
    }
    const content = JSON.stringify(data);
    writes = writes.catch(() => {}).then(async () => {
      if (stamp !== generation || edit !== draft || draft.saved === content) return draft.savedNote;
      node('note-save-status').textContent = 'กำลังบันทึก…';
      try {
        const result = await workspaceClient.call(draft.updated_at ? 'note-update' : 'note-create',
          { ...data, id: draft.id, updated_at: draft.updated_at }, true);
        if (stamp !== generation || edit !== draft) return null;
        draft.saved = content;
        draft.updated_at = result.note.updated_at;
        draft.savedNote = result.note;
        node('note-save-status').textContent = 'บันทึกแล้ว';
        return result.note;
      } catch (error) {
        if (stamp === generation && edit === draft) node('note-save-status').textContent = error.message;
        return null;
      }
    });
    return writes;
  }

  function draftChanged() {
    renderNoteText(node('note-preview'), editor.value, true);
    clearTimeout(autoTimer);
    if (!edit) return;
    node('note-save-status').textContent = 'มีการแก้ไข';
    autoTimer = setTimeout(() => saveNote(), 900);
  }

  function openNoteEdit(note) {
    closeNoteEdit();
    edit = { id: note?.id || crypto.randomUUID(), updated_at: note?.updated_at, savedNote: note };
    const values = { title: note?.title, category: note?.category, tags: note?.tags?.join(', '),
      content: note?.content, color: note?.color || 'green', kind: note?.kind || 'note' };
    for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value || '';
    form.elements.namedItem('pinned').checked = !!note?.pinned;
    for (const [key, selected] of Object.entries({ project_id: note?.project_id, task_id: note?.task_id })) {
      if (selected) form.elements.namedItem(key).add(new Option('รายการที่เชื่อมไว้', selected, true, true));
    }
    edit.saved = note ? JSON.stringify(collectNote()) : null;
    renderNoteText(node('note-preview'), editor.value, true);
    form.hidden = false;
    form.elements.namedItem('title').focus();
  }

  async function loadNoteLinks() {
    const draft = edit, stamp = generation;
    if (!draft || draft.linksLoaded) return;
    try {
      const [tasks, projects] = await Promise.all([
        workspaceClient.call('tasks', {}, true), workspaceClient.call('project-list', {}, true),
      ]);
      if (stamp !== generation || edit !== draft) return;
      for (const [key, rows] of Object.entries({ task_id: tasks.tasks, project_id: projects.items })) {
        const select = form.elements.namedItem(key), old = select.value;
        select.replaceChildren(new Option('ไม่เชื่อม', ''), ...rows.map(item => new Option(item.title, item.id)));
        if (old && !rows.some(item => item.id === old)) select.add(new Option('รายการที่เชื่อมไว้', old));
        select.value = old;
      }
      draft.linksLoaded = true;
    } catch (error) {
      if (stamp === generation && edit === draft) node('note-save-status').textContent = error.message;
    }
  }

  async function browseNotes(reset = true) {
    if (reset) taskPage = 0;
    const stamp = ++noteRequest;
    currentNote = null;
    closeNoteEdit();
    detail.hidden = true;
    detail.replaceChildren();
    browser.hidden = false;
    node('note-add').hidden = false;
    noteList.replaceChildren(el('p', 'กำลังโหลดบันทึก…'));
    try {
      const response = await workspaceClient.call('note-list', { page: taskPage, pinned: node('note-pinned-only').checked }, true);
      if (stamp !== noteRequest || node('notes-panel').hidden) return;
      noteList.className = node('note-view').value === 'card' ? 'project-cards' : '';
      noteList.replaceChildren(...response.notes.map(note => {
        const box = el('article', null, 'project-row note-card note-' + note.color);
        const title = button(note.title, () => noteDetail(note.id));
        title.className = 'project-title';
        box.append(title, el('p', [note.pinned && 'ปักหมุด', noteKinds[note.kind], note.category,
          note.owner_id === response.person ? '' : 'แชร์กับฉัน'].filter(Boolean).join(' · ')),
        el('p', note.content.slice(0, 120), 'note-excerpt'));
        return box;
      }));
      if (!noteList.childElementCount) noteList.append(el('p', 'ยังไม่มีบันทึกในรายการนี้'));
      node('note-prev').hidden = taskPage === 0;
      node('note-next').hidden = !response.hasMore;
    } catch (error) {
      if (stamp === noteRequest) noteList.replaceChildren(el('p', error.message), button('ลองอีกครั้ง', () => browseNotes(false)));
    }
  }

  function memberTools(note, shares) {
    const group = el('div', null, 'project-block');
    const select = el('select');
    select.setAttribute('aria-label', 'เจ้าหน้าที่ที่ต้องการแชร์');
    const chosen = new Set(shares.map(item => item.person_id));
    select.append(new Option('เลือกผู้รับ', ''), ...directory.filter(person => person.id !== note.owner_id && !chosen.has(person.id))
      .map(person => new Option(person.display_name, person.id)));
    const share = button('แชร์บันทึก', () => {
      if (!select.value) return;
      apply(share, 'note-share', { id: note.id, person_id: select.value }, () => noteDetail(note.id), 'แชร์บันทึกแล้ว');
    });
    group.append(el('h4', 'แชร์เฉพาะบุคคล'), actions(select, share));
    for (const person of directory.filter(person => chosen.has(person.id))) {
      const remove = button('ยกเลิกการแชร์', () => apply(remove, 'note-unshare', { id: note.id, person_id: person.id },
        () => noteDetail(note.id), 'ยกเลิกการแชร์แล้ว'));
      group.append(actions(el('span', person.display_name), remove));
    }
    return group;
  }

  async function noteDetail(id) {
    const stamp = ++noteRequest;
    closeNoteEdit();
    browser.hidden = true;
    node('note-add').hidden = true;
    detail.hidden = false;
    detail.replaceChildren(el('p', 'กำลังเปิดบันทึก…'));
    try {
      const data = await workspaceClient.call('note-detail', { id }, true);
      if (stamp !== noteRequest || node('notes-panel').hidden) return;
      currentNote = data.note;
      const note = data.note, text = el('div', null, 'rendered-note');
      renderNoteText(text, note.content);
      const back = button('กลับไปยังบันทึก', () => browseNotes(false));
      detail.replaceChildren(back, el('h3', note.title), el('p', [noteKinds[note.kind], note.category, note.tags.join(', ')].filter(Boolean).join(' · ')));
      if (data.owned) {
        const remove = button('ลบบันทึก', () => {
          if (confirm('ลบบันทึกนี้หรือไม่?')) apply(remove, 'note-archive', { id }, browseNotes, 'ลบบันทึกแล้ว');
        });
        const task = button(note.task_id ? 'เปิดภาระงาน' : 'สร้างภาระงานจากบันทึก', () => {
          if (note.task_id) openTask(note.task_id);
          else apply(task, 'note-to-task', { id, task_id: crypto.randomUUID() }, ({ task }) => openTask(task), 'สร้างภาระงานแล้ว');
        });
        detail.append(actions(button('แก้ไขบันทึก', () => openNoteEdit(currentNote)), task, remove));
        if (note.project_id) detail.append(button('เปิดโครงการ', () => workspaceBoard.viewProject(note.project_id)));
      }
      detail.append(text);
      if (data.owned) {
        if (!directory) {
          const staff = await workspaceClient.call('directory');
          if (stamp !== noteRequest) return;
          directory = staff.people;
        }
        detail.append(memberTools(note, data.shared));
      }
    } catch (error) {
      if (stamp === noteRequest) detail.replaceChildren(el('p', error.message), button('กลับไปยังบันทึก', browseNotes));
    }
  }

  function openTask(id) {
    return workspaceBoard.openTask(id).catch(error => { status.textContent = error.message; });
  }

  function hideSearch() {
    ++searchRequest;
    clearTimeout(searchTimer);
    results.hidden = true;
    results.replaceChildren();
  }

  async function globalSearch() {
    const value = search.value.trim();
    if (value.length < 2) { hideSearch(); return; }
    const stamp = ++searchRequest;
    results.hidden = false;
    results.replaceChildren(el('p', 'กำลังค้นหา…'));
    try {
      const response = await workspaceClient.call('global-search', { query: value }, true);
      if (stamp !== searchRequest) return;
      results.replaceChildren(actions(el('strong', 'ผลการค้นหา'), button('ปิดผลค้นหา', hideSearch)));
      let found = false;
      for (const [section, heading] of Object.entries(labels)) {
        const hits = response[section] || [];
        if (!hits.length) continue;
        found = true;
        const list = el('ul', null, 'workspace-list');
        for (const row of hits) {
          const item = el('li');
          const open = {
            notes: () => workspaceBoard.viewNote(row.id),
            tasks: () => openTask(row.id),
            events: () => workspaceBoard.viewDate(row.starts_on, 'personal', row.title),
            projects: () => workspaceBoard.viewProject(row.id),
          };
          item.append(section === 'group'
            ? link('/?' + new URLSearchParams({ appointment: row.id, date: row.start_date }), row.title)
            : button(row.title, open[section]));
          if (row.matched_file) item.append(el('p', row.matched_file));
          list.append(item);
        }
        results.append(el('h4', heading), list);
      }
      if (!found) results.append(el('p', 'ไม่พบผลการค้นหา'));
    } catch (error) {
      if (stamp === searchRequest) results.replaceChildren(el('p', error.message));
    }
  }

  function setBadge(count) {
    node('notification-count').textContent = count ? '(' + (count >= 100 ? '99+' : count) + ')' : '';
  }

  async function refreshBadge() {
    const stamp = generation;
    try {
      const data = await workspaceClient.call('notification-list', { unread: true }, true);
      if (stamp === generation) setBadge(data.unread);
    } catch { /* The notifications page can retry separately. */ }
  }

  function openNotice(item) {
    if (['overdue', 'deadline'].includes(item.kind)) return openTask(item.target_id);
    if (item.kind === 'project') return workspaceBoard.viewProject(item.target_id);
    if (item.kind === 'event') return workspaceBoard.viewDate(item.target_day, 'personal', item.summary || '');
    if (item.kind === 'assigned') return workspaceBoard.viewTeam(item.target_id);
    if (item.kind === 'test') return loadNotifications(false);
    document.getElementById('nav-dashboard').click();
  }

  function notificationRow(item) {
    const li = el('li');
    const open = button(item.title, () => apply(open, 'notification-read', { id: item.id }, () => {
      refreshBadge();
      openNotice(item);
    }));
    if (item.read_at) open.classList.add('notice-read');
    li.append(open, el('p', [notifyKinds[item.kind], item.summary, timestamp.format(new Date(item.created_at))].filter(Boolean).join(' · ')));
    const read = button(item.read_at ? 'ทำเครื่องหมายยังไม่อ่าน' : 'ทำเครื่องหมายอ่านแล้ว', () =>
      apply(read, 'notification-read', { id: item.id, unread: !!item.read_at }, () => loadNotifications(false)));
    const later = button('เตือนอีกครั้งใน 1 ชม.', () =>
      apply(later, 'notification-snooze', { id: item.id, minutes: 60 }, () => loadNotifications(false), 'เลื่อนการแจ้งเตือนแล้ว'));
    const remove = button('ลบ', () => {
      if (confirm('ลบการแจ้งเตือนนี้หรือไม่?')) apply(remove, 'notification-delete', { id: item.id }, () => loadNotifications(false));
    });
    li.append(actions(read, later, remove));
    return li;
  }

  async function loadNotifications(reset = true) {
    if (reset) notificationPage = 0;
    const stamp = ++notifyRequest, list = node('notification-list');
    list.replaceChildren(el('li', 'กำลังโหลดการแจ้งเตือน…'));
    try {
      const data = await workspaceClient.call('notification-list', { page: notificationPage, kind: node('notification-kind').value,
        unread: node('notification-unread').checked }, true);
      if (stamp !== notifyRequest || node('notifications-panel').hidden) return;
      setBadge(data.unread);
      if (!data.items.length && notificationPage > 0) { notificationPage--; return await loadNotifications(false); }
      list.replaceChildren(...data.items.map(notificationRow));
      if (!list.childElementCount) list.append(el('li', 'ไม่มีการแจ้งเตือนในรายการนี้'));
      node('notification-prev').hidden = notificationPage === 0;
      node('notification-next').hidden = !data.hasMore;
    } catch (error) {
      if (stamp === notifyRequest) list.replaceChildren(el('li', error.message));
    }
  }

  async function loadSettings() {
    const stamp = generation;
    try {
      const { preferences } = await workspaceClient.call('notification-preferences', {}, true);
      if (stamp !== generation) return;
      for (const field of notificationForm.elements) {
        if (field.type === 'checkbox') field.checked = !!preferences[field.name];
        else if (field.name) field.value = preferences[field.name] == null ? '' :
          (field.type === 'time' ? preferences[field.name].slice(0, 5) : preferences[field.name]);
      }
      notificationSettingsLoaded = true;
    } catch (error) {
      if (stamp === generation) status.textContent = error.message;
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    clearTimeout(autoTimer);
    const draft = edit, submit = event.submitter;
    submit.disabled = true;
    try {
      const saved = await saveNote(true);
      if (saved && draft === edit) await noteDetail(saved.id);
    } finally { submit.disabled = false; }
  });
  form.addEventListener('input', draftChanged);
  node('note-link-editor').addEventListener('toggle', event => { if (event.target.open) loadNoteLinks(); });
  node('note-cancel').addEventListener('click', async () => {
    const draft = edit;
    if (!draft) return;
    if (draft.updated_at && draft.saved !== JSON.stringify(collectNote())) {
      if (!await saveNote() && !confirm('บันทึกการแก้ไขล่าสุดไม่สำเร็จ ต้องการปิดตัวแก้ไขหรือไม่?')) return;
    } else if (!draft.updated_at && editor.value.trim() && !confirm('ปิดบันทึกที่ยังไม่ได้บันทึกหรือไม่?')) return;
    if (draft !== edit) return;
    if (draft.updated_at) noteDetail(draft.id);
    else closeNoteEdit();
  });
  node('note-add').addEventListener('click', () => openNoteEdit());
  node('note-view').addEventListener('change', () => browseNotes(false));
  node('note-pinned-only').addEventListener('change', () => browseNotes());
  node('note-prev').addEventListener('click', () => { taskPage--; browseNotes(false); });
  node('note-next').addEventListener('click', () => { taskPage++; browseNotes(false); });
  for (const control of document.querySelectorAll('[data-note-format]')) {
    control.addEventListener('click', () => {
      let start = editor.selectionStart, end = editor.selectionEnd;
      let selected = editor.value.slice(start, end);
      const mode = control.dataset.noteFormat;
      if (mode === 'bold' || mode === 'italic') {
        const marker = mode === 'bold' ? '**' : '*';
        editor.setRangeText(marker + selected + marker, start, end, 'select');
      } else {
        start = editor.value.lastIndexOf('\n', start - 1) + 1;
        const lineEnd = editor.value.indexOf('\n', end);
        end = lineEnd < 0 ? editor.value.length : lineEnd;
        selected = editor.value.slice(start, end);
        const prefix = { heading: '## ', list: '- ', check: '- [ ] ' }[mode];
        editor.setRangeText(selected.split('\n').map(line => prefix + line).join('\n'), start, end, 'end');
      }
      editor.focus();
      draftChanged();
    });
  }
  node('global-search-form').addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchTimer); globalSearch(); });
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    ++searchRequest;
    searchTimer = setTimeout(globalSearch, 350);
  });
  for (const control of document.querySelectorAll('[data-quick-add]')) control.addEventListener('click', () => {
    node('workspace-quick-add').open = false;
    workspaceBoard.addNew(control.dataset.quickAdd);
  });
  node('notification-settings').addEventListener('toggle', event => {
    if (event.target.open && !notificationSettingsLoaded) loadSettings();
  });
  notificationForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!notificationSettingsLoaded) return;
    const preferences = Object.fromEntries(new FormData(notificationForm));
    for (const field of notificationForm.elements) if (field.type === 'checkbox') preferences[field.name] = field.checked;
    preferences.digest_hour = Number(preferences.digest_hour);
    preferences.event_lead = Number(preferences.event_lead);
    apply(event.submitter, 'notification-save', preferences, () => {}, 'บันทึกการตั้งค่าแล้ว');
  });
  const test = node('notification-test');
  test.addEventListener('click', () => apply(test, 'notification-test', {}, () => loadNotifications(), 'สร้างการแจ้งเตือนทดสอบแล้ว'));
  const readAll = node('notification-read-all');
  readAll.addEventListener('click', () => apply(readAll, 'notification-read-all', {}, () => loadNotifications()));
  for (const id of ['notification-kind', 'notification-unread']) node(id).addEventListener('change', () => loadNotifications());
  node('notification-refresh').addEventListener('click', () => loadNotifications());
  node('notification-prev').addEventListener('click', () => { notificationPage--; loadNotifications(false); });
  node('notification-next').addEventListener('click', () => { notificationPage++; loadNotifications(false); });

  return {
    browseNotes, noteDetail, loadNotifications, refreshBadge, hideSearch,
    clear() {
      ++generation;
      ++noteRequest;
      ++notifyRequest;
      hideSearch();
      closeNoteEdit();
      directory = currentNote = null;
      notificationSettingsLoaded = false;
      search.value = '';
      node('notification-settings').open = false;
      node('workspace-quick-add').open = false;
      notificationForm.reset();
      setBadge(0);
      for (const id of ['note-list', 'note-detail', 'notification-list']) node(id).replaceChildren();
    },
  };
})();
