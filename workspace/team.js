const workspaceTeam = (() => {
  const node = id => document.getElementById(id);
  const browser = node('team-browser'), panel = node('team-detail'), form = node('team-form');
  const report = node('performance-filter'), reportView = node('performance-content'), status = node('board-status');
  const thaiDate = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });
  const thaiStamp = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' });
  const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB' });
  const bangkok = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Bangkok' });
  const stage = { todo: 'รอดำเนินการ', doing: 'กำลังดำเนินการ', review: 'รอตรวจรับ', done: 'เสร็จสิ้น',
    on_hold: 'พักไว้', cancelled: 'ยกเลิก' };
  const logName = { assigned: 'มอบหมายงาน', edited: 'แก้ไขการมอบหมาย', progress: 'อัปเดตความคืบหน้า', submitted: 'ส่งให้ตรวจรับ',
    approved: 'ตรวจรับแล้ว', returned: 'ส่งคืนให้แก้ไข', comment: 'แสดงความคิดเห็น', archived: 'เก็บงาน' };
  let generation = 0, listSequence = 0, reportSequence = 0, page = 0, current, staff, draft, manager, reportRows, computed;

  function el(tag, value, style) {
    const result = document.createElement(tag);
    if (value != null) result.textContent = value;
    if (style) result.className = style;
    return result;
  }

  function button(value, callback) {
    const result = el('button', value);
    result.type = 'button';
    result.addEventListener('click', callback);
    return result;
  }

  function group(...items) {
    const result = el('div', null, 'account-actions');
    result.append(...items);
    return result;
  }

  function date(value) { return value ? thaiDate.format(new Date(value + 'T00:00:00Z')) : 'ไม่ระบุ'; }
  function name(id) { return staff?.find(person => person.id === id)?.display_name || 'เจ้าหน้าที่'; }

  function table(rows) {
    const box = el('div', null, 'report-table');
    const result = el('table'), header = el('thead'), tbody = el('tbody');
    const build = (row, tag) => {
      const tr = el('tr');
      tr.append(...row.map(value => el(tag, value)));
      return tr;
    };
    header.append(build(rows[0], 'th'));
    tbody.append(...rows.slice(1).map(row => build(row, 'td')));
    result.append(header, tbody);
    box.append(result);
    return box;
  }

  async function directory() {
    if (staff) return;
    const stamp = generation;
    const directory = await workspaceClient.call('directory');
    if (stamp === generation) staff = directory.people;
  }

  async function action(control, command, data, follow, message) {
    const stamp = generation;
    control.disabled = true;
    status.textContent = '';
    try {
      const response = await workspaceClient.call(command, data, true);
      if (stamp !== generation) return;
      await follow(response);
      if (stamp === generation && message) status.textContent = message;
    } catch (error) {
      if (stamp === generation) status.textContent = error.message;
    } finally { control.disabled = false; }
  }

  function toggleManager(value) {
    manager = value;
    for (const id of ['team-add', 'team-mine-filter', 'team-workload']) node(id).hidden = !value;
  }

  function closeForm() {
    draft = null;
    form.reset();
    form.hidden = true;
    node('team-assignees').replaceChildren();
  }

  async function browse(reset = true) {
    if (reset) page = 0;
    const stamp = ++listSequence;
    closeForm();
    current = null;
    panel.hidden = true;
    panel.replaceChildren();
    browser.hidden = false;
    const list = node('team-list');
    list.replaceChildren(el('li', 'กำลังโหลดงานที่มอบหมาย…'));
    try {
      const [data] = await Promise.all([workspaceClient.call('team-list', {
        page, mine: node('team-mine').checked, status: node('team-state').value,
      }, true), directory()]);
      if (stamp !== listSequence || node('team-panel').hidden) return;
      toggleManager(data.manager);
      if (!data.tasks.length && page > 0) { page--; return await browse(false); }
      list.replaceChildren(...data.tasks.map(task => {
        const item = el('li');
        item.append(button(task.title, () => detail(task.id)), el('p', [
          stage[task.status], 'ครบกำหนด ' + date(task.due_on), task.progress + '%',
          task.assignees.map(person => name(person.person_id)).join(', '),
        ].join(' · ')));
        return item;
      }));
      if (!data.tasks.length) list.append(el('li', 'ยังไม่มีงานที่มอบหมาย'));
      node('team-prev').hidden = page === 0;
      node('team-next').hidden = !data.hasMore;
    } catch (error) {
      if (stamp === listSequence) list.replaceChildren(el('li', error.message));
    }
  }

  async function openForm(task) {
    closeForm();
    const stamp = generation;
    const session = { id: task?.id || crypto.randomUUID(), edit: !!task };
    draft = session;
    const chosen = new Set(task?.assignees.map(row => row.person_id));
    for (const [key, value] of Object.entries({ title: task?.title, details: task?.details,
      due_on: task?.due_on, priority: task?.priority || 'normal' })) form.elements.namedItem(key).value = value ?? '';
    const select = form.elements.namedItem('project_id');
    select.replaceChildren(new Option('ไม่ระบุ', ''));
    if (task?.project_id) select.add(new Option('โครงการที่เชื่อมไว้', task.project_id, true, true));
    node('team-assignees').replaceChildren(...(staff || []).map(person => {
      const label = el('label', null, 'checkbox'), choice = el('input');
      choice.type = 'checkbox';
      choice.name = 'assignees';
      choice.value = person.id;
      choice.checked = chosen.has(person.id);
      label.append(choice, el('span', person.display_name));
      return label;
    }));
    form.hidden = false;
    form.elements.namedItem('title').focus();
    try {
      const { items } = await workspaceClient.call('project-list', {}, true);
      if (stamp !== generation || draft !== session) return;
      const selected = select.value;
      select.replaceChildren(new Option('ไม่ระบุ', ''), ...items.map(item => new Option(item.title, item.id)));
      if (selected && !items.some(item => item.id === selected)) select.add(new Option('โครงการที่เชื่อมไว้', selected));
      select.value = selected;
    } catch (error) {
      if (stamp === generation && draft === session) status.textContent = error.message;
    }
  }

  function textField(title, area = true) {
    const label = el('label', title), input = el(area ? 'textarea' : 'input');
    if (area) { input.rows = 3; input.maxLength = 4000; }
    label.append(input);
    return { label, input };
  }

  function renderDetail(data) {
    const item = data.item;
    panel.replaceChildren(button('กลับไปยังรายการ', () => browse(false)), el('h3', item.title),
      el('p', [stage[item.status], 'ครบกำหนด ' + date(item.due_on),
        'ผู้รับผิดชอบ ' + item.assignees.map(person => name(person.person_id)).join(', ')].join(' · ')));
    if (item.details) panel.append(el('p', item.details, 'project-text'));
    if (item.project_id) panel.append(button('เปิดโครงการ', () => workspaceBoard.viewProject(item.project_id)));
    const progress = el('progress');
    progress.max = 100;
    progress.value = item.progress;
    progress.setAttribute('aria-label', 'ความคืบหน้า');
    panel.append(group(el('span', item.progress + '%'), progress));
    if (data.manager) {
      const remove = button('เก็บงาน', () => {
        if (confirm('เก็บงานนี้ออกจากรายการหรือไม่?')) action(remove, 'team-archived', { id: item.id }, browse, 'เก็บงานแล้ว');
      });
      panel.append(group(button('แก้ไขการมอบหมาย', () => openForm(item)), remove));
    }
    const message = textField('ความคิดเห็น');
    const comment = button('ส่งความคิดเห็น', () => {
      if (message.input.value.trim()) action(comment, 'team-comment', { id: item.id, message: message.input.value },
        () => detail(item.id), 'บันทึกความเห็นแล้ว');
    });
    if (item.status === 'review' && data.manager) {
      const approve = button('ตรวจรับงาน', () => action(approve, 'team-approved', { id: item.id, message: message.input.value },
        () => detail(item.id), 'ตรวจรับงานแล้ว'));
      const sendBack = button('ส่งกลับให้แก้ไข', () => {
        if (!message.input.value.trim()) { message.input.focus(); status.textContent = 'กรุณาระบุสิ่งที่ต้องแก้ไขในช่องความคิดเห็น'; return; }
        action(sendBack, 'team-returned', { id: item.id, message: message.input.value }, () => detail(item.id), 'ส่งกลับแล้ว');
      });
      panel.append(message.label, group(comment, approve, sendBack));
    } else panel.append(message.label, comment);
    if (['todo', 'doing', 'on_hold'].includes(item.status)) {
      const work = el('div', null, 'editor');
      const percent = textField('ความคืบหน้า (%)', false), result = textField('บันทึกผลการดำเนินงาน');
      Object.assign(percent.input, { type: 'number', min: 0, max: 100, value: item.progress, required: true });
      result.input.value = item.private_result;
      const payload = () => ({ id: item.id, progress: Number(percent.input.value), result: result.input.value });
      const update = button('บันทึกความคืบหน้า', () => {
        if (percent.input.reportValidity()) action(update, 'team-progress', payload(), () => detail(item.id), 'บันทึกความคืบหน้าแล้ว');
      });
      const submit = button('ส่งให้ตรวจรับ', () => {
        if (percent.input.reportValidity()) action(submit, 'team-submitted', payload(), () => detail(item.id), 'ส่งให้ตรวจรับแล้ว');
      });
      work.append(percent.label, result.label, group(update, submit));
      panel.append(work);
    } else if (item.private_result) panel.append(el('h4', 'ผลการดำเนินงาน'), el('p', item.private_result, 'project-text'));
    panel.append(el('h4', 'ประวัติและความคิดเห็น'));
    const history = el('ul', null, 'workspace-list');
    for (const event of data.history) {
      const row = el('li');
      row.append(el('strong', logName[event.event] || event.event),
        el('p', name(event.actor_id) + ' · ' + thaiStamp.format(new Date(event.created_at))));
      if (event.message) row.append(el('p', event.message));
      history.append(row);
    }
    panel.append(history);
  }

  async function detail(id) {
    const stamp = ++listSequence;
    closeForm();
    current = null;
    node('team-add').hidden = true;
    browser.hidden = true;
    panel.hidden = false;
    panel.replaceChildren(el('p', 'กำลังโหลดงาน…'));
    try {
      const [data] = await Promise.all([workspaceClient.call('team-detail', { id }, true), directory()]);
      if (stamp !== listSequence || node('team-panel').hidden) return;
      current = data.item;
      renderDetail(data);
    } catch (error) {
      if (stamp === listSequence) panel.replaceChildren(el('p', error.message), button('กลับไปยังรายการ', () => browse(false)));
    }
  }

  async function workload() {
    if (!manager) return;
    const stamp = generation, content = node('team-workload-content');
    content.replaceChildren(el('p', 'กำลังสรุปภาระงานของทีม…'));
    try {
      const { rows, projects } = await workspaceClient.call('team-workload', {}, true);
      if (stamp !== generation) return;
      const counts = new Map(rows.map(row => [row.person_id, row]));
      const values = [['เจ้าหน้าที่', 'ทั้งหมด', 'คงค้าง', 'รอตรวจรับ', 'เกินกำหนด', 'เสร็จสิ้น'], ...(staff || []).map(person => {
        const row = counts.get(person.id) || {};
        return [person.display_name, row.total || 0, row.open_count || 0, row.review || 0, row.overdue || 0, row.done || 0];
      })];
      const exportName = 'รายงานภาระงานทีม';
      content.replaceChildren(table(values), group(button('Excel', () => workspaceExport.excel(values, exportName)),
        button('PNG', () => workspaceExport.png(values, exportName)), button('PDF', () => workspaceExport.pdf(content))));
      content.append(el('h4', 'โครงการที่เปิดให้ทีม'));
      const list = el('ul', null, 'workspace-list');
      for (const project of projects) {
        const row = el('li');
        row.append(button(project.title, () => workspaceBoard.viewProject(project.id)),
          el('p', stage[project.status] + ' · สิ้นสุด ' + date(project.ends_on)));
        list.append(row);
      }
      if (!list.childElementCount) list.append(el('li', 'ยังไม่มีโครงการในรายการนี้'));
      content.append(list);
    } catch (error) {
      if (stamp === generation) content.replaceChildren(el('p', error.message));
    }
  }

  function presetDates() {
    const period = node('performance-period').value;
    if (period === 'custom') return;
    const d = new Date(bangkok.format(new Date()) + 'T00:00:00Z');
    let from = new Date(d), to = new Date(d);
    const year = d.getUTCFullYear(), month = d.getUTCMonth();
    if (period === 'week') {
      from.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
      to = new Date(from);
      to.setUTCDate(from.getUTCDate() + 6);
    }
    if (period === 'month' || period === 'quarter') {
      const first = period === 'month' ? month : Math.floor(month / 3) * 3;
      from = new Date(Date.UTC(year, first, 1));
      to = new Date(Date.UTC(year, first + (period === 'month' ? 1 : 3), 0));
    }
    if (period === 'fiscal') {
      const first = month >= 9 ? year : year - 1;
      from = new Date(Date.UTC(first, 9, 1));
      to = new Date(Date.UTC(first + 1, 9, 0));
    }
    report.elements.namedItem('from').value = from.toISOString().slice(0, 10);
    report.elements.namedItem('to').value = to.toISOString().slice(0, 10);
  }

  function renderReport(data) {
    const onTime = data.with_deadline ? (100 * data.on_time / data.with_deadline).toFixed(1) + '%' : 'ยังไม่มีข้อมูล';
    const projects = data.projects || [];
    const budget = projects.reduce((sum, item) => sum + Number(item.budget), 0);
    const spent = projects.reduce((sum, item) => sum + Number(item.totals.spent), 0);
    const metrics = [['ภารกิจปฏิทินกลุ่ม', data.groupCount], ['งานทั้งหมด', data.total], ['งานที่ได้รับมอบหมาย', data.assigned],
      ['เสร็จสิ้น', data.done], ['งานคงค้าง', data.open], ['เกินกำหนด', data.overdue], ['ส่งงานตรงเวลา', onTime],
      ['เวลาเฉลี่ย (วัน)', data.average_days ?? 'ยังไม่มีข้อมูล'], ['โครงการที่รับผิดชอบ', projects.length],
      ['ตัวชี้วัดที่บรรลุ', data.kpis_achieved + ' / ' + data.kpis], ['งบจัดสรร', money.format(budget)], ['เบิกจ่าย', money.format(spent)]];
    const cards = el('div', null, 'dashboard-grid');
    for (const [label, value] of metrics) {
      const card = el('div', null, 'dashboard-card report-card');
      card.append(el('span', label), el('strong', value));
      cards.append(card);
    }
    reportView.replaceChildren(el('h3', data.person), el('p', date(data.from) + ' – ' + date(data.to)), cards);
    reportRows = [['รายงานผลการปฏิบัติงาน', data.person], ['ช่วงรายงาน', date(data.from) + ' – ' + date(data.to)], ...metrics];
    if (projects.length) {
      const rows = [['โครงการ', 'ความคืบหน้า (%)', 'งบจัดสรร (บาท)', 'เบิกจ่าย (บาท)'],
        ...projects.map(item => [item.title, item.totals.progress, item.budget, item.totals.spent])];
      reportView.append(el('h4', 'ความคืบหน้าและงบประมาณ'), table(rows));
      reportRows.push([], ...rows);
    }
    if (data.daily?.length) {
      const periods = new Map(), length = (Date.parse(data.to) - Date.parse(data.from)) / 86400000;
      for (const item of data.daily) {
        const key = length > 31 ? item.day.slice(0, 7) + '-01' : item.day;
        periods.set(key, (periods.get(key) || 0) + item.count);
      }
      const max = Math.max(1, ...periods.values()), graph = el('div', null, 'report-bars');
      for (const [day, count] of periods) {
        const row = el('div', null, 'report-bar-row');
        const bar = el('progress');
        bar.max = max;
        bar.value = count;
        bar.setAttribute('aria-label', 'งานเสร็จ ' + count + ' รายการ');
        const dateLabel = length > 31
          ? new Intl.DateTimeFormat('th-TH', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(day))
          : date(day);
        row.append(el('span', dateLabel), bar, el('span', count));
        graph.append(row);
      }
      reportView.append(el('h4', 'งานที่เสร็จในช่วงรายงาน'), graph);
      reportRows.push([], ['วันที่เสร็จ', 'จำนวนงาน'], ...data.daily.map(item => [date(item.day), item.count]));
    }
    node('performance-export').hidden = false;
  }

  async function loadReport() {
    if (!report.elements.namedItem('from').value) presetDates();
    if (!report.reportValidity()) return;
    const stamp = ++reportSequence;
    node('performance-export').hidden = true;
    reportView.replaceChildren(el('p', 'กำลังสรุปรายงาน…'));
    try {
      const data = await workspaceClient.call('performance-report', Object.fromEntries(new FormData(report)), true);
      if (stamp !== reportSequence || node('performance-panel').hidden) return;
      computed = data;
      renderReport(data);
    } catch (error) {
      if (stamp === reportSequence) reportView.replaceChildren(el('p', error.message));
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const currentDraft = draft;
    if (!currentDraft) return;
    const formData = new FormData(form);
    const assignees = formData.getAll('assignees');
    if (!assignees.length) { status.textContent = 'เลือกผู้รับผิดชอบอย่างน้อยหนึ่งคน'; return; }
    action(event.submitter, currentDraft.edit ? 'team-edit' : 'team-create', {
      ...Object.fromEntries(formData), id: currentDraft.id, assignees,
    }, result => detail(result.id), 'บันทึกการมอบหมายแล้ว');
  });
  node('team-add').addEventListener('click', () => openForm());
  node('team-cancel').addEventListener('click', closeForm);
  node('team-prev').addEventListener('click', () => { page--; browse(false); });
  node('team-next').addEventListener('click', () => { page++; browse(false); });
  for (const id of ['team-state', 'team-mine']) node(id).addEventListener('change', () => browse());
  node('team-workload').addEventListener('toggle', event => { if (event.target.open) workload(); });
  node('performance-period').addEventListener('change', () => { presetDates(); loadReport(); });
  for (const field of report.querySelectorAll('input')) field.addEventListener('change', () => { node('performance-period').value = 'custom'; });
  report.addEventListener('submit', event => { event.preventDefault(); loadReport(); });
  node('performance-pdf').addEventListener('click', () => workspaceExport.pdf(reportView));
  node('performance-excel').addEventListener('click', () => { if (reportRows) workspaceExport.excel(reportRows, 'ผลการปฏิบัติงาน-' + computed.from); });
  node('performance-png').addEventListener('click', () => { if (reportRows) workspaceExport.png(reportRows, 'ผลการปฏิบัติงาน-' + computed.from); });

  return { browse, detail, loadReport, clear() {
    ++generation;
    ++listSequence;
    ++reportSequence;
    closeForm();
    staff = current = computed = reportRows = null;
    toggleManager(false);
    node('team-workload').open = false;
    node('performance-export').hidden = true;
    node('performance-period').value = 'fiscal';
    presetDates();
    for (const id of ['team-list', 'team-detail', 'team-workload-content', 'performance-content']) node(id).replaceChildren();
  } };
})();
