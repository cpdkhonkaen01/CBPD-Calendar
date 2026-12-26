const workspaceBoard = (() => {
  const byId = id => document.getElementById(id);
  const taskForm = byId('task-form');
  const filter = byId('task-filter');
  const taskView = byId('task-view');
  const priorityFilter = byId('task-priority-filter');
  const status = byId('board-status');
  const statusLabels = {
    todo: 'รอดำเนินการ', doing: 'กำลังดำเนินการ', review: 'รอตรวจ', done: 'เสร็จแล้ว',
    on_hold: 'พักไว้', cancelled: 'ยกเลิก',
  };
  const priorityLabels = { low: 'ต่ำ', normal: 'ปกติ', high: 'สูง', urgent: 'เร่งด่วน' };
  const dateFormat = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });
  let revision = 0;
  let taskRequest = 0;
  let page = 0;
  let group;
  let agendaMode = 'week';
  let editId;
  let draftId;

  for (const [value, text] of Object.entries(statusLabels)) byId('task-status').add(new Option(text, value));
  for (const [value, text] of Object.entries(priorityLabels)) {
    byId('task-priority').add(new Option(text, value));
    priorityFilter.add(new Option(text, value));
  }

  function dateLabel(value) {
    return dateFormat.format(new Date(value + 'T00:00:00Z'));
  }

  function emptyLine(text) {
    const row = document.createElement('li');
    row.textContent = text;
    return row;
  }

  function renderAgenda() {
    const heading = byId('agenda-heading');
    const list = byId('agenda-list');
    heading.textContent = {
      week: 'งานกลุ่มของฉันใน 7 วัน',
      today: 'งานกลุ่มของฉันวันนี้',
      tomorrow: 'งานกลุ่มของฉันพรุ่งนี้',
    }[agendaMode];
    if (!group) return;
    const day = group[agendaMode];
    const items = group.appointments.filter(item => !day || (item.start_date <= day && item.end_date >= day));
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = '/?' + new URLSearchParams({ appointment: item.id, date: item.start_date });
      link.textContent = item.title;
      const dates = item.start_date === item.end_date ? dateLabel(item.start_date) :
        dateLabel(item.start_date) + ' – ' + dateLabel(item.end_date);
      const time = item.start_time?.startsWith('00:00') && item.end_time?.startsWith('23:59') ? 'ทั้งวัน' :
        [item.start_time?.slice(0, 5), item.end_time?.slice(0, 5)].filter(Boolean).join('–');
      const details = document.createElement('p');
      details.textContent = [dates, time, item.location].filter(Boolean).join(' · ');
      row.append(link, details);
      list.append(row);
    }
    if (!items.length) list.append(emptyLine('ไม่มีงานกลุ่มในช่วงนี้'));
  }

  async function loadDashboard() {
    const current = revision;
    try {
      const data = await workspaceClient.call('dashboard', {}, true);
      if (current !== revision) return;
      group = data.group;
      for (const [name, value] of Object.entries({
        today: group.today_count, tomorrow: group.tomorrow_count,
        open: data.counts.open, overdue: data.counts.overdue, done: data.counts.done,
      })) {
        byId('count-' + name).textContent = value;
      }
      renderAgenda();
    } catch (error) {
      if (current === revision) status.textContent = error.message;
    }
  }

  function closeForm() {
    taskForm.hidden = true;
    taskForm.reset();
    editId = draftId = undefined;
  }

  function showForm(task) {
    closeForm();
    editId = task?.id;
    draftId = task?.id || crypto.randomUUID();
    byId('task-form-title').textContent = task ? 'แก้ไขงานส่วนตัว' : 'เพิ่มงานส่วนตัว';
    byId('task-title').value = task?.title || '';
    byId('task-notes').value = task?.notes || '';
    byId('task-due').value = task?.due_on || '';
    byId('task-status').value = task?.status || 'todo';
    byId('task-priority').value = task?.priority || 'normal';
    taskForm.hidden = false;
    byId('task-title').focus();
  }

  async function moveTask(task, nextStatus) {
    if (task.status === nextStatus) return;
    const current = revision;
    try {
      await workspaceClient.call('task-status', { id: task.id, from: task.status, status: nextStatus }, true);
      if (current !== revision) return;
      status.textContent = 'อัปเดตสถานะงานแล้ว';
      await Promise.all([loadTasks(), loadDashboard()]);
    } catch (error) {
      if (current !== revision) return;
      status.textContent = error.message;
      await loadTasks();
    }
  }

  function taskRow(task, kanban = false) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    title.textContent = task.title;
    const details = document.createElement('p');
    details.textContent = [
      statusLabels[task.status], priorityLabels[task.priority],
      task.due_on ? 'ครบกำหนด ' + dateLabel(task.due_on) : 'ไม่ระบุวันครบกำหนด',
    ].join(' · ');
    item.append(title, details);
    if (task.notes) {
      const notes = document.createElement('p');
      notes.textContent = task.notes;
      item.append(notes);
    }
    const actions = document.createElement('div');
    actions.className = 'account-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.textContent = 'แก้ไข';
    edit.addEventListener('click', () => showForm(task));
    const archive = document.createElement('button');
    archive.type = 'button';
    archive.textContent = 'ลบงาน';
    archive.addEventListener('click', async () => {
      if (!window.confirm('ลบงาน “' + task.title + '” ออกจากรายการหรือไม่?')) return;
      archive.disabled = true;
      const current = revision;
      try {
        await workspaceClient.call('task-archive', { id: task.id }, true);
        if (current !== revision) return;
        if (editId === task.id) closeForm();
        status.textContent = 'ลบงานแล้ว';
        await Promise.all([loadTasks(), loadDashboard()]);
      } catch (error) {
        if (current === revision) status.textContent = error.message;
      } finally {
        archive.disabled = false;
      }
    });
    actions.append(edit, archive);
    if (kanban) {
      item.draggable = true;
      item.addEventListener('dragstart', event => event.dataTransfer.setData('workspace/task', task.id));
      const move = document.createElement('select');
      move.setAttribute('aria-label', 'สถานะของ ' + task.title);
      for (const [value, text] of Object.entries(statusLabels)) move.add(new Option(text, value));
      move.value = task.status;
      move.addEventListener('change', () => { move.disabled = true; moveTask(task, move.value); });
      actions.append(move);
    }
    item.append(actions);
    return item;
  }

  async function loadTasks() {
    const sequence = ++taskRequest;
    const list = byId('task-list');
    const board = byId('task-kanban');
    const kanban = taskView.value === 'kanban';
    const previous = byId('task-previous');
    const next = byId('task-next');
    previous.hidden = next.hidden = true;
    list.replaceChildren(emptyLine('กำลังโหลดภาระงาน…'));
    list.hidden = false;
    board.hidden = true;
    board.replaceChildren();
    try {
      const data = await workspaceClient.call('tasks', { filter: filter.value, priority: priorityFilter.value, page }, true);
      if (sequence !== taskRequest) return;
      if (!data.tasks.length && page > 0) {
        page--;
        return await loadTasks();
      }
      if (kanban && data.tasks.length) {
        for (const [value, label] of Object.entries(statusLabels)) {
          const lane = document.createElement('section');
          lane.className = 'kanban-lane';
          const heading = document.createElement('h3');
          heading.textContent = label;
          const column = document.createElement('ul');
          column.className = 'workspace-list';
          column.append(...data.tasks.filter(task => task.status === value).map(task => taskRow(task, true)));
          lane.append(heading, column);
          board.append(lane);
          lane.addEventListener('dragover', event => {
            if (event.dataTransfer.types.includes('workspace/task')) event.preventDefault();
          });
          lane.addEventListener('drop', event => {
            event.preventDefault();
            const task = data.tasks.find(task => task.id === event.dataTransfer.getData('workspace/task'));
            if (task) moveTask(task, value);
          });
        }
        list.hidden = true;
        board.hidden = false;
      } else list.replaceChildren(...(data.tasks.length ? data.tasks.map(task => taskRow(task)) : [emptyLine('ไม่มีงานในรายการนี้')]));
      previous.hidden = page === 0;
      next.hidden = !data.hasMore;
    } catch (error) {
      if (sequence !== taskRequest) return;
      status.textContent = error.message;
      list.replaceChildren();
    }
  }

  function switchPanel(panel) {
    for (const name of ['dashboard', 'tasks', 'calendar', 'planner', 'projects', 'notes', 'notifications', 'team', 'performance']) {
      byId(name + '-panel').hidden = name !== panel;
      byId('nav-' + name).setAttribute('aria-pressed', String(name === panel));
    }
    status.textContent = '';
    workspaceProductivity.hideSearch();
  }

  function showTasks(mode = filter.value) {
    filter.value = mode;
    page = 0;
    switchPanel('tasks');
    return loadTasks();
  }

  taskForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!draftId) return;
    const current = revision;
    const button = byId('task-save');
    button.disabled = true;
    try {
      await workspaceClient.call(editId ? 'task-update' : 'task-create', {
        id: draftId,
        title: byId('task-title').value,
        notes: byId('task-notes').value,
        due_on: byId('task-due').value || null,
        status: byId('task-status').value,
        priority: byId('task-priority').value,
      }, true);
      if (current !== revision) return;
      closeForm();
      status.textContent = 'บันทึกงานแล้ว';
      await Promise.all([loadTasks(), loadDashboard()]);
    } catch (error) {
      if (current === revision) status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  byId('nav-dashboard').addEventListener('click', () => { switchPanel('dashboard'); loadDashboard(); });
  byId('nav-tasks').addEventListener('click', () => showTasks());
  byId('nav-calendar').addEventListener('click', () => {
    switchPanel('calendar');
    workspaceAgenda.loadCalendar();
  });
  byId('nav-planner').addEventListener('click', () => {
    switchPanel('planner');
    workspaceAgenda.loadPlanner();
  });
  byId('nav-projects').addEventListener('click', () => {
    switchPanel('projects');
    workspaceProjects.browse();
  });
  byId('nav-notes').addEventListener('click', () => {
    switchPanel('notes');
    workspaceProductivity.browseNotes();
  });
  byId('nav-notifications').addEventListener('click', () => {
    switchPanel('notifications');
    workspaceProductivity.loadNotifications();
  });
  byId('nav-team').addEventListener('click', () => { switchPanel('team'); workspaceTeam.browse(); });
  byId('nav-performance').addEventListener('click', () => { switchPanel('performance'); workspaceTeam.loadReport(); });
  byId('task-add').addEventListener('click', () => showForm());
  byId('task-cancel').addEventListener('click', closeForm);
  filter.addEventListener('change', () => showTasks());
  priorityFilter.addEventListener('change', () => showTasks());
  taskView.addEventListener('change', loadTasks);
  byId('task-previous').addEventListener('click', () => { page--; loadTasks(); });
  byId('task-next').addEventListener('click', () => { page++; loadTasks(); });
  for (const button of document.querySelectorAll('[data-agenda]')) {
    button.addEventListener('click', () => { agendaMode = button.dataset.agenda; renderAgenda(); });
  }
  for (const button of document.querySelectorAll('[data-task-filter]')) {
    button.addEventListener('click', () => showTasks(button.dataset.taskFilter));
  }

  function clear() {
    revision++;
    taskRequest++;
    group = undefined;
    agendaMode = 'week';
    page = 0;
    filter.value = 'all';
    taskView.value = 'list';
    priorityFilter.value = '';
    closeForm();
    byId('task-list').replaceChildren();
    byId('task-kanban').replaceChildren();
    byId('task-kanban').hidden = true;
    byId('agenda-list').replaceChildren();
    for (const name of ['today', 'tomorrow', 'open', 'overdue', 'done']) byId('count-' + name).textContent = '—';
    workspaceAgenda.clear();
    workspaceProjects.clear();
    workspaceProductivity.clear();
    workspaceTeam.clear();
    switchPanel('dashboard');
    renderAgenda();
  }

  function open(profile) {
    clear();
    workspaceAgenda.setAdmin(profile.role === 'admin');
    workspaceProductivity.refreshBadge();
    byId('agenda-list').replaceChildren(emptyLine('กำลังโหลดงานกลุ่ม…'));
    return loadDashboard();
  }

  return { open, clear,
    viewTeam: id => { switchPanel('team'); workspaceTeam.detail(id); },
    viewNote: id => { switchPanel('notes'); workspaceProductivity.noteDetail(id); },
    viewDate: (day, source, title) => {
      switchPanel('calendar');
      workspaceAgenda.focusDay(day, source, title);
    },
    addNew: panel => {
      switchPanel(panel);
      if (panel === 'calendar') { workspaceAgenda.loadCalendar(); byId('event-add').click(); }
      if (panel === 'tasks') { loadTasks(); showForm(); }
      if (panel === 'projects') { workspaceProjects.browse(); byId('project-add').click(); }
      if (panel === 'notes') { workspaceProductivity.browseNotes(); byId('note-add').click(); }
    },
    viewProject: id => {
    switchPanel('projects');
    workspaceProjects.detail(id);
  }, openTask: async id => {
    const current = revision;
    await showTasks('all');
    if (current !== revision) return;
    const { task } = await workspaceClient.call('task-detail', { id }, true);
    if (current === revision && !byId('tasks-panel').hidden) showForm(task);
  } };
})();
