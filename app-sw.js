self.addEventListener('fetch', event => {
  if(event.request.mode !== 'navigate' || new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(fetch(event.request).catch(() => new Response(`<!doctype html>
<html lang="th">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ปฏิทินงาน กลุ่ม กพส.</title>
<style>body{font:1rem system-ui,sans-serif;color:#16453a;background:#f1fcf7;margin:10vh auto;padding:1rem;max-width:28rem}a{color:#08775b;font-weight:700}</style>
<h1>ยังไม่ได้เชื่อมต่ออินเทอร์เน็ต</h1>
<p>เชื่อมต่ออินเทอร์เน็ตเพื่อดูข้อมูลปฏิทินล่าสุด</p>
<p><a href="/">ลองเปิดปฏิทินอีกครั้ง</a></p>
</html>`, {headers: {'Content-Type': 'text/html; charset=utf-8'}})));
});
