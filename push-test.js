const testPushButton = document.getElementById('btnTestWebPush');
const testPushStatus = document.getElementById('adminPushStatus');

function pushBase64Url(value){
  return btoa(String.fromCharCode(...new Uint8Array(value)))
    .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function createPushTestRequest(registration){
  const algorithm = {name: 'ECDSA', namedCurve: 'P-256'};
  const keys = await crypto.subtle.generateKey(algorithm, false, ['sign', 'verify']);
  const publicKey = await crypto.subtle.exportKey('raw', keys.publicKey);
  const previous = await registration.pushManager.getSubscription();
  if(previous) await previous.unsubscribe();
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: publicKey,
  });
  const encode = value => pushBase64Url(new TextEncoder().encode(JSON.stringify(value)));
  const header = encode({typ: 'JWT', alg: 'ES256'});
  const claims = encode({
    aud: new URL(subscription.endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 120,
    sub: location.origin,
    ep: subscription.endpoint,
  });
  const unsigned = header + '.' + claims;
  const signature = await crypto.subtle.sign(
    {name: 'ECDSA', hash: 'SHA-256'}, keys.privateKey, new TextEncoder().encode(unsigned),
  );
  return {endpoint: subscription.endpoint, key: pushBase64Url(publicKey), jwt: unsigned + '.' + pushBase64Url(signature)};
}

testPushButton.addEventListener('click', async () => {
  if(!adminUnlocked) return;
  if(!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)){
    testPushStatus.textContent = 'กรุณาเปิดเว็บนี้ใน Chrome บน Android เพื่อทดสอบ';
    return;
  }
  testPushButton.disabled = true;
  testPushStatus.textContent = 'กำลังทดสอบการแจ้งเตือน…';
  try{
    const permission = await Notification.requestPermission();
    if(permission !== 'granted'){
      testPushStatus.textContent = 'กรุณาอนุญาตการแจ้งเตือนให้เว็บไซต์นี้ใน Chrome';
      return;
    }
    // A separate scope keeps this temporary test subscription independent of any calendar subscription.
    const registration = await navigator.serviceWorker.register('/push-test/sw.js', {scope: '/push-test/'});
    const worker = registration.installing || registration.waiting || registration.active;
    if(!worker) throw new Error('เริ่มระบบแจ้งเตือนไม่สำเร็จ');
    if(worker.state !== 'activated'){
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => finish(new Error('ระบบแจ้งเตือนใช้เวลาเริ่มต้นนานเกินไป')), 10000);
        function finish(error){
          clearTimeout(timeout);
          worker.removeEventListener('statechange', check);
          if(error) reject(error); else resolve();
        }
        function check(){
          if(worker.state === 'activated') finish();
          if(worker.state === 'redundant') finish(new Error('เริ่มระบบแจ้งเตือนไม่สำเร็จ'));
        }
        worker.addEventListener('statechange', check);
        check();
      });
    }
    const request = await createPushTestRequest(registration);
    const response = await fetch(`${SUPABASE_URL}/functions/v1/web-push-test`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', apikey: SUPABASE_PUBLISHABLE_KEY},
      body: JSON.stringify(request),
    });
    const result = await response.json();
    if(!response.ok || !result.success) throw new Error(result.message || 'ส่ง Web Push ทดสอบไม่สำเร็จ');
    testPushStatus.textContent = 'ส่งแล้ว ลองดูในแถบการแจ้งเตือนของมือถือ';
  }catch(error){
    testPushStatus.textContent = error.message || 'ทดสอบ Web Push ไม่สำเร็จ';
  }finally{
    testPushButton.disabled = false;
  }
});
