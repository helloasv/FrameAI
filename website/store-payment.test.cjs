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
async function fixture(t, mode = "alipay", extra = {}, offer = null) {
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
    purchaseFail: false,
    catalogPrice: 139,
  };
  win.__shared = await shared;
  win.setTimeout = (fn, ms) => {
    timers.set(++sequence, { fn, ms });
    return sequence;
  };
  win.clearTimeout = (key) => timers.delete(key);
  win.open = (...args) => opened.push(args);
  win.fetch = async (url, options) => {
    calls.push({ url, headers: options.headers, body: options.body && JSON.parse(options.body) });
    if (state.fail && url.endsWith("/status")) throw Error("offline");
    let body;
    if (url === "/api/catalog")
      body = {
        items: [...win.__shared.titles].map(([id]) => ({ id, price: state.catalogPrice, ...(id === "chatgpt-plus" && offer ? { offer } : {}) })),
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
    else if (url.endsWith("/claim")) {
      state.status = { ...state.status, fulfillment: { ...state.status.fulfillment, claimState: "claimed", claimedAt: Math.floor(Date.now() / 1000) } };
      body = { ok: true };
    } else if (url.endsWith("/purchase")) {
      if (state.purchaseFail) throw Error("offline");
      body = { orderId: id };
    } else body = state.status;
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

const offer = { fee: 6, minutes: 30, regions: [{ region: "US", price: 180 }, { region: "JP", price: 120 }] };
const fulfillment = { region: "US", purpose: "renew", fee: 6, minutes: 30, claimState: "ready", claimedAt: null, cdk: "FA-ABCDE-12345-FGHIJ-67890" };
async function openDetail(f) {
  f.win.history.replaceState(null, "", "/?service=chatgpt-plus#catalog");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick(); await tick();
}
async function submitPurchase(f) {
  const form = f.doc.querySelector("#purchase");
  form.elements.consent.checked = true;
  form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
  await tick(); await tick();
}
test("offers show lowest payable total, transparent fee, and selected region/purpose purchase", async (t) => {
  const f = await fixture(t, "zpay", {}, offer);
  assert.equal(f.calls.find(({ url }) => url === "/api/catalog").headers["X-FrameAI-Offers"], "1");
  await f.click('[data-go="catalog"]');
  assert.match(f.doc.querySelector('[data-item="chatgpt-plus"] .cost').textContent, /¥120 起/);
  await f.click('[data-item="chatgpt-plus"]');
  await f.click('[data-region="US"]');
  await f.click('[data-purpose="renew"]');
  assert.match(f.text(), /套餐 ¥174 \+ 服务费 ¥6 = 实付 ¥180/);
  assert.match(f.text(), /ZPAY 支付宝/);
  await f.click('[data-go="buy"]');
  assert.match(f.text(), /美国 · 续费/);
  f.state.purchaseFail = true;
  await submitPurchase(f);
  const first = f.calls.filter(({ url }) => url.endsWith("/purchase")).at(-1).body;
  assert.equal(first.expectedPrice, 180);
  assert.deepEqual(first.selection, { region: "US", purpose: "renew", fee: 6, minutes: 30 });
  await f.click('[data-go="detail"]');
  await f.click('[data-purpose="upgrade"]');
  await f.click('[data-go="buy"]');
  await submitPurchase(f);
  const second = f.calls.filter(({ url }) => url.endsWith("/purchase")).at(-1).body;
  assert.notEqual(first.requestId, second.requestId);
  assert.equal(second.selection.purpose, "upgrade");
});
test("no offer preserves purchase payload without selection", async (t) => {
  const f = await fixture(t);
  await openDetail(f);
  assert.equal(f.doc.querySelector("[data-region]"), null);
  await f.click('[data-go="buy"]');
  await submitPurchase(f);
  const request = f.calls.find(({ url }) => url.endsWith("/purchase")).body;
  assert.equal(request.expectedPrice, 139);
  assert.equal(Object.hasOwn(request, "selection"), false);
});
test("paid owner sees code and claims without retyping, then sees real progress", async (t) => {
  const f = await fixture(t, "zpay", { stage: "paid", paymentMode: "zpay", paymentState: "paid", paymentUrl: null, fulfillment });
  await f.click("[data-order]");
  assert.match(f.text(), /已付款 · 待提交办理/);
  assert.equal(f.doc.querySelector(".claim-code code").textContent, fulfillment.cdk);
  assert.equal(f.doc.querySelector('input[name="cdk"]'), null);
  await f.click('[data-go="claim"]');
  assert.deepEqual(f.calls.find(({ url }) => url.endsWith("/claim")).body, { orderId: id, cdk: fulfillment.cdk });
  assert.equal(f.doc.querySelector('[data-go="claim"]'), null);
  assert.match(f.text(), /已提交 · 等待人工办理/);
  assert.match(f.text(), /预计排队约 30 分钟/);
  f.state.status = { ...f.state.status, fulfillment: { ...f.state.status.fulfillment, claimedAt: 1 } };
  await f.click('[data-go="refresh"]');
  assert.match(f.text(), /已超过预计时间/);
  assert.ok(f.doc.querySelector('[data-go="support"]'));
});
test("ZPAY waiting payment has no manual report and refresh failures remove QR", async (t) => {
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: "https://zpayz.cn/pay/SYNTHETIC_123" });
  await f.click("[data-order]");
  assert.match(f.text(), /ZPAY 支付宝/);
  assert.equal(f.doc.querySelector('[data-go="reported"]'), null);
  assert.ok([...f.timers.values()].some(({ ms }) => ms === 5000));
  f.state.fail = true;
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector("#qr"), null);
});
test("status validation confines ZPAY URLs to its exact allowed path and mode", async () => {
  const { validStatus } = await shared;
  const status = { orderId: id, service: "chatgpt-plus", price: 139, stage: "awaiting_payment", supportRequested: false, contact: null, paymentMode: "zpay", paymentUrl: "https://zpayz.cn/pay/ABC_123/a" };
  assert.equal(validStatus(status, id), true);
  assert.equal(validStatus({...status, paymentUrl:"https://qr.alipay.com/SYNTHETIC_123"}, id), true);
  for (const paymentUrl of ["https://zpayz.cn/pay/abc?x=1", "https://zpayz.cn/pay/abc#x", "https://zpayz.cn/pay/abc\n", "https://zpayz.cn/other/abc", "https://zpayz.cn.evil.invalid/pay/abc", "https://zpayz.cn/pay/../abc", "http://zpayz.cn/pay/abc", "https://zpayz.cn/pay/" + "a".repeat(161)]) assert.equal(validStatus({ ...status, paymentUrl }, id), false, paymentUrl);
  assert.equal(validStatus({ ...status, paymentMode: "alipay" }, id), false);
  assert.equal(validStatus({ ...status, paymentMode: undefined }, id), false);
  assert.equal(validStatus({ ...status, fulfillment }, id), false, "unpaid status cannot disclose code");
});

test("null default offer stays an inquiry without selection or fee total", async (t) => {
  const f = await fixture(t, "zpay", {}, offer);
  f.state.catalogPrice = null;
  await f.click('[data-go="catalog"]');
  await f.click('[data-item="chatgpt-plus"]');
  assert.match(f.doc.querySelector('[data-region="default"]').textContent, /待报价/);
  await f.click('[data-go="buy"]');
  await submitPurchase(f);
  const request = f.calls.find(({ url }) => url.endsWith("/purchase")).body;
  assert.equal(request.expectedPrice, null);
  assert.equal(Object.hasOwn(request, "selection"), false);
});
