const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
const shared = import(
  "data:text/javascript;base64," +
    Buffer.from(read("app.js")).toString("base64")
);
const id = "11111111-1111-4111-8111-111111111111";
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function fixture(t, mode = "alipay", extra = {}) {
  const dom = new JSDOM(read("index.html"), {
    url: "https://frameai.invalid/?orders=1",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const win = dom.window,
    doc = win.document,
    calls = [],
    timers = new Map(),
    opened = [];
  let sequence = 0;
  const state = {
    status: {
      orderId: id,
      service: "chatgpt-plus",
      price: 139,
      stage: "awaiting_payment",
      supportRequested: false,
      paymentUrl: "https://qr.alipay.com/SYNTHETIC_123",
      contact: null,
      paymentMode: "alipay",
      paymentState: "waiting",
      ...extra,
    },
    fail: false,
  };
  win.__shared = await shared;
  win.setTimeout = (fn, ms) => {
    timers.set(++sequence, { fn, ms });
    return sequence;
  };
  win.clearTimeout = (key) => timers.delete(key);
  win.open = (...args) => opened.push(args);
  win.fetch = async (url, options) => {
    calls.push({ url, body: options.body && JSON.parse(options.body) });
    if (state.fail && url.endsWith("/status")) throw Error("offline");
    let body;
    if (url === "/api/catalog")
      body = {
        items: [...win.__shared.titles].map(([id]) => ({ id, price: 139 })),
      };
    else if (url.endsWith("/session"))
      body = {
        user: {
          username: "synthetic",
          email: "buyer@example.invalid",
          role: "customer",
        },
        ...(mode ? { checkoutMode: mode } : {}),
      };
    else if (url.endsWith("/orders"))
      body = { items: [{ ...state.status, createdAt: 1800000000 }] };
    else body = state.status;
    return { ok: true, status: 200, json: async () => body };
  };
  win.eval(
    read("store.js")
      .replace(
        /^import[^\n]+\n/,
        "const { titles, symbol, validStatus, stages, deliveryGuide } = window.__shared;\n",
      )
      .replace(
        'import("./order-qr.js")',
        'Promise.resolve({ renderPaymentQR(node) { node.textContent = "Synthetic QR"; } })',
      ),
  );
  await tick();
  await tick();
  const click = async (selector) => {
    doc.querySelector(selector).click();
    await tick();
    await tick();
  };
  return {
    win,
    doc,
    state,
    timers,
    calls,
    opened,
    click,
    text: () => doc.querySelector("#membership").textContent,
  };
}

test("automatic checkout copy and waiting QR avoid manual reporting and poll in five seconds", async (t) => {
  const f = await fixture(t);
  await f.click("[data-order]");
  assert.equal(f.doc.querySelector("#qr").textContent, "Synthetic QR");
  assert.equal(f.doc.querySelector('[data-go="reported"]'), null);
  assert.match(f.text(), /无需上报/);
  assert.ok(f.doc.querySelector('[data-go="support"]'));
  assert.ok([...f.timers.values()].some(({ ms }) => ms === 5000));
  f.state.status = {
    ...f.state.status,
    paymentState: "review",
    paymentUrl: null,
  };
  await f.click('[data-go="pay"]');
  assert.equal(f.opened.length, 0);
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.match(f.text(), /人工查账/);
});

test("automatic creation, paid and failed refresh withdraw payment controls", async (t) => {
  const f = await fixture(t, "alipay", {
    stage: "pending",
    paymentState: "creating",
    paymentUrl: null,
  });
  await f.click("[data-order]");
  assert.match(f.text(), /正在生成付款码/);
  assert.equal(f.doc.querySelector('[data-go="pay"]'), null);
  f.state.status = { ...f.state.status, stage: "paid", paymentState: "paid" };
  await f.click('[data-go="refresh"]');
  assert.match(f.text(), /已收款 · 待充值/);
  f.state.status = {
    ...f.state.status,
    stage: "awaiting_payment",
    paymentState: "waiting",
    paymentUrl: "https://qr.alipay.com/SYNTHETIC_123",
  };
  await f.click('[data-go="refresh"]');
  f.state.fail = true;
  await f.click('[data-go="pay"]');
  assert.equal(f.opened.length, 0);
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.match(f.text(), /人工查账/);
});

test("missing checkout mode and legacy manual orders preserve reporting", async (t) => {
  const f = await fixture(t, null, {
    paymentMode: undefined,
    paymentState: undefined,
  });
  await f.click("[data-order]");
  assert.ok(f.doc.querySelector('[data-go="reported"]'));
  assert.ok([...f.timers.values()].some(({ ms }) => ms === 30000));
  await f.click('[data-go="orders"]');
  f.win.history.replaceState(null, "", "/?service=chatgpt-plus#catalog");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  assert.match(f.text(), /人工核销与办理/);
});

test("alipay session explains automatic code and manual delivery before purchase", async (t) => {
  const f = await fixture(t);
  f.win.history.replaceState(null, "", "/?service=chatgpt-plus#catalog");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  assert.match(f.text(), /自动出码/);
  await f.click('[data-go="buy"]');
  assert.match(f.text(), /自动生成本单支付宝付款码/);
  assert.match(f.text(), /无需上报/);
  assert.match(f.text(), /询价和旧单仍需人工确认/);
});
