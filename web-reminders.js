'use strict';

const webReminderController = (() => {
  const preset = document.getElementById('reminderPreset');
  const custom = document.getElementById('reminderMinutes');
  const save = document.getElementById('saveReminder');
  const status = document.getElementById('reminderStatus');
  const panel = document.getElementById('webReminders');
  const cards = new Map();
  const minute = 60000;
  const thaiDate = ms => new Date(ms + 7 * 3600000).toISOString().slice(0, 10);
  let minutes = null;
  let tasks = [];
  let sequence = 0;
  let saving = false;
  let loadingForm = false;
  let dismissed = {};
  const storageKey = 'cbpd.dismissedReminders';
  function readDismissed(){
    try { dismissed = JSON.parse(localStorage.getItem(storageKey) || '{}') || {}; }
    catch { /* Keep dismissals in memory when storage is unavailable. */ }
  }
  readDismissed();

  function render(){
    const now = Date.now();
    const active = new Set();
    if(minutes !== null && !document.hidden) for(const task of tasks){
      if(isAllDayTask(task)) continue;
      const start = Date.parse(task.date + 'T' + task.startTime + ':00+07:00');
      const key = task.id + ':' + start;
      // Catch up when the calendar is reopened before the appointment.
      if(!Number.isFinite(start) || now < start - minutes * minute || now >= start + minute || dismissed[key]) continue;
      active.add(key);
      let card = cards.get(key);
      if(!card){
        card = document.createElement('article');
        const info = document.createElement('div');
        info.append(document.createElement('strong'), document.createElement('span'));
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = 'ปิด';
        close.onclick = () => {
          readDismissed();
          for(const id in dismissed) if(dismissed[id] < Date.now()) delete dismissed[id];
          dismissed[key] = start + minute;
          try { localStorage.setItem(storageKey, JSON.stringify(dismissed)); } catch {}
          render();
        };
        card.append(info, close);
        cards.set(key, card);
      }
      const left = Math.ceil((start - now) / minute);
      const when = left > 0 ? 'อีก ' + left + ' นาที' : 'ถึงเวลาแล้ว';
      const day = task.date === thaiDate(now) ? 'วันนี้' : 'พรุ่งนี้';
      const heading = when + ' · ' + day + ' เวลา ' + task.startTime.replace(':', '.') + ' น.';
      const title = task.title + (task.location ? ' · ' + task.location : '');
      const [label, detail] = card.firstChild.children;
      if(label.textContent !== heading) label.textContent = heading;
      if(detail.textContent !== title) detail.textContent = title;
      if(!card.isConnected) panel.append(card);
    }
    for(const [key, card] of cards){
      if(!active.has(key)){
        card.remove();
        cards.delete(key);
      }
    }
  }

  async function read(table, params){
    const response = await fetch(SUPABASE_URL + '/rest/v1/' + table + '?' + new URLSearchParams(params), {
      headers:{apikey:SUPABASE_PUBLISHABLE_KEY}, cache:'no-store',
    });
    if(!response.ok) throw new Error('โหลดข้อมูลแจ้งเตือนไม่สำเร็จ');
    return response.json();
  }

  function updateCustom(){
    custom.parentElement.hidden = preset.value !== 'custom';
  }
  async function refresh(){
    if(saving || document.hidden || !isSupabaseConfigured()) return;
    const request = ++sequence;
    try{
      const rows = await read('calendar_settings', {select:'value', key:'eq.web_reminder'});
      if(request !== sequence) return;
      const value = rows[0]?.value?.[0] ?? null;
      if(value !== null && (!Number.isInteger(value) || value < 0 || value > 1440)) throw new Error('เวลาเตือนไม่ถูกต้อง');
      minutes = value;
      if(loadingForm){
        loadingForm = false;
        preset.value = minutes === null ? 'off' : String(minutes);
        if(!preset.value){
          preset.value = 'custom';
          custom.value = minutes;
        }
        updateCustom();
        preset.disabled = save.disabled = false;
        status.textContent = '';
      }
      // Query independently of the month and filters currently on screen.
      const now = Date.now();
      const upcoming = minutes === null ? [] : await read('calendar_tasks', {
        select:'id,title,start_date,start_time,end_time,location',
        start_date:'in.(' + thaiDate(now) + ',' + thaiDate(now + 1440 * minute) + ')',
        order:'start_date.asc,start_time.asc',
      });
      if(request !== sequence) return;
      tasks = upcoming.filter(row => row.start_time).map(supabaseRowToTask);
      render();
    }catch(error){
      if(request !== sequence) return;
      if(loadingForm) status.textContent = 'โหลดเวลาเตือนไม่สำเร็จ ระบบจะลองอีกครั้ง';
      console.warn(error);
    }
  }

  preset.onchange = updateCustom;
  document.getElementById('webReminderForm').onsubmit = event => {
    event.preventDefault();
    save.click();
  };
  save.onclick = async () => {
    if(!adminUnlocked || saving || loadingForm) return;
    if(preset.value === 'custom' && !custom.reportValidity()) return;
    const value = preset.value === 'off' ? null : Number(preset.value === 'custom' ? custom.value : preset.value);
    ++sequence;
    saving = preset.disabled = custom.disabled = save.disabled = true;
    status.textContent = 'กำลังบันทึก…';
    try{
      await adminApiRequest('save-web-reminder', {password:adminPassword, minutes:value});
      minutes = value;
      render();
      status.textContent = value === null ? 'ปิดการแจ้งเตือนแล้ว' : 'บันทึกเวลาเตือนแล้ว';
    }catch(error){
      status.textContent = error.message || 'บันทึกเวลาเตือนไม่สำเร็จ';
    }finally{
      saving = custom.disabled = false;
      preset.disabled = save.disabled = loadingForm;
      refresh();
    }
  };
  window.addEventListener('storage', event => {
    if(event.key === storageKey){ readDismissed(); render(); }
  });
  document.addEventListener('visibilitychange', () => {
    if(!document.hidden) refresh();
  });
  window.addEventListener('online', refresh);
  setInterval(refresh, minute);
  setInterval(() => { if(!document.hidden) render(); }, 1000);
  refresh();
  return {refresh, open(){
    loadingForm = preset.disabled = save.disabled = true;
    status.textContent = 'กำลังโหลดเวลาเตือน…';
    refresh();
  }};
})();
