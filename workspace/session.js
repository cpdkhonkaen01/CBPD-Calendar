/* Public Supabase project settings shared by the calendar and workspace. */
const workspaceClient = (() => {
  const url = 'https://laemdvxpjyhbayexpjpy.supabase.co';
  const key = 'sb_publishable_qmACNwg1Oq2bGEhQIJygbw_NnmZLgg5';
  const storageKey = 'cbpd.workspace.session';
  let refreshPromise;

  function readSession() {
    try {
      return JSON.parse(sessionStorage.getItem(storageKey) || localStorage.getItem(storageKey) || 'null');
    } catch {
      return null;
    }
  }

  function clearSession() {
    sessionStorage.removeItem(storageKey);
    localStorage.removeItem(storageKey);
  }

  function saveSession(session, remember) {
    clearSession();
    const storage = remember ? localStorage : sessionStorage;
    storage.setItem(storageKey, JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at || Math.floor(Date.now() / 1000) + session.expires_in,
      remember,
    }));
  }

  async function request(path, body, accessToken, method = 'POST') {
    const response = await fetch(url + path, {
      method,
      cache: 'no-store',
      headers: {
        apikey: key,
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.success === false) {
      const error = new Error(data.message || 'เชื่อมต่อระบบพื้นที่ของฉันไม่สำเร็จ');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async function refreshSession() {
    const session = readSession();
    if (!session) return null;
    if (session.expires_at > Date.now() / 1000 + 45) return session.access_token;
    try {
      const refreshed = await request('/auth/v1/token?grant_type=refresh_token', { refresh_token: session.refresh_token });
      if (readSession()?.refresh_token !== session.refresh_token) return readSession()?.access_token || null;
      saveSession(refreshed, session.remember);
      return refreshed.access_token;
    } catch (error) {
      if ([400, 401, 403].includes(error.status) && readSession()?.refresh_token === session.refresh_token) clearSession();
      throw error;
    }
  }

  async function accessToken() {
    if (!refreshPromise) {
      refreshPromise = (navigator.locks
        ? navigator.locks.request(storageKey, refreshSession)
        : refreshSession()).finally(() => { refreshPromise = undefined; });
    }
    return refreshPromise;
  }

  async function call(action, payload = {}, authenticated = false) {
    const token = authenticated ? await accessToken() : null;
    if (authenticated && !token) {
      const error = new Error('กรุณาเข้าสู่ระบบ');
      error.status = 401;
      throw error;
    }
    try {
      return await request('/functions/v1/workspace', { ...payload, action }, token);
    } catch (error) {
      if (authenticated && error.status === 401) clearSession();
      throw error;
    }
  }

  async function logout() {
    const session = readSession();
    try {
      if (session) {
        const token = await accessToken();
        if (token) await request('/auth/v1/logout?scope=local', undefined, token);
      }
    } finally {
      clearSession();
    }
  }

  return { url, key, accessToken, call, saveSession, logout, clearSession, hasSession: () => !!readSession() };
})();
