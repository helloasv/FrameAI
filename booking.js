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
  status: data => request('/api/order-status', data),
  openPayment: async url => {
    if (typeof url !== 'string' || !/^https:\/\/qr\.alipay\.com\/[A-Za-z0-9_-]{6,160}(?![\s\S])/.test(url)) throw new Error('Invalid payment link');
    // Run synchronously inside the explicit click gesture and retain this order page.
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.referrerPolicy = 'no-referrer';
    link.click();
  },
  orders: new URLSearchParams(location.search).get('orders') === '1',
  preset: new URLSearchParams(location.search).get('service'),
});
