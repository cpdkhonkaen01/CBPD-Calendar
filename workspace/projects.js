const workspaceProjects = (() => {
  const node = id => document.getElementById(id);
  const browsePanel = node('project-browse'), detailPanel = node('project-detail');
  const form = node('project-form'), fields = node('project-fields'), status = node('board-status');
  const dateText = new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeZone: 'UTC' });
  const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB' });
  const bangkok = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Bangkok',
  });
  const states = { todo: 'ยังไม่เริ่ม', doing: 'กำลังดำเนินการ', review: 'รอตรวจสอบ', done: 'เสร็จสิ้น',
    on_hold: 'ระงับชั่วคราว', cancelled: 'ยกเลิก' };
  const priorities = { low: 'ทั่วไป', normal: 'สำคัญ', high: 'ด่วน', urgent: 'ด่วนที่สุด' };
  const visibility = { private: 'ส่วนตัว', shared: 'แชร์กับผู้ร่วมดำเนินงาน', team: 'เปิดให้เจ้าหน้าที่กลุ่มงาน' };
  const textOptions = { type: 'text' };
  const definitions = {
    project: [
      ['title', 'ชื่อโครงการ', 'text', 200, true], ['code', 'รหัสโครงการ', 'text', 50],
      ['fiscal_year', 'ปีงบประมาณ พ.ศ.', 'year'], ['category', 'ประเภทโครงการ', 'text', 100],
      ['starts_on', 'วันเริ่มต้น', 'date', null, true], ['ends_on', 'วันสิ้นสุด', 'date', null, true],
      ['status', 'สถานะ', states], ['priority', 'ความสำคัญ', priorities], ['visibility', 'การมองเห็น', visibility],
      ['progress', 'ความคืบหน้า (%) กรณียังไม่มีกิจกรรมย่อย', 'percent'],
      ['budget', 'งบจัดสรร (บาท)', 'amount'], ['budget_plan', 'แผนใช้จ่าย', 'textarea', 4000],
      ['rationale', 'หลักการและเหตุผล', 'textarea', 6000], ['objectives', 'วัตถุประสงค์', 'textarea', 6000],
      ['targets', 'สหกรณ์และกลุ่มเกษตรกรเป้าหมาย', 'textarea', 2000],
      ['obstacles', 'ปัญหาและอุปสรรค', 'textarea', 4000], ['recommendations', 'ข้อเสนอแนะ', 'textarea', 4000],
      ['is_template', 'บันทึกเป็นแม่แบบ', 'checkbox'],
    ],
    clone: [['title', 'ชื่อโครงการใหม่', 'text', 200, true], ['fiscal_year', 'ปีงบประมาณใหม่ พ.ศ.', 'year'],
      ['is_template', 'บันทึกเป็นแม่แบบ', 'checkbox']],
    milestone: [['title', 'ชื่อกิจกรรม', 'text', 200, true], ['details', 'รายละเอียด', 'textarea', 3000],
      ['assignee_id', 'ผู้รับผิดชอบ', 'people'], ['starts_on', 'วันเริ่มต้น', 'date'], ['ends_on', 'วันสิ้นสุด', 'date'],
      ['status', 'สถานะ', states], ['weight', 'น้ำหนัก', 'weight'], ['progress', 'ความคืบหน้า (%)', 'percent']],
    expense: [['details', 'รายละเอียดการเบิกจ่าย', 'textarea', 1000, true], ['paid_on', 'วันที่เบิกจ่าย', 'date', null, true],
      ['category', 'หมวดค่าใช้จ่าย', 'text', 100], ['amount', 'จำนวนเงิน (บาท)', 'amount', null, true],
      ['reference', 'เลขที่หรือชื่อหลักฐาน', 'text', 400]],
    kpi: [['title', 'ชื่อตัวชี้วัด', 'text', 200, true],
      ['kind', 'ประเภท', { quantitative: 'เชิงปริมาณ', qualitative: 'เชิงคุณภาพ' }],
      ['unit', 'หน่วยนับ', 'text', 80], ['target_value', 'ค่าเป้าหมาย', 'amount', null, true],
      ['actual_value', 'ผลจริง', 'amount'], ['target_text', 'เป้าหมายเชิงคุณภาพ', 'textarea', 1200, true],
      ['actual_text', 'ผลจริงเชิงคุณภาพ', 'textarea', 1200],
      ['achieved', 'ผลประเมิน', { '': 'ยังไม่ประเมิน', true: 'บรรลุ', false: 'ยังไม่บรรลุ' }],
      ['reference', 'เลขที่หรือชื่อหลักฐาน', 'text', 400]],
  };
  const numeric = {
    year: { min: 2400, max: 2700, step: 1 }, percent: { min: 0, max: 100, step: 1 },
    weight: { min: 0.01, max: 10000, step: 0.01 }, amount: { min: 0, max: 999999999999.99, step: 0.01 },
  };
  let page = 0, sequence = 0, generation = 0, current, draft, people;

  function el(name, value, className) {
    const result = document.createElement(name);
    if (value != null) result.textContent = value;
    if (className) result.className = className;
    return result;
  }

  function button(text, onClick) {
    const result = el('button', text);
    result.type = 'button';
    result.addEventListener('click', onClick);
    return result;
  }

  function date(value) {
    return value ? dateText.format(new Date(value + 'T00:00:00Z')) : '';
  }

  function ownerName(id) {
    return people?.find(person => person.id === id)?.display_name || 'ผู้รับผิดชอบโครงการ';
  }

  function fiscalToday() {
    const [year, month] = bangkok.format(new Date()).split('-').map(Number);
    return year + 543 + Number(month >= 10);
  }

  function actions(...buttons) {
    const row = el('div', null, 'account-actions');
    row.append(...buttons);
    return row;
  }

  async function change(control, action, data, follow, success) {
    const stamp = generation;
    control.disabled = true;
    status.textContent = '';
    try {
      const result = await workspaceClient.call(action, data, true);
      if (generation !== stamp) return;
      await follow(result);
      if (generation === stamp) status.textContent = success;
    } catch (error) {
      if (generation === stamp) {
        status.textContent = error.status === 409 ? 'มีรายการซ้ำหรือถูกแก้ไขแล้ว กรุณาตรวจข้อมูลล่าสุด' : error.message;
      }
    } finally {
      control.disabled = false;
    }
  }

  function projectRow(item, layout) {
    const row = el('article', null, 'project-row');
    const title = button(item.title, () => detail(item.id));
    title.className = 'project-title';
    row.append(title, el('p', [item.code, item.category, 'ปี ' + item.fiscal_year, states[item.status]].filter(Boolean).join(' · ')));
    if (layout !== 'kanban') row.append(el('p', date(item.starts_on) + ' – ' + date(item.ends_on)));
    return row;
  }

  function renderList(items) {
    const container = node('project-list'), layout = node('project-view').value;
    if (!items.length) { container.replaceChildren(el('p', 'ยังไม่มีโครงการในรายการนี้')); return; }
    const grid = el('div', null, { cards: 'project-cards', kanban: 'kanban', timeline: 'project-timeline' }[layout]);
    if (layout === 'kanban') {
      for (const [key, name] of Object.entries(states)) {
        const lane = el('div', null, 'kanban-lane');
        lane.append(el('h3', name), ...items.filter(item => item.status === key).map(item => projectRow(item, 'kanban')));
        grid.append(lane);
      }
    } else if (layout === 'gantt') {
      const day = value => Date.parse(value) / 86400000;
      const start = Math.min(...items.map(item => day(item.starts_on)));
      const end = Math.max(...items.map(item => day(item.ends_on)));
      const duration = end - start + 1;
      grid.append(el('p', date(new Date(start * 86400000).toISOString().slice(0, 10)) + ' – ' +
        date(new Date(end * 86400000).toISOString().slice(0, 10))));
      for (const item of items) {
        const row = projectRow(item, 'gantt');
        const line = el('div', null, 'gantt-track'), bar = el('span');
        bar.style.setProperty('inset-inline-start', ((day(item.starts_on) - start) / duration * 100) + '%');
        bar.style.width = ((day(item.ends_on) - day(item.starts_on) + 1) / duration * 100) + '%';
        line.append(bar);
        row.append(line);
        grid.append(row);
      }
    } else {
      const rows = layout === 'timeline' ? [...items].sort((a, b) => a.starts_on.localeCompare(b.starts_on)) : items;
      grid.append(...rows.map(item => projectRow(item, layout)));
    }
    container.replaceChildren(grid);
  }

  async function browse(reset = true) {
    if (reset) page = 0;
    current = null;
    closeForm();
    detailPanel.hidden = true;
    browsePanel.hidden = false;
    node('project-add').hidden = false;
    const stamp = ++sequence, year = node('project-year');
    const list = node('project-list');
    if (!year.reportValidity()) return;
    list.replaceChildren(el('p', 'กำลังโหลดโครงการ…'));
    node('project-prev').hidden = node('project-next').hidden = true;
    try {
      const data = await workspaceClient.call('project-list', { page, tab: node('project-tab').value,
        ...(year.value ? { fiscal_year: Number(year.value) } : {}) }, true);
      if (stamp !== sequence || node('projects-panel').hidden) return;
      if (!data.items.length && page > 0) { page--; return await browse(false); }
      renderList(data.items);
      node('project-prev').hidden = page === 0;
      node('project-next').hidden = !data.hasMore;
    } catch (error) {
      if (stamp === sequence) list.replaceChildren(el('p', error.message), button('ลองอีกครั้ง', () => browse(false)));
    }
  }

  function summaryChildren(heading, key, rows, editable, describe) {
    const box = el('div', null, 'project-block'), title = el('div', null, 'section-heading');
    title.append(el('h3', heading));
    if (editable) title.append(button('เพิ่ม' + heading, () => openForm(key)));
    box.append(title);
    const list = el('ul', null, 'workspace-list');
    for (const item of rows) {
      const row = el('li');
      row.append(el('strong', item.title || item.details), el('p', describe(item)));
      if (key === 'milestone' && item.checklist?.length) {
        const steps = el('ul');
        for (const step of item.checklist) steps.append(el('li', (step.done ? '✓ ' : '○ ') + step.text));
        row.append(steps);
      }
      if (editable) {
        const remove = button('ลบ', () => {
          if (!confirm('ลบรายการนี้หรือไม่?')) return;
          change(remove, 'project-' + key + '-delete', { project_id: current.project.id, id: item.id },
            () => detail(current.project.id), 'ลบรายการแล้ว');
        });
        row.append(actions(button('แก้ไข', () => openForm(key, item)), remove));
      }
      list.append(row);
    }
    if (!rows.length) list.append(el('li', 'ยังไม่มีรายการ'));
    box.append(list);
    return box;
  }

  function renderMembers() {
    const project = current.project;
    const box = el('div', null, 'project-block');
    box.append(el('h3', 'ผู้ร่วมดำเนินงาน'));
    const chosen = new Set(current.members.map(member => member.person_id));
    if (project.visibility !== 'private' && !project.is_template) {
      const select = el('select');
      select.setAttribute('aria-label', 'เลือกผู้ร่วมดำเนินงาน');
      select.append(new Option('เลือกเจ้าหน้าที่', ''), ...(people || [])
        .filter(person => person.id !== project.owner_id && !chosen.has(person.id))
        .map(person => new Option(person.display_name, person.id)));
      const add = button('เพิ่มผู้ร่วมดำเนินงาน', () => {
        if (!select.value) return;
        change(add, 'project-member-add', { project_id: project.id, person_id: select.value },
          () => detail(project.id), 'เพิ่มผู้ร่วมดำเนินงานแล้ว');
      });
      box.append(actions(select, add));
    }
    for (const id of chosen) {
      const remove = button('เอาออก', () => change(remove, 'project-member-remove', { project_id: project.id, person_id: id },
        () => detail(project.id), 'นำผู้ร่วมดำเนินงานออกแล้ว'));
      const line = actions(el('span', ownerName(id)), remove);
      box.append(line);
    }
    return box;
  }

  function renderDetail() {
    const { project, owned, milestones, expenses, kpis, totals } = current;
    const name = el('h3', project.title);
    const progress = el('progress');
    progress.max = 100;
    progress.value = totals?.progress ?? project.progress;
    progress.setAttribute('aria-label', 'ความคืบหน้าโครงการ');
    const budget = Number(project.budget), spent = Number(totals?.spent ?? 0);
    detailPanel.replaceChildren(
      button('กลับไปยังรายการโครงการ', () => browse(false)), name,
      el('p', [project.code, 'ปีงบประมาณ ' + project.fiscal_year, states[project.status], visibility[project.visibility]].filter(Boolean).join(' · ')),
      el('p', [date(project.starts_on) + ' – ' + date(project.ends_on), ownerName(project.owner_id)].join(' · ')),
      actions(el('span', 'ความคืบหน้า ' + progress.value + '%'), progress),
    );
    if (owned) {
      const remove = button('เก็บโครงการ', () => {
        if (!confirm('เก็บโครงการนี้ออกจากรายการหรือไม่?')) return;
        change(remove, 'project-archive', { id: project.id }, browse, 'เก็บโครงการแล้ว');
      });
      detailPanel.append(actions(button('แก้ไขโครงการ', () => openForm('project', project)),
        button('คัดลอกหรือทำแม่แบบ', () => openForm('clone')), remove));
    }
    for (const [key, title] of Object.entries({ rationale: 'หลักการและเหตุผล', objectives: 'วัตถุประสงค์',
      targets: 'กลุ่มเป้าหมาย', obstacles: 'ปัญหาและอุปสรรค', recommendations: 'ข้อเสนอแนะ', budget_plan: 'แผนการใช้จ่าย' })) {
      if (project[key]) detailPanel.append(el('h4', title), el('p', project[key], 'project-text'));
    }
    if (owned) detailPanel.append(renderMembers());
    detailPanel.append(summaryChildren('กิจกรรมย่อย', 'milestone', milestones, owned, item =>
      [date(item.starts_on), date(item.ends_on), ownerName(item.assignee_id || project.owner_id), states[item.status],
        item.progress + '%', item.weight != null && 'น้ำหนัก ' + item.weight, item.details].filter(Boolean).join(' · ')));
    const budgetPanel = el('div', null, 'project-budget');
    budgetPanel.append(el('h3', 'งบประมาณ'), el('p', 'จัดสรร ' + money.format(budget) + ' · เบิกแล้ว ' + money.format(spent) +
      ' · คงเหลือ ' + money.format(budget - spent) + (budget > 0 ? ' · เบิกจ่าย ' + (spent / budget * 100).toFixed(1) + '%' : '')));
    if (spent > budget) budgetPanel.append(el('strong', 'ยอดเบิกจ่ายเกินงบจัดสรร', 'budget-warning'));
    detailPanel.append(budgetPanel);
    detailPanel.append(summaryChildren('รายการเบิกจ่าย', 'expense', expenses, owned, item =>
      [date(item.paid_on), money.format(item.amount), item.category, item.reference].filter(Boolean).join(' · ')));
    detailPanel.append(summaryChildren('ตัวชี้วัด', 'kpi', kpis, owned, item => {
      const outcome = item.achieved == null ? 'ยังไม่ประเมิน' : item.achieved ? 'บรรลุ' : 'ยังไม่บรรลุ';
      if (item.kind === 'qualitative') return [item.target_text, item.actual_text, outcome, item.reference].filter(Boolean).join(' · ');
      const actual = item.actual_value == null ? 'ยังไม่มีผล' :
        'ผลจริง ' + item.actual_value + ' ' + item.unit + ' (' + (item.actual_value / item.target_value * 100).toFixed(1) + '%)';
      return ['เป้าหมาย ' + item.target_value + ' ' + item.unit, actual, outcome, item.reference].filter(Boolean).join(' · ');
    }));
  }

  async function detail(id) {
    const stamp = ++sequence;
    current = null;
    closeForm();
    browsePanel.hidden = true;
    node('project-add').hidden = true;
    detailPanel.hidden = false;
    detailPanel.replaceChildren(el('p', 'กำลังโหลดโครงการ…'));
    try {
      const [project, directory] = await Promise.all([
        workspaceClient.call('project-detail', { id }, true),
        people ? Promise.resolve({ people }) : workspaceClient.call('directory'),
      ]);
      if (stamp !== sequence || node('projects-panel').hidden) return;
      people = directory.people;
      current = project;
      renderDetail();
    } catch (error) {
      if (stamp === sequence) detailPanel.replaceChildren(el('p', error.message), button('กลับไปยังรายการโครงการ', () => browse(false)));
    }
  }

  function addField(definition, value) {
    const [name, label, kind, max, required] = definition;
    let input;
    if (kind === 'people' || typeof kind === 'object') {
      input = el('select');
      if (kind === 'people') {
        const project = current.project;
        const allowed = current.members.map(member => member.person_id).concat(project.owner_id);
        input.append(new Option('ผู้รับผิดชอบหลักของโครงการ', ''), ...(people || [])
          .filter(person => project.visibility === 'team' || allowed.includes(person.id) || person.id === value)
          .map(person => new Option(person.display_name, person.id)));
      } else for (const [key, title] of Object.entries(kind)) input.add(new Option(title, key));
    } else if (kind === 'textarea') {
      input = el('textarea');
      input.rows = 3;
    } else {
      input = el('input');
      Object.assign(input, textOptions, numeric[kind] ? { type: 'number', ...numeric[kind] } : { type: kind });
    }
    input.name = name;
    input.required = !!required || kind === 'year';
    if (max) input.maxLength = max;
    if (kind === 'checkbox') input.checked = !!value;
    else if (value != null) input.value = value;
    const container = el('label', label, kind === 'checkbox' ? 'checkbox' : '');
    container.dataset.field = name;
    container.append(input);
    fields.append(container);
  }

  function checklistEditor(initial) {
    const container = el('div', null, 'project-checklist');
    const list = el('div');
    const add = (step = {}) => {
      if (list.childElementCount >= 100) return;
      const text = el('input'), check = el('input');
      text.setAttribute('aria-label', 'รายละเอียดข้อ');
      check.setAttribute('aria-label', 'ทำข้อนี้แล้ว');
      text.maxLength = 300;
      text.value = step.text || '';
      check.type = 'checkbox';
      check.checked = !!step.done;
      const row = actions(check, text, button('เอาออก', () => row.remove()));
      list.append(row);
    };
    for (const step of initial || []) add(step);
    container.append(el('h4', 'Checklist'), list, button('เพิ่มข้อ', () => add()));
    fields.append(container);
    return () => Array.from(list.children).map(row => ({
      text: row.querySelector('input:not([type="checkbox"])').value.trim(), done: row.querySelector('input[type="checkbox"]').checked,
    })).filter(step => step.text);
  }

  function kpiFields() {
    const quantitative = form.elements.namedItem('kind').value === 'quantitative';
    for (const key of ['unit', 'target_value', 'actual_value', 'target_text', 'actual_text', 'achieved']) {
      const hide = ['unit', 'target_value', 'actual_value'].includes(key) !== quantitative;
      fields.querySelector('[data-field="' + key + '"]').hidden = hide;
      form.elements.namedItem(key).disabled = hide;
    }
  }

  function openForm(kind, item) {
    const original = current?.project;
    const today = bangkok.format(new Date());
    const defaults = {
      project: { fiscal_year: fiscalToday(), starts_on: today, ends_on: today, status: 'todo', priority: 'normal',
        visibility: 'private', progress: 0, budget: 0, is_template: node('project-tab').value === 'templates' },
      clone: { title: original?.title, fiscal_year: original?.fiscal_year + (original?.is_template ? 0 : 1) },
      milestone: { status: 'todo', progress: 0 },
      expense: { paid_on: today }, kpi: { kind: 'quantitative' },
    };
    const data = item || defaults[kind];
    fields.replaceChildren();
    for (const definition of definitions[kind]) addField(definition, data[definition[0]]);
    draft = { kind, item, id: item?.id || crypto.randomUUID(), project: original,
      checklist: kind === 'milestone' ? checklistEditor(item?.checklist) : undefined };
    node('project-form-title').textContent = { project: item ? 'แก้ไขโครงการ' : 'เพิ่มโครงการ', clone: 'คัดลอกโครงการ',
      milestone: 'กิจกรรมย่อย', expense: 'รายการเบิกจ่าย', kpi: 'ตัวชี้วัด' }[kind];
    form.hidden = false;
    if (kind === 'kpi') {
      form.elements.namedItem('kind').addEventListener('change', kpiFields);
      kpiFields();
    }
    form.elements.namedItem(kind === 'expense' ? 'details' : 'title').focus();
  }

  function closeForm() {
    draft = null;
    fields.replaceChildren();
    form.hidden = true;
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!draft) return;
    const { kind, item, id, project, checklist } = draft;
    const data = Object.fromEntries(new FormData(form));
    for (const [name,, type] of definitions[kind]) {
      if (numeric[type]) data[name] = data[name] === '' || data[name] === undefined ? null : Number(data[name]);
      if (type === 'checkbox') data[name] = !!data[name];
    }
    if (kind === 'kpi') data.achieved = data.achieved === 'true' ? true : data.achieved === 'false' ? false : null;
    if (kind === 'milestone') data.checklist = checklist();
    const action = kind === 'project' ? (item ? 'project-update' : 'project-create') :
      kind === 'clone' ? 'project-clone' : 'project-' + kind + '-save';
    if (kind === 'expense') {
      const estimate = Number(current.totals?.spent || 0) + Number(data.amount) - Number(item?.amount || 0);
      if (estimate > Number(project.budget) && !confirm('ยอดเบิกจ่ายจะเกินงบจัดสรร ต้องการบันทึกต่อหรือไม่?')) return;
    }
    change(event.submitter, action, { ...data, id, edit: !!item,
      ...(kind === 'clone' ? { project_id: project.id, target_id: id } : kind === 'project' ? {} : { project_id: project.id }) },
    result => detail(result.id || project.id), 'บันทึกแล้ว');
  });

  node('project-add').addEventListener('click', () => openForm('project'));
  node('project-cancel').addEventListener('click', closeForm);
  for (const id of ['project-tab', 'project-year', 'project-view']) node(id).addEventListener('change', () => browse());
  node('project-prev').addEventListener('click', () => { page--; browse(false); });
  node('project-next').addEventListener('click', () => { page++; browse(false); });
  return { browse, detail, clear() {
    generation++;
    sequence++;
    current = people = null;
    closeForm();
    detailPanel.replaceChildren();
    node('project-list').replaceChildren();
    node('project-year').value = '';
    node('project-tab').value = 'all';
    node('project-view').value = 'cards';
  } };
})();
