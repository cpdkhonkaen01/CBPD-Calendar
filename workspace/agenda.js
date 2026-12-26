const workspaceAgenda = (() => {
  const node = id => document.getElementById(id);
  const calendarDay = node('calendar-day');
  const planDay = node('plan-day');
  const eventForm = node('event-form');
  const planForm = node('plan-form');
  const holidayForm = node('holiday-form');
  const status = node('board-status');
  const thaiDate = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'UTC' });
  const bangkok = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Bangkok',
  });
  const today = () => bangkok.format(new Date());
  const date = value => new Date(value + 'T00:00:00Z');
  const shift = (value, count) => new Date(date(value).getTime() + count * 86400000).toISOString().slice(0, 10);
  const view = () => node('calendar-view').value;
  const label = { personal: 'ส่วนตัว', group: 'งานกลุ่ม', task: 'กำหนดส่ง', holiday: 'วันหยุด', project: 'กิจกรรมโครงการ' };
  const time = value => value?.slice(0, 5) || '';
  const active = name => !node(name + '-panel').hidden;
  let calendarRows = [], planRows = [], eventDraft, planDraft, calendarRequest = 0, planRequest = 0;
  let generation = 0, taskPage = 0, taskRequest = 0, admin = false, truncated = false;

  function element(tag, text, className) {
    const result = document.createElement(tag);
    if (text) result.textContent = text;
    if (className) result.className = className;
    return result;
  }

  function button(text, run) {
    const result = element('button', text);
    result.type = 'button';
    result.addEventListener('click', run);
    return result;
  }

  function setFields(form, values) {
    for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value ?? '';
  }

  async function mutate(control, action, data, after, success) {
    const stamp = generation;
    control.disabled = true;
    status.textContent = '';
    try {
      await workspaceClient.call(action, data, true);
      if (stamp !== generation) return;
      await after();
      if (stamp === generation) status.textContent = success;
    } catch (error) {
      if (stamp === generation) status.textContent = error.message;
    } finally {
      control.disabled = false;
    }
  }

  function rows(data) {
    return [
      ...data.personal.map(item => ({ ...item, source: 'personal', start: item.occurrence_start, end: item.occurrence_end })),
      ...data.group.map(item => ({ ...item, source: 'group', start: item.start_date, end: item.end_date })),
      ...data.tasks.map(item => ({ ...item, source: 'task', start: item.due_on, end: item.due_on })),
      ...(data.assigned || []).map(item => ({ ...item, source: 'task', assigned: true, start: item.due_on, end: item.due_on })),
      ...data.holidays.map(item => ({ ...item, source: 'holiday', start: item.holiday_on, end: item.holiday_on })),
      ...(data.projects || []).map(item => ({ ...item, source: 'project', start: item.starts_on, end: item.ends_on })),
    ].sort((a, b) => a.start.localeCompare(b.start) ||
      time(a.start_time).localeCompare(time(b.start_time)) || a.title.localeCompare(b.title, 'th'));
  }

  function span() {
    const value = calendarDay.value || today();
    if (view() === 'month') {
      const first = value.slice(0, 8) + '01';
      const monday = shift(first, -((date(first).getUTCDay() + 6) % 7));
      return { from: monday, to: shift(monday, 41) };
    }
    if (view() === 'week') {
      const monday = shift(value, -((date(value).getUTCDay() + 6) % 7));
      return { from: monday, to: shift(monday, 6) };
    }
    return { from: value, to: shift(value, view() === 'agenda' ? 29 : 0) };
  }

  function eventLabel(item) {
    if (item.source === 'task') {
      return (item.start < today() && !['done', 'cancelled'].includes(item.status)) ? 'เกินกำหนด' : label.task;
    }
    return label[item.source];
  }

  function calendarItem(item, compact = false) {
    const listItem = element('li', '', 'agenda-entry ' + item.source);
    if (eventLabel(item) === 'เกินกำหนด') listItem.classList.add('late');
    let title;
    if (item.source === 'group') {
      title = element('a', item.title);
      title.href = '/?' + new URLSearchParams({ appointment: item.id, date: item.start_date });
    } else if (item.source === 'task') {
      title = button(item.title, () => {
        if (item.assigned) workspaceBoard.viewTeam(item.id);
        else workspaceBoard.openTask(item.id).catch(error => { status.textContent = error.message; });
      });
    } else if (item.source === 'project') {
      title = button(item.title, () => workspaceBoard.viewProject(item.project_id));
    } else if (item.source === 'personal') {
      title = button(item.title, () => {
        if (!active('calendar')) {
          document.querySelector('#nav-calendar').click();
          calendarDay.value = item.start;
          loadCalendar();
        }
        showEvent(item);
      });
      if (item.repeat_rule === 'none') {
        listItem.draggable = true;
        listItem.addEventListener('dragstart', event => event.dataTransfer.setData('workspace/event', item.id));
      }
    } else {
      title = element('strong', item.title);
    }
    listItem.append(title);
    if (!compact) {
      const hours = [time(item.start_time), time(item.end_time)].filter(Boolean).join('–');
      listItem.append(element('p', [eventLabel(item), hours, item.location, item.category, item.project_title].filter(Boolean).join(' · ')));
      if (item.source === 'personal' && item.notes) listItem.append(element('p', item.notes));
      if (item.source === 'holiday' && admin && active('calendar')) {
        listItem.append(button('จัดการวันหยุด', () => {
          node('holidays-admin').open = true;
          setFields(holidayForm, { holiday_on: item.holiday_on, title: item.title });
          holidayForm.elements.namedItem('title').focus();
        }));
      }
    }
    return listItem;
  }

  function visibleRows() {
    const search = node('calendar-search').value.trim().toLocaleLowerCase('th');
    const source = node('calendar-source').value;
    return calendarRows.filter(item => (source === 'all' || item.source === source) &&
      [item.title, item.location, item.category, item.notes].some(value => (value || '').toLocaleLowerCase('th').includes(search)));
  }

  function renderCalendar() {
    const container = node('calendar-content');
    const items = visibleRows();
    const { from, to } = span();
    const grid = element('div', '', view() === 'month' || view() === 'week' ? 'agenda-grid' : 'agenda-days');
    if (truncated) container.replaceChildren(element('p', 'ช่วงนี้มีรายการจำนวนมาก เลือกมุมมองวันเพื่อดูครบ'));
    else container.replaceChildren();
    const compact = view() === 'month' || view() === 'week';
    for (let day = from; day <= to; day = shift(day, 1)) {
      const entries = items.filter(item => item.start <= day && item.end >= day);
      if (view() === 'agenda' && !entries.length) continue;
      const cell = element('div', '', 'agenda-day');
      if (day === today()) cell.classList.add('today');
      if (view() === 'month' && day.slice(0, 7) !== calendarDay.value.slice(0, 7)) cell.classList.add('other-month');
      const caption = compact ? date(day).getUTCDate() : thaiDate.format(date(day));
      const title = button(String(caption), () => {
        if (!compact) return;
        calendarDay.value = day;
        node('calendar-view').value = 'day';
        loadCalendar();
      });
      title.setAttribute('aria-label', thaiDate.format(date(day)));
      if (compact) cell.append(title);
      else cell.append(element('h3', String(caption)));
      const list = element('ul', '', compact ? 'agenda-compact' : 'workspace-list');
      for (const item of compact ? entries.slice(0, 3) : entries) list.append(calendarItem(item, compact));
      if (compact && entries.length > 3) list.append(element('li', 'อีก ' + (entries.length - 3) + ' รายการ'));
      if (!compact && !entries.length) list.append(element('li', 'ไม่มีรายการในวันนี้'));
      cell.append(list);
      if (compact) {
        cell.addEventListener('dragover', event => {
          if (event.dataTransfer.types.includes('workspace/event')) event.preventDefault();
        });
        cell.addEventListener('drop', event => {
          event.preventDefault();
          const id = event.dataTransfer.getData('workspace/event');
          const item = calendarRows.find(row => row.source === 'personal' && row.id === id && row.repeat_rule === 'none');
          if (!item || item.starts_on === day) return;
          const duration = Math.round((date(item.ends_on) - date(item.starts_on)) / 86400000);
          showEvent({ ...item, starts_on: day, ends_on: shift(day, duration) });
        });
      }
      grid.append(cell);
    }
    container.append(grid);
    if (!grid.childElementCount) container.append(element('p', 'ไม่มีรายการในช่วงที่เลือก'));
  }

  async function loadCalendar() {
    const current = ++calendarRequest;
    if (!calendarDay.value) calendarDay.value = today();
    calendarRows = [];
    truncated = false;
    node('calendar-content').replaceChildren(element('p', 'กำลังโหลดปฏิทิน…'));
    try {
      const data = await workspaceClient.call('agenda', { ...span(), group: node('calendar-group').value }, true);
      if (current !== calendarRequest || !active('calendar')) return;
      calendarRows = rows(data);
      truncated = !!data.truncated;
      renderCalendar();
    } catch (error) {
      if (current === calendarRequest && active('calendar')) {
        node('calendar-content').replaceChildren(element('p', error.message), button('ลองอีกครั้ง', loadCalendar));
      }
    }
  }

  function eventFields() {
    const allDay = eventForm.elements.namedItem('all_day').checked;
    node('event-times').hidden = allDay;
    for (const name of ['start_time', 'end_time']) eventForm.elements.namedItem(name).required = !allDay;
    node('repeat-end').hidden = eventForm.elements.namedItem('repeat_rule').value === 'none';
  }

  function showEvent(item) {
    eventForm.reset();
    eventForm.querySelector('[data-event-delete]')?.remove();
    const day = calendarDay.value || today();
    eventDraft = { id: item?.id || crypto.randomUUID(), edit: !!item };
    setFields(eventForm, { title: item?.title, notes: item?.notes, location: item?.location, category: item?.category,
      starts_on: item?.starts_on || day, ends_on: item?.ends_on || day,
      start_time: time(item?.start_time) || '09:00', end_time: time(item?.end_time) || '10:00',
      repeat_rule: item?.repeat_rule || 'none', repeat_until: item?.repeat_until });
    eventForm.elements.namedItem('all_day').checked = !!item && !item.start_time;
    node('event-form-title').textContent = item ? (item.repeat_rule === 'none' ? 'แก้ไขนัดหมาย' : 'แก้ไขนัดหมายทั้งชุด') : 'เพิ่มนัดหมายส่วนตัว';
    if (item) {
      const remove = button('ลบนัดหมาย', () => {
        if (!confirm(item.repeat_rule === 'none' ? 'ลบนัดหมายนี้หรือไม่?' : 'ลบนัดหมายที่เกิดซ้ำทั้งชุดหรือไม่?')) return;
        mutate(remove, 'event-archive', { id: item.id }, async () => { closeEvent(); await loadCalendar(); }, 'ลบนัดหมายแล้ว');
      });
      remove.dataset.eventDelete = '';
      node('event-cancel').after(remove);
    }
    eventFields();
    eventForm.hidden = false;
    eventForm.elements.namedItem('title').focus();
  }

  function closeEvent() {
    eventDraft = null;
    eventForm.reset();
    eventForm.querySelector('[data-event-delete]')?.remove();
    eventForm.hidden = true;
  }

  async function saveEvent(submit, data, edit, formGeneration) {
    let check;
    if (data.starts_on && data.ends_on && data.ends_on >= data.starts_on) {
      const to = data.ends_on > shift(data.starts_on, 46) ? shift(data.starts_on, 46) : data.ends_on;
      check = await workspaceClient.call('agenda', { from: data.starts_on, to, group: 'mine' }, true);
    }
    if (generation !== formGeneration || eventDraft?.id !== data.id || !active('calendar')) return;
    const overlaps = check && rows(check).some(item => ['personal', 'group', 'project'].includes(item.source) && item.id !== data.id &&
      data.starts_on + 'T' + (data.start_time || '00:00') < item.end + 'T' + (time(item.end_time) || '24:00') &&
      data.ends_on + 'T' + (data.end_time || '24:00') > item.start + 'T' + (time(item.start_time) || '00:00'));
    if (overlaps && !confirm('พบกิจกรรมที่เวลาซ้อนกันในช่วงนี้ ต้องการบันทึกต่อหรือไม่?')) return;
    await mutate(submit, edit ? 'event-update' : 'event-create', data, async () => {
      if (eventDraft?.id === data.id) closeEvent();
      calendarDay.value = data.starts_on;
      await loadCalendar();
    }, 'บันทึกนัดหมายแล้ว');
  }

  eventForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!eventDraft) return;
    const stamp = generation;
    const draft = eventDraft;
    const data = Object.fromEntries(new FormData(eventForm));
    if (data.all_day) data.start_time = data.end_time = '';
    if (data.repeat_rule === 'none') data.repeat_until = '';
    const submit = event.submitter;
    submit.disabled = true;
    try { await saveEvent(submit, { ...data, id: draft.id }, draft.edit, stamp); }
    catch (error) { if (stamp === generation) status.textContent = error.message; }
    finally { submit.disabled = false; }
  });

  function calendarStep(direction) {
    if (view() === 'month') {
      const value = date(calendarDay.value.slice(0, 8) + '01');
      value.setUTCMonth(value.getUTCMonth() + direction);
      calendarDay.value = value.toISOString().slice(0, 10);
    } else {
      calendarDay.value = shift(calendarDay.value, { week: 7, day: 1, agenda: 30 }[view()] * direction);
    }
    loadCalendar();
  }

  function closePlan() {
    planDraft = null;
    taskRequest++;
    planForm.reset();
    planForm.elements.namedItem('task_id').replaceChildren(new Option('เพิ่มรายการใหม่ในแผน', ''));
    planForm.hidden = true;
  }

  function planTitleField(linked) {
    node('plan-title-field').hidden = linked;
    planForm.elements.namedItem('title').required = !linked;
  }

  async function loadTaskChoices() {
    const select = planForm.elements.namedItem('task_id');
    const previous = node('plan-task-prev'), next = node('plan-task-next');
    const current = ++taskRequest;
    select.disabled = previous.disabled = next.disabled = true;
    try {
      const { tasks, hasMore } = await workspaceClient.call('tasks', { filter: 'open', page: taskPage }, true);
      if (current !== taskRequest) return;
      const planned = new Set(planRows.map(row => row.task_id));
      select.replaceChildren(new Option('เพิ่มรายการใหม่ในแผน', ''), ...tasks.filter(task => !planned.has(task.id))
        .map(task => new Option(task.title, task.id)));
      planTitleField(false);
      previous.hidden = taskPage === 0;
      next.hidden = !hasMore;
    } catch (error) {
      if (current === taskRequest) status.textContent = error.message;
    } finally {
      if (current === taskRequest) select.disabled = previous.disabled = next.disabled = false;
    }
  }

  function showPlan(item) {
    closePlan();
    planDraft = { id: item?.id || crypto.randomUUID(), edit: !!item, linked: !!item?.task_id };
    node('plan-task-choice').hidden = !!item;
    planTitleField(!!item?.task_id);
    node('plan-form-title').textContent = item ? 'แก้ไขเวลาในแผน' : 'เพิ่มรายการในแผน';
    setFields(planForm, { planned_on: item?.planned_on || planDay.value, title: item?.title,
      start_time: time(item?.start_time), minutes: item?.minutes });
    planForm.hidden = false;
    if (!item) { taskPage = 0; loadTaskChoices(); }
    planForm.elements.namedItem(item?.task_id ? 'start_time' : 'title').focus();
  }

  function reorderPlan(control, fromId, toIndex) {
    if (planRows.length > 100) return;
    const ids = planRows.map(item => item.id);
    const fromIndex = ids.indexOf(fromId);
    if (fromIndex < 0 || toIndex < 0 || toIndex >= ids.length || fromIndex === toIndex) return;
    ids.splice(fromIndex, 1);
    ids.splice(toIndex, 0, fromId);
    mutate(control, 'plan-reorder', { ids, planned_on: planDay.value }, loadPlanner, 'บันทึกลำดับแล้ว');
  }

  function renderPlan() {
    const done = item => item.task_id ? item.task?.status === 'done' : item.done;
    const list = node('plan-list');
    node('plan-progress').textContent = 'เสร็จแล้ว ' + planRows.filter(done).length + ' จาก ' + planRows.length + ' รายการ';
    list.replaceChildren();
    for (const [index, item] of planRows.entries()) {
      const row = element('li');
      const archived = item.task_id && (!item.task || item.task.archived_at);
      const title = item.task?.title || item.title || 'ภาระงานที่ถูกนำออก';
      const check = element('input');
      check.type = 'checkbox';
      check.checked = done(item);
      check.disabled = !!archived || item.task?.status === 'cancelled';
      check.addEventListener('change', async () => {
        const stamp = generation;
        await mutate(check, 'plan-complete', { id: item.id, done: check.checked }, loadPlanner, 'อัปเดตแผนแล้ว');
        if (stamp === generation && check.isConnected) check.checked = done(item);
      });
      const caption = element('label', '', 'checkbox plan-check');
      caption.append(check, element('span', title));
      row.append(caption);
      const timing = [time(item.start_time), item.minutes && item.minutes + ' นาที', archived && 'งานถูกนำออก']
        .filter(Boolean).join(' · ');
      if (timing) row.append(element('p', timing));
      const actions = element('div', '', 'account-actions');
      const moveUp = button('ขึ้น', () => reorderPlan(moveUp, item.id, index - 1));
      const moveDown = button('ลง', () => reorderPlan(moveDown, item.id, index + 1));
      moveUp.disabled = index === 0 || planRows.length > 100;
      moveDown.disabled = index === planRows.length - 1 || planRows.length > 100;
      moveUp.setAttribute('aria-label', 'เลื่อนขึ้น ' + title);
      moveDown.setAttribute('aria-label', 'เลื่อนลง ' + title);
      const tomorrow = button('ย้ายไปวันถัดไป', () => mutate(tomorrow, 'plan-update', {
        id: item.id, title: item.title, planned_on: shift(item.planned_on, 1), start_time: time(item.start_time), minutes: item.minutes,
      }, loadPlanner, 'ย้ายรายการไปวันถัดไปแล้ว'));
      tomorrow.disabled = done(item);
      const remove = button('เอาออกจากแผน', () => {
        if (confirm('เอารายการนี้ออกจากแผนหรือไม่?')) mutate(remove, 'plan-delete', { id: item.id }, loadPlanner, 'นำรายการออกแล้ว');
      });
      actions.append(button('แก้ไขเวลา', () => showPlan(item)), moveUp, moveDown, tomorrow, remove);
      row.append(actions);
      row.draggable = planRows.length <= 100;
      row.addEventListener('dragstart', event => event.dataTransfer.setData('workspace/plan', item.id));
      row.addEventListener('dragover', event => {
        if (event.dataTransfer.types.includes('workspace/plan')) event.preventDefault();
      });
      row.addEventListener('drop', event => {
        event.preventDefault();
        reorderPlan(moveUp, event.dataTransfer.getData('workspace/plan'), index);
      });
      list.append(row);
    }
    if (!planRows.length) list.append(element('li', 'ยังไม่มีรายการในแผนวันนี้'));
  }

  async function loadPlanner() {
    const current = ++planRequest;
    const day = planDay.value || today();
    planDay.value = day;
    const list = node('plan-list'), agenda = node('plan-agenda');
    node('plan-progress').textContent = '';
    list.replaceChildren(element('li', 'กำลังโหลดแผน…'));
    agenda.replaceChildren();
    const [plan, schedule] = await Promise.allSettled([
      workspaceClient.call('plan-list', { planned_on: day }, true),
      workspaceClient.call('agenda', { from: day, to: day, group: 'mine' }, true),
    ]);
    if (current !== planRequest || !active('planner')) return;
    if (plan.status === 'fulfilled') { planRows = plan.value.items; renderPlan(); }
    else list.replaceChildren(element('li', plan.reason.message));
    if (schedule.status === 'fulfilled') {
      const entries = rows(schedule.value);
      agenda.replaceChildren(...(entries.length ? entries.map(item => calendarItem(item)) : [element('li', 'ไม่มีรายการในวันนี้')]));
    } else agenda.replaceChildren(element('li', schedule.reason.message));
  }

  planForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!planDraft) return;
    const data = Object.fromEntries(new FormData(planForm));
    const action = planDraft.edit ? 'plan-update' : 'plan-create';
    mutate(event.submitter, action, {
      ...data, id: planDraft.id, task_id: data.task_id || null, minutes: data.minutes ? Number(data.minutes) : null,
    }, async () => { closePlan(); await loadPlanner(); }, 'บันทึกแผนแล้ว');
  });
  holidayForm.addEventListener('submit', event => {
    event.preventDefault();
    mutate(event.submitter, 'holiday-save', Object.fromEntries(new FormData(holidayForm)), loadCalendar, 'บันทึกวันหยุดแล้ว');
  });
  node('holiday-delete').addEventListener('click', event => {
    if (!holidayForm.elements.namedItem('holiday_on').reportValidity() || !confirm('ลบวันหยุดที่เลือกหรือไม่?')) return;
    mutate(event.currentTarget, 'holiday-delete', { holiday_on: holidayForm.elements.namedItem('holiday_on').value },
      async () => { holidayForm.reset(); await loadCalendar(); }, 'ลบวันหยุดแล้ว');
  });
  node('event-add').addEventListener('click', () => showEvent());
  node('event-cancel').addEventListener('click', closeEvent);
  eventForm.addEventListener('change', eventFields);
  eventForm.elements.namedItem('starts_on').addEventListener('change', event => {
    const end = eventForm.elements.namedItem('ends_on');
    if (end.value < event.target.value) end.value = event.target.value;
  });
  node('calendar-previous').addEventListener('click', () => calendarStep(-1));
  node('calendar-next').addEventListener('click', () => calendarStep(1));
  node('calendar-today').addEventListener('click', () => { calendarDay.value = today(); loadCalendar(); });
  for (const id of ['calendar-day', 'calendar-view', 'calendar-group']) node(id).addEventListener('change', loadCalendar);
  node('calendar-search').addEventListener('input', renderCalendar);
  node('calendar-source').addEventListener('change', renderCalendar);
  planDay.addEventListener('change', () => { closePlan(); loadPlanner(); });
  node('plan-add').addEventListener('click', () => showPlan());
  node('plan-cancel').addEventListener('click', closePlan);
  node('plan-task-prev').addEventListener('click', () => { taskPage--; loadTaskChoices(); });
  node('plan-task-next').addEventListener('click', () => { taskPage++; loadTaskChoices(); });
  planForm.elements.namedItem('task_id').addEventListener('change', event => planTitleField(!!event.target.value));

  return {
    loadCalendar, loadPlanner,
    focusDay(day, source = 'all', title = '') {
      calendarDay.value = day || today();
      node('calendar-view').value = 'day';
      node('calendar-source').value = source;
      node('calendar-search').value = title;
      loadCalendar();
    },
    setAdmin(value) {
      admin = value;
      node('holidays-admin').hidden = !value;
    },
    clear() {
      ++generation;
      ++calendarRequest;
      ++planRequest;
      closePlan();
      closeEvent();
      calendarRows = [];
      planRows = [];
      truncated = false;
      admin = false;
      calendarDay.value = planDay.value = today();
      node('calendar-search').value = '';
      node('calendar-source').value = 'all';
      node('calendar-group').value = 'mine';
      node('calendar-view').value = 'month';
      node('holidays-admin').hidden = true;
      node('holidays-admin').open = false;
      holidayForm.reset();
      for (const id of ['calendar-content', 'plan-list', 'plan-agenda', 'plan-progress']) node(id).replaceChildren();
    },
  };
})();
