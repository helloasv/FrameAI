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
  { role = "staff", queue = [order()], session, handler } = {},
) {
  const dom = new JSDOM(read("admin.html"), {
    url: "https://frameai.invalid/admin",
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
  assert.deepEqual(f.calls.find((x) => x.url.endsWith("/price")).body, {
    service: "chatgpt-plus",
    price: null,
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
  fail = false;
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
  await f.click("#confirm-yes");
  assert.equal(reads, 2);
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

test("paid first sightings and transitions remind once without customer data", async (t) => {
  const f = await fixture(t, {
    queue: [order({ stage: "paid", paymentMode: "alipay" })],
  });
  assert.equal(f.get("#alerts").hidden, false);
  await f.click("#notifications");
  await f.poll();
  assert.equal(f.notifications.length, 0);
  f.state.queue = [
    order({ stage: "paid", paymentMode: "alipay" }),
    order({ orderId: "new-paid", stage: "paid", paymentMode: "alipay" }),
  ];
  await f.poll();
  assert.equal(f.notifications.length, 1);
  await f.poll();
  assert.equal(f.notifications.length, 1);
  f.state.queue = [];
  await f.poll();
  f.state.queue = [
    order({ orderId: "new-paid", stage: "paid", paymentMode: "alipay" }),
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
