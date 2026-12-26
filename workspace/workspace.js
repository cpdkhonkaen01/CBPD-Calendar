(() => {
  const byId = id => document.getElementById(id);
  const status = byId('status');
  const personSelect = byId('person');
  const form = byId('account-form');
  const submit = byId('submit-account');
  const codeDisplay = byId('issued-code');
  let mode = 'login';
  let profile;
  let codeTimeout;
  const fragment = new URLSearchParams(location.hash.slice(1));
  let bootstrap = fragment.get('setup');
  const bootstrapPerson = fragment.get('person');
  if (bootstrap) history.replaceState(null, '', location.pathname + location.search);

  function showStatus(message = '') {
    status.textContent = message;
  }

  function setMode(next) {
    mode = next;
    const needsCode = mode !== 'login';
    const recovery = mode === 'recovery';
    const firstAdmin = mode === 'activation' && !!bootstrap;
    byId('activation-fields').hidden = !needsCode;
    byId('confirmation-fields').hidden = !needsCode;
    for (const name of ['login', 'activation', 'recovery']) {
      byId(name + '-mode').setAttribute('aria-pressed', String(name === mode));
    }
    const codeInput = byId('activation-code');
    codeInput.required = needsCode;
    codeInput.type = firstAdmin ? 'password' : 'text';
    codeInput.inputMode = firstAdmin ? 'text' : 'numeric';
    codeInput.maxLength = firstAdmin ? 5 : 6;
    codeInput.pattern = firstAdmin ? '[A-Za-z0-9]{5}' : '[0-9]{6}';
    byId('confirmation').required = needsCode;
    personSelect.disabled = firstAdmin;
    byId('activation-code').value = byId('confirmation').value = byId('password').value = '';
    byId('password').autocomplete = needsCode ? 'new-password' : 'current-password';
    byId('password').minLength = needsCode ? byId('confirmation').minLength : 0;
    byId('password-label').textContent = needsCode ? 'ตั้งรหัสผ่าน' : 'รหัสผ่าน';
    byId('code-label').textContent = firstAdmin ? 'รหัสเปิดใช้งานผู้ดูแล 5 ตัว' :
      recovery ? 'รหัสกู้บัญชี 6 หลัก' : 'รหัสเปิดใช้งาน 6 หลัก';
    byId('code-help').textContent = firstAdmin ? 'กรอกรหัสที่ได้รับพร้อมลิงก์ส่วนตัว แล้วตั้งรหัสผ่านของคุณเอง' : recovery
      ? 'ติดต่อผู้ดูแลระบบเพื่อยืนยันตัวตนและรับรหัสกู้บัญชีเป็นการส่วนตัว สำหรับบัญชีผู้ดูแลให้ติดต่อผู้ดูแล Supabase'
      : 'ขอรหัสเปิดใช้งานจากผู้ดูแลระบบ';
    submit.textContent = recovery ? 'ตั้งรหัสผ่านใหม่' : needsCode ? 'เปิดใช้งานบัญชี' : 'เข้าสู่ระบบ';
    showStatus();
  }

  async function loadDirectory() {
    submit.disabled = true;
    const retry = byId('reload-directory');
    retry.hidden = true;
    try {
      const { people } = await workspaceClient.call('directory');
      const previous = personSelect.value;
      personSelect.options.length = 1;
      for (const person of people) {
        personSelect.add(new Option([person.display_name, person.position].filter(Boolean).join(' · '), person.id));
      }
      if (previous) personSelect.value = previous;
      if (people.length) {
        submit.disabled = false;
      } else {
        showStatus('ยังไม่มีรายชื่อเจ้าหน้าที่ กรุณาติดต่อผู้ดูแลระบบ');
      }
    } catch (error) {
      retry.hidden = false;
      showStatus(error.message);
    }
  }

  function clearCode() {
    clearTimeout(codeTimeout);
    codeDisplay.textContent = '';
  }

  async function issueCode(person, purpose) {
    clearCode();
    const result = await workspaceClient.call(purpose === 'recovery' ? 'issue-recovery' : 'issue', { person: person.id }, true);
    const label = purpose === 'recovery' ? 'รหัสกู้บัญชี' : 'รหัสเปิดใช้งาน';
    codeDisplay.textContent = person.display_name + ' · ' + label + ' ' + result.code + ' · ใช้ได้ 10 นาที';
    codeTimeout = setTimeout(clearCode, result.expiresIn * 1000);
  }

  function revokeCode(person) {
    return actionButton('เพิกถอนรหัส', async () => {
      await workspaceClient.call('revoke-code', { person: person.id }, true);
      clearCode();
      showStatus('เพิกถอนรหัสแล้ว');
    });
  }

  function actionButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        showStatus();
        await action();
      } catch (error) {
        showStatus(error.message);
      } finally {
        button.disabled = false;
      }
    });
    return button;
  }

  async function loadAdminDirectory() {
    const { people } = await workspaceClient.call('admin-directory', {}, true);
    const rows = people.map(person => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const state = person.enabled ? (person.user_id ? 'เปิดใช้แล้ว' : 'รอเปิดใช้งาน') : 'ระงับ';
      label.textContent = person.display_name + ' · ' + state;
      row.append(label);
      if (person.id === profile.id) return row;

      const actions = document.createElement('div');
      actions.className = 'account-actions';
      if (person.enabled && !person.user_id) {
        actions.append(actionButton('ออกรหัส 6 หลัก', () => issueCode(person, 'activation')), revokeCode(person));
      } else if (person.enabled && person.role !== 'admin') {
        actions.append(actionButton('ออกรหัสกู้บัญชี', () => issueCode(person, 'recovery')), revokeCode(person));
      }
      const role = document.createElement('select');
      role.setAttribute('aria-label', 'บทบาทของ ' + person.display_name);
      for (const value of ['member', 'manager', 'admin']) role.add(new Option(value, value));
      role.value = person.role;
      const update = async enabled => {
        await workspaceClient.call('set-access', { person: person.id, role: role.value, enabled }, true);
        clearCode();
        await loadAdminDirectory();
        showStatus('บันทึกสิทธิ์แล้ว');
      };
      if (person.user_id) actions.append(role, actionButton('บันทึกบทบาท', () => update(person.enabled)));
      actions.append(actionButton(person.enabled ? 'ระงับ' : 'เปิดใช้', () => update(!person.enabled)));
      row.append(actions);
      return row;
    });
    byId('admin-directory').replaceChildren(...rows);
  }

  async function showWorkspace() {
    const data = await workspaceClient.call('me', {}, true);
    profile = data.person;
    byId('account-name').textContent = profile.display_name;
    byId('account-position').textContent = profile.position;
    byId('sign-out').hidden = byId('workspace-home').hidden = byId('password-settings').hidden = false;
    byId('sign-in').hidden = true;
    showStatus();
    workspaceBoard.open(profile);
    if (profile.role === 'admin') {
      byId('account-admin').hidden = false;
      try { await loadAdminDirectory(); } catch (error) { showStatus(error.message); }
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const person = personSelect.value;
    const password = byId('password').value;
    if (mode !== 'login' && password !== byId('confirmation').value) {
      showStatus('รหัสผ่านทั้งสองช่องต้องตรงกัน');
      return;
    }
    submit.disabled = true;
    try {
      if (mode !== 'login') {
        const action = mode === 'recovery' ? 'recover' : 'activate';
        await workspaceClient.call(action, {
          person, password, code: byId('activation-code').value,
          ...(action === 'activate' && bootstrap ? { bootstrap } : {}),
        });
        bootstrap = null;
        setMode('login');
      }
      const { session } = await workspaceClient.call('login', { person, password });
      workspaceClient.saveSession(session, byId('remember').checked);
      form.reset();
      const next = new URLSearchParams(location.search).get('next');
      if (next === '/') {
        location.replace('/');
        return;
      }
      await showWorkspace();
    } catch (error) {
      showStatus(error.message);
    } finally {
      byId('password').value = byId('confirmation').value = byId('activation-code').value = '';
      submit.disabled = false;
    }
  });

  function hideWorkspace() {
    workspaceBoard.clear();
    clearCode();
    byId('account-admin').hidden = byId('workspace-home').hidden = byId('sign-out').hidden = byId('password-settings').hidden = true;
    byId('admin-directory').replaceChildren();
    byId('account-name').textContent = byId('account-position').textContent = '';
    profile = null;
  }

  async function returnToLogin(message) {
    hideWorkspace();
    byId('sign-in').hidden = false;
    setMode('login');
    showStatus(message);
    await loadDirectory();
  }

  byId('password-form').addEventListener('submit', async event => {
    event.preventDefault();
    const password = byId('new-password').value;
    if (password !== byId('repeat-password').value) {
      showStatus('รหัสผ่านใหม่ทั้งสองช่องต้องตรงกัน');
      return;
    }
    const button = byId('save-password');
    button.disabled = true;
    try {
      await workspaceClient.call('change-password', {
        currentPassword: byId('current-password').value,
        password,
      }, true);
      workspaceClient.clearSession();
      await returnToLogin('เปลี่ยนรหัสผ่านแล้ว กรุณาเข้าสู่ระบบอีกครั้ง');
    } catch (error) {
      if (error.status === 401) await returnToLogin(error.message);
      else showStatus(error.message);
    } finally {
      event.target.reset();
      button.disabled = false;
    }
  });

  byId('sign-out').addEventListener('click', async () => {
    hideWorkspace();
    let message = 'ออกจากระบบแล้ว';
    try { await workspaceClient.logout(); }
    catch { message = 'ออกจากระบบบนอุปกรณ์นี้แล้ว แต่ยืนยันการเพิกถอนเซสชันกับเซิร์ฟเวอร์ไม่ได้'; }
    await returnToLogin(message);
  });
  byId('reload-directory').addEventListener('click', loadDirectory);
  byId('reload-admin').addEventListener('click', async () => {
    clearCode();
    try { await loadAdminDirectory(); showStatus(); } catch (error) { showStatus(error.message); }
  });
  byId('login-mode').addEventListener('click', () => { bootstrap = null; setMode('login'); });
  byId('activation-mode').addEventListener('click', () => setMode('activation'));
  byId('recovery-mode').addEventListener('click', () => { bootstrap = null; setMode('recovery'); });

  async function initialize() {
    if (workspaceClient.hasSession()) {
      try { await showWorkspace(); return; }
      catch (error) {
        if ([401, 403].includes(error.status)) workspaceClient.clearSession();
        showStatus(error.message);
      }
    } else {
      showStatus();
    }
    byId('sign-in').hidden = false;
    await loadDirectory();
    if (bootstrap && Array.from(personSelect.options).some(option => option.value === bootstrapPerson)) {
      personSelect.value = bootstrapPerson;
      setMode('activation');
      showStatus('ตั้งรหัสผ่านสำหรับบัญชีผู้ดูแลคนแรก');
    }
  }

  initialize();
})();
