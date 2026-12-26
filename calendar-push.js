'use strict';

async function loadPushReport(){
  if(!adminUnlocked) return;
  const report = document.getElementById('pushHistory');
  const summary = document.getElementById('adminPushStatus');
  report.replaceChildren();
  summary.textContent = 'กำลังตรวจสอบอุปกรณ์…';
  try{
    const data = await adminApiRequest('push-report',{password:adminPassword});
    if(!adminUnlocked) return;
    summary.textContent = 'ลงทะเบียนแล้ว ' + data.count + ' เครื่อง' + (data.history.length ? '' : ' · ยังไม่มีประวัติการส่ง');
    const labels = {sending:'กำลังส่ง',sent:'ส่งแล้ว',retry:'รอส่งซ้ำ',expired:'การลงทะเบียนหมดอายุ',failed:'ส่งไม่สำเร็จ'};
    const format = new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'short',timeStyle:'short'});
    for(const item of data.history){
      const line = document.createElement('p');
      line.textContent = [format.format(new Date(item.attempted_at)),labels[item.status],item.title].join(' · ');
      report.append(line);
    }
  }catch{ summary.textContent = 'โหลดประวัติไม่สำเร็จ กรุณาลองอีกครั้ง'; }
}
document.getElementById('refreshPushReport').onclick = loadPushReport;

(() => {
  const dialog = document.getElementById('pushDialog');
  const status = document.getElementById('pushStatus');
  const toggle = document.getElementById('pushToggle');
  const test = document.getElementById('pushTest');
  const open = document.getElementById('pushOpen');
  let registration, subscription, serverKey, active = false, busy = false;

  async function api(action){
    const res = await fetch(SUPABASE_URL+'/functions/v1/calendar-push',{
      method:'POST',headers:{'Content-Type':'application/json',apikey:SUPABASE_PUBLISHABLE_KEY},
      body:JSON.stringify({action,subscription:action==='key' ? undefined : subscription}),
      signal:AbortSignal.timeout(15000)
    });
    const result = await res.json();
    if(!res.ok) throw new Error(result.message || 'เชื่อมต่อระบบแจ้งเตือนไม่สำเร็จ');
    return result;
  }
  function showState(enabled){
    active = enabled;
    status.textContent = enabled ? 'เปิดรับแล้ว เมื่อแอดมินตั้งเวลาเตือน เครื่องนี้จะรับข้อความอัตโนมัติ' : 'ยังไม่ได้เปิดรับบนเครื่องนี้';
    toggle.textContent = enabled ? 'ปิดรับแจ้งเตือน' : 'เปิดรับแจ้งเตือน';
    test.hidden = !enabled;
    toggle.hidden = false;
  }
  async function run(work){
    if(busy) return;
    busy = toggle.disabled = test.disabled = open.disabled = true;
    try{ await work(); }
    catch(error){
      status.textContent = window.Notification?.permission === 'denied'
        ? 'กรุณาอนุญาตการแจ้งเตือนในการตั้งค่าเว็บไซต์หรืออุปกรณ์ แล้วลองอีกครั้ง'
        : /[ก-๙]/.test(error.message) ? error.message : 'ดำเนินการไม่สำเร็จ โปรดตรวจอินเทอร์เน็ตและสิทธิ์แจ้งเตือน แล้วลองใหม่';
    }finally{ busy = toggle.disabled = test.disabled = open.disabled = false; }
  }

  document.getElementById('pushClose').onclick = () => dialog.close();
  open.onclick = () => {
    dialog.showModal();
    toggle.hidden = test.hidden = true;
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
    if(ios && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches){
      status.textContent = 'บน iPhone และ iPad ใช้ iOS หรือ iPadOS 16.4 ขึ้นไป เปิดปฏิทินใน Safari แตะแชร์ → เพิ่มไปยังหน้าจอโฮม แล้วเปิดจากไอคอนนั้นเพื่อรับแจ้งเตือน';
      return;
    }
    if(!window.isSecureContext || !navigator.serviceWorker || !window.PushManager || !window.Notification){
      status.textContent = 'เครื่องนี้ยังไม่รองรับ กรุณาใช้เบราว์เซอร์รุ่นล่าสุดและเปิดเว็บผ่าน HTTPS';
      return;
    }
    run(async () => {
      status.textContent = 'กำลังตรวจสอบการลงทะเบียน…';
      registration = await navigator.serviceWorker.register('/app-sw.js');
      registration = await navigator.serviceWorker.ready;
      subscription = await registration.pushManager.getSubscription();
      const {publicKey} = await api('key');
      serverKey = Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')+'='), c=>c.charCodeAt(0));
      showState(subscription ? (await api('status')).active : false);
      if(Notification.permission==='denied') status.textContent = 'กรุณาอนุญาตการแจ้งเตือนในการตั้งค่าของเครื่องก่อน';
    });
  };
  toggle.onclick = () => run(async () => {
    if(active){
      await api('unsubscribe');
      showState(false);
      await subscription.unsubscribe();
      subscription = null;
      return;
    }
    // Request permission from a user gesture, including in Home Screen web apps.
    if(Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted'){
      status.textContent = 'ยังไม่ได้รับอนุญาต กรุณาเปิดสิทธิ์แจ้งเตือนในการตั้งค่าของเครื่อง';
      return;
    }
    subscription = await registration.pushManager.getSubscription() ||
      await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:serverKey});
    showState((await api('subscribe')).active);
  });
  test.onclick = () => run(async () => {
    status.textContent = 'กำลังส่งข้อความทดสอบ…';
    await api('test');
    status.textContent = 'ส่งข้อความทดสอบแล้ว กรุณาตรวจดูแถบแจ้งเตือนของเครื่องนี้';
  });
})();
