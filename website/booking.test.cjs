const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { JSDOM } = require("jsdom");

const source = (name) => fs.readFileSync(__dirname + "/" + name, "utf8");
const uri = (text) =>
  "data:text/javascript;base64," + Buffer.from(text).toString("base64");
const appUri = uri(source("app.js"));
const app = import(appUri);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const response = (price, status = 201, body = {}) => ({
  status,
  body: { status: "pending", orderId: randomUUID(), price, ...body },
});

function documentFixture(t, search = "") {
  const dom = new JSDOM(source("index.html"), {
    url: "https://frameai.invalid/" + search,
  });
  const { document, HTMLDialogElement, Event } = dom.window;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  t.after(() => dom.window.close());
  const get = (selector) => document.querySelector(selector);
  return { dom, document, get };
}
async function fixture(t, overrides = {}) {
  const { mountShop, titles } = await app;
  const doc = documentFixture(t);
  const items = [...titles.keys()].map((id) => ({
    id,
    price: { install: 29, setup: 59 }[id] ?? null,
  }));
  const api = {
    catalog: async () => ({ status: 200, body: { items } }),
    submit: async (data) => response(data.expectedPrice),
    ...overrides,
  };
  const shop = mountShop(doc.get("#membership"), api);
  t.after(() => shop.destroy());
  const open = (id) => doc.get(`[data-item="${id}"]`).click();
  const fill = () => {
    doc.get("[type=email]").value = "example@example.invalid";
    doc.get("[type=checkbox]").checked = true;
  };
  const send = () =>
    doc
      .get("form")
      .dispatchEvent(
        new doc.dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );
  return { ...doc, shop, items, api, open, fill, send };
}

test("all choices remain disabled until a complete valid catalog arrives, refreshes deduplicate", async (t) => {
  const load = deferred();
  let calls = 0;
  const f = await fixture(t, {
    catalog: () => {
      calls++;
      return load.promise;
    },
  });
  assert.ok(
    [...f.document.querySelectorAll("[data-item]")].every(
      (button) => button.disabled,
    ),
  );
  assert.equal(f.get(".ms-refresh").disabled, true);
  const first = f.shop.refresh(),
    second = f.shop.refresh();
  assert.equal(first, second);
  assert.equal(calls, 1);
  f.open("install");
  assert.equal(f.get("dialog").open, false);
  load.resolve({ status: 200, body: { items: f.items } });
  await first;
  assert.ok(
    [...f.document.querySelectorAll("[data-item]")].every(
      (button) => !button.disabled,
    ),
  );
});

test("invalid or unavailable catalogs fail closed and allow a fresh retry", async (t) => {
  for (const mode of [
    "missing",
    "duplicate",
    "negative",
    "fraction",
    "zero",
    "too-large",
    "unavailable",
  ]) {
    await t.test(mode, async (t) => {
      let invalid = true;
      const f = await fixture(t, {
        catalog: async () => {
          await tick();
          let items = f.items.map((item) => ({ ...item }));
          if (invalid) {
            if (mode === "missing") items.pop();
            if (mode === "duplicate") items.push(items[0]);
            if (["negative", "fraction", "zero", "too-large"].includes(mode))
              items[0].price = {
                negative: -1,
                fraction: 1.2,
                zero: 0,
                "too-large": 100001,
              }[mode];
          }
          return {
            status: invalid && mode === "unavailable" ? 503 : 200,
            body: { items },
          };
        },
      });
      await f.shop.refresh();
      assert.ok(
        [...f.document.querySelectorAll("[data-item]")].every(
          (button) => button.disabled,
        ),
      );
      assert.equal(f.get(".ms-load").hidden, false);
      invalid = false;
      await f.shop.refresh();
      assert.equal(f.get(".ms-load").hidden, true);
      assert.equal(f.get('[data-item="install"]').disabled, false);
    });
  }
});

test("fixed-price orders and null-price inquiries require email and consent and show verified receipts", async (t) => {
  for (const [service, price] of [
    ["install", 29],
    ["setup", 59],
    ["chatgpt-plus", null],
  ]) {
    await t.test(service, async (t) => {
      const sent = [];
      const f = await fixture(t, {
        submit: async (data) => {
          sent.push({ ...data });
          return response(price);
        },
      });
      await f.shop.refresh();
      f.open(service);
      assert.equal(f.get("dialog").open, true);
      assert.match(
        f.get(".ms-total").textContent,
        price === null ? /人工报价/ : new RegExp("¥" + price),
      );
      f.send();
      await tick();
      assert.equal(sent.length, 0);
      f.get("[type=email]").value = "bad-email";
      f.get("[type=checkbox]").checked = true;
      f.send();
      await tick();
      assert.equal(sent.length, 0);
      f.fill();
      f.send();
      await tick();
      assert.equal(sent.length, 1);
      assert.deepEqual(Object.keys(sent[0]).sort(), [
        "consent",
        "email",
        "expectedPrice",
        "requestId",
        "service",
      ]);
      assert.equal(sent[0].service, service);
      assert.equal(sent[0].expectedPrice, price);
      assert.equal(sent[0].consent, true);
      assert.equal(f.get("form").hidden, true);
      assert.equal(f.get(".ms-receipt").hidden, false);
      assert.match(f.get(".ms-status").textContent, /待人工确认 · 未付款/);
      assert.match(f.get(".ms-receipt-detail").textContent, /1 份/);
      assert.match(f.get(".ms-receipt-detail").textContent, price === null ? /待报价/ : new RegExp("¥" + price));
      assert.match(f.get(".ms-receipt").textContent, /不自动发送邮件/);
      assert.match(f.get("output").textContent, /^[a-f0-9-]{36}$/);
      assert.equal(f.get("[type=email]").value, "");
      assert.equal(f.get("[type=checkbox]").checked, false);
      f.send();
      await tick();
      assert.equal(sent.length, 1, "receipt view cannot submit again");
      f.get(".ms-done").click();
      f.open(service);
      f.send();
      await tick();
      assert.equal(
        sent.length,
        1,
        "new order requires fresh email and consent",
      );
    });
  }
});

test("all 15 priced products show purchase units and produce unpaid order receipts", async (t) => {
  const { titles } = await app;
  const items = [...titles.keys()].map((id, index) => ({ id, price: index + 1 }));
  const sent = [];
  const f = await fixture(t, {
    catalog: async () => ({ status: 200, body: { items } }),
    submit: async (data) => { sent.push({ ...data }); return response(data.expectedPrice); },
  });
  await f.shop.refresh();
  for (const { id, price } of items) {
    assert.equal(f.get(`[data-item="${id}"] .ms-action`).textContent, "购买");
    f.open(id);
    assert.equal(f.get("#ms-title").textContent, titles.get(id));
    assert.match(f.get(".ms-order-unit").textContent, id === "codex-credits" ? /250 点.*需已有可用订阅/ : ["install", "setup"].includes(id) ? /1 次指导/ : /1 个月/);
    assert.match(f.get(".ms-order-unit").textContent, /购买数量 1 份/);
    f.fill();
    f.send();
    await tick();
    assert.equal(sent.at(-1).service, id);
    assert.equal(sent.at(-1).expectedPrice, price);
    assert.equal(f.get(".ms-receipt").hidden, false);
    assert.match(f.get(".ms-status").textContent, /未付款/);
    f.get(".ms-done").click();
  }
  assert.equal(sent.length, 15);
});

test("a failed refresh removes old purchase availability until a fresh complete catalog", async (t) => {
  let available = true;
  const f = await fixture(t, {
    catalog: async () => { await tick(); return available ? { status: 200, body: { items: f.items } } : { status: 503 }; },
  });
  await f.shop.refresh();
  assert.equal(f.get('[data-item="install"]').disabled, false);
  available = false;
  const loading = f.shop.refresh();
  assert.equal(f.get(".ms-grid").getAttribute("aria-busy"), "true");
  await loading;
  assert.equal(f.get(".ms-grid").getAttribute("aria-busy"), "false");
  assert.equal(f.get('[data-item="install"]').disabled, true);
  assert.equal(f.get('[data-item="install"] .ms-price').textContent, "待刷新");
  f.open("install");
  assert.equal(f.get("dialog").open, false);
  available = true;
  await f.shop.refresh();
  f.open("install");
  assert.equal(f.get("dialog").open, true);
  assert.match(f.get(".ms-total").textContent, /¥29/);
});

test("pending submission blocks duplicate submits, closing and Escape", async (t) => {
  const pending = deferred();
  let calls = 0;
  const f = await fixture(t, {
    submit: () => {
      calls++;
      return pending.promise;
    },
  });
  await f.shop.refresh();
  f.open("install");
  f.fill();
  f.send();
  f.send();
  assert.equal(calls, 1);
  assert.equal(f.get("[type=submit]").disabled, true);
  f.get(".ms-close").click();
  assert.equal(f.get("dialog").open, true);
  const cancel = new f.dom.window.Event("cancel", { cancelable: true });
  f.get("dialog").dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  pending.resolve(response(29));
  await tick();
  assert.equal(f.get(".ms-receipt").hidden, false);
});

test("lost receipt retries the same request key and accepts a duplicate 200 receipt", async (t) => {
  const requests = [];
  const f = await fixture(t, {
    submit: async (data) => {
      requests.push({ ...data });
      if (requests.length === 1) throw new Error("timeout");
      return response(29, 200);
    },
  });
  await f.shop.refresh();
  f.open("install");
  f.fill();
  f.send();
  await tick();
  assert.equal(f.get(".ms-receipt").hidden, true);
  assert.equal(f.get(".ms-error").hidden, false);
  assert.equal(f.get("[type=submit]").disabled, false);
  f.send();
  await tick();
  assert.equal(requests[0].requestId, requests[1].requestId);
  assert.equal(f.get(".ms-receipt").hidden, false);
});

test("invalid receipts and server errors never become success", async (t) => {
  const cases = [
    ["bad request", { status: 400 }],
    ["unprocessable", { status: 422 }],
    ["rate limit", { status: 429 }],
    ["unavailable", { status: 503 }],
    ["wrong price", response(59)],
    ["wrong status", response(29, 201, { status: "paid" })],
    [
      "unsafe id",
      response(29, 201, { orderId: "<img src=x onerror=alert(1)>" }),
    ],
  ];
  for (const [name, result] of cases)
    await t.test(name, async (t) => {
      const f = await fixture(t, { submit: async () => result });
      await f.shop.refresh();
      f.open("install");
      f.fill();
      f.send();
      await tick();
      assert.equal(f.get(".ms-receipt").hidden, true);
      assert.equal(f.get(".ms-error").hidden, false);
      assert.equal(f.get("[type=submit]").disabled, false);
      assert.equal(f.get("output").textContent, "");
      assert.equal(f.document.querySelectorAll("img[src=x]").length, 0);
    });
});

test("409 invalidates stale prices, forbids repeat submission and requires close/refresh/reconfirmation", async (t) => {
  const sent = [];
  let newPrice = 29;
  const f = await fixture(t, {
    catalog: async () => {
      await tick();
      return {
        status: 200,
        body: {
          items: f.items.map((item) =>
            item.id === "install" ? { ...item, price: newPrice } : item,
          ),
        },
      };
    },
    submit: async (data) => {
      sent.push({ ...data });
      return sent.length === 1 ? { status: 409 } : response(39);
    },
  });
  await f.shop.refresh();
  f.open("install");
  f.fill();
  f.send();
  await tick();
  assert.equal(f.get("[type=submit]").disabled, true);
  assert.match(f.get(".ms-error").textContent, /刷新价格/);
  assert.ok(
    [...f.document.querySelectorAll("[data-item]")].every(
      (button) => button.disabled,
    ),
  );
  f.send();
  await f.shop.refresh();
  assert.equal(sent.length, 1);
  f.get(".ms-close").click();
  newPrice = 39;
  await f.shop.refresh();
  f.open("install");
  assert.match(f.get(".ms-total").textContent, /¥39/);
  assert.equal(f.get("[type=checkbox]").checked, false);
  f.fill();
  f.send();
  await tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].expectedPrice, 39);
  assert.notEqual(sent[0].requestId, sent[1].requestId);
  assert.equal(f.get(".ms-receipt").hidden, false);
});

async function boot(t, search, fetchImpl) {
  const f = documentFixture(t, search);
  const saved = Object.fromEntries(
    ["document", "location", "fetch"].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: f.document,
  });
  Object.defineProperty(globalThis, "location", {
    configurable: true,
    value: f.dom.window.location,
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: fetchImpl,
  });
  t.after(() => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const { titles } = await app;
  f.items = [...titles.keys()].map((id) => ({
    id,
    price: { install: 29, setup: 59 }[id] ?? null,
  }));
  await import(
    uri(
      source("booking.js").replace("'./app.js'", JSON.stringify(appUri)) +
        "\n// isolated " +
        randomUUID(),
    )
  );
  await tick();
  return f;
}

test("actual booking entrypoint honors preselected query and same-origin transport options", async (t) => {
  const calls = [];
  const { titles } = await app;
  const items = [...titles.keys()].map((id) => ({
    id,
    price: id === "setup" ? 59 : null,
  }));
  const f = await boot(t, "?service=setup", async (url, options) => {
    calls.push([url, options]);
    return {
      status: url === "/api/catalog" ? 200 : 201,
      ok: true,
      json: async () =>
        url === "/api/catalog" ? { items } : response(59).body,
    };
  });
  assert.equal(f.get("dialog").open, true);
  assert.match(f.get("#ms-title").textContent, /配置指导/);
  f.get("[type=email]").value = "example@example.invalid";
  f.get("[type=checkbox]").checked = true;
  f.get("form").dispatchEvent(
    new f.dom.window.Event("submit", { cancelable: true }),
  );
  await tick();
  assert.deepEqual(
    calls.map(([url]) => url),
    ["/api/catalog", "/api/bookings"],
  );
  for (const [, options] of calls) {
    assert.equal(options.credentials, "omit");
    assert.equal(options.mode, "same-origin");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0][1].method, "GET");
  assert.equal(calls[1][1].method, "POST");
  const payload = JSON.parse(calls[1][1].body);
  assert.equal(payload.service, "setup");
  assert.equal(payload.expectedPrice, 59);
  assert.equal(f.get(".ms-receipt").hidden, false);
});

test("actual transport aborts timeout then retries with the same request key", async (t) => {
  const { titles } = await app;
  const items = [...titles.keys()].map((id) => ({
    id,
    price: id === "install" ? 29 : null,
  }));
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) =>
    realTimeout(callback, delay === 15000 ? 1 : delay, ...args);
  t.after(() => {
    globalThis.setTimeout = realTimeout;
  });
  const sent = [];
  let aborted = false;
  const f = await boot(t, "?service=install", async (url, options) => {
    if (url === "/api/catalog")
      return { status: 200, ok: true, json: async () => ({ items }) };
    sent.push(JSON.parse(options.body));
    if (sent.length === 1)
      return new Promise((_, reject) =>
        options.signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        ),
      );
    return { status: 200, ok: true, json: async () => response(29).body };
  });
  f.get("[type=email]").value = "example@example.invalid";
  f.get("[type=checkbox]").checked = true;
  const send = () =>
    f
      .get("form")
      .dispatchEvent(new f.dom.window.Event("submit", { cancelable: true }));
  send();
  await new Promise((resolve) => realTimeout(resolve, 15));
  assert.equal(aborted, true);
  assert.equal(f.get(".ms-error").hidden, false);
  send();
  await tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].requestId, sent[1].requestId);
  assert.equal(f.get(".ms-receipt").hidden, false);
});

const sampleId = '12345678-1234-4234-8234-123456789abc';
const sampleEmail = 'order@example.invalid';
const statusBody = (stage = 'pending', extra = {}) => ({
  orderId: sampleId, service: 'chatgpt-plus', price: 150, stage,
  paymentUrl: stage === 'awaiting_payment' ? 'https://qr.alipay.com/ABC_123' : null,
  contact: null, supportRequested: false, ...extra,
});
function lookupOrder(f) {
  f.get('.ms-orders').click();
  f.get('.ms-lookup-id').value = sampleId;
  f.get('.ms-lookup-email').value = sampleEmail;
  f.get('.ms-lookup').dispatchEvent(new f.dom.window.Event('submit', {cancelable: true}));
}

test('order status covers every stage with safe payment and concrete official verification', async t => {
  for (const stage of ['pending', 'awaiting_payment', 'reported', 'paid', 'processing', 'done', 'cancelled', 'legacy_confirmed', 'legacy_done']) {
    await t.test(stage, async t => {
      const opened = [];
      const f = await fixture(t, {status: async () => ({status: 200, body: statusBody(stage)}), openPayment: async url => opened.push(url)});
      lookupOrder(f);
      await tick();
      assert.equal(f.get('.ms-order-status').hidden, false);
      assert.match(f.get('.ms-order-summary').textContent, /ChatGPT Plus.*¥150/);
      assert.equal(f.get('.ms-pay').hidden, stage !== 'awaiting_payment');
      assert.equal(f.get('.ms-report').hidden, stage !== 'awaiting_payment');
      f.get('.ms-pay').click();
      await tick();
      assert.equal(opened.length, stage === 'awaiting_payment' ? 1 : 0);
      if (['paid','processing','done','legacy_done'].includes(stage)) assert.match(f.get('.ms-delivery').textContent, /ChatGPT → 设置 → 订阅/);
      if (stage.startsWith('legacy')) assert.match(f.get('.ms-order-next').textContent, /不代表已付款|没有可核实/);
      if (stage === 'reported') assert.match(f.get('.ms-order-next').textContent, /上报不代表已付款.*勿重复付款/);
      assert.equal(f.get('.ms-contact-copy').hidden, true);
    });
  }
});

test('order lookup errors and unsafe replies never expose payment or stale status', async t => {
  const cases = [404, 409, 429, 400, 503,
    statusBody('awaiting_payment', {paymentUrl:'https://qr.alipay.com/ABC_123\n'}),
    statusBody('awaiting_payment', {paymentUrl:'https://qr.alipay.com/ABC_123?x=1'}),
    statusBody('awaiting_payment', {paymentUrl:'https://qr.alipay.com.evil.invalid/ABC_123'}),
    statusBody('awaiting_payment', {paymentUrl:'javascript:alert(1)'}),
    statusBody('awaiting_payment', {paymentUrl:'https://qr.alipay.com/short'}),
    statusBody('awaiting_payment', {price:null}),
    statusBody('paid', {paymentUrl:'https://qr.alipay.com/ABC_123'}),
    statusBody('unknown'), statusBody('pending', {orderId:'other'}),
    statusBody('pending', {supportRequested:'yes'}), statusBody('pending', {contact:{kind:'phone',value:'123'}}),
  ];
  for (const [index, result] of cases.entries()) await t.test(String(index), async t => {
    let first = true;
    const f = await fixture(t, {status: async () => {
      if (first) {first = false; return {status:200, body:statusBody('awaiting_payment')};}
      return typeof result === 'number' ? {status:result} : {status:200, body:result};
    }});
    lookupOrder(f); await tick();
    assert.equal(f.get('.ms-pay').hidden, false);
    f.get('.ms-status-refresh').click(); await tick();
    assert.equal(f.get('.ms-order-status').hidden, true);
    assert.equal(f.get('.ms-lookup-error').hidden, false);
    assert.equal(f.get('.ms-payment-qr').childElementCount, 0);
  });
});

test('support and payment reports deduplicate pending requests and reflect only server stages', async t => {
  const gate = deferred(), sent = [];
  const f = await fixture(t, {status: async input => {
    sent.push({...input});
    if (input.action === 'support') return gate.promise;
    return {status:200, body:statusBody(input.action === 'reported' ? 'reported' : 'awaiting_payment')};
  }});
  lookupOrder(f); await tick();
  f.get('.ms-report').click(); f.get('.ms-report').click(); await tick();
  assert.deepEqual(sent.map(x => x.action), ['read','reported']);
  assert.equal(f.get('.ms-pay').hidden, true);
  f.get('.ms-support').click(); f.get('.ms-support').click();
  assert.equal(sent.length, 3);
  gate.resolve({status:200, body:statusBody('reported', {supportRequested:true, contact:{kind:'wechat',value:'support-example'}})});
  await tick();
  assert.match(f.get('.ms-support-note').textContent, /管理员待办.*下单邮箱/);
  assert.equal(f.get('.ms-support').disabled, true);
  assert.equal(f.get('.ms-contact').textContent, '客服微信：support-example');
  assert.deepEqual(sent[0], {orderId:sampleId,email:sampleEmail,action:'read'});
  assert.equal(f.dom.window.localStorage.length, 0);
  assert.equal(f.dom.window.sessionStorage.length, 0);
  assert.equal(f.dom.window.location.search, '');
});

test('receipt opens its exact order, close/reopen retains only page memory, stale replies stay closed', async t => {
  const sent = [], gate = deferred();
  const f = await fixture(t, {submit:async () => response(29,201,{orderId:sampleId}), status: input => {sent.push(input); return gate.promise;}});
  await f.shop.refresh(); f.open('install'); f.fill(); f.send(); await tick();
  f.get('.ms-view-order').click();
  assert.equal(f.get('dialog').open, false);
  assert.equal(f.get('.ms-orders-modal').open, true);
  assert.deepEqual(sent[0], {orderId:sampleId,email:'example@example.invalid',action:'read'});
  f.get('.ms-orders-close').click();
  assert.equal(f.get('.ms-lookup-email').value, '');
  gate.resolve({status:200,body:statusBody()}); await tick();
  assert.equal(f.get('.ms-order-status').hidden, true);
  f.get('.ms-orders').click(); await tick();
  assert.equal(f.get('.ms-lookup-email').value, 'example@example.invalid');
  f.shop.destroy();
  assert.equal(f.get('#membership').childElementCount, 0);
});

test('official result guide matches service and contact is rendered as plain text', async t => {
  for (const [service, guide] of [['claude-pro',/Claude → 设置 → Billing/],['google-pro',/Google One → 会员方案/],['codex-credits',/Codex → 用量 \/ 点数/],['install',/查收下单邮箱/]]) await t.test(service, async t => {
    const f = await fixture(t,{status:async () => ({status:200,body:statusBody('done',{service,contact:{kind:'email',value:'<img src=x onerror=alert(1)>'}})})});
    lookupOrder(f); await tick();
    assert.match(f.get('.ms-delivery').textContent, guide);
    assert.match(f.get('.ms-contact').textContent, /<img/);
    assert.equal(f.get('img[src=x]'), null);
  });
});

test('orders deep link works without catalog and actual status transport omits identity from URL', async t => {
  const calls = [];
  const f = await boot(t, '?orders=1&service=setup', async (url,options) => {
    calls.push([url, options]);
    return url === '/api/catalog' ? {status:503,ok:false} : {status:200,ok:true,json:async () => statusBody('awaiting_payment')};
  });
  assert.equal(f.get('dialog').open, false);
  assert.equal(f.get('.ms-orders-modal').open, true);
  f.get('.ms-lookup-id').value=sampleId; f.get('.ms-lookup-email').value=sampleEmail;
  f.get('.ms-lookup').dispatchEvent(new f.dom.window.Event('submit',{cancelable:true})); await tick();
  assert.equal(calls[1][0],'/api/order-status');
  assert.equal(calls[1][1].credentials,'omit');
  assert.equal(calls[1][1].cache,'no-store');
  assert.equal(calls[1][1].method,'POST');
  assert.deepEqual(JSON.parse(calls[1][1].body),{orderId:sampleId,email:sampleEmail,action:'read'});
  let clicked;
  f.dom.window.HTMLAnchorElement.prototype.click = function () {clicked = this;};
  f.get('.ms-pay').click(); await tick();
  assert.equal(clicked.href,'https://qr.alipay.com/ABC_123');
  assert.equal(clicked.target,'_blank');
  assert.equal(clicked.rel,'noopener noreferrer');
  assert.equal(clicked.referrerPolicy,'no-referrer');
  assert.equal(f.dom.window.location.search,'?orders=1&service=setup');
});

test('public fulfillment omits fee while legacy fee is validated and trusted automatic aliases require waiting', async () => {
  const { validStatus } = await app;
  const fulfillment = { region: 'US', purpose: 'renew', minutes: 30, claimState: 'claimed', claimedAt: 1800000000, autoSubmit: true };
  const paid = statusBody('paid', { paymentMode: 'alipay', paymentState: 'paid', fulfillment });
  assert.equal(validStatus(paid, sampleId), true);
  assert.equal(validStatus({ ...paid, fulfillment: { ...fulfillment, fee: 6 } }, sampleId), true);
  for (const fee of [null, -1, 0.1, '6']) assert.equal(validStatus({ ...paid, fulfillment: { ...fulfillment, fee } }, sampleId), false);
  const urls = ['https://zpayz.cn/pay/SYNTHETIC_123/a', 'https://ai.thelinkfx.com/api/zpay/pay/' + 'a1'.repeat(24)];
  for (const paymentUrl of urls) {
    for (const paymentMode of ['alipay', 'zpay']) {
      const waiting = statusBody('awaiting_payment', { paymentMode, paymentState: 'waiting', paymentUrl });
      assert.equal(validStatus(waiting, sampleId), true);
      for (const paymentState of [undefined, 'creating', 'review', 'paid']) assert.equal(validStatus({ ...waiting, paymentState }, sampleId), false);
      for (const stage of ['pending', 'paid', 'processing', 'done', 'cancelled']) assert.equal(validStatus({ ...waiting, stage }, sampleId), false);
      for (const bad of [paymentUrl + '\n', paymentUrl + '?x=1', paymentUrl + '#x', paymentUrl.replace('.cn/', '.cn.evil.invalid/'), paymentUrl.replace('https:', 'http:')].filter(url => url !== paymentUrl)) assert.equal(validStatus({ ...waiting, paymentUrl: bad }, sampleId), false, bad);
    }
    for (const paymentMode of [undefined, 'manual', 'unknown']) assert.equal(validStatus(statusBody('awaiting_payment', { paymentMode, paymentState: 'waiting', paymentUrl }), sampleId), false);
  }
  assert.equal(validStatus(statusBody('awaiting_payment'), sampleId), true, 'legacy manual Alipay QR remains valid');
});

test('QR rendering accepts only exact trusted aliases and never turns hosted cashier into a code', async t => {
  const { renderPaymentQR } = await import(uri(source('order-qr.js')));
  const f = documentFixture(t);
  const node = f.document.createElement('div');
  for (const mode of ['alipay', 'zpay']) {
    renderPaymentQR(node, 'https://zpayz.cn/pay/SYNTHETIC_123', mode);
    assert.equal(node.querySelector('svg').getAttribute('aria-label'), '支付宝商户收款码，请核对收款方和金额');
    assert.throws(() => renderPaymentQR(node, 'https://ai.thelinkfx.com/api/zpay/pay/' + 'a1'.repeat(24), mode), /Unsupported/);
    assert.equal(node.children.length, 0);
  }
  for (const mode of [undefined, 'manual', 'unknown']) assert.throws(() => renderPaymentQR(node, 'https://zpayz.cn/pay/SYNTHETIC_123', mode), /Unsupported/);
});

test('legacy lookup keeps automatic reports disabled and withdraws payment outside waiting', async t => {
  const actions = [], opened = [];
  let body = statusBody('awaiting_payment', { paymentMode: 'alipay', paymentState: 'waiting', paymentDisplay: 'link' });
  const f = await fixture(t, { status: async request => { actions.push(request.action); return { status: 200, body }; }, openPayment: async url => opened.push(url) });
  lookupOrder(f);
  await tick();
  assert.equal(f.get('.ms-report').hidden, true);
  assert.equal(f.get('.ms-pay').hidden, false);
  assert.equal(f.get('.ms-payment-qr').hidden, true);
  f.get('.ms-report').click();
  await tick();
  assert.equal(actions.includes('reported'), false);
  f.get('.ms-pay').click();
  await tick();
  assert.equal(opened.length, 1);
  body = { ...body, paymentState: 'review', paymentUrl: null };
  f.get('.ms-status-refresh').click();
  await tick();
  assert.equal(f.get('.ms-pay').hidden, true);
  f.get('.ms-pay').click();
  await tick();
  assert.equal(opened.length, 1);
});
