const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const context = { module: {exports: {}}, URLSearchParams, AbortController, setTimeout, clearTimeout };
require('node:vm').runInNewContext(fs.readFileSync(__dirname + '/booking.js', 'utf8'), context);
const { mount, services } = context.module.exports;
const html = fs.readFileSync(__dirname + '/index.html', 'utf8');

function fixture(service, fetch) {
  function field(id) {
    return {
      id, hidden: false, value: '', listeners: {},
      addEventListener(name, handler) { this.listeners[name] = handler; },
      focus() { this.focused = true; },
      setAttribute(key, value) { this[key] = value; },
    };
  }
  const fields = Object.fromEntries(Array.from(html.matchAll(/ id="([^"]+)"/g), m => [m[1], field(m[1])]));
  const radios = ['install', 'setup'].map(value => ({ ...field(value), value, checked: value === service }));
  const form = fields.booking;
  form.querySelectorAll = () => radios;
  form.reset = () => { fields['booking-email'].value = ''; fields['booking-consent'].checked = false; };
  form.reportValidity = () => true;
  fields['booking-success'].hidden = true;
  fields['booking-email'].value = 'example@example.invalid';
  fields['booking-consent'].checked = true;
  mount({ getElementById: id => fields[id] }, {
    crypto: { randomUUID }, location: { search: '?service=' + service }, fetch,
  });
  return { fields, form, send: () => form.listeners.submit({ preventDefault() {} }) };
}
const receipt = (price, status = 201) => ({
  status, json: async () => ({ status: 'pending', orderId: randomUUID(), price }),
});

test('both services show server receipts without accepting a client price', async () => {
  assert.deepEqual(Object.values(services).map(s => s.price), [29, 59]);
  for (const [name, { price }] of Object.entries(services)) {
    let calls = 0;
    const { form, fields, send } = fixture(name, async (url, options) => {
      assert.equal(url, '/api/bookings');
      assert.equal(options.method, 'POST');
      assert.equal(options.credentials, 'omit');
      const data = JSON.parse(options.body);
      assert.deepEqual(Object.keys(data).sort(), ['consent', 'email', 'requestId', 'service']);
      assert.equal(data.service, name);
      assert.equal(data.consent, true);
      calls++;
      return receipt(price);
    });
    assert.ok(fields.book.textContent.endsWith('¥' + price));
    await Promise.all([send(), send()]);
    assert.equal(calls, 1);
    assert.equal(form.hidden, true);
    assert.equal(fields['booking-success'].hidden, false);
    assert.ok(fields['booking-summary'].textContent.endsWith('¥' + price));
    assert.equal(fields['booking-email'].value, '');
    fields['book-again'].listeners.click();
    assert.equal(form.hidden, false);
    await send();
    assert.equal(calls, 1, 'renewed consent required');
  }
});
test('lost receipt reuses id on retry and accepts the duplicate receipt', async () => {
  const ids = [];
  const { fields, send } = fixture('install', async (_, options) => {
    ids.push(JSON.parse(options.body).requestId);
    if (ids.length === 1) throw new Error('timeout');
    return receipt(29, 200);
  });
  await send();
  assert.equal(fields['booking-success'].hidden, true);
  assert.equal(fields.book.disabled, false);
  await send();
  assert.equal(ids[0], ids[1]);
  assert.equal(fields['booking-success'].hidden, false);
});
test('failed requests and wrong prices never show a success receipt', async () => {
  for (const response of [{status:400}, {status:429}, {status:503}, receipt(59)]) {
    const { fields, send } = fixture('install', async () => response);
    await send();
    assert.equal(fields['booking-success'].hidden, true);
    assert.equal(fields['booking-error'].hidden, false);
    assert.equal(fields.book.disabled, false);
  }
});
