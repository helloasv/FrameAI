const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const read = (n) => fs.readFileSync(path.join(__dirname, n), "utf8");
const modulePromise = import(
  "data:text/javascript;base64," +
    Buffer.from(read("admin.js")).toString("base64")
);
const account = (role) => ({
  user: { username: "test_staff", email: "staff@example.invalid", role },
  contact: { wechat: "support_example", email: "help@example.invalid" },
});
const order = (extra = {}) => ({
  orderId: "11111111-1111-4111-8111-111111111111",
  service: "chatgpt-plus",
  price: 139,
  stage: "pending",
  createdAt: 1800000000,
  supportRequested: false,
  email: "customer@example.invalid",
  ...extra,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function fixture(
  t,
  { role = "staff", queue = [order()], session, handler, url = "https://frameai.invalid/admin" } = {},
) {
  const dom = new JSDOM(read("admin.html"), {
    url,
  });
  const win = dom.window,
    doc = win.document,
    calls = [],
    notifications = [];
  win.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  win.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  let interval,
    intervalMs,
    permissionRequests = 0;
  win.setInterval = (fn, ms) => {
    interval = fn;
    intervalMs = ms;
    return 1;
  };
  win.clearInterval = () => {
    interval = null;
  };
  win.Notification = class {
    static permission = "default";
    static async requestPermission() {
      permissionRequests++;
      this.permission = "granted";
      return "granted";
    }
    constructor(title, options) {
      notifications.push({ title, ...options });
    }
  };
  const state = {
    queue,
    consultations: [],
    catalog: [{ id: "chatgpt-plus", price: 139 }],
    contact: account(role).contact,
  };
  const fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : undefined;
    calls.push({ url, options, body });
    let result;
    if (handler) result = await handler(url, body);
    if (!result) {
      if (url === "/api/catalog") result = { body: { items: state.catalog } };
      else if (url.endsWith("/session"))
        result = { body: session || account(role) };
      else if (url.endsWith("/queue"))
        result = {
          body: {
            items: state.queue,
            consultations: state.consultations,
            contact: state.contact,
          },
        };
      else if (url.endsWith("/price") && body.action === "pricing")
        result = { body: syntheticPricing() };
      else if (url.endsWith("/logout"))
        result = { body: { ...account(role), user: null } };
      else if (url.endsWith("/invite"))
        result = {
          body: { invite: "synthetic-test-invite", expiresAt: 1800000000 },
        };
      else {
        if (url.endsWith("/price"))
          state.catalog = state.catalog.map((item) =>
            item.id === body.service ? { ...item, price: body.price } : item,
          );
        if (url.endsWith("/contact")) state.contact = { ...body };
        result = { body: { ok: true } };
      }
    }
    return {
      ok: (result.status || 200) < 400,
      status: result.status || 200,
      json: async () => {
        if (result.jsonError) throw new Error("invalid JSON");
        return result.body;
      },
    };
  };
  const { mountAdmin } = await modulePromise;
  const app = mountAdmin(doc.querySelector("#admin"), { fetch });
  await app.ready;
  t.after(() => {
    app.destroy();
    win.close();
  });
  const get = (s) => doc.querySelector(s);
  const click = async (s) => {
    get(s).click();
    await tick();
  };
  const submit = async (s) => {
    get(s).dispatchEvent(
      new win.Event("submit", { bubbles: true, cancelable: true }),
    );
    await tick();
  };
  const input = (s, value) => {
    get(s).value = value;
    get(s).dispatchEvent(new win.Event("input", { bubbles: true }));
  };
  return {
    app,
    win,
    doc,
    calls,
    get,
    click,
    submit,
    input,
    state,
    notifications,
    poll: async () => {
      await interval();
    },
    intervalMs: () => intervalMs,
    permissionRequests: () => permissionRequests,
  };
}

test("operator sees only a non-sensitive product handoff and explicitly records channel progress", async (t) => {
  const job = order({ stage: "processing", operator: "test_staff", workState: "claimed",
    paymentMode: "zpay", paymentState: "paid", fulfillment: fulfillment({
      claimState: "claimed", autoSubmit: true, claimedAt: 1800000000,
    }) });
  const f = await fixture(t, { queue: [job] });
  const copied = [];
  Object.defineProperty(f.win.navigator, "clipboard", { value: { writeText: async text => copied.push(text) } });
  await f.click(".order-open");
  assert.match(f.get(".work-panel").textContent, /你已接单/);
  await f.click("#copy-spec");
  assert.deepEqual(copied, ["ChatGPT Plus · 美国（US） · 续费"]);
  assert.equal(f.calls.filter(c => c.url.endsWith("/manage")).length, 0);
  assert.equal(f.get(".channel-brief a").rel, "noopener noreferrer");
  assert.equal(f.get('[data-action="done"]'),null);
  assert.equal(f.get('[data-action="submitted"]'),null);
  assert.match(f.get("#detail").textContent,/转到充值台/);
  assert.equal(f.get("#paid-form"), null);
});
test("stale claim refreshes the assignee, keeps staff read only and allows explicit admin handover", async (t) => {
  const job = order({ stage: "paid", paymentMode: "zpay", paymentState: "paid" });
  const f = await fixture(t, { queue: [job], handler: async (url, body) => {
    if (url.endsWith("/manage") && body.action === "confirmed") {
      Object.assign(job, { stage: "processing", operator: "other_staff", workState: "claimed" });
      return { status: 409, body: { error: "stale_order" } };
    }
  } });
  await f.click(".order-open");
  await f.click('[data-action="confirmed"]');
  await f.click("#confirm-yes");
  assert.match(f.get("#message").textContent, /经办人/);
  assert.match(f.get(".work-panel").textContent, /other_staff/);
  assert.equal(f.get(".work-panel button"), null);
  const admin = await fixture(t, { role: "admin", queue: [job] });
  await admin.click(".order-open");
  await admin.click('[data-action="takeover"]');
  assert.match(admin.get("#confirm-copy").textContent, /原经办人/);
  await admin.click("#confirm-yes");
  assert.deepEqual(admin.calls.find(c => c.url.endsWith("/manage")).body, {
    orderId: job.orderId, action: "takeover", expectedOperator: "other_staff",
  });
});
test("admin page uses only same-origin external CSP-compatible resources", () => {
  const dom = new JSDOM(read("admin.html")),
    doc = dom.window.document;
  assert.equal(doc.querySelector("script").getAttribute("src"), "/admin.js");
  assert.equal(doc.querySelector("script").type, "module");
  assert.equal(
    doc.querySelector("link[rel=stylesheet]").getAttribute("href"),
    "/admin.css",
  );
  assert.equal(
    doc.querySelector("link[rel=icon]").getAttribute("href"),
    "/logo.svg",
  );
  assert.equal(
    doc.querySelectorAll("style,script:not([src]),[onclick],[onload],[style]")
      .length,
    0,
  );
  assert.doesNotMatch(read("admin.js"), /localStorage|sessionStorage|eval\(/);
  dom.window.close();
});
test("staff sees queue, filters history, searches email and cannot see admin settings", async (t) => {
  const f = await fixture(t, {
    queue: [order(), order({ orderId: "done-test", stage: "done" })],
  });
  assert.equal(f.get("#orders").children.length, 1);
  assert.equal(f.get("#settings").hidden, true);
  f.get("#filter").value = "all";
  f.get("#filter").dispatchEvent(new f.win.Event("change"));
  assert.equal(f.get("#orders").children.length, 2);
  f.input("#search", "no-match");
  assert.equal(f.get("#empty").hidden, false);
  f.input("#search", "customer@example.invalid");
  assert.equal(f.get("#orders").children.length, 2);
  for (const c of f.calls.filter((x) => x.url.startsWith("/api/portal/"))) {
    assert.equal(c.options.method, "POST");
    assert.equal(c.options.credentials, "same-origin");
    assert.equal(c.options.headers["Content-Type"], "application/json");
  }
});
test("receipt needs manual exact amount and a second confirmation", async (t) => {
  const f = await fixture(t, { queue: [order({ stage: "reported" })] });
  await f.click(".order-open");
  assert.equal(f.get("#paid-form [name=amount]").value, "");
  f.input("#paid-form [name=amount]", "138");
  await f.submit("#paid-form");
  assert.equal(f.get("dialog").open, false);
  assert.match(f.get("#message").textContent, /不一致/);
  f.input("#paid-form [name=amount]", "139");
  await f.submit("#paid-form");
  assert.equal(f.get("dialog").open, true);
  assert.equal(f.calls.filter((x) => x.url.endsWith("/manage")).length, 0);
  assert.match(f.get("#confirm-copy").textContent, /商户端.*139/);
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/manage")).body, {
    orderId: order().orderId,
    action: "paid",
    amount: 139,
  });
});
test("polling deduplicates private notifications, detects repeated requests and preserves edits", async (t) => {
  const f = await fixture(t, { queue: [order({ price: null })] });
  assert.equal(f.intervalMs(), 15000);
  assert.equal(f.permissionRequests(), 0);
  await f.click(".order-open");
  f.input("#quote-form [name=amount]", "155");
  await f.click("#notifications");
  assert.equal(f.permissionRequests(), 1);
  f.state.queue = [order({ stage: "reported", supportRequested: true })];
  await f.poll();
  assert.equal(f.get("#quote-form [name=amount]").value, "155");
  assert.equal(f.notifications.length, 1);
  assert.match(f.doc.title, /\(2\)/);
  assert.doesNotMatch(
    JSON.stringify(f.notifications),
    /customer@|11111111|139/,
  );
  await f.poll();
  assert.equal(f.notifications.length, 1);
  f.state.queue = [order({ stage: "reported" })];
  await f.poll();
  f.state.queue = [order({ stage: "reported", supportRequested: true })];
  await f.poll();
  assert.equal(f.notifications.length, 2);
  await f.click("#discard");
  assert.equal(f.get("#quote-form"), null);
  assert.ok(f.get("#paid-form"));
});
test("links use locked order amount and reject non-Alipay URLs", async (t) => {
  const f = await fixture(t);
  await f.click(".order-open");
  assert.equal(f.get("#quote-form"), null);
  f.input("#paylink-form [name=value]", "https://evil.invalid/example");
  await f.submit("#paylink-form");
  assert.equal(f.get("dialog").open, false);
  f.input("#paylink-form [name=value]", "https://qr.alipay.com/SAFE_123");
  await f.submit("#paylink-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/manage")).body, {
    orderId: order().orderId,
    action: "paylink",
    amount: 139,
    value: "https://qr.alipay.com/SAFE_123",
  });
});
test("stage actions only expose permitted manual operations", async (t) => {
  const f = await fixture(t, {
    queue: [order({ stage: "paid", supportRequested: true })],
  });
  await f.click(".order-open");
  assert.equal(f.get("#paid-form"), null);
  assert.equal(f.get("#paylink-form"), null);
  const buttons = [...f.doc.querySelectorAll("#detail .actions button")];
  assert.deepEqual(
    buttons.map((x) => x.textContent),
    ["已处理客服请求", "开始人工办理"],
  );
  buttons[1].click();
  await f.click("#confirm-yes");
  assert.equal(
    f.calls.find((x) => x.url.endsWith("/manage")).body.action,
    "confirmed",
  );
});
test("consultations are a separate queue with independent resolve and safe rendering", async (t) => {
  const f = await fixture(t);
  f.state.consultations = [
    {
      id: "consult-test",
      email: "<img src=x onerror=alert(1)>",
      service: "chatgpt-plus",
      createdAt: 1800000000,
    },
  ];
  await f.poll();
  assert.equal(f.get("#consultations img"), null);
  assert.match(f.get("#consultations").textContent, /img src/);
  await f.click("#consultations button");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/resolve")).body, {
    id: "consult-test",
  });
  assert.equal(f.calls.filter((x) => x.url.endsWith("/manage")).length, 0);
});
test("admin can change future prices and contact, and generate an invite", async (t) => {
  const f = await fixture(t, {
    role: "admin",
    queue: [order({ price: null })],
  });
  await tick();
  assert.equal(f.get("#settings").hidden, false);
  await f.click(".order-open");
  f.input("#quote-form [name=amount]", "155");
  f.input("#price-form [name=price]", "");
  await f.submit("#price-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/price") && !x.body.action).body, {
    service: "chatgpt-plus",
    price: null,
    revision: "synthetic-v1",
  });
  assert.match(f.get("#current-price").textContent, /当前售价：询价/);
  assert.equal(f.get("#quote-form [name=amount]").value, "155");
  f.input("#contact-form [name=wechat]", "");
  f.input("#contact-form [name=email]", "");
  await f.submit("#contact-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/contact")).body, {
    wechat: "",
    email: "",
  });
  await f.submit("#invite-form");
  assert.match(f.get("#invite-result").textContent, /synthetic-test-invite/);
});
test("invite registration and login never persist secrets; logout clears customer data", async (t) => {
  const f = await fixture(t, {
    session: { user: null },
    handler: async (url) =>
      url.endsWith("/register") ? { body: account("staff") } : undefined,
  });
  await f.click("[data-mode=register]");
  f.input("[name=username]", "staff_new");
  f.input("[name=password]", "synthetic-password");
  f.input("[name=email]", "staff@example.invalid");
  f.input("[name=invite]", "synthetic-invite");
  await f.submit("#auth-form");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/register")).body, {
    username: "staff_new",
    password: "synthetic-password",
    email: "staff@example.invalid",
    invite: "synthetic-invite",
  });
  assert.ok(f.get("#orders"));
  await f.click("#identity button");
  assert.ok(f.get("#auth-form"));
  assert.doesNotMatch(f.get("#admin").textContent, /customer@example.invalid/);
  assert.equal(f.win.localStorage.length, 0);
  assert.equal(f.win.sessionStorage.length, 0);
});
test("customer accounts cannot load staff queue; expired sessions clear orders", async (t) => {
  const customer = await fixture(t, { role: "customer" });
  assert.match(customer.get("#admin").textContent, /需要客服权限/);
  assert.equal(
    customer.calls.some((x) => x.url.endsWith("/queue")),
    false,
  );
  let expired = false;
  const f = await fixture(t, {
    handler: async (url) =>
      expired && url.endsWith("/queue")
        ? { status: 401, body: { error: "unauthorized" } }
        : undefined,
  });
  expired = true;
  await f.poll();
  assert.ok(f.get("#auth-form"));
  assert.equal(f.get("#orders"), null);
  assert.doesNotMatch(f.get("#admin").textContent, /customer@example.invalid/);
});
test("failed mutations retain draft and confirmation cancellation sends nothing", async (t) => {
  const f = await fixture(t, {
    queue: [order({ price: null })],
    handler: async (url) =>
      url.endsWith("/manage")
        ? { status: 409, body: { error: "conflict" } }
        : undefined,
  });
  await f.click(".order-open");
  f.input("#quote-form [name=amount]", "155");
  await f.submit("#quote-form");
  await f.click("#confirm-cancel");
  assert.equal(
    f.calls.some((x) => x.url.endsWith("/manage")),
    false,
  );
  await f.submit("#quote-form");
  await f.click("#confirm-yes");
  assert.equal(f.get("#quote-form [name=amount]").value, "155");
  assert.match(f.get("#message").textContent, /状态已变化/);
});
test("login uses independent credentials and network failure keeps retry available", async (t) => {
  let fail = true;
  const f = await fixture(t, {
    session: { user: null },
    handler: async (url) => {
      if (url.endsWith("/login")) {
        if (fail) throw new Error("offline");
        return { body: account("staff") };
      }
    },
  });
  f.input("[name=username]", "staff_test");
  f.input("[name=password]", "synthetic-password");
  await f.submit("#auth-form");
  assert.match(f.get("#message").textContent, /无法连接/);
  assert.equal(f.get("[type=submit]").disabled, false);
  assert.equal(f.get("[name=password]").value, "");
  fail = false;
  f.input("[name=password]", "synthetic-password");
  await f.submit("#auth-form");
  assert.ok(f.get("#orders"));
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/login")).body, {
    username: "staff_test",
    password: "synthetic-password",
  });
});
test("only pending inquiry orders expose quotation", async (t) => {
  const f = await fixture(t, { queue: [order({ price: null })] });
  await f.click(".order-open");
  assert.ok(f.get("#quote-form"));
  assert.equal(f.get("#paylink-form"), null);
  f.input("#quote-form [name=amount]", "145");
  await f.submit("#quote-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/manage")).body, {
    orderId: order().orderId,
    action: "quote",
    amount: 145,
  });
});
test("saving a price reloads catalog and ignores an older catalog response", async (t) => {
  let release,
    reads = 0;
  const older = new Promise((resolve) => {
    release = resolve;
  });
  const f = await fixture(t, {
    role: "admin",
    handler: async (url) => {
      if (url !== "/api/catalog") return;
      reads++;
      if (reads === 1) return older;
      return { body: { items: [{ id: "chatgpt-plus", price: 145 }] } };
    },
  });
  f.input("#price-form [name=price]", "145");
  await f.submit("#price-form");
  assert.equal(f.get("dialog").open, false);
  assert.match(f.get("#message").textContent, /版本尚未加载/);
  await f.click("#pricing-entry");
  await f.submit("#price-form");
  await f.click("#confirm-yes");
  assert.equal(reads, 3);
  assert.match(f.get("#current-price").textContent, /当前售价：¥145/);
  release({ body: { items: [{ id: "chatgpt-plus", price: 139 }] } });
  await tick();
  assert.match(f.get("#current-price").textContent, /当前售价：¥145/);
});
test("saved contact is normalized in the form and polling preserves new edits", async (t) => {
  const f = await fixture(t, { role: "admin" });
  f.input("#contact-form [name=wechat]", "  fresh_support  ");
  f.input("#contact-form [name=email]", "fresh@example.invalid");
  await f.submit("#contact-form");
  await f.click("#confirm-yes");
  assert.equal(f.get("#contact-form [name=wechat]").value, "fresh_support");
  f.state.contact = account("admin").contact;
  await f.poll();
  assert.equal(f.get("#contact-form [name=wechat]").value, "fresh_support");
  f.input("#contact-form [name=wechat]", "draft_support");
  await f.poll();
  assert.equal(f.get("#contact-form [name=wechat]").value, "draft_support");
});
test("403 clears all private regions even when the error response is malformed", async (t) => {
  let forbidden = false;
  const f = await fixture(t, {
    role: "admin",
    handler: async (url) =>
      forbidden && url.endsWith("/queue")
        ? { status: 403, jsonError: true }
        : undefined,
  });
  await f.submit("#invite-form");
  await f.click(".order-open");
  assert.match(f.get("#invite-result").textContent, /synthetic-test-invite/);
  forbidden = true;
  await f.poll();
  assert.ok(f.get("#auth-form"));
  assert.equal(f.get("#settings"), null);
  assert.equal(f.get("#detail"), null);
  assert.equal(f.get("#identity").children.length, 0);
  assert.doesNotMatch(
    f.get("#admin").textContent,
    /synthetic-test-invite|customer@example.invalid|help@example.invalid/,
  );
});
test("page cache clears private DOM and revalidates session before restoring it", async (t) => {
  let deferQueue = false,
    release,
    signedOut = false;
  const pendingQueue = new Promise((resolve) => {
    release = resolve;
  });
  const f = await fixture(t, {
    role: "admin",
    handler: async (url) => {
      if (deferQueue && url.endsWith("/queue")) return pendingQueue;
      if (signedOut && url.endsWith("/session"))
        return { body: { user: null } };
    },
  });
  await f.submit("#invite-form");
  deferQueue = true;
  const refresh = f.app.refresh();
  await tick();
  f.win.dispatchEvent(
    new f.win.PageTransitionEvent("pagehide", { persisted: true }),
  );
  assert.ok(f.get("#auth-form"));
  assert.equal(f.get("#settings"), null);
  release({ body: { items: [order()], contact: account("admin").contact } });
  await refresh;
  assert.equal(f.get("#orders"), null);
  assert.doesNotMatch(
    f.get("#admin").textContent,
    /customer@example.invalid|synthetic-test-invite/,
  );
  signedOut = true;
  f.win.dispatchEvent(
    new f.win.PageTransitionEvent("pageshow", { persisted: true }),
  );
  await tick();
  assert.ok(f.get("#auth-form"));
  assert.equal(f.get("#orders"), null);
  assert.equal(f.calls.filter((x) => x.url.endsWith("/session")).length, 2);
});
test("new backend error codes have concrete Chinese messages", async (t) => {
  for (const [code, expected] of [
    ["invalid_login", /用户名或密码不正确/],
    ["username_taken", /用户名已被使用/],
    ["invalid_transition", /订单状态不允许/],
  ]) {
    await t.test(code, async (t) => {
      const f = await fixture(t, {
        session: { user: null },
        handler: async (url) =>
          url.endsWith("/login")
            ? {
                status: code === "invalid_login" ? 401 : 409,
                body: { error: code },
              }
            : undefined,
      });
      f.input("[name=username]", "staff_test");
      f.input("[name=password]", "synthetic-password");
      await f.submit("#auth-form");
      assert.match(f.get("#message").textContent, expected);
    });
  }
});

test("automatic orders suppress manual payment operations and prioritize recharge", async (t) => {
  const f = await fixture(t, {
    queue: [
      order({ orderId: "manual", supportRequested: true }),
      order({
        orderId: "auto-paid",
        stage: "paid",
        paymentMode: "alipay",
        paymentState: "paid",
      }),
      order({
        orderId: "auto-wait",
        stage: "awaiting_payment",
        paymentMode: "alipay",
        paymentState: "waiting",
      }),
    ],
  });
  assert.match(f.get("#recharge-todo").textContent, /1 笔/);
  assert.match(f.get("#orders tr:first-child").textContent, /auto-pai/);
  await f.click("#recharge-todo");
  assert.equal(f.get("#orders").children.length, 1);
  await f.click(".order-open");
  assert.match(f.get("#detail").textContent, /已收款.*待充值/);
  assert.match(f.get("#detail .actions").textContent, /开始人工办理/);
  f.get("#filter").value = "all";
  f.get("#filter").dispatchEvent(new f.win.Event("change"));
  await f.click('[aria-label="查看订单 auto-wait"]');
  assert.equal(f.get("#paid-form"), null);
  assert.equal(f.get("#paylink-form"), null);
  f.state.queue = [order({ paymentMode: "alipay", paymentState: "creating" })];
  await f.poll();
  await f.click(".order-open");
  assert.equal(f.get("#quote-form"), null);
  assert.equal(f.get("#detail .actions").children.length, 0);
});

test("a settled signup lesson routes staff to guidance without recharge or payment controls", async (t) => {
  const f = await fixture(t, {
    queue: [order({ service: "registration-help", stage: "paid", price: 10, paymentMode: "zpay", paymentState: "paid" })],
  });
  await f.click("#recharge-todo");
  await f.click(".order-open");
  assert.match(f.get("#detail").textContent, /新账号注册指导.*待指导/s);
  assert.match(f.get("#detail .note").textContent, /下单邮箱/);
  assert.doesNotMatch(f.get("#detail").textContent, /人工充值/);
  assert.equal(f.get("#paylink-form, #paid-form"), null);
});

test("paid first sightings and transitions remind once without customer data", async (t) => {
  const f = await fixture(t, {
    queue: [order({ stage: "paid", paymentMode: "alipay", paymentState: "paid" })],
  });
  assert.equal(f.get("#alerts").hidden, false);
  await f.click("#notifications");
  await f.poll();
  assert.equal(f.notifications.length, 0);
  f.state.queue = [
    order({ stage: "paid", paymentMode: "alipay", paymentState: "paid" }),
    order({ orderId: "new-paid", stage: "paid", paymentMode: "alipay", paymentState: "paid" }),
  ];
  await f.poll();
  assert.equal(f.notifications.length, 1);
  await f.poll();
  assert.equal(f.notifications.length, 1);
  f.state.queue = [];
  await f.poll();
  f.state.queue = [
    order({ orderId: "new-paid", stage: "paid", paymentMode: "alipay", paymentState: "paid" }),
  ];
  await f.poll();
  assert.equal(f.notifications.length, 1);
  assert.doesNotMatch(
    JSON.stringify(f.notifications),
    /customer@|11111111|139|new-paid/,
  );
  assert.match(f.get("#recharge-todo").textContent, /1 笔/);
});

test("staff requests an official query without issuing another payment", async (t) => {
  const f = await fixture(t, {
    queue: [
      order({
        paymentMode: "alipay",
        paymentState: "review",
        stage: "pending",
      }),
    ],
  });
  await f.click(".order-open");
  assert.equal(f.get("#paid-form"), null);
  assert.equal(f.get("#paylink-form"), null);
  const action = f.get("#detail .actions button");
  assert.equal(action.textContent, "向支付宝查单");
  action.click();
  await f.click("#confirm-yes");
  assert.equal(
    f.calls.find((c) => c.url.endsWith("/manage")).body.action,
    "recheck",
  );
  assert.match(f.get("#message").textContent, /没有查到/);
});
const offer = { fee: 6, minutes: 30, regions: [{ region: "US", price: 180 }] };
const fulfillment = (extra = {}) => ({
  region: "US",
  purpose: "renew",
  fee: 6,
  minutes: 30,
  claimState: "ready",
  claimedAt: null,
  ...extra,
});

test("admin edits per-product included fee and regional totals without changing default total", async (t) => {
  let current = { id: "chatgpt-plus", price: 150, offer };
  const f = await fixture(t, {
    role: "admin",
    handler: async (url, body) => {
      if (url === "/api/catalog") return { body: { items: [current] } };
      if (url.endsWith("/offer")) {
        current = {
          ...current,
          offer: {
            fee: body.fee,
            minutes: body.minutes,
            regions: body.regions,
          },
        };
        return { body: { ok: true } };
      }
    },
  });
  await tick();
  assert.equal(
    f.calls.find((c) => c.url === "/api/catalog").options.headers[
      "X-FrameAI-Offers"
    ],
    "1",
  );
  assert.equal(f.get("#offer-form").hidden, false);
  assert.match(f.get("#offer-preview").textContent, /¥150/);
  assert.match(f.get("#offer-preview-US").textContent, /¥180/);
  f.input("#offer-form [name=fee]", "0");
  f.input("#offer-form [name=minutes]", "45");
  f.input("#offer-form [name=region-US]", "");
  f.input("#offer-form [name=region-PH]", "165");
  assert.match(f.get("#offer-preview").textContent, /¥150/);
  await f.submit("#offer-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((c) => c.url.endsWith("/offer")).body, {
    service: "chatgpt-plus",
    fee: 0,
    minutes: 45,
    regions: [{ region: "PH", price: 165 }],
    revision: "synthetic-v1",
  });
  assert.match(f.get("#current-price").textContent, /¥150/);
  assert.equal(f.get("#offer-form [name=region-US]").value, "");
  assert.equal(f.calls.filter((c) => c.url === "/api/catalog").length, 2);
  assert.equal(
    f.calls.some((c) => c.url.endsWith("/price") && c.body.action !== "pricing"),
    false,
  );
});

test("offer settings reject invalid fees, estimates and totals before confirmation", async (t) => {
  const f = await fixture(t, {
    role: "admin",
    handler: async (url) =>
      url === "/api/catalog"
        ? { body: { items: [{ id: "chatgpt-plus", price: 150, offer }] } }
        : undefined,
  });
  await tick();
  for (const [field, value] of [
    ["fee", "150"],
    ["fee", "-1"],
    ["fee", "1.5"],
    ["fee", ""],
    ["fee", "10000"],
    ["minutes", "0"],
    ["minutes", "10081"],
    ["minutes", "1.5"],
    ["region-US", "6"],
    ["region-US", "2.5"],
  ]) {
    f.input("#offer-form [name=fee]", "6");
    f.input("#offer-form [name=minutes]", "30");
    f.input("#offer-form [name=region-US]", "180");
    f.input(`#offer-form [name=${field}]`, value);
    await f.submit("#offer-form");
    assert.equal(f.get("dialog").open, false, `${field}: ${value}`);
    assert.match(f.get("#message").textContent, /有效整数/);
  }
  assert.equal(
    f.calls.some((c) => c.url.endsWith("/offer")),
    false,
  );
});

test("claimed paid orders alert again, gate fulfillment and copy only a safe ticket", async (t) => {
  const f = await fixture(t, {
    queue: [
      order({
        price: 180,
        stage: "paid",
        paymentMode: "zpay",
        paymentState: "paid",
        fulfillment: fulfillment(),
        secret: "SYNTHETIC-SECRET-CDK",
      }),
    ],
  });
  await f.click("#notifications");
  await f.click(".order-open");
  assert.match(f.get("#detail").textContent, /已收款·待客户提交/);
  assert.match(f.get(".fulfillment-wait").textContent, /预计时间尚未开始/);
  assert.equal(f.get("#detail .actions").children.length, 0);
  const copied = [];
  Object.defineProperty(f.win.navigator, "clipboard", {
    value: { writeText: async (text) => copied.push(text) },
  });
  await f.click("#copy-ticket");
  assert.match(copied[0], /续费/);
  assert.match(copied[0], /美国（US）/);
  assert.match(copied[0], /¥180/);
  assert.doesNotMatch(copied[0] + f.get("#detail").textContent, /服务费|ZPAY|174 \+ 6/i);
  assert.doesNotMatch(copied[0], /customer@|SYNTHETIC-SECRET|CDK/);
  f.state.queue = [
    order({
      price: 180,
      stage: "paid",
      paymentMode: "zpay",
      paymentState: "paid",
      fulfillment: fulfillment({
        claimState: "claimed",
        claimedAt: Math.floor(Date.now() / 1000) - 3600,
      }),
    }),
  ];
  await f.poll();
  assert.equal(f.notifications.length, 1);
  assert.match(f.get("#detail .actions").textContent, /开始人工办理/);
  assert.match(f.get(".fulfillment-wait.late").textContent, /已超过预计时间/);
  await f.poll();
  assert.equal(f.notifications.length, 1);
  assert.doesNotMatch(JSON.stringify(f.notifications), /customer@|11111111/);
  f.state.queue[0].fulfillment.claimedAt = Math.floor(Date.now() / 1000) - 60;
  await f.poll();
  assert.match(f.get(".fulfillment-wait").textContent, /预计还需约 29 分钟/);
  assert.equal(f.get(".fulfillment-wait.late"), null);
  f.state.queue[0].stage = "done";
  f.state.queue[0].fulfillment.claimedAt = Math.floor(Date.now() / 1000) - 7200;
  await f.poll();
  assert.match(f.get(".fulfillment-wait").textContent, /计时已结束/);
  assert.equal(f.get(".fulfillment-wait.late"), null);
});

test("ZPAY uses provider recheck and suppresses all manual receipt forms", async (t) => {
  const f = await fixture(t, {
    session: { ...account("staff"), checkoutMode: "zpay" },
    queue: [
      order({
        stage: "awaiting_payment",
        paymentMode: "zpay",
        paymentState: "review",
        fulfillment: fulfillment({ claimState: "unpaid" }),
      }),
    ],
  });
  assert.match(f.get(".intro").textContent, /支付宝/);
  await f.click(".order-open");
  assert.equal(f.get("#paid-form"), null);
  assert.equal(f.get("#paylink-form"), null);
  assert.equal(f.get("#quote-form"), null);
  assert.equal(
    f.get("#detail .actions button").textContent,
    "向支付宝查单",
  );
  await f.click("#detail .actions button");
  await f.click("#confirm-yes");
  assert.equal(
    f.calls.find((c) => c.url.endsWith("/manage")).body.action,
    "recheck",
  );
});

test("ZPAY balance issue guides staff in both queue and details", async (t) => {
  const f = await fixture(t, { queue: [order({ stage: "awaiting_payment", paymentMode: "zpay", paymentState: "review", paymentIssue: "balance" })] });
  const expected = /收款账户可用余额不足，请管理员补足余额，再让顾客在原单重新获取付款码，无需重下单/;
  assert.match(f.get("#orders").textContent, expected);
  await f.click(".order-open");
  assert.match(f.get("#detail .note").textContent, expected);
  assert.doesNotMatch(f.get("#detail .note").textContent, /不要重复发码/);
});

test("margin calculator is admin-only, accessible and local without saving", async (t) => {
  const staff = await fixture(t);
  assert.equal(staff.get("#margin-calculator"), null);
  const f = await fixture(t, { role: "admin" });
  await tick();
  const panel = f.get("#margin-calculator");
  assert.equal(panel.tagName, "DETAILS");
  assert.equal(panel.open, false);
  assert.equal(panel.querySelector("summary").textContent, "试算到账与毛利");
  assert.match(panel.textContent, /1\.6%.*参考样例.*并非商户合同费率/);
  assert.match(panel.textContent, /不会另行收取/);
  assert.equal(f.get("#margin-result").getAttribute("aria-live"), "polite");
  for (const id of ["margin-total", "margin-rate", "margin-cost"])
    assert.ok(panel.querySelector(`label[for=${id}]`));
  assert.equal(f.get("#margin-total").value, "");
  assert.equal(f.get("#margin-cost").value, "");
  const before = f.calls.length;
  const settings = f.get("#price-form [name=price]").value;
  f.input("#margin-total", "12.34");
  assert.match(f.get("#margin-result").textContent, /渠道费.*0\.20 元.*到账：12\.14 元/);
  assert.match(f.get("#margin-result").textContent, /采购成本未知/);
  f.input("#margin-cost", "10.00");
  assert.match(f.get("#margin-result").textContent, /毛利：2\.14 元.*17\.34%/);
  f.input("#margin-rate", "0");
  assert.match(f.get("#margin-result").textContent, /渠道费.*0\.00 元.*到账：12\.34 元.*毛利：2\.34 元/);
  assert.equal(f.get("#price-form [name=price]").value, settings);
  assert.equal(panel.querySelector("button,form"), null);
  await tick();
  assert.equal(f.calls.length, before);
});

test("margin calculator rounds channel fee to fen and preserves unknown and negative margins", async (t) => {
  const f = await fixture(t, { role: "admin" });
  f.input("#margin-rate", "1");
  f.input("#margin-total", "0.50");
  assert.match(f.get("#margin-result").textContent, /渠道费.*0\.01 元.*到账：0\.49 元/);
  f.input("#margin-cost", "1.00");
  assert.match(f.get("#margin-result").textContent, /毛利：-0\.51 元.*-102\.00%/);
  f.input("#margin-cost", "0");
  assert.match(f.get("#margin-result").textContent, /毛利：0\.49 元/);
  f.input("#margin-cost", "");
  assert.match(f.get("#margin-result").textContent, /采购成本未知/);
  f.input("#margin-rate", "100");
  assert.match(f.get("#margin-result").textContent, /渠道费.*0\.50 元.*到账：0\.00 元/);
});

test("margin calculator rejects invalid decimals without stale estimates or requests", async (t) => {
  const f = await fixture(t, { role: "admin" });
  await tick();
  const before = f.calls.length;
  for (const [field, value] of [
    ["total", ""], ["total", "0"], ["total", "1e2"], ["total", "1.001"],
    ["total", "-1"], ["total", "1000000000"], ["total", "NaN"],
    ["rate", ""], ["rate", "100.01"], ["rate", "-1"], ["rate", "1.001"],
    ["cost", "-1"], ["cost", "1.001"], ["cost", "unknown"],
  ]) {
    f.input("#margin-total", "12.34");
    f.input("#margin-rate", "1.6");
    f.input("#margin-cost", "");
    f.input(`#margin-${field}`, value);
    assert.match(f.get("#margin-result").textContent, /请填写/);
    assert.doesNotMatch(f.get("#margin-result").textContent, /到账：/);
  }
  await tick();
  assert.equal(f.calls.length, before);
});


test("activation entry keeps URL secrets out of private fields and clears them on mode switch", async (t) => {
  const f = await fixture(t, { session: { user: null }, url: "https://frameai.invalid/admin?invite=ignored-secret#activate" });
  assert.equal(f.get("[data-mode=register]").getAttribute("aria-selected"), "true");
  assert.match(f.get("#auth-help").textContent, /设置自己的用户名和密码/);
  assert.equal(f.get("[name=invite]").value, "");
  assert.equal(f.get("[name=invite]").type, "password");
  assert.equal(f.get("[name=password]").autocomplete, "new-password");
  f.input("[name=password]", "synthetic-password");
  f.input("[name=invite]", "synthetic-invite");
  await f.click("#password-toggle");
  assert.equal(f.get("[name=password]").type, "text");
  assert.equal(f.get("#password-toggle").getAttribute("aria-pressed"), "true");
  await f.click("[data-mode=login]");
  assert.equal(f.get("[name=password]").value, "");
  assert.equal(f.get("[name=password]").type, "password");
  assert.equal(f.get("[name=invite]").value, "");
  assert.equal(f.get("[name=invite]").disabled, true);
  assert.equal(f.calls.length, 1);
  f.win.location.hash = "activate";
  f.win.dispatchEvent(new f.win.HashChangeEvent("hashchange"));
  assert.equal(f.get("[data-mode=register]").getAttribute("aria-selected"), "true");
});

test("compact profile uses returned session fields safely and disappears on logout", async (t) => {
  const f = await fixture(t, { session: { user: { username: "<b>staff</b>", role: "admin", email: "work@example.invalid", password: "never-render" } } });
  const profile = f.get("#identity .profile");
  assert.equal(profile.open, false);
  assert.match(profile.textContent, /<b>staff<\/b>.*管理员.*work@example.invalid/);
  assert.equal(profile.querySelector("b,input"), null);
  assert.doesNotMatch(profile.textContent, /never-render/);
  await f.click("#identity button");
  assert.equal(f.get("#identity .profile"), null);
});

test("new fulfillment auto-submission shows payment queue timing without another customer step", async (t) => {
  const f = await fixture(t, { queue: [order({ stage: "paid", fulfillment: fulfillment({ autoSubmit: true, claimState: "claimed", claimedAt: Math.floor(Date.now() / 1000) - 60 }) })] });
  await f.click(".order-open");
  assert.match(f.get("#detail").textContent, /核账入队/);
  assert.doesNotMatch(f.get("#detail").textContent, /客户提交/);
  assert.match(f.get("#detail .actions").textContent, /开始人工办理/);
  assert.equal(f.get("#alerts").hidden, false);
  f.state.queue = [order({ fulfillment: fulfillment({ autoSubmit: true, claimState: "unpaid" }) })];
  await f.poll();
  assert.match(f.get(".fulfillment-wait").textContent, /核账后自动进入人工办理队列/);
  assert.doesNotMatch(f.get("#detail").textContent, /客户提交/);
  f.state.queue = [order({ fulfillment: fulfillment({ autoSubmit: "true" }) })];
  await f.poll();
  assert.match(f.get("#message").textContent, /订单数据异常/);
});

test("region totals can be filled explicitly without saving or changing the default", async (t) => {
  const f = await fixture(t, { role: "admin", handler: async (url) => url === "/api/catalog" ? { body: { items: [{ id: "chatgpt-plus", price: 150, offer }] } } : undefined });
  await tick();
  assert.match(f.get("#offer-form").textContent, /默认总价.*不会联动地区价格/);
  const before = f.calls.length;
  await f.click("#fill-region-prices");
  const inputs = [...f.get("#offer-regions").querySelectorAll("input")];
  assert.equal(inputs.length, 8);
  assert.ok(inputs.every((input) => input.value === "150"));
  assert.match(f.get("#message").textContent, /尚未保存/);
  assert.equal(f.calls.length, before);
  assert.equal(f.get("dialog").open, false);
  await f.submit("#offer-form");
  assert.equal(f.calls.length, before);
  assert.equal(f.get("dialog").open, true);
  await f.click("#confirm-yes");
  assert.equal(f.calls.find((call) => call.url.endsWith("/offer")).body.regions.length, 8);
});


test("only ChatGPT offers render and submit regions, including after switching products", async (t) => {
  const ids = ["claude-pro", "claude-max", "claude-ultra", "google-pro", "google-plus", "google-ultra-5x", "google-ultra-20x"];
  const items = [
    { id: "chatgpt-plus", price: 150, offer },
    ...ids.map((id) => ({ id, price: 200, offer })),
  ];
  const f = await fixture(t, {
    role: "admin",
    queue: [order({ service: "claude-pro", price: 180, fulfillment: fulfillment() })],
    handler: async (url) => url === "/api/catalog" ? { body: { items } } : undefined,
  });
  await tick();
  await f.click(".order-open");
  const historical = f.get("#detail dl").textContent;
  assert.match(historical, /美国/);
  assert.equal(f.get("#offer-regions input").name, "region-PH");
  const select = f.get("#offer-form [name=service]");
  for (const id of ids) {
    select.value = id;
    select.dispatchEvent(new f.win.Event("change", { bubbles: true }));
    assert.equal(f.get("#offer-regions"), null, id);
    assert.equal(f.get("#fill-region-prices"), null, id);
    assert.equal(f.get('#offer-form [name^="region-"]'), null, id);
    assert.doesNotMatch(f.get("#offer-form").textContent, /地区|标准价|默认/, id);
    assert.match(f.get("#offer-help").textContent, /未来订单价格/);
    assert.match(f.get("#offer-preview").textContent, /¥200/);
    f.input("#offer-form [name=fee]", "8");
    f.input("#offer-form [name=minutes]", "45");
    await f.submit("#offer-form");
    assert.doesNotMatch(f.get("#confirm-copy").textContent, /地区|标准价|默认/);
    await f.click("#confirm-yes");
    assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/offer")).at(-1).body, {
      service: id, fee: 8, minutes: 45, regions: [], revision: "synthetic-v1",
    });
    assert.equal(f.get("#detail dl").textContent, historical);
  }
  select.value = "chatgpt-plus";
  select.dispatchEvent(new f.win.Event("change", { bubbles: true }));
  assert.equal(f.get("#offer-regions").querySelectorAll("input").length, 8);
  assert.equal(f.get("#offer-form [name=region-US]").value, "180");
  await f.submit("#offer-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/offer")).at(-1).body.regions, offer.regions);
  assert.equal(f.calls.some((c) => c.url.endsWith("/price") && c.body.action !== "pricing"), false);
});

test("stale non-ChatGPT regional fields do not prevent editing its single price offer", async (t) => {
  const f = await fixture(t, {
    role: "admin",
    handler: async (url) => url === "/api/catalog" ? { body: { items: [
      { id: "claude-pro", price: 200, offer: { fee: 6, minutes: 30, regions: [{ region: "obsolete", price: 1 }] } },
    ] } } : undefined,
  });
  await tick();
  assert.equal(f.get("#offer-form").hidden, false);
  assert.equal(f.get("#offer-regions"), null);
  await f.submit("#offer-form");
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find((c) => c.url.endsWith("/offer")).body.regions, []);
});

test("owner profile accepts empty contact and normal login uses reusable credentials", async (t) => {
  const f = await fixture(t, { role: "admin", session: { ...account("admin"), user: { username: "synthetic_owner", role: "admin", email: "" } } });
  assert.match(f.get("#identity .profile").textContent, /工作邮箱未提供/);
  await f.click("#identity button");
  assert.match(f.get("#auth-help").textContent, /用户名、密码登录.*可重复使用/);
  assert.equal(f.get("#register-fields").hidden, true);
  await f.click('[data-mode="register"]');
  assert.equal(f.get("#register-fields").hidden, false);
});

const syntheticPricing = () => ({
  revision: 'synthetic-v1',
  settings: { fx: 7, fundingPct: 2, serviceUsd: 1, cardUsd: 1, collectionCny: 1, collectionPct: 2 },
  rows: [
    { service: 'chatgpt-plus', region: 'US', price: 100, costUsd: 10, commissionCny: 3 },
    { service: 'chatgpt-go', region: 'PH', price: 50, costUsd: null, commissionCny: 0 },
    { service: 'claude-pro', region: 'default', price: 200, costUsd: 20, commissionCny: 2 },
  ],
});
async function pricingFixture(t, handler) {
  let stored = syntheticPricing();
  return fixture(t, { role: 'admin', handler: async (url, body) => {
    const override = handler && await handler(url, body);
    if (override) return override;
    if (url.endsWith('/price') && body.action === 'pricing') return { body: stored };
    if (url.endsWith('/price') && body.action === 'savePricing') {
      stored = { ...body, revision: 'synthetic-v2' };
      return { body: stored };
    }
  } });
}

test('pricing calculator uses final half-up cents, grossed funding and one commission', async () => {
  const { calculatePricing } = await modulePromise;
  const data = syntheticPricing();
  const result = calculatePricing(data.settings, data.rows[0]);
  assert.equal(result.cost, 91.71);
  assert.equal(result.profit, 8.29);
  assert.equal(result.breakEven, 91.55);
  assert.equal(calculatePricing({ ...data.settings, fx: null }, data.rows[0]), null);
  assert.equal(calculatePricing(data.settings, data.rows[1]), null);
  assert.equal(calculatePricing({ fx: 1, fundingPct: 0, serviceUsd: 0, cardUsd: 0, collectionCny: 0, collectionPct: 1 }, { costUsd: 0, price: 1, commissionCny: 0 }).cost, 0.01);
});

test('pricing loads only for admins and edits stay local across polling and filtering until confirmed save', async (t) => {
  const staff = await fixture(t);
  assert.equal(staff.get('#pricing-entry'), null);
  const f = await pricingFixture(t);
  assert.equal(f.get('#pricing-panel').hidden, true);
  await f.click('#pricing-entry');
  assert.equal(f.get('#pricing-rows').children.length, 3);
  assert.match(f.get('#pricing-rows').textContent, /统一价/);
  const before = f.calls.length;
  f.input('#pricing-fx', '8.123456');
  f.input('#pricing-rows [data-field=price]', '90');
  assert.equal(f.calls.length, before);
  assert.match(f.get('#pricing-status').textContent, /草稿/);
  assert.match(f.get('#pricing-summary').textContent, /1 项估算亏损.*1 项成本未知/);
  await f.poll();
  assert.equal(f.get('#pricing-fx').value, '8.123456');
  assert.equal(f.get('#pricing-rows [data-field=price]').value, '90');
  f.get('#pricing-region').value = 'default';
  f.get('#pricing-region').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#pricing-rows').children.length, 1);
  await f.submit('#pricing-form');
  assert.equal(f.calls.some(c => c.body?.action === 'savePricing'), false);
  await f.click('#confirm-yes');
  const saved = f.calls.find(c => c.body?.action === 'savePricing').body;
  assert.equal(saved.revision, 'synthetic-v1');
  assert.equal(saved.rows.length, 3);
  assert.equal(saved.rows[0].price, 90);
  assert.equal(saved.settings.fx, 8.123456);
  assert.match(f.get('#pricing-status').textContent, /保存版本/);
});

test('pricing validates decimals, rates and service fee without sending invalid changes', async (t) => {
  const f = await pricingFixture(t);
  await f.click('#pricing-entry');
  for (const [selector, value] of [['#pricing-fx', '1.1234567'], ['#pricing-fundingPct', '100'], ['#pricing-serviceUsd', '1e2'], ['#pricing-rows [data-field=price]', '3.5']]) {
    f.input(selector, value);
    await f.submit('#pricing-form');
    assert.equal(f.get('dialog').open, false);
  }
  assert.equal(f.calls.some(c => c.body?.action === 'savePricing'), false);
});

test('pricing conflict retains drafts, rejects changed confirmation and explicitly confirms reload', async (t) => {
  const f = await pricingFixture(t, async (url, body) => body?.action === 'savePricing' ? { status: 409, body: { error: 'pricing_changed' } } : undefined);
  await f.click('#pricing-entry');
  f.input('#pricing-fx', '8');
  await f.submit('#pricing-form');
  f.input('#pricing-fx', '9');
  await f.click('#confirm-yes');
  assert.equal(f.calls.some(c => c.body?.action === 'savePricing'), false);
  await f.submit('#pricing-form');
  await f.click('#confirm-yes');
  assert.match(f.get('#message').textContent, /草稿仍保留/);
  assert.equal(f.get('#pricing-fx').value, '9');
  await f.click('#pricing-reload');
  assert.equal(f.get('dialog').open, true);
  await f.click('#confirm-cancel');
  assert.equal(f.get('#pricing-fx').value, '9');
  await f.click('#pricing-reload');
  await f.click('#confirm-yes');
  assert.equal(f.get('#pricing-fx').value, '7');
});

test('pricing draft blocks legacy edits, saved revision guards legacy price and refreshes calculator', async (t) => {
  const f = await pricingFixture(t);
  await f.click('#pricing-entry');
  f.input('#pricing-fx', '8');
  f.input('#price-form [name=price]', '101');
  await f.submit('#price-form');
  assert.equal(f.get('dialog').open, false);
  await f.submit('#pricing-form');
  await f.click('#confirm-yes');
  await f.submit('#price-form');
  await f.click('#confirm-yes');
  assert.equal(f.calls.find(c => c.body?.service === 'chatgpt-plus' && c.url.endsWith('/price')).body.revision, 'synthetic-v2');
  assert.equal(f.calls.filter(c => c.body?.action === 'pricing').length, 3);
});

test('order profit is admin-only estimated snapshot, missing history is unknown and logout clears pricing', async (t) => {
  const queue = [order({ profit: { costCny: 150, commissionCny: 5, profitCny: -11, marginPct: -7.91 } })];
  const staff = await fixture(t, { queue });
  await staff.click('.order-open');
  assert.equal(staff.get('.profit-snapshot'), null);
  const f = await fixture(t, { role: 'admin', queue });
  await f.click('.order-open');
  assert.match(f.get('.profit-snapshot').textContent, /下单时估算快照（非实际核账）.*150.00.*已含佣金.*5.00.*-11.00/);
  assert.ok(f.get('.profit-snapshot').classList.contains('loss'));
  f.state.queue = [order()];
  await f.poll();
  assert.match(f.get('.profit-snapshot').textContent, /历史订单没有完整成本快照/);
  await f.click('#identity button');
  assert.equal(f.get('#pricing-panel'), null);
  assert.equal(f.get('.profit-snapshot'), null);
});

test('pricing renders the complete five-tier eight-region matrix with reversible selectors', async (t) => {
  const tiers = ['chatgpt-plus', 'chatgpt-go', 'chatgpt-pro-100', 'chatgpt-pro-200', 'chatgpt-pro-500'];
  const codes = ['PH', 'US', 'CL', 'JP', 'EG', 'DE', 'MX', 'SE'];
  const matrix = { ...syntheticPricing(), rows: tiers.flatMap(service => codes.map(region => ({ service, region, price: 100, costUsd: null, commissionCny: 0 }))) };
  const f = await pricingFixture(t, async (url, body) => body?.action === 'pricing' ? { body: matrix } : undefined);
  await f.click('#pricing-entry');
  assert.equal(f.get('#pricing-rows').children.length, 40);
  f.get('#pricing-service').value = tiers[2];
  f.get('#pricing-service').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#pricing-rows').children.length, 8);
  f.get('#pricing-region').value = 'JP';
  f.get('#pricing-region').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#pricing-rows').children.length, 1);
  f.input('#pricing-rows [data-field=commissionCny]', '12.34');
  await f.click('.pricing-heading button');
  assert.equal(f.get('#pricing-panel').hidden, true);
  assert.match(f.get('#pricing-entry').textContent, /未保存/);
  await f.click('#pricing-entry');
  assert.equal(f.get('#pricing-panel').hidden, false);
  f.get('#pricing-region').value = '';
  f.get('#pricing-region').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#pricing-rows tr[data-index="19"] [data-field=commissionCny]').value, '12.34');
});

test('late pricing reads cannot overwrite a draft or restore sensitive data after logout', async (t) => {
  let resolveRead, reads = 0;
  const f = await pricingFixture(t, async (url, body) => {
    if (body?.action !== 'pricing') return;
    if (++reads <= 2) return { body: syntheticPricing() };
    return new Promise(resolve => { resolveRead = resolve; });
  });
  await f.click('#pricing-entry');
  await f.click('#pricing-reload');
  f.input('#pricing-fx', '9');
  resolveRead({ body: { ...syntheticPricing(), settings: { ...syntheticPricing().settings, fx: 5 } } });
  await tick();
  assert.equal(f.get('#pricing-fx').value, '9');
  await f.click('#pricing-reload');
  await f.click('#confirm-yes');
  await f.click('#identity button');
  resolveRead({ body: syntheticPricing() });
  await tick();
  assert.equal(f.get('#pricing-panel'), null);
  assert.equal(f.get('#auth-form') !== null, true);
});

test('zero costs remain known and exact half-cent costs round up', async () => {
  const { calculatePricing } = await modulePromise;
  const settings = { fx: 0.005, fundingPct: 0, serviceUsd: 0, cardUsd: 0, collectionCny: 0, collectionPct: 0 };
  assert.equal(calculatePricing(settings, { costUsd: 1, price: 1, commissionCny: 0 }).cost, 0.01);
  assert.equal(calculatePricing(settings, { costUsd: 0, price: 1, commissionCny: 0 }).profit, 1);
});

test('legacy offer revision follows the catalog rendered after pricing reload', async (t) => {
  let version = 1;
  const f = await pricingFixture(t, async (url, body) => {
    if (body?.action === 'pricing') return { body: { ...syntheticPricing(), revision: `synthetic-v${version}` } };
    if (url === '/api/catalog') return { body: { items: [{ id: 'chatgpt-plus', price: 200, offer: { ...offer, regions: [{ region: 'US', price: version === 1 ? 180 : 210 }] } }] } };
  });
  await tick();
  assert.equal(f.get('#offer-form [name=region-US]').value, '180');
  version = 2;
  await f.click('#pricing-entry');
  assert.equal(f.get('#offer-form [name=region-US]').value, '210');
  await f.submit('#offer-form');
  await f.click('#confirm-yes');
  const saved = f.calls.find(c => c.url.endsWith('/offer')).body;
  assert.equal(saved.revision, 'synthetic-v2');
  assert.equal(saved.regions[0].price, 210);
});

test('pending pricing save locks selectors and recreated inputs', async (t) => {
  let release;
  const f = await pricingFixture(t, async (url, body) => body?.action === 'savePricing' ? new Promise(resolve => { release = () => resolve({ body: { ...body, revision: 'synthetic-v2' } }); }) : undefined);
  await f.click('#pricing-entry');
  f.input('#pricing-fx', '8');
  await f.submit('#pricing-form');
  await f.click('#confirm-yes');
  assert.equal(f.get('#pricing-region').disabled, true);
  assert.equal(f.get('#pricing-fx').disabled, true);
  f.get('#pricing-region').value = 'default';
  f.get('#pricing-region').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#pricing-rows input').disabled, true);
  release();
  await tick();
  assert.equal(f.get('#pricing-region').disabled, false);
});

test('collection queue counts review and reported, syncs selection and updates with polling', async (t) => {
  const f = await fixture(t, { queue: [
    order({ orderId: 'review-local', stage: 'awaiting_payment', paymentState: 'review' }),
    order({ orderId: 'reported-local', stage: 'reported' }),
    order({ orderId: 'paid-local', stage: 'paid' }),
    order({ orderId: 'hold-local', stage: 'processing', workState: 'hold' }),
    order({ orderId: 'submitted-local', stage: 'processing', workState: 'submitted' }),
    order({ orderId: 'done-local', stage: 'done' }),
  ] });
  assert.equal(f.get('[data-queue-count=reported]').textContent, '2 笔');
  assert.equal(f.get('[data-queue-count=paid]').textContent, '1 笔');
  assert.equal(f.get('[data-queue-count=processing]').textContent, '2 笔');
  assert.equal(f.get('[data-queue-count=done]').textContent, '1 笔');
  assert.ok(f.get('.recharge-queue').compareDocumentPosition(f.get('.consultations')) & f.win.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(f.get('.consultations').hidden, true);
  f.input('#search', 'not-an-order');
  await f.click('[data-queue=reported]');
  assert.equal(f.get('#search').value, '');
  assert.equal(f.get('#filter').value, 'reported');
  assert.equal(f.get('#orders').children.length, 2);
  assert.equal(f.get('[data-queue=reported]').getAttribute('aria-pressed'), 'true');
  f.get('#filter').value = 'processing';
  f.get('#filter').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('[data-queue=reported]').getAttribute('aria-pressed'), 'false');
  assert.equal(f.get('[data-queue=processing]').getAttribute('aria-pressed'), 'true');
  assert.equal(f.get('#orders').children.length, 2);
  await f.click('[data-queue=done]');
  assert.equal(f.get('#orders').children.length, 1);
  f.state.queue = [];
  await f.poll();
  assert.equal(f.get('[data-queue-count=done]').textContent, '0 笔');
  assert.match(f.get('#empty').textContent, /确认实际到账与交付/);
  await f.click('#recharge-todo');
  assert.equal(f.get('#filter').value, 'paid');
  assert.equal(f.get('#recharge-todo').getAttribute('aria-pressed'), 'true');
});

const operatorJob = (extra = {}) => order({
  stage:"processing",operator:"test_staff",workState:"claimed",
  paymentMode:"zpay",paymentState:"paid",
  fulfillment:fulfillment({claimState:"claimed",claimedAt:1800000000}),
  execution:{state:"started",revision:1,receipt:"",channel:"manual"},...extra
});

test("desk picks actionable first, keeps editor on polling and invalidates it on takeover", async t => {
  const job = operatorJob();
  const another = operatorJob({stage:"paid",orderId:"paid-other",operator:null,execution:undefined});
  const f = await fixture(t,{queue:[another,job]});
  assert.equal(f.get("#ops-ticket").dataset.state,"started");
  f.input("#ops-receipt","FORM12345");
  f.state.queue.unshift(operatorJob({orderId:"hold-first",execution:{state:"hold",revision:2,reason:"unknown"}}));
  await f.poll();
  assert.equal(f.get("#ops-receipt").value,"FORM12345");
  job.operator="other";
  job.execution.revision++;
  await f.poll();
  assert.equal(f.get("#ops-receipt"),null);
  assert.equal(f.get("[data-op]"),null);
  await f.click("#ops-next");
  assert.equal(f.get("#ops-ticket").dataset.state,"hold");
  await f.click('[data-lane="ready"]');
  assert.equal(f.get("#ops-ticket").dataset.state,"paid");
  f.input("#ops-search","not-found");
  assert.equal(f.get("#ops-ticket").dataset.state,"empty");
  await f.click('[data-view-to="orders"]');
  assert.equal(f.get("#ops-desk").hidden,true);
  assert.equal(f.get('[data-view-to="settings"]'),null);
  assert.equal(f.calls.filter(c=>c.url.endsWith("/manage")).length,0);
});

test("offline receipt matching rejects ambiguous data and never imports another operator's rows", async t => {
  const {matchReceipts} = await modulePromise;
  const job = operatorJob();
  const other = operatorJob({operator:"someone-else",orderId:"22222222-2222-4222-8222-222222222222"});
  const line = job.orderId+",DEMO1234";
  const read = rows => matchReceipts("工单号,渠道单号\n"+rows,[job,other],account("staff").user);
  assert.equal(read(line+"\n"+other.orderId+",AB1234").size,1);
  for (const bad of [line+"\n"+line, line+"\n"+other.orderId+",demo1234",line+",unexpected",job.orderId+",=A123456",job.orderId+",https://example.invalid"]) assert.throws(()=>read(bad));
  const f = await fixture(t,{queue:[job]});
  const file = f.get("#ops-file");
  Object.defineProperty(file,"files",{value:[{name:"sheet.csv",size:80,text:async()=>"工单号,渠道单号\n"+line}]});
  await file.onchange({target:file});
  assert.equal(f.get("#ops-receipt").value,"DEMO1234");
  assert.equal(f.calls.filter(c=>c.url.endsWith("/manage")).length,0);
  await f.click("#ops-clear");
  assert.equal(f.get("#ops-receipt").value,"");
});

test("admin takeover includes current revision and expected operator, no new external execution",async t=>{
  const job = operatorJob({operator:"other"});
  const f = await fixture(t,{role:"admin",queue:[job]});
  await f.click('[data-op="takeover"]');
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find(c=>c.url.endsWith("/manage")).body,{
    action:"takeover",orderId:job.orderId,revision:1,expectedOperator:"other",
  });
  assert.equal(f.get('[data-op="prepare"]'),null);
  await f.click('[data-view-to="settings"]');
  assert.equal(f.get("#settings").open,true);
  await f.click("#pricing-entry");
  assert.equal(f.get("#admin").dataset.view,"pricing");
  await f.click(".pricing-heading button");
  assert.equal(f.get("#admin").dataset.view,"settings");
});


const paidDeskJob = (extra = {}) => operatorJob({ stage: "paid", operator: null, execution: undefined, ...extra });
const readyWithHandoff = (extra = {}) => operatorJob({
  execution: { state: "ready", revision: 1, channel: "", receipt: "" },
  handoffRequired: true,
  handoff: { email: "recipient@example.invalid", emailHint: "r***@example.invalid",
    same: false, revision: 1, subscription: "inactive", submittedAt: 1800000000 },
  ...extra
});

test("paid contact alone cannot start work; a revised target resets the staff check and notifies once", async t => {
  const f = await fixture(t,{queue:[readyWithHandoff({handoff:undefined,accountTarget:"same"})]});
  await f.click("#notifications");
  assert.match(f.get("#ops-ticket").textContent,/等待顾客提交办理账号/);
  assert.equal(f.get('[data-op="prepare"]'),null);
  const job = readyWithHandoff();
  f.state.queue = [job];
  await f.poll();
  await f.poll();
  assert.equal(f.notifications.length,1);
  assert.match(f.get(".ops-facts").textContent,/recipient@example.invalid/);
  assert.match(f.get(".ops-facts").textContent,/仅供联系/);
  await f.click("#ops-verified");
  assert.equal(f.get('[data-op="prepare"]').disabled,false);
  f.state.queue = [{...job, execution:{...job.execution,revision:2},
    handoff:{...job.handoff,email:"corrected@example.invalid",emailHint:"c***@example.invalid",revision:2,subscription:"active"}}];
  await f.poll();
  assert.equal(f.notifications.length,2);
  assert.doesNotMatch(JSON.stringify(f.notifications),/@|11111111/);
  assert.equal(f.get("#ops-verified").checked,false);
  assert.equal(f.get('[data-op="prepare"]').disabled,true);
  assert.equal(f.get('#ops-channel [value="partner"]'),null);
  assert.match(f.get(".ops-facts").textContent,/corrected@example.invalid/);
  assert.doesNotMatch(f.get("#ops-ticket").textContent,/recipient@/);
  assert.equal(f.calls.some(c=>c.url.endsWith("/manage")),false);
});

const channelJob = (phase, revision, extra = {}) => readyWithHandoff({
  execution:{state:"started",revision,channel:"manual",receipt:""},
  redemption:{phase,revision,...(phase === "reserve" ? {} : {supplyRef:"SRC123456"}),
    ...(phase === "reported" ? {reference:"BIZ910345"} : {})},
  ...extra
});

test("staff must bind a non-secret source reference and send instructions before a customer can report", async t => {
  const job = channelJob("reserve",2);
  const f = await fixture(t,{queue:[job]});
  assert.equal(f.get("#ops-batch").hidden,true);
  assert.equal(f.get("#ops-receipt"),null);
  for (const value of ["CDK-123456","AAAA-BBBB-1234",job.orderId,"https://example.invalid","xyz"]) {
    f.input("#ops-supply-ref",value);
    assert.equal(f.get('[data-op="reserve"]').disabled,true);
  }
  f.input("#ops-supply-ref","SRC123456");
  await f.click('[data-op="reserve"]');
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find(c=>c.url.endsWith("/manage")).body,
    {action:"reserve",orderId:job.orderId,supplyRef:"SRC123456",revision:2});
  f.state.queue = [channelJob("reserved",3)];
  await f.poll();
  assert.equal(f.get('[data-op="sent"]').disabled,true);
  await f.click("#ops-sent");
  assert.equal(f.get('[data-op="sent"]').disabled,false);
  f.state.queue = [channelJob("sent",4)];
  await f.poll();
  assert.equal(f.get("#ops-receipt"),null);
  assert.equal(f.get('[data-op="submitted"]'),null);
  assert.match(f.get("#ops-ticket").textContent,/等待顾客回填/);
});

test("deferred first number requires original-channel checks and sends nothing to the console URL",async t=>{
  const job = channelJob("reserve",2);
  const f = await fixture(t,{queue:[job]});
  const link = f.get(".ops-channel a");
  assert.equal(link.href,"https://zovocard.com/developer/gpt-direct");
  assert.equal(link.rel,"noopener noreferrer");
  f.input("#ops-supply-ref","SRC0001");
  assert.equal(f.get('[data-op="defer-reference"]').disabled,true);
  f.input("#ops-supply-ref","");
  await f.click('[data-op="defer-reference"]');
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find(c=>c.url.endsWith("/manage")).body,
    {action:"reserve",orderId:job.orderId,revision:2,supplyRef:null,verified:true});
  f.state.queue=[channelJob("reserved",3,{redemption:{phase:"reserved",deferredRef:true,revision:3}})];
  await f.poll();
  await f.click("#ops-sent");
  assert.equal(f.get('[data-op="sent"]').disabled,false);
  f.state.queue=[channelJob("reported",5,{redemption:{phase:"reported",deferredRef:true,reference:"MONKEY123",revision:5}})];
  await f.poll();
  f.input("#ops-receipt","MONKEY123");
  assert.equal(f.get('[data-op="submitted"]').disabled,true);
  await f.click("#ops-matched-ref");
  assert.equal(f.get('[data-op="submitted"]').disabled,false);
});

test("a reported reference needs independent matching and corrections invalidate the prior confirmation",async t=>{
  const f = await fixture(t,{queue:[channelJob("sent",4)]});
  await f.click("#notifications");
  f.state.queue = [channelJob("reported",5)];
  await f.poll();
  await f.poll();
  assert.equal(f.notifications.length,1);
  assert.doesNotMatch(JSON.stringify(f.notifications),/SRC123456|BIZ910345/);
  assert.equal(f.get("#ops-receipt").value,"");
  f.input("#ops-receipt","BIZ910345");
  assert.equal(f.get('[data-op="submitted"]').disabled,true);
  await f.click("#ops-matched-ref");
  assert.equal(f.get('[data-op="submitted"]').disabled,false);
  f.input("#ops-receipt","OTHER112");
  assert.equal(f.get('[data-op="submitted"]').disabled,true);
  const corrected=channelJob("reported",6);
  corrected.redemption.reference="BIZ112233";
  f.state.queue = [corrected];
  await f.poll();
  assert.equal(f.notifications.length,2);
  assert.equal(f.get("#ops-receipt").value,"");
  assert.equal(f.get("#ops-matched-ref").checked,false);
  assert.doesNotMatch(f.get("#ops-ticket").textContent,/BIZ910345/);
  assert.equal(f.calls.some(c=>c.url.endsWith("/manage")),false);
});

test("a paused invitation resumes the original work without manual receipt or duplicate initiation", async t=>{
  const f=await fixture(t,{queue:[channelJob("sent",5,{execution:{state:"hold",channel:"manual",revision:5,reason:"unknown"}})]});
  assert.equal(f.get("#ops-receipt"),null);
  assert.equal(f.get('[data-op="reserve"]'),null);
  await f.click('[data-op="resume"]');
  await f.click("#confirm-yes");
  assert.equal(f.calls.find(c=>c.url.endsWith("/manage")).body.revision,5);
  f.state.queue=[channelJob("reported",7,{operator:"other"})];
  await f.poll();
  assert.doesNotMatch(f.get("#ops-ticket").textContent,/SRC123456|BIZ910345/);
  assert.equal(f.get("#ops-receipt"),null);
});

test("guide labels unlisted products and the only links are isolated documentation", async t => {
  const job = readyWithHandoff({service:"claude-ultra"});
  const f = await fixture(t,{queue:[job]});
  assert.match(f.get("#ops-ticket").textContent,/Ultra 不自动对应 Max/);
  assert.equal(f.get("#ops-guide .current").dataset.product,"claude");
  assert.equal(f.doc.querySelectorAll("#ops-guide article").length,6);
  for (const key of ["grok","hermes","opencode"])
    assert.match(f.get('#ops-guide [data-product="'+key+'"]').textContent,/未上架/);
  for(const link of f.doc.querySelectorAll("#ops-guide a")) {
    assert.match(link.href,/^https:\/\//);
    assert.doesNotMatch(link.href,/\?|@|11111111|example.invalid/);
    assert.equal(link.rel,"noopener noreferrer");
  }
});

test("handoff work summary masks target, delivery requires fresh membership evidence", async t => {
  const job = readyWithHandoff({execution:{state:"started",revision:2,channel:"partner"}});
  const f = await fixture(t,{queue:[job]});
  const packet=f.get(".ops-handoff").textContent;
  assert.match(packet,/r\*\*\*@example.invalid/);
  assert.doesNotMatch(packet,/recipient@|customer@/);
  f.state.queue = [{...job,execution:{...job.execution,state:"submitted",receipt:"CHANNEL123",revision:3}}];
  await f.poll();
  assert.equal(f.get('[data-op="done"]').disabled,true);
  await f.click("#ops-entitlement");
  await f.click('[data-op="done"]');
  await f.click("#confirm-yes");
  assert.deepEqual(f.calls.find(c=>c.url.endsWith("/manage")).body,
    {action:"done",orderId:job.orderId,revision:3,verified:true});
});

const excludedDeskJobs = () => [
  paidDeskJob({ orderId: "review-case", paymentState: "review", stage: "awaiting_payment" }),
  paidDeskJob({ orderId: "waiting-case", paymentState: "waiting", stage: "awaiting_payment" }),
  paidDeskJob({ orderId: "reported-case", stage: "reported", paymentState: "waiting" }),
  paidDeskJob({ orderId: "expired-case", paymentState: "expired", stage: "awaiting_payment" }),
  paidDeskJob({ orderId: "manual-case", paymentMode: "manual", paymentState: undefined }),
  paidDeskJob({ orderId: "no-intent-case", paymentMode: undefined, paymentState: undefined }),
  paidDeskJob({ orderId: "ready-claim-case", fulfillment: fulfillment({ claimState: "ready" }) }),
  paidDeskJob({ orderId: "unpaid-claim-case", fulfillment: fulfillment({ claimState: "unpaid" }) }),
  paidDeskJob({ orderId: "no-claim-case", fulfillment: undefined }),
  paidDeskJob({ orderId: "inconsistent-paid-case", paymentState: "review" }),
  paidDeskJob({ orderId: "inconsistent-pending-case", stage: "pending" }),
  operatorJob({ orderId: "inconsistent-processing-case", paymentState: "waiting" }),
  paidDeskJob({ orderId: "inconsistent-done-case", stage: "done", paymentState: "expired" }),
];
const assertDeskHasNoPaymentControls = f => {
  assert.equal(f.get('#ops-desk [data-op="recheck"]'), null);
  assert.equal(f.get('#ops-desk #paid-form, #ops-desk #paylink-form, #ops-desk #quote-form'), null);
  assert.equal(f.get('#ops-demo-toggle, #ops-reset, #queue-demo-toggle, .ops-demo'), null);
  assert.equal(f.get('#ops-desk [data-lane="waiting"]'), null);
  assert.doesNotMatch(f.get('#ops-desk').textContent, /演练|模拟订单|向支付宝查单|等待客户付款|等待顾客付款/);
  assert.doesNotMatch(f.get('#ops-desk .ops-steps')?.textContent || '', /收款|付款|查款/);
};

test("desk excludes every unconfirmed, manual and inconsistent job across search and navigation", async t => {
  const invalid = excludedDeskJobs();
  const valid = paidDeskJob({ orderId: "eligible-case", accountTarget: "same" });
  const f = await fixture(t, { queue: [...invalid, valid] });
  assert.equal(f.get('#admin').dataset.view, 'desk');
  assert.equal(f.doc.querySelectorAll('#ops-desk .ops-row').length, 1);
  assertDeskHasNoPaymentControls(f);
  for (const job of invalid) {
    f.input('#ops-search', job.orderId);
    assert.equal(f.get('#ops-desk .ops-row'), null, job.orderId);
    assert.equal(f.get('#ops-ticket').dataset.state, 'empty', job.orderId);
    assert.equal(f.get('#ops-ticket [data-op]'), null, job.orderId);
  }
  f.input('#ops-search', '');
  for (const lane of ['ready', 'mine', 'issue', 'others', 'done', 'open']) {
    await f.click('[data-lane="' + lane + '"]');
    const rows = [...f.doc.querySelectorAll('#ops-desk .ops-row')];
    assert.equal(rows.length, ['ready', 'open'].includes(lane) ? 1 : 0, lane);
    assertDeskHasNoPaymentControls(f);
  }
  await f.click('[data-view-to="orders"]');
  f.get('#filter').value = 'all';
  f.get('#filter').dispatchEvent(new f.win.Event('change'));
  assert.equal(f.get('#orders').children.length, invalid.length + 1);
  await f.click('[data-view-to="desk"]');
  await f.click('#ops-next');
  assert.equal(f.doc.querySelectorAll('#ops-desk .ops-row').length, 1);
  assert.equal(f.get('#ops-ticket').dataset.state, 'paid');
  assertDeskHasNoPaymentControls(f);
  assert.equal(f.calls.some(c => c.url.endsWith('/manage')), false);
});

test("payment cases stay in orders with provider recheck and manual legacy actions", async t => {
  const queue = excludedDeskJobs();
  const f = await fixture(t, { queue });
  await f.click('[data-view-to="orders"]');
  f.get('#filter').value = 'all';
  f.get('#filter').dispatchEvent(new f.win.Event('change'));
  for (const job of queue) {
    assert.ok(f.get('[aria-label="查看订单 ' + job.orderId + '"]'), job.orderId);
  }
  await f.click('[data-queue="reported"]');
  assert.ok(f.get('[aria-label="查看订单 review-case"]'));
  assert.ok(f.get('[aria-label="查看订单 reported-case"]'));
  await f.click('[aria-label="查看订单 review-case"]');
  assert.match(f.get('#detail .actions').textContent, /向支付宝查单/);
  await f.click('#detail .actions button');
  await f.click('#confirm-yes');
  assert.deepEqual(f.calls.find(c => c.url.endsWith('/manage')).body, { orderId: 'review-case', action: 'recheck' });
  f.get('#filter').value = 'all';
  f.get('#filter').dispatchEvent(new f.win.Event('change'));
  for (const id of ['manual-case', 'no-intent-case']) {
    await f.click('[aria-label="查看订单 ' + id + '"]');
    assert.match(f.get('#detail .actions').textContent, /开始人工办理/);
  }
  assertDeskHasNoPaymentControls(f);
});

test("valid gateway settlement and automatic claim enter desk on polling for both providers", async t => {
  for (const paymentMode of ['zpay', 'alipay']) {
    const job = paidDeskJob({ paymentMode, paymentState: 'waiting', stage: 'awaiting_payment', fulfillment: fulfillment({ autoSubmit: true, claimState: 'unpaid' }) });
    const f = await fixture(t, { queue: [job] });
    assert.equal(f.get('#ops-desk .ops-row'), null);
    job.paymentState = 'paid';
    job.stage = 'paid';
    await f.poll();
    assert.equal(f.get('#ops-desk .ops-row'), null, 'payment alone does not bypass the claim gate');
    job.fulfillment.claimState = 'claimed';
    job.fulfillment.claimedAt = 1800000000;
    await f.poll();
    assert.equal(f.doc.querySelectorAll('#ops-desk .ops-row').length, 1);
    assert.equal(f.get('#ops-ticket').dataset.state, 'paid');
    assert.ok(f.get('#ops-ticket [data-op="confirmed"]'));
    assertDeskHasNoPaymentControls(f);
    assert.equal(f.calls.some(c => c.url.endsWith('/manage')), false);
  }
});

test("only held recharge work counts as an issue and selected job disappears when eligibility is lost", async t => {
  const held = operatorJob({ orderId: 'held-case', execution: { state: 'hold', revision: 2, receipt: 'HELD1234', reason: 'unknown' } });
  const f = await fixture(t, { queue: [...excludedDeskJobs(), held, paidDeskJob({ orderId: 'eligible-case' })] });
  assert.equal(f.get('[data-lane="issue"] b').textContent, '1');
  await f.click('[data-lane="issue"]');
  assert.equal(f.doc.querySelectorAll('#ops-desk .ops-row').length, 1);
  assert.equal(f.get('#ops-ticket').dataset.state, 'hold');
  for (const change of [
    { paymentState: 'review' },
    { paymentMode: 'manual' },
    { fulfillment: fulfillment({ claimState: 'ready' }) },
    { stage: 'reported' },
  ]) {
    const original = { ...held };
    f.get('#ops-desk .ops-row').click();
    Object.assign(held, change);
    await f.poll();
    assert.equal(f.get('[data-lane="issue"] b').textContent, '0');
    assert.equal(f.get('#ops-desk .ops-row'), null);
    assert.equal(f.get('#ops-ticket').dataset.state, 'empty');
    assert.equal(f.get('#ops-ticket [data-op]'), null);
    Object.assign(held, original);
    await f.poll();
    assert.equal(f.get('#ops-ticket').dataset.state, 'hold');
  }
});

test("CSV matching and export exclude non-gateway and unsettled work", async t => {
  const { matchReceipts } = await modulePromise;
  const invalid = [
    operatorJob({ paymentMode: 'manual' }),
    operatorJob({ paymentMode: undefined }),
    operatorJob({ paymentState: 'review' }),
    operatorJob({ fulfillment: fulfillment({ claimState: 'ready' }) }),
  ];
  for (const job of invalid) {
    assert.equal(matchReceipts('工单号,渠道单号\n' + job.orderId + ',CSV12345', [job], account('staff').user).size, 0);
  }
  const f = await fixture(t, { queue: [invalid[0]] });
  let downloads = 0;
  f.win.URL.createObjectURL = () => { downloads++; return 'blob:synthetic'; };
  await f.click('#ops-export');
  assert.equal(downloads, 0);
  assert.match(f.get('#message').textContent, /没有需要回填的工单/);
  const file = f.get('#ops-file');
  Object.defineProperty(file, 'files', { value: [{ name: 'sheet.csv', size: 80, text: async () => '工单号,渠道单号\n' + invalid[0].orderId + ',CSV12345' }] });
  await file.onchange({ target: file });
  assert.match(f.get('#ops-matched').textContent, /匹配 0 笔/);
  assert.equal(f.get('#ops-desk .ops-row'), null);
  assert.equal(f.calls.some(c => c.url.endsWith('/manage')), false);
});


test("legacy manual processing remains actionable in orders without entering recharge desk", async t => {
  const job = operatorJob({ paymentMode: undefined, paymentState: undefined, execution: { state: 'ready', revision: 1, receipt: '', channel: '' } });
  const f = await fixture(t, { queue: [job] });
  assert.equal(f.get('#ops-desk .ops-row'), null);
  await f.click('[data-view-to="orders"]');
  await f.click('.order-open');
  assert.ok(f.get('#detail [data-op="prepare"]'));
  assert.doesNotMatch(f.get('#detail').textContent, /转到充值台/);
  assert.equal(f.get('#ops-desk .ops-row'), null);
  assert.equal(f.calls.some(c => c.url.endsWith('/manage')), false);
});

test("manual receipt drafts survive blur and polling, block switching, and expire on takeover", async t => {
  const job = operatorJob({ orderId: "legacy", paymentMode: undefined, paymentState: undefined });
  const f = await fixture(t, { queue: [job, paidDeskJob({orderId: "other"})] });
  await f.click('[data-view-to="orders"]');
  await f.click('[aria-label="查看订单 legacy"]');
  f.input("#manual-receipt", "LEGACY123");
  f.get("#search").focus();
  await f.poll();
  assert.equal(f.get("#manual-receipt").value, "LEGACY123");
  await f.click('[aria-label="查看订单 other"]');
  assert.match(f.get("#message").textContent, /放弃编辑/);
  assert.equal(f.get("#manual-receipt").value, "LEGACY123");
  f.state.queue = [
    { ...job, operator: "other_staff", execution: { ...job.execution, revision: 2 } },
    f.state.queue[1],
  ];
  await f.poll();
  assert.equal(f.get("#manual-receipt"), null);
  await f.click('[aria-label="查看订单 other"]');
  assert.equal(f.get("#detail").dataset.id, "other");
  assert.equal(f.calls.some(c => c.url.endsWith('/manage')), false);
});

// Per-order checking cooldown affects neither other orders nor settlement polling.
test("checking an original payment is limited per order, with recovery on settlement",async t=>{
  const first = paidDeskJob({orderId:"first",stage:"awaiting_payment",paymentState:"review"});
  const second = {...first, orderId:"second"};
  const f = await fixture(t,{queue:[first,second],handler:async (url,body)=>{
    if(url.endsWith("/manage") && body.action==="recheck") return {status:429,body:{error:"rate_limited"}};
  }});
  await f.click('[data-view-to="orders"]');
  await f.click('[aria-label="查看订单 first"]');
  const check = '#detail [data-action="recheck"]';
  await f.click(check);
  await f.click("#confirm-yes");
  assert.match(f.get("#message").textContent,/查单请求/);
  assert.ok(f.get(check).disabled);
  await f.poll();
  assert.ok(f.get(check).disabled);
  await f.click('[aria-label="查看订单 second"]');
  assert.ok(!f.get(check).disabled);
  await f.click('[aria-label="查看订单 first"]');
  assert.ok(f.get(check).disabled);
  await f.click('[data-view-to="desk"]');
  assert.ok(f.get("#message").hidden);
  first.stage="paid"; first.paymentState="paid";
  await f.poll();
  assert.equal(f.doc.querySelectorAll("#ops-desk .ops-row").length,1);
  assert.equal(f.calls.filter(c=>c.url.endsWith("/manage")).length,1);
});
