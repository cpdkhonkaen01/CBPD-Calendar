const appInstallButton = document.getElementById('btnInstallCalendar');
let calendarInstallPrompt = null;

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  calendarInstallPrompt = event;
  appInstallButton.hidden = false;
});

window.addEventListener('appinstalled', () => {
  calendarInstallPrompt = null;
  appInstallButton.hidden = true;
});

appInstallButton.addEventListener('click', async () => {
  if(!calendarInstallPrompt) return;
  const prompt = calendarInstallPrompt;
  calendarInstallPrompt = null;
  appInstallButton.hidden = true;
  try{
    await prompt.prompt();
  }catch{
    showToast('เปิดเมนู ⋮ ใน Chrome แล้วเลือกติดตั้งแอป', 'warn');
  }
});

if(window.isSecureContext && 'serviceWorker' in navigator){
  navigator.serviceWorker.register('/app-sw.js').catch(error => {
    console.warn('Calendar service worker registration failed', error);
  });
}
