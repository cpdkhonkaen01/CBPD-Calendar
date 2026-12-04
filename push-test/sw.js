self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('ทดสอบ Web Push สำเร็จ', {
    body: 'มือถือเครื่องนี้รับการแจ้งเตือนจากปฏิทินงาน กพส. ได้แล้ว',
    tag: 'cbpd-push-test',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    const calendar = windows.find(client => new URL(client.url).pathname === '/');
    if(calendar) await calendar.focus();
    else await self.clients.openWindow('/');
  })());
});
