const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");
const read = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
const shared = import(
  "data:text/javascript;base64," +
    Buffer.from(read("app.js")).toString("base64")
);
const id = "11111111-1111-4111-8111-111111111111";
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function fixture(t, mode = "alipay", extra = {}, offer = { fee: 6, minutes: 30, regions: [] }, email = "buyer@example.invalid") {
  const navigations = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => navigations.push(e.message));
  const dom = new JSDOM(read("index.html"), {
    virtualConsole,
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
  win.__shared = await shared;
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
    email,
    fail: false,
    purchaseFail: false,
    catalogPrice: 139,
    offers: new Map([...win.__shared.titles].filter(([id]) => /^(chatgpt|claude|google)-/.test(id)).map(([id]) => [id, offer])),
  };
  win.setTimeout = (fn, ms) => {
    timers.set(++sequence, { fn, ms });
    return sequence;
  };
  win.clearTimeout = (key) => timers.delete(key);
  win.open = (...args) => opened.push(args);
  win.fetch = async (url, options) => {
    calls.push({ url, options, timeouts: [...timers.values()].map(({ ms }) => ms), headers: options.headers, body: options.body && JSON.parse(options.body) });
    if (state.fail && url.endsWith("/status")) throw Error("offline");
    if (url.endsWith("/status") && state.statusHandler) {
      const result = await state.statusHandler(JSON.parse(options.body));
      if (result) return result;
    }
    let body;
    if (url === "/api/catalog")
      body = {
        items: [...win.__shared.titles, ["registration-help"]].map(([id]) => ({ id, price: id === "registration-help" ? 10 : state.catalogPrice, ...(state.offers.get(id) ? { offer: state.offers.get(id) } : {}) })),
      };
    else if (url.endsWith("/session"))
      body = {
        user: {
          username: "synthetic",
          email: state.email,
          role: "customer",
        },
        ...(mode ? { checkoutMode: mode } : {}),
      };
    else if (url.endsWith("/orders"))
      body = { items: [{ ...state.status, createdAt: 1800000000 }] };
    else if (url.endsWith("/claim")) {
      state.status = { ...state.status, fulfillment: { ...state.status.fulfillment, claimState: "claimed", claimedAt: Math.floor(Date.now() / 1000) } };
      body = { ok: true };
    } else if (url.endsWith("/payment-code")) {
      if (state.paymentCodeHandler) await state.paymentCodeHandler();
      body = { ok: true };
    } else if (url.endsWith("/purchase")) {
      if (state.purchaseHandler) await state.purchaseHandler();
      if (state.purchaseFail) throw Error("offline");
      if (state.purchaseError)
        return { ok: false, status: 400, json: async () => ({ error: state.purchaseError }) };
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
        /import\("\.\/order-qr\.js(?:\?v=[0-9a-f]{12})?"\)/,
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
    navigations,
    click,
    text: () => doc.querySelector("#membership").textContent,
  };
}

test("paid owners choose only an account reference, with no login data or open inputs", async (t) => {
  for (const [action, target] of [["target_same","same"],["target_contact","contact"]]) {
    const f = await fixture(t, "alipay", {
      stage: "paid", paymentState: "paid", paymentUrl: null,
      fulfillment: { autoSubmit: true, claimState: "claimed", claimedAt: 1800000000,
        minutes: 30, region: "US", purpose: "open" },
      targetHint: "a***@example.invalid", targetAvailable: true,
    });
    await f.click("[data-order]");
    assert.match(f.text(), /确认办理账号/);
    assert.match(f.text(), /a\*\*\*@example.invalid/);
    assert.equal(f.doc.querySelector(".account-target input, .account-target textarea"), null);
    f.state.status = {...f.state.status, targetAvailable: false, accountTarget: target};
    await f.click('[data-go="' + action + '"]');
    assert.deepEqual(f.calls.filter(c=>c.url.endsWith("/status")).at(-1).body, { orderId: id, action });
    assert.equal(f.doc.querySelector(".target-choices"), null);
    assert.match(f.text(), target === "same" ? /已选择下单邮箱/ : /已选择其他账号/);
  }
});

const handoffStatus = {
  stage: "paid", paymentState: "paid", paymentUrl: null,
  fulfillment: { autoSubmit: true, claimState: "claimed", claimedAt: 1800000000, minutes: 30, region: "US", purpose: "open" },
  handoffRequired: true, handoffEditable: true, targetHint: "b***@example.invalid", deliveryState: "waiting",
};
async function handoffSubmit(f) {
  f.doc.querySelector("#handoff-form").dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
  await tick(); await tick();
}
function handoffChange(f, node) {
  node.dispatchEvent(new f.win.Event("change", { bubbles: true }));
}
test("paid handoff requires explicit authorization and sends same-email confirmation without credentials", async t => {
  const f = await fixture(t, "alipay", handoffStatus);
  await f.click("[data-order]");
  const form = f.doc.querySelector("#handoff-form");
  assert.equal(form.elements.targetChoice.value, "same");
  assert.equal(form.elements.confirmed.checked, false);
  assert.equal(form.elements.targetEmail.disabled, true);
  assert.match(form.textContent, /Session、密码或验证码/);
  assert.match(form.textContent, /本人或已获授权/);
  await handoffSubmit(f);
  assert.equal(f.calls.filter(c => c.body?.action === "handoff").length, 0);
  form.elements.subscription.value = "inactive";
  form.elements.confirmed.checked = true;
  f.state.statusHandler = body => {
    if (body.action === "handoff") f.state.status = { ...f.state.status, handoff: { same: true, emailHint: "b***@example.invalid", subscription: "inactive", revision: 1, submittedAt: 1800000000 } };
  };
  await handoffSubmit(f);
  assert.deepEqual(f.calls.find(c => c.body?.action === "handoff").body, { orderId: id, action: "handoff", targetEmail: "same", subscription: "inactive", confirmed: true, revision: 0 });
  assert.equal(f.doc.querySelector("#handoff-form").elements.confirmed.checked, false);
  assert.match(f.text(),/办理资料已提交/);
  assert.equal(f.doc.querySelector(".handoff-edit").open,false);
});
test("different account draft survives changed polling status, clears after save and on navigation", async t => {
  const f = await fixture(t, "alipay", handoffStatus);
  await f.click("[data-order]");
  let form = f.doc.querySelector("#handoff-form");
  form.querySelector('[value="different"]').checked = true;
  handoffChange(f, form.querySelector('[value="different"]'));
  form.elements.targetEmail.value = "actual@example.invalid";
  form.elements.subscription.value = "active";
  form.elements.confirmed.checked = true;
  form.elements.targetEmail.dispatchEvent(new f.win.Event("input", { bubbles: true }));
  f.state.status = { ...f.state.status, deliveryState: "ready" };
  const polling = [...f.timers.values()].find(timer => timer.ms === 10000);
  polling.fn(); await tick(); await tick();
  form = f.doc.querySelector("#handoff-form");
  assert.equal(form.elements.targetEmail.value, "actual@example.invalid");
  assert.equal(form.elements.subscription.value, "active");
  assert.equal(form.elements.confirmed.checked, true);
  assert.match(f.text(), /客服已接单/);
  f.state.statusHandler = body => {
    if (body.action === "handoff") f.state.status = { ...f.state.status, handoff: { same: false, emailHint: "a***@example.invalid", subscription: "active", revision: 1, submittedAt: 1800000000 } };
  };
  await handoffSubmit(f);
  assert.equal(f.calls.find(c => c.body?.action === "handoff").body.targetEmail, "actual@example.invalid");
  assert.equal(f.doc.querySelector("#handoff-form").elements.targetEmail.value, "");
  await f.click('[data-go="orders"]');
  await f.click("[data-order]");
  assert.equal(f.doc.querySelector("#handoff-form").elements.targetEmail.value, "");
  assert.doesNotMatch(f.win.location.href, /actual|@/);
});
test("legacy locked tickets show existing progress without requesting a new handoff", async t => {
  for (const deliveryState of ["started", "submitted", "hold"]) {
    const f = await fixture(t, "alipay", { ...handoffStatus, stage: "processing", deliveryState, handoffEditable: false });
    await f.click("[data-order]");
    assert.equal(f.doc.querySelector("#handoff-form"), null);
    assert.doesNotMatch(f.text(), /待确认账号|请在下方确认/);
    assert.match(f.text(), /正在办理|已登记受理|办理暂停/);
  }
});
test("handoff locks show read-only progress, hold support and completed verification", async t => {
  for (const deliveryState of ["started", "submitted", "hold", "done"]) {
    const f = await fixture(t, "alipay", { ...handoffStatus, stage: deliveryState === "done" ? "done" : "processing", deliveryState, handoffEditable: false, handoff: { same: false, emailHint: "a***@example.invalid", subscription: "unknown", revision: 3, submittedAt: 1800000000 } });
    await f.click("[data-order]");
    assert.equal(f.doc.querySelector("#handoff-form"), null);
    assert.match(f.text(), /a\*\*\*@example.invalid/);
    assert.match(f.text(), /已锁定/);
    assert.ok(f.doc.querySelector('[data-go="support"]'));
    if (deliveryState === "hold") assert.match(f.text(), /办理暂停/);
    if (deliveryState === "done") assert.match(f.text(), /核对套餐与有效期/);
  }
});
test("stale handoff revision rereads and discards draft; late submit cannot replace navigation", async t => {
  const f = await fixture(t, "alipay", { ...handoffStatus, handoff: { same: true, emailHint: "b***@example.invalid", subscription: "inactive", revision: 2, submittedAt: 1800000000 } });
  await f.click("[data-order]");
  f.doc.querySelector("#handoff-form").elements.confirmed.checked = true;
  f.state.statusHandler = body => {
    if (body.action === "handoff") {
      assert.equal(body.revision, 2);
      f.state.status = { ...f.state.status, handoffEditable: false, deliveryState: "started" };
      return { ok: false, status: 409, json: async () => ({ error: "stale_order" }) };
    }
  };
  await handoffSubmit(f);
  assert.equal(f.doc.querySelector("#handoff-form"), null);
  assert.match(f.text(), /正在办理/);
  const g = await fixture(t, "alipay", handoffStatus);
  await g.click("[data-order]");
  const form = g.doc.querySelector("#handoff-form");
  form.elements.subscription.value = "unknown";
  form.elements.confirmed.checked = true;
  let release;
  g.state.statusHandler = body => body.action === "handoff" ? new Promise(resolve => { release = resolve; }) : undefined;
  await handoffSubmit(g);
  g.win.history.replaceState(null, "", "/#catalog");
  g.win.dispatchEvent(new g.win.PopStateEvent("popstate"));
  await tick();
  release(); await tick(); await tick();
  assert.equal(g.doc.querySelector("#handoff-form"), null);
  assert.ok(g.doc.querySelector("[data-item]"));
});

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
  assert.match(f.text(), /暂时无法读取付款状态/);
  assert.doesNotMatch(f.text(), /待人工查账/);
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
  assert.match(f.text(), /客服确认后付款/);
});

test("alipay session explains automatic code and manual delivery before purchase", async (t) => {
  const f = await fixture(t);
  f.win.history.replaceState(null, "", "/?service=chatgpt-plus#catalog");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  assert.match(f.text(), /自动出码/);
  await f.click('[data-go="buy"]');
  assert.match(f.text(), /下单后扫码支付/);
  assert.match(f.text(), /无需上报/);
  assert.match(f.text(), /独立渠道的邀请或办理说明/);
  assert.match(f.text(), /本人在自己的设备上完成/);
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

test("purchase uses a 40 second timeout and keeps standby visible without duplicate submission", async (t) => {
  const f = await fixture(t, "zpay", {}, offer);
  await openDetail(f);
  await f.click('[data-region="US"]');
  await f.click('[data-go="buy"]');
  let release;
  f.state.purchaseHandler = () => new Promise(resolve => { release = resolve; });
  await submitPurchase(f);
  assert.match(f.text(), /正在创建订单并获取付款码/);
  assert.equal(f.doc.querySelector("#purchase button").disabled, true);
  const request = f.calls.find(c => c.url.endsWith("/purchase"));
  assert.ok(request.timeouts.includes(40000));
  await submitPurchase(f);
  assert.equal(f.calls.filter(c => c.url.endsWith("/purchase")).length, 1);
  release();
  await tick(); await tick();
  assert.ok(f.doc.querySelector('[data-go="pay"]'));
});
test("first checkout can bind a missing email and retry a lost receipt without changing order identity", async (t) => {
  const f = await fixture(t, "zpay", {}, offer, "");
  await openDetail(f);
  await f.click('[data-region="US"]');
  await f.click('[data-go="buy"]');
  const contact = f.doc.querySelector("#purchase [name=contactEmail]");
  const purchases = () => f.calls.filter(c => c.url.endsWith("/purchase"));
  assert.ok(contact.required);
  assert.ok(contact.matches(".purchase-summary dd input[type=email]"));
  assert.equal(contact.closest("dd").previousElementSibling.querySelector("label").control, contact);
  assert.equal(contact.disabled || contact.readOnly || !!contact.closest("[hidden], [inert]"), false);
  contact.focus();
  assert.equal(f.doc.activeElement, contact);
  assert.equal(contact.form, f.doc.querySelector("#purchase"));
  assert.equal(contact.placeholder, "请输入联系邮箱");
  assert.match(f.text(), /保存为此账号的联系邮箱/);
  await submitPurchase(f);
  assert.equal(purchases().length, 0);
  contact.value = "name@local";
  await submitPurchase(f);
  assert.equal(purchases().length, 0);
  assert.match(f.doc.querySelector("#notice").textContent, /联系邮箱/);
  contact.value = "person@example.invalid";
  f.state.purchaseFail = true;
  await submitPurchase(f);
  f.state.email = contact.value;
  f.state.purchaseFail = false;
  await submitPurchase(f);
  assert.equal(purchases().length, 2);
  assert.deepEqual(purchases()[0].body, purchases()[1].body);
  assert.equal(purchases()[0].body.contactEmail, "person@example.invalid");
  assert.equal(f.win.location.href.includes("@"), false);
});

test("purchase failures never show a username error or permit overwriting an existing email", async (t) => {
  const f = await fixture(t, "zpay");
  await openDetail(f);
  await f.click('[data-go="buy"]');
  assert.equal(f.doc.querySelector("[name=contactEmail]"), null);
  f.state.purchaseError = "invalid_request";
  await submitPurchase(f);
  const notice = f.doc.querySelector("#notice");
  assert.match(notice.textContent, /订单信息/);
  assert.doesNotMatch(notice.textContent, /用户名/);
  const purchases = () => f.calls.filter(c => c.url.endsWith("/purchase"));
  assert.equal(Object.hasOwn(purchases()[0].body, "contactEmail"), false);
  f.state.email = "changed@example.invalid";
  await submitPurchase(f);
  assert.equal(purchases().length, 1);
  assert.match(notice.textContent, /联系邮箱已更新/);
  assert.match(f.text(), /changed@example.invalid/);
});

test("offers show final payable total and preserve selected region/purpose purchase", async (t) => {
  const f = await fixture(t, "zpay", {}, offer);
  assert.equal(f.calls.find(({ url }) => url === "/api/catalog").headers["X-FrameAI-Offers"], "1");
  await f.click('[data-go="catalog"]');
  assert.match(f.doc.querySelector('[data-item="chatgpt-plus"] .cost').textContent, /¥120 起/);
  await f.click('[data-item="chatgpt-plus"]');
  await f.click('[data-region="US"]');
  await f.click('[data-purpose="renew"]');
  assert.match(f.doc.querySelector(".buy-row .total").textContent, /¥180/);
  assert.doesNotMatch(f.text(), /服务费|手续费|含费|ZPAY|聚合/);
  assert.equal(f.doc.querySelector(".fee-breakdown"), null);
  assert.match(f.text(), /支付宝/);
  assert.doesNotMatch(f.text(), /ZPAY|聚合/);
  await f.click('[data-go="buy"]');
  assert.match(f.text(), /美国 · 续费/);
  f.state.purchaseFail = true;
  await submitPurchase(f);
  const first = f.calls.filter(({ url }) => url.endsWith("/purchase")).at(-1).body;
  assert.equal(first.expectedPrice, 180);
  assert.deepEqual(first.selection, { region: "US", purpose: "renew", minutes: 30, autoSubmit: true });
  await f.click('[data-go="detail"]');
  await f.click('[data-purpose="upgrade"]');
  await f.click('[data-go="buy"]');
  await submitPurchase(f);
  const second = f.calls.filter(({ url }) => url.endsWith("/purchase")).at(-1).body;
  assert.notEqual(first.requestId, second.requestId);
  assert.equal(second.selection.purpose, "upgrade");
});
test("membership links to a separately priced signup lesson and explains support before checkout", async (t) => {
  const f = await fixture(t, "zpay", {}, offer);
  await openDetail(f);
  const info = f.doc.querySelector(".product-info").textContent;
  assert.match(info, /我的订单/);
  assert.match(info, /ChatGPT 的设置/);
  assert.match(info, /重复付款/);
  assert.match(info, /配额/);
  assert.equal(f.doc.querySelector(".showroom a[href^='http']"), null);
  await f.click(".start-guide");
  assert.equal(f.doc.querySelector(".total").textContent, "¥10");
  assert.match(f.text(), /本人填写资料/);
  assert.equal(f.doc.querySelector("[data-region], [data-purpose], .start-guide"), null);
  await f.click('[data-go="buy"]');
  assert.match(f.doc.querySelector(".terms-check").textContent, /会员需另购/);
  await submitPurchase(f);
  const order = f.calls.find(({ url }) => url.endsWith("/purchase")).body;
  assert.equal(order.service, "registration-help");
  assert.equal(order.expectedPrice, 10);
  assert.equal(order.selection, undefined);
});

test("extras preserve purchase payload without membership selection", async (t) => {
  const f = await fixture(t);
  await f.click('[data-go="catalog"]');
  await f.click('[data-item="codex-credits"]');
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
  assert.match(f.text(), /已收款 · 待充值/);
  assert.doesNotMatch(f.text(), /排队|分钟/);
  f.state.status = { ...f.state.status, fulfillment: { ...f.state.status.fulfillment, claimedAt: 1 } };
  await f.click('[data-go="refresh"]');
  assert.doesNotMatch(f.text(), /已超过预计时间/);
  assert.ok(f.doc.querySelector('[data-go="support"]'));
});
test("ZPAY waiting payment has no manual report and refresh failures remove QR", async (t) => {
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: "https://zpayz.cn/pay/SYNTHETIC_123" });
  await f.click("[data-order]");
  assert.match(f.text(), /支付宝/);
  assert.doesNotMatch(f.text(), /ZPAY|聚合/);
  assert.equal(f.doc.querySelector('[data-go="reported"]'), null);
  assert.ok([...f.timers.values()].some(({ ms }) => ms === 5000));
  f.state.fail = true;
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector("#qr"), null);
});
test("status validation confines ZPAY URLs to its exact allowed path and mode", async () => {
  const { validStatus } = await shared;
  const status = { orderId: id, service: "chatgpt-plus", price: 139, stage: "awaiting_payment", supportRequested: false, contact: null, paymentMode: "zpay", paymentState: "waiting", paymentUrl: "https://zpayz.cn/pay/ABC_123/a" };
  assert.equal(validStatus(status, id), true);
  assert.equal(validStatus({...status, paymentUrl:"https://qr.alipay.com/SYNTHETIC_123"}, id), true);
  for (const paymentUrl of ["https://zpayz.cn/pay/abc?x=1", "https://zpayz.cn/pay/abc#x", "https://zpayz.cn/pay/abc\n", "https://zpayz.cn/other/abc", "https://zpayz.cn.evil.invalid/pay/abc", "https://zpayz.cn/pay/../abc", "http://zpayz.cn/pay/abc", "https://zpayz.cn/pay/" + "a".repeat(161)]) assert.equal(validStatus({ ...status, paymentUrl }, id), false, paymentUrl);
  assert.equal(validStatus({ ...status, paymentMode: "alipay" }, id), true);
  assert.equal(validStatus({ ...status, paymentMode: undefined }, id), false);
  assert.equal(validStatus({ ...status, fulfillment }, id), false, "unpaid status cannot disclose code");
});

test("null default offer stays an inquiry without selection or fee total", async (t) => {
  const f = await fixture(t, "zpay");
  f.state.catalogPrice = null;
  await f.click('[data-go="catalog"]');
  await f.click('[data-item="chatgpt-plus"]');
  assert.match(f.text(), /待报价/);
  assert.equal(f.doc.querySelector("[data-region]"), null);
  await f.click('[data-go="buy"]');
  await submitPurchase(f);
  const request = f.calls.find(({ url }) => url.endsWith("/purchase")).body;
  assert.equal(request.expectedPrice, null);
  assert.equal(Object.hasOwn(request, "selection"), false);
});

test("eight named regions, no implicit choice, visible total and stable focus", async (t) => {
  const entries = ["CL","DE","EG","JP","MX","PH","SE","US"].map((region,i) => ({ region, price: 150 + i }));
  const f = await fixture(t, "manual", {}, { ...offer, regions: entries });
  await f.click('[data-go="catalog"]');
  const cards = [...f.doc.querySelectorAll(".product")];
  assert.equal(cards.length, 16);
  for (const card of cards) {
    const pathName = card.querySelector("img.artwork").getAttribute("src");
    assert.match(pathName, /^\/art\/(chatgpt|claude|google|tools)\.webp$/);
    const bytes = fs.readFileSync(path.join(__dirname, pathName));
    assert.equal(bytes.subarray(8,12).toString(), "WEBP");
  }
  assert.match(cards[0].querySelector(".cost b").textContent, /^¥150 起智利 · 最低价$/);
  await f.click('[data-item="chatgpt-plus"]');
  const regionButtons = [...f.doc.querySelectorAll("[data-region]")];
  assert.deepEqual(regionButtons.map(b => b.dataset.region), ["CL","DE","EG","JP","MX","PH","SE","US"]);
  assert.equal(f.doc.querySelector('[data-region][aria-pressed="true"]'), null);
  assert.doesNotMatch(f.text(), /排队|预计|分钟|办理码/);
  assert.match(f.doc.querySelector(".product-info").textContent, /无法履约时核实退款/);
  await f.click('[data-go="buy"]');
  assert.equal(f.doc.querySelector("#purchase"), null);
  assert.equal(f.doc.activeElement, regionButtons[0]);
  await f.click('[data-region="PH"]');
  assert.equal(f.doc.activeElement, regionButtons[0]);
  assert.equal(f.doc.querySelector(".total").textContent, "¥155");
  await f.click('[data-region="US"]');
  assert.equal(f.doc.querySelector(".total").textContent, "¥157");
  assert.equal(f.doc.querySelectorAll('[data-region][aria-pressed="true"]').length, 1);
  await f.click('[data-go="buy"]');
  assert.match(f.text(), /美国 · 新开通/);
  assert.doesNotMatch(f.text(), /分钟|排队|预计|办理码/);
});
test("removing a quote cannot silently move the buyer to another region or the default", async (t) => {
  const terms = { ...offer };
  const f = await fixture(t, "manual", {}, terms);
  await openDetail(f);
  await f.click('[data-region="US"]');
  await f.click('[data-go="buy"]');
  terms.regions = [];
  await f.click('[data-go="detail"]');
  assert.match(f.text(), /美国报价已下架/);
  assert.ok(f.doc.querySelector('[data-go="buy"]').disabled);
  assert.equal(f.doc.querySelector('[data-region]'), null);
  await f.click('[data-go="resetRegion"]');
  assert.equal(f.doc.querySelector(".total").textContent, "¥139");
});
test("missing membership terms block purchase", async (t) => {
  const f = await fixture(t, "manual", {}, null);
  await openDetail(f);
  assert.ok(f.doc.querySelector('[data-go="buy"]').disabled);
});
test("paid auto handoff advances on staff status only, with no redeem button or timer", async (t) => {
  const entry = { ...fulfillment, autoSubmit: true, cdk: undefined, claimState: "claimed", claimedAt: 1 };
  const f = await fixture(t, "zpay", { stage: "paid", paymentState: "paid", paymentUrl: null, fulfillment: entry });
  await f.click("[data-order]");
  const { validStatus } = await shared;
  assert.equal(validStatus({ ...f.state.status, fulfillment: { ...entry, cdk: fulfillment.cdk } }, id), false);
  assert.equal(validStatus({ ...f.state.status, fulfillment: { ...entry, claimState: "ready" } }, id), false);
  for (const stage of ["paid", "processing", "done"]) {
    f.state.status = { ...f.state.status, stage };
    await f.click('[data-go="refresh"]');
    assert.equal(f.doc.querySelector("[data-stage]").dataset.stage, stage);
    assert.doesNotMatch(f.text(), /排队|分钟|预计|办理码/);
    assert.equal(f.doc.querySelector("[data-go=claim]"), null);
    assert.equal(f.doc.querySelector('a[href="https://chatgpt.com/"]'), null);
  }
  assert.match(f.text(), /ChatGPT → 设置 → 订阅/);
});


test("only five ChatGPT subscriptions accept regions; other memberships ignore stale region data", async (t) => {
  const f = await fixture(t, "manual", {}, { ...offer, regions: [{ region: "PH", price: 120 }] });
  // Ignore malformed stale non-ChatGPT regions without disabling the whole catalog.
  for (const [id] of f.state.offers) if (!id.startsWith("chatgpt-")) f.state.offers.set(id, { ...offer, regions: id === "claude-pro" ? "stale" : [{ region: "BROKEN", price: -1 }] });
  await f.click('[data-go="catalog"]');
  for (const id of ["chatgpt-go", "chatgpt-plus", "chatgpt-pro-100", "chatgpt-pro-200", "chatgpt-pro-500"]) {
    await f.click(`[data-item="${id}"]`);
    assert.equal(f.doc.querySelectorAll("[data-region]").length, 1);
    await f.click('[data-go="catalog"]');
  }
  for (const id of ["claude-pro", "claude-max", "claude-ultra", "google-plus", "google-pro", "google-ultra-5x", "google-ultra-20x"]) {
    const card = f.doc.querySelector(`[data-item="${id}"]`);
    assert.equal(card.querySelector(".cost b").textContent, "¥139");
    await f.click(`[data-item="${id}"]`);
    assert.equal(f.doc.querySelector("[data-region]"), null);
    assert.doesNotMatch(f.text(), /地区|标准价|最低价/);
    await f.click('[data-purpose="renew"]');
    await f.click('[data-go="buy"]');
    assert.match(f.text(), /续费/);
    assert.doesNotMatch(f.text(), /地区|标准价|菲律宾/);
    await submitPurchase(f);
    const request = f.calls.filter(({ url }) => url.endsWith("/purchase")).at(-1).body;
    assert.equal(request.expectedPrice, 139);
    assert.deepEqual(request.selection, { region: "default", purpose: "renew", minutes: 30, autoSubmit: true });
    await f.click('[data-go="catalog"]');
  }
});

test("homepage links all plans at their own minimum and selection sets the payable total", async (t) => {
  const f = await fixture(t, "manual");
  const minimums = new Map();
  for (const [id, terms] of f.state.offers) {
    if (!id.startsWith("chatgpt-")) continue;
    const low = 101 + minimums.size;
    minimums.set(id, low);
    f.state.offers.set(id, { ...terms, regions: [{ region: "PH", price: low + 30 }, { region: "EG", price: low }] });
  }
  await f.click('[data-go="catalog"]');
  const home = async () => {
    f.win.history.replaceState(null, "", "/");
    f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
    await tick();
  };
  await home();
  assert.equal(f.doc.querySelectorAll(".picks [data-item]").length, 12);
  assert.equal(f.doc.querySelectorAll(".extras [data-item]").length, 4);
  assert.equal(f.doc.querySelectorAll(".picks .price-region").length, 5);
  assert.equal(f.doc.querySelector('.picks [data-item="claude-pro"] b').textContent, "¥139");
  for (const [id, low] of minimums) {
    const link = `.picks [data-item="${id}"]`;
    assert.equal(f.doc.querySelector(link + " b").textContent, `¥${low} 起埃及 · 最低价`);
    await f.click(link);
    assert.equal(f.doc.querySelector("[data-region][aria-pressed=true]"), null);
    await f.click('[data-region="PH"]');
    assert.equal(f.doc.querySelector(".total").textContent, "¥" + (low + 30));
    await f.click('[data-region="EG"]');
    assert.equal(f.doc.querySelector(".total").textContent, "¥" + low);
    await home();
  }
});

test("lowest visible region uses payable totals, PH breaks ties, and no price picks a billing region", async (t) => {
  const terms = { ...offer, regions: [{ region: "US", price: 120 }, { region: "PH", price: 120 }, { region: "JP", price: 180 }] };
  const f = await fixture(t, "manual", {}, terms);
  f.win.history.replaceState(null, "", "/");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick(); await tick();
  assert.match(f.doc.querySelector('[data-item="chatgpt-plus"] .cost').textContent, /¥120 起菲律宾 · 最低价/);
  await f.click('[data-item="chatgpt-plus"]');
  assert.deepEqual([...f.doc.querySelectorAll('[data-region]')].map(b => b.dataset.region), ["PH", "US", "JP"]);
  assert.match(f.doc.querySelector('.buy-row').textContent, /¥120 起菲律宾 · 最低价/);
  assert.equal(f.doc.querySelector('[data-region][aria-pressed="true"]'), null);
  await f.click('[data-region="US"]');
  terms.regions = [{ region: "US", price: 200 }, { region: "PH", price: 100 }];
  await f.click('[data-go="buy"]');
  await f.click('[data-go="detail"]');
  assert.equal(f.doc.querySelector('[data-region][aria-pressed="true"]').dataset.region, "US");
  assert.equal(f.doc.querySelector('.total').textContent, "¥200");
  terms.regions = [{ region: "US", price: 120 }, { region: "PH", price: 120 }];
  await f.click('[data-go="catalog"]');
  assert.match(f.doc.querySelector('[data-item="chatgpt-plus"] .cost').textContent, /¥120 起菲律宾/);
  assert.doesNotMatch(f.text(), /最低价/);
});

test("plan changes preserve only supported explicit regions and reload never substitutes a removed quote", async (t) => {
  const terms = { ...offer, regions: [{ region: "US", price: 180 }, { region: "PH", price: 120 }] };
  const f = await fixture(t, "manual", {}, terms);
  f.state.offers.set("chatgpt-go", { ...offer, regions: [{ region: "PH", price: 90 }] });
  await f.click('[data-go="catalog"]');
  await openDetail(f);
  await f.click('[data-region="US"]');
  await f.click('[data-purpose="upgrade"]');
  await f.click('[data-item="chatgpt-pro-100"]');
  assert.equal(f.doc.querySelector('[data-region][aria-pressed="true"]').dataset.region, "US");
  await f.click('[data-item="chatgpt-go"]');
  assert.equal(f.doc.querySelector('[data-region][aria-pressed="true"]'), null);
  await f.click('[data-go="buy"]');
  assert.equal(f.doc.querySelector('#purchase'), null);
  await f.click('[data-region="PH"]');
  f.state.offers.get("chatgpt-go").regions = [];
  await f.click('[data-go="buy"]');
  await f.click('[data-go="detail"]');
  assert.ok(f.doc.querySelector('[data-go="buy"]').disabled);
  assert.match(f.text(), /菲律宾报价已下架/);
  await f.click('[data-go="resetRegion"]');
  assert.equal(f.doc.querySelector('.total').textContent, "¥139");
  assert.doesNotMatch(f.text(), /标准价/);
});

test("default fulfillment omits region copy while historical named non-ChatGPT orders retain it", async (t) => {
  const f = await fixture(t, "zpay", { service: "claude-pro", stage: "paid", paymentState: "paid", paymentUrl: null, fulfillment: { ...fulfillment, region: "default" } });
  await f.click('[data-order]');
  assert.match(f.text(), /续费/);
  assert.doesNotMatch(f.text(), /地区|标准价/);
  f.state.status.fulfillment.region = "US";
  await f.click('[data-go="refresh"]');
  assert.match(f.text(), /美国 · 续费/);
  assert.ok(f.doc.querySelector('[data-go="claim"]'));
});

const hostedUrl = "https://ai.thelinkfx.com/api/zpay/pay/" + "a1".repeat(24);
test("ZPAY payurl is button-only even on a QR host, while legacy QR remains supported", async (t) => {
  for (const paymentUrl of ["https://qr.alipay.com/SYNTHETIC_123", "https://zpayz.cn/pay/SYNTHETIC_123"]) {
    const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl, paymentDisplay: "link" });
    await f.click("[data-order]");
    assert.equal(f.doc.querySelector("#qr"), null);
    assert.ok(f.doc.querySelector('[data-go="pay"]'));
    f.state.status = { ...f.state.status, paymentDisplay: "qr" };
    await f.click('[data-go="refresh"]');
    assert.equal(f.doc.querySelector("#qr").textContent, "Synthetic QR");
    f.state.status = { ...f.state.status, paymentDisplay: undefined };
    await f.click('[data-go="refresh"]');
    assert.equal(f.doc.querySelector("#qr").textContent, "Synthetic QR");
  }
});

const unavailable = { paymentMode: "zpay", paymentState: "review", paymentIssue: "unavailable", paymentUrl: null, canRequestQr: true };
test("owner can request a payment code once, waits visibly, and reads status after success", async (t) => {
  const f = await fixture(t, "zpay", unavailable);
  await f.click("[data-order]");
  assert.match(f.text(), /暂时无法获取付款码/);
  assert.match(f.text(), /已保留原单，请稍后重试或联系客服，无需重新下单/);
  assert.doesNotMatch(f.text(), /待人工查账/);
  let release;
  f.state.paymentCodeHandler = () => new Promise(resolve => { release = resolve; });
  const button = f.doc.querySelector('[data-go="payment-code"]');
  button.click();
  await tick();
  assert.match(f.text(), /正在生成付款码/);
  assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
  button.click();
  await tick();
  const posts = f.calls.filter(c => c.url.endsWith("/payment-code"));
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { orderId: id });
  assert.equal(posts[0].options.credentials, "same-origin");
  assert.equal(posts[0].options.method, "POST");
  assert.ok(posts[0].timeouts.includes(65000));
  f.state.status = { ...f.state.status, paymentState: "waiting", paymentIssue: null, canRequestQr: false, paymentDisplay: "qr", paymentUrl: "https://qr.alipay.com/SYNTHETIC_123" };
  release();
  await tick();
  await tick();
  assert.equal(f.doc.querySelector("#qr").textContent, "Synthetic QR");
  assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
  assert.ok(f.calls.at(-1).url.endsWith("/status"));
});

test("failed code requests still reread status and never auto retry", async (t) => {
  const f = await fixture(t, "zpay", unavailable);
  await f.click("[data-order]");
  f.state.paymentCodeHandler = () => { throw Error("offline"); };
  await f.click('[data-go="payment-code"]');
  assert.ok(f.calls.at(-1).url.endsWith("/status"));
  assert.equal(f.calls.filter(c => c.url.endsWith("/payment-code")).length, 1);
  assert.match(f.text(), /暂时无法获取付款码/);
  f.state.fail = true;
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
  assert.match(f.text(), /暂时无法读取付款状态/);
});

test("retry is withdrawn when reread finds paid or no longer eligible, or fails", async (t) => {
  for (const change of [{ stage: "paid", paymentState: "paid" }, { canRequestQr: false }, { paymentIssue: undefined }, { paymentState: "creating" }, { fail: true }]) {
    const f = await fixture(t, "zpay", unavailable);
    await f.click("[data-order]");
    if (change.fail) f.state.fail = true;
    else f.state.status = { ...f.state.status, ...change };
    await f.click('[data-go="payment-code"]');
    assert.equal(f.calls.filter(c => c.url.endsWith("/payment-code")).length, 0);
    assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
  }
});

test("unavailable status without explicit owner permission never offers retry", async (t) => {
  const f = await fixture(t, "zpay", { ...unavailable, canRequestQr: undefined });
  await f.click("[data-order]");
  assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
  f.win.history.replaceState(null, "", "/#legacy");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  f.state.status.canRequestQr = true;
  const form = f.doc.querySelector("#legacy");
  form.elements.namedItem("orderId").value = id;
  form.elements.namedItem("email").value = "buyer@example.invalid";
  form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
  await tick();
  await tick();
  assert.equal(f.doc.querySelector('[data-go="payment-code"]'), null);
});

test("hosted cashier accepts exact owner URLs but never encodes them as QR", async (t) => {
  const { validStatus } = await shared;
  const { renderPaymentQR } = await import("data:text/javascript;base64," + Buffer.from(read("order-qr.js")).toString("base64"));
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: hostedUrl });
  assert.equal(validStatus(f.state.status, id), true);
  const node = f.doc.createElement("div");
  assert.throws(() => renderPaymentQR(node, hostedUrl, "zpay"), /Unsupported/);
  assert.equal(node.children.length, 0);
  const invalid = [hostedUrl + "\n", hostedUrl + "\r\n", hostedUrl + "?x=1", hostedUrl + "#x", hostedUrl + "/", hostedUrl.replace("a1", "A1"), hostedUrl.slice(0, -1), hostedUrl + "a", hostedUrl.replace("https:", "http:"), hostedUrl.replace("ai.thelinkfx.com", "ai.thelinkfx.com.evil.invalid"), hostedUrl.replace("/api/", "/other/"), hostedUrl.replace("/pay/", "/pay/%61")];
  for (const paymentUrl of invalid) {
    assert.equal(validStatus({ ...f.state.status, paymentUrl }, id), false, paymentUrl);
    assert.throws(() => renderPaymentQR(node, paymentUrl, "zpay"), /Unsupported/);
    assert.equal(node.children.length, 0);
  }
  for (const changed of [{paymentMode:"manual"}, {paymentMode:undefined}, {paymentState:"review"}, {paymentState:undefined}, {stage:"cancelled"}, {stage:"paid"}])
    assert.equal(validStatus({ ...f.state.status, ...changed }, id), false);
  assert.throws(() => renderPaymentQR(node, hostedUrl, "alipay"), /Unsupported/);
});

test("owner hosted cashier rechecks before navigating and withdraws rejected or expired URLs", async (t) => {
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: hostedUrl });
  await f.click("[data-order]");
  assert.match(f.text(), /支付宝/);
  assert.doesNotMatch(f.text(), /ZPAY|聚合/);
  assert.equal(f.doc.querySelector('[data-go="pay"]').textContent, "打开支付宝收银台");
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.ok(f.doc.querySelector('[data-go="pay"]'));
  const before = f.calls.filter(c => c.url.endsWith("/status")).length;
  await f.click('[data-go="pay"]');
  assert.equal(f.calls.filter(c => c.url.endsWith("/status")).length, before + 1);
  assert.equal(f.navigations.length, 1, "JSDOM captures the verified same-window navigation");
  f.state.status = { ...f.state.status, paymentState: "review", paymentUrl: null };
  await f.click('[data-go="pay"]');
  assert.equal(f.navigations.length, 1);
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.match(f.text(), /待人工查账/);
  f.state.status = { ...f.state.status, paymentState: "waiting", paymentUrl: hostedUrl };
  await f.click('[data-go="refresh"]');
  f.state.status = { ...f.state.status, stage: "cancelled", paymentUrl: null };
  await f.click('[data-go="pay"]');
  assert.equal(f.navigations.length, 1);
  assert.equal(f.doc.querySelector('[data-go="pay"]'), null);
});

test("hosted cashier transient read failures hide payment, retry and restore waiting state", async (t) => {
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: hostedUrl });
  await f.click("[data-order]");
  f.state.fail = true;
  await f.click('[data-go="pay"]');
  assert.equal(f.navigations.length, 0);
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.equal(f.doc.querySelector('[data-go="pay"]'), null);
  assert.match(f.text(), /暂时无法读取付款状态/);
  assert.doesNotMatch(f.text(), /待人工查账/);
  assert.ok([...f.timers.values()].some(({ ms }) => ms === 5000));
  f.state.fail = false;
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.ok(f.doc.querySelector('[data-go="pay"]'));
  f.state.status = { ...f.state.status, paymentUrl: hostedUrl + "?evil=1" };
  await f.click('[data-go="pay"]');
  assert.equal(f.navigations.length, 0);
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.equal(f.doc.querySelector('[data-go="pay"]'), null);
});

test("legacy email lookup never renders the owner hosted cashier", async (t) => {
  const f = await fixture(t, "zpay", { paymentMode: "zpay", paymentUrl: hostedUrl });
  f.win.history.replaceState(null, "", "/#legacy");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  const form = f.doc.querySelector("#legacy");
  form.elements.namedItem("orderId").value = id;
  form.elements.namedItem("email").value = "buyer@example.invalid";
  form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
  await tick();
  await tick();
  assert.equal(f.doc.querySelector("#qr"), null);
  assert.equal(f.doc.querySelector('[data-go="pay"]'), null);
  assert.equal(f.navigations.length, 0);
});

test('fee-free public offers and legacy offers show only final price across product, checkout, history, status and privacy', async t => {
  const forbidden = /服务费|手续费|含费|ZPAY|聚合|套餐 ¥|fee/i;
  for (const oldPayload of [false, true]) await t.test(oldPayload ? 'legacy payload' : 'public payload', async t => {
    const publicOffer = { minutes: 30, regions: offer.regions, ...(oldPayload ? { fee: 6 } : {}) };
    const publicFulfillment = { ...fulfillment };
    if (!oldPayload) delete publicFulfillment.fee;
    const f = await fixture(t, oldPayload ? 'zpay' : 'alipay', { stage: 'paid', paymentMode: oldPayload ? 'zpay' : 'alipay', paymentState: 'paid', paymentUrl: null, fulfillment: publicFulfillment }, publicOffer);
    assert.doesNotMatch(f.text(), forbidden);
    await f.click('[data-order]');
    assert.match(f.text(), /¥139/);
    assert.doesNotMatch(f.text(), forbidden);
    assert.equal(f.doc.querySelector('.fee-breakdown'), null);
    await f.click('[data-go="catalog"]');
    await f.click('[data-item="chatgpt-plus"]');
    await f.click('[data-region="US"]');
    assert.equal(f.doc.querySelector('.buy-row .total').textContent, '¥180');
    assert.doesNotMatch(f.text(), forbidden);
    await f.click('[data-go="buy"]');
    assert.doesNotMatch(f.text(), forbidden);
    assert.equal(f.doc.querySelectorAll('.receipt .line b').length, 1);
    f.state.purchaseFail = true;
    await submitPurchase(f);
    const payload = f.calls.filter(c => c.url.endsWith('/purchase')).at(-1).body;
    assert.equal(payload.expectedPrice, 180);
    assert.equal(Object.hasOwn(payload.selection, 'fee'), false);
    assert.equal(payload.selection.region, 'US');
    await f.click('[data-go="privacy"]');
    assert.doesNotMatch(f.text(), forbidden);
    assert.match(f.text(), /支付服务接收付款人的 IP、支付流水号、商品名称和订单总额/);
  });
});

test('alipay alias preserves explicit retry and renders provider payurl and hosted cashier as buttons only', async t => {
  const f = await fixture(t, 'alipay', { ...unavailable, paymentMode: 'alipay' });
  await f.click('[data-order]');
  f.state.paymentCodeHandler = () => {
    f.state.status = { ...f.state.status, paymentState: 'waiting', paymentIssue: null, canRequestQr: false, paymentUrl: hostedUrl };
  };
  await f.click('[data-go="payment-code"]');
  assert.equal(f.calls.filter(c => c.url.endsWith('/payment-code')).length, 1);
  assert.equal(f.doc.querySelector('#qr'), null);
  assert.equal(f.doc.querySelector('[data-go="pay"]').textContent, '打开支付宝收银台');
  await f.click('[data-go="pay"]');
  assert.equal(f.navigations.length, 1);
  for (const paymentUrl of ['https://zpayz.cn/pay/SYNTHETIC_123', 'https://qr.alipay.com/SYNTHETIC_123']) {
    f.state.status = { ...f.state.status, paymentUrl, paymentDisplay: 'link' };
    await f.click('[data-go="refresh"]');
    assert.equal(f.doc.querySelector('#qr'), null);
    assert.ok(f.doc.querySelector('[data-go="pay"]'));
    assert.doesNotMatch(f.text(), /ZPAY|聚合/);
  }
});

test('legacy offer fee remains validated when present and malformed fee-free offers fail closed', async t => {
  for (const fee of [null, -1, 0.5, '6']) {
    const f = await fixture(t, 'alipay', {}, { ...offer, fee });
    await f.click('[data-go="catalog"]');
    await f.click('[data-item="chatgpt-plus"]');
    assert.equal(f.doc.querySelector('[data-go="buy"]').disabled, true);
    assert.match(f.text(), /暂无报价/);
  }
});

const redemptionStatus = {
  ...handoffStatus, stage: "processing", handoffEditable: false, deliveryState: "started",
  handoff: { same: true, emailHint: "b***@example.invalid", subscription: "inactive", revision: 1 },
  redemption: { phase: "sent", revision: 3 },
};
async function redemptionSubmit(f, reference) {
  const form = f.doc.querySelector("#redemption-form");
  form.elements.reference.value = reference;
  form.dispatchEvent(new f.win.Event("submit", { bubbles: true, cancelable: true }));
  await tick(); await tick();
}
test("redemption phases explain personal external authorization without credential links or premature success", async t => {
  for (const phase of ["reserve", "reserved", "sent", "reported", "verified", "done"]) {
    const f = await fixture(t, "alipay", { ...redemptionStatus, redemption: { phase, revision: 3, ...(phase === "reported" ? { referenceHint: "BIZ***123" } : {}) } });
    assert.match(f.text(), /等待发送办理说明|请本人完成渠道操作|待人工核对|待确认交付|办理完成/);
    await f.click("[data-order]");
    assert.equal(!!f.doc.querySelector("#redemption-form"), ["sent", "reported"].includes(phase));
    assert.equal(f.doc.querySelector(".redemption a"), null);
    if (phase === "reported") {
      assert.match(f.text(), /不代表渠道已受理或权益已到账/);
      assert.match(f.text(), /BIZ\*\*\*123/);
    }
    if (["reserve", "reserved"].includes(phase)) assert.match(f.text(), /下单联系邮箱/);
  }
});
test("redemption reports exact nonsecret business payload then shows masked pending review", async t => {
  const f = await fixture(t, "alipay", redemptionStatus);
  await f.click("[data-order]");
  f.state.statusHandler = body => {
    if (body.action === "redeem_report") f.state.status = { ...f.state.status, redemption: { phase: "reported", revision: 3, referenceHint: "BIZ***123" } };
  };
  await redemptionSubmit(f, "BIZ-000123");
  assert.deepEqual(f.calls.find(c => c.body?.action === "redeem_report").body, { orderId: id, action: "redeem_report", reference: "BIZ-000123", revision: 3 });
  assert.match(f.text(), /待人工核对/);
  assert.equal(f.doc.querySelector("#redemption-form").elements.reference.value, "");
  assert.doesNotMatch(f.text(), /BIZ-000123/);
  assert.match(f.doc.querySelector("#redemption-form button").textContent, /更正/);
});
test("redemption rejects secrets and accepts only digit-bearing ASCII business references", async t => {
  const f = await fixture(t, "alipay", redemptionStatus);
  await f.click("[data-order]");
  for (const value of ["ABCDEF", "12345", "A".repeat(33), "业务123456", "https://example.invalid", "CDK-123456", "ZC-123456", "session123456", "api_key123456", "JWT123456", "eyJhbGci.123456.signature", "secret123456", "sk-123456", "cookie123456", "password123456"]) await redemptionSubmit(f, value);
  assert.equal(f.calls.filter(c => c.body?.action === "redeem_report").length, 0);
});
test("redemption hold and missing execution prerequisites cannot submit", async t => {
  for (const extra of [{ deliveryState: "hold" }, { stage: "paid" }, { handoff: null }, { deliveryState: "submitted" }, { redemption: { phase: "sent", revision: null } }]) {
    const f = await fixture(t, "alipay", { ...redemptionStatus, ...extra });
    await f.click("[data-order]");
    assert.equal(f.doc.querySelector("#redemption-form"), null);
    assert.ok(f.doc.querySelector('[data-go="support"]'));
  }
});
test("redemption stale revision rereads and polling preserves draft only for same execution", async t => {
  const f = await fixture(t, "alipay", redemptionStatus);
  await f.click("[data-order]");
  let field = f.doc.querySelector("#redemption-form").elements.reference;
  field.value = "BIZ-000123";
  field.dispatchEvent(new f.win.Event("input", { bubbles: true }));
  f.state.status = { ...f.state.status, supportRequested: true };
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector("#redemption-form").elements.reference.value, "BIZ-000123");
  f.state.statusHandler = body => {
    if (body.action === "redeem_report") {
      f.state.status = { ...f.state.status, redemption: { phase: "verified", revision: 4 } };
      return { ok: false, status: 409, json: async () => ({ error: "stale_order" }) };
    }
  };
  await redemptionSubmit(f, "BIZ-000123");
  assert.equal(f.doc.querySelector("#redemption-form"), null);
  assert.match(f.text(), /待确认交付/);
  assert.equal(f.calls.at(-1).body.action, "read");
});
test("late redemption response cannot overwrite navigation or preserve typed business reference", async t => {
  const f = await fixture(t, "alipay", redemptionStatus);
  await f.click("[data-order]");
  let release;
  f.state.statusHandler = body => body.action === "redeem_report" ? new Promise(resolve => { release = resolve; }) : undefined;
  await redemptionSubmit(f, "BIZ-000123");
  f.win.history.replaceState(null, "", "/#catalog");
  f.win.dispatchEvent(new f.win.PopStateEvent("popstate"));
  await tick();
  release(); await tick(); await tick();
  assert.equal(f.doc.querySelector("#redemption-form"), null);
  assert.ok(f.doc.querySelector("[data-item]"));
});

test("redemption read failures withdraw report input without inventing acceptance", async t => {
  const f = await fixture(t, "alipay", redemptionStatus);
  await f.click("[data-order]");
  f.state.fail = true;
  await f.click('[data-go="refresh"]');
  assert.equal(f.doc.querySelector("#redemption-form"), null);
  assert.equal(f.calls.filter(c => c.body?.action === "redeem_report").length, 0);
  assert.ok(f.doc.querySelector('[data-go="support"]'));
});
