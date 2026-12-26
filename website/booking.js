(() => {
  'use strict';
  const services = Object.freeze({
    install: { title: 'FrameAI 安装指导', price: 29 },
    setup: { title: 'FrameAI 配置指导', price: 59 },
  });
  function mount(doc, api) {
    const byId = id => doc.getElementById(id);
    const form = byId('booking');
    const submit = byId('book');
    const email = byId('booking-email');
    const consent = byId('booking-consent');
    const error = byId('booking-error');
    const success = byId('booking-success');
    const radios = [...form.querySelectorAll('input[name="service"]')];
    const selected = () => radios.find(r => r.checked).value;
    const preset = new URLSearchParams(api.location.search).get('service');
    const option = radios.find(r => r.value === preset);
    if (option) option.checked = true;
    let pending = false;
    let attempted;
    function label() {
      submit.textContent = pending ? '正在提交…' : '提交预约 · ¥' + services[selected()].price;
    }
    function busy(value) {
      pending = value;
      for (const field of [submit, consent, email, ...radios]) field.disabled = value;
      form.setAttribute('aria-busy', String(value));
      label();
    }
    function fail(message) {
      error.textContent = message;
      error.hidden = false;
    }
    radios.forEach(r => r.addEventListener('change', label));
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (pending || form.hidden || !form.reportValidity() || !consent.checked) return;
      error.hidden = true;
      const service = selected();
      const contact = email.value.trim();
      if (!api.crypto?.randomUUID) return fail('请使用支持 HTTPS 的新版浏览器打开官网后再提交。');
      // Keep one key across retries, even if the server saved the request before a timeout.
      if (attempted?.email !== contact || attempted.service !== service) {
        attempted = { service, email: contact, consent: true, requestId: api.crypto.randomUUID() };
      }
      busy(true);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await api.fetch('/api/bookings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(attempted), signal: controller.signal, credentials: 'omit',
          redirect: 'error', mode: 'same-origin', referrerPolicy: 'same-origin',
        });
        if (response.status === 429) return fail('提交过于频繁，请稍后再试。');
        if (response.status === 400 || response.status === 422) return fail('请检查邮箱格式和选择的服务。');
        if (![200, 201].includes(response.status)) throw new Error('No receipt');
        const receipt = await response.json();
        if (receipt.status !== 'pending' || receipt.price !== services[service].price ||
            typeof receipt.orderId !== 'string' || !/^[0-9a-f-]{36}$/i.test(receipt.orderId)) {
          throw new Error('Receipt mismatch');
        }
        byId('booking-id').textContent = receipt.orderId;
        byId('booking-summary').textContent = services[service].title + ' · ¥' + receipt.price;
        attempted = undefined;
        form.reset();
        form.hidden = true;
        success.hidden = false;
        success.focus();
      } catch {
        fail('尚未收到预约回执。请保留当前页面，稍后直接重试，同一请求只会登记一次。');
      } finally {
        clearTimeout(timeout);
        busy(false);
      }
    });
    byId('book-again').addEventListener('click', () => {
      success.hidden = true;
      form.hidden = false;
      radios[0].focus();
    });
    busy(false);
  }
  if (typeof module !== 'undefined') module.exports = { mount, services };
  if (typeof document !== 'undefined') mount(document, window);
})();
