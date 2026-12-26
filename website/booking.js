import { mountShop } from './app.js';

async function request(path, data) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(path, {
      method: data ? 'POST' : 'GET', signal: controller.signal,
      mode: 'same-origin', referrerPolicy: 'same-origin', redirect: 'error',
      credentials: 'omit', cache: 'no-store',
      ...(data ? {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)} : {}),
    });
    return {status: response.status, body: response.ok ? await response.json() : null};
  } finally { clearTimeout(timeout); }
}

mountShop(document.getElementById('membership'), {
  catalog: () => request('/api/catalog'),
  submit: data => request('/api/bookings', data),
  preset: new URLSearchParams(location.search).get('service'),
});
