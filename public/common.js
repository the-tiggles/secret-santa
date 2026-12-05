// Shared helpers for all pages.
const $ = (sel) => document.querySelector(sel);

async function api(method, url, body, headers = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const saved = {
  adminKey: (id) => localStorage.getItem(`ss:admin:${id}`),
  setAdminKey: (id, key) => localStorage.setItem(`ss:admin:${id}`, key),
  myToken: (id) => localStorage.getItem(`ss:me:${id}`),
  setMyToken: (id, t) => localStorage.setItem(`ss:me:${id}`, t),
  clearMyToken: (id) => localStorage.removeItem(`ss:me:${id}`),
};

function showMsg(el, text, kind = 'error') {
  el.className = `msg ${kind}`;
  el.textContent = text || '';
}

function groupIdFromPath() {
  return decodeURIComponent(location.pathname.split('/')[2] || '').toUpperCase();
}

function copyField(input, button) {
  navigator.clipboard.writeText(input.value).then(() => {
    const old = button.textContent;
    button.textContent = 'Copied!';
    setTimeout(() => (button.textContent = old), 1500);
  });
}
