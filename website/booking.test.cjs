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
