// CLI-only integration: synthetic accounts, temporary SQLite and loopback HTTP.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const python = String.raw`
import sys,json,tempfile,pathlib,threading,importlib.util
spec=importlib.util.spec_from_file_location('booking',sys.argv[1])
booking=importlib.util.module_from_spec(spec)
spec.loader.exec_module(booking)
with tempfile.TemporaryDirectory(prefix='frameai-portal-') as temp:
    store=booking.Store(pathlib.Path(temp)/'private'/'orders.sqlite3')
    for service in booking.SERVICE_IDS: store.set_price(service,117)
    invite=store.invite('admin')['invite']
    server=booking.BookingServer(store,port=0)
    thread=threading.Thread(target=server.serve_forever,daemon=True)
    thread.start()
    print(json.dumps({'port':server.server_port,'origin':booking.ORIGIN,'invite':invite}),flush=True)
    try:
        for line in sys.stdin:
            if json.loads(line).get('op')=='stop': break
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
`;

async function main() {
  const child = spawn(
    "python",
    [
      "-I",
      "-u",
      "-c",
      python,
      path.resolve(__dirname, "../booking/booking.py"),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
  const deadline = setTimeout(() => child.kill(), 90000);
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const originalFetch = globalThis.fetch;
  const saved = new Map();
  let dom, adminDom, workbench;
  const requests = [],
    opened = [],
    errors = [];
  try {
    const first = await lines.next();
    assert.equal(first.done, false, "Python startup failed: " + stderr);
    const ready = JSON.parse(first.value);
    assert.ok(Number.isInteger(ready.port) && ready.port > 0);
    const base = `http://127.0.0.1:${ready.port}`;
    // Cookie jars are deliberately independent. Secure production cookies are
    // forwarded explicitly to this test's HTTP loopback, never to another host.
    function client() {
      const jar = new Map();
      return {
        jar,
        async fetch(input, options = {}) {
          const url = new URL(
            typeof input === "string" ? input : input.url,
            ready.origin,
          );
          assert.equal(url.origin, ready.origin, "blocked external request");
          assert.ok(
            url.pathname === "/api/catalog" ||
              /^\/api\/portal\/[a-z-]+$/.test(url.pathname),
            "blocked non-API request",
          );
          const headers = new Headers(options.headers);
          if (jar.size)
            headers.set(
              "Cookie",
              [...jar].map(([key, value]) => key + "=" + value).join("; "),
            );
          const method = options.method || "GET";
          if (method !== "GET") headers.set("Origin", ready.origin);
          requests.push({ route: url.pathname, method, body: options.body });
          const response = await originalFetch(
            base + url.pathname + url.search,
            {
              ...options,
              method,
              headers,
              redirect: "error",
              signal: AbortSignal.timeout(5000),
            },
          );
          assert.equal(response.headers.get("cache-control"), "no-store");
          for (const cookie of response.headers.getSetCookie()) {
            assert.match(cookie, /HttpOnly/i);
            assert.match(cookie, /Secure/i);
            assert.match(cookie, /SameSite=Strict/i);
            const [pair] = cookie.split(";"),
              at = pair.indexOf("="),
              name = pair.slice(0, at),
              value = pair.slice(at + 1);
            if (value) jar.set(name, value);
            else jar.delete(name);
          }
          return response;
        },
        async api(route, data = {}, status = 200) {
          const response = await this.fetch("/api/portal/" + route, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          });
          const body = await response.json();
          assert.equal(
            response.status,
            status,
            route + ": " + JSON.stringify(body),
          );
          return body;
        },
      };
    }
    const account = (label) => ({
      username: "test_" + label,
      password: randomUUID() + "Aa1",
      email: label + "@example.invalid",
    });
    const admin = client(),
      staffA = client(),
      staffB = client(),
      buyer = client(),
      other = client();
    const adminCredentials = account("admin");
    await admin.api("register", { ...adminCredentials, invite: ready.invite });
    for (const [session, name] of [
      [staffA, "staff_a"],
      [staffB, "staff_b"],
    ]) {
      const { invite } = await admin.api("invite");
      await session.api("register", { ...account(name), invite });
      assert.equal((await session.api("session")).user.role, "staff");
    }
    await other.api("register", account("other"));
    await admin.api("offer", { service: "chatgpt-plus", fee: 6, minutes: 30, regions: [{ region: "US", price: 180 }] });
    const offerCatalog = await (await buyer.fetch("/api/catalog", { headers: { "X-FrameAI-Offers": "1" } })).json();
    assert.deepEqual(offerCatalog.items.find((item) => item.id === "chatgpt-plus").offer, { minutes: 30, regions: [{ region: "US", price: 180 }] });
    // Current-price checkout uses the default region when no regional offers exist.
    await admin.api("offer", { service: "chatgpt-plus", fee: 6, minutes: 30, regions: [] });
    await staffA.api("price", { service: "chatgpt-plus", price: 999 }, 403);
    await other.api("queue", {}, 403);
    const credentials = account("buyer");
    async function mount(search, session = buyer) {
      dom?.window.close();
      dom = new JSDOM(
        readFileSync(path.join(__dirname, "index.html"), "utf8"),
        { url: ready.origin + "/" + search, pretendToBeVisual: true },
      );
      const window = dom.window;
      window.open = (url, target, features) => {
        opened.push({ url, target, features });
        return null;
      };
      // Prevent native link navigation as well as network I/O from the test DOM.
      window.document.addEventListener("click", (event) => {
        const link = event.target.closest?.("a");
        if (link?.href.startsWith("https://qr.alipay.com/"))
          event.preventDefault();
      });
      window.addEventListener("error", (event) =>
        errors.push(event.error || event.message),
      );
      window.fetch = session.fetch.bind(session);
      for (const [key, value] of Object.entries({
        window,
        document: window.document,
        location: window.location,
        history: window.history,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        HTMLDialogElement: window.HTMLDialogElement,
        FormData: window.FormData,
        Event: window.Event,
        CustomEvent: window.CustomEvent,
        fetch: window.fetch,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      })) {
        if (!saved.has(key))
          saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
          configurable: true,
          writable: true,
          value,
        });
      }
      await import(
        pathToFileURL(path.join(__dirname, "store.js")).href +
          "?integration=" +
          randomUUID()
      );
    }
    const get = (selector) => dom.window.document.querySelector(selector);
    const text = () => dom.window.document.body.textContent;
    async function until(predicate, label) {
      const end = Date.now() + 7000;
      while (
        !predicate() ||
        get("#membership")?.getAttribute("aria-busy") === "true"
      ) {
        assert.ok(
          Date.now() < end,
          label + " timed out; " + text().slice(-1000),
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.deepEqual(errors, [], "browser script errors");
    }
    const click = (selector) => {
      assert.ok(get(selector), "missing " + selector);
      get(selector).click();
    };
    function submit(selector, values) {
      const form = get(selector);
      assert.ok(form, "missing " + selector);
      for (const [name, value] of Object.entries(values)) {
        const input = form.elements.namedItem(name);
        assert.ok(input, "missing input " + name);
        if (input.type === "checkbox") input.checked = value;
        else input.value = value;
      }
      assert.equal(form.checkValidity(), true, "form validity: " + selector);
      form.dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true }),
      );
    }
    async function stage(value) {
      await until(
        () => get("[data-stage]")?.dataset.stage === value,
        "visible " + value,
      );
    }
    async function refresh(value) {
      click("[data-go=refresh]");
      await stage(value);
    }
    await mount("?service=chatgpt-plus#catalog");
    await until(() => get("[data-go=buy]"), "deep-linked product details");
    assert.match(text(), /ChatGPT.*Plus/s);
    click("[data-go=buy]");
    await until(() => get("form#register"), "register from product");
    submit("form#register", { ...credentials, consent: true });
    await until(
      () => (get("[data-go=buy]") || get("form#purchase")) && get("[data-go=logout]"),
      "registration returns to product",
    );
    assert.equal((await buyer.api("session")).user.email, credentials.email);

    const orderIds = [],
      links = [];
    for (const price of [117, 139]) {
      if (price === 139) {
        await admin.api("price", { service: "chatgpt-plus", price });
        await mount("?service=chatgpt-plus#catalog");
        await until(
          () => get("[data-go=buy]") && text().includes("139"),
          "new live catalog price",
        );
      }
      if (!get("form#purchase")) click("[data-go=buy]");
      await until(() => get("form#purchase"), "purchase confirmation");
      assert.equal((await buyer.api("orders")).items.length, orderIds.length, "confirmation creates no order before consent");
      submit("form#purchase", { consent: true });
      await stage("pending");
      const orders = (await buyer.api("orders")).items;
      const order = orders.find((item) => !orderIds.includes(item.orderId));
      assert.ok(order, "new account-owned order");
      assert.equal(order.price, price);
      assert.deepEqual(order.fulfillment, { region: "default", purpose: "open", minutes: 30, claimState: "unpaid", claimedAt: null, autoSubmit: true });
      orderIds.push(order.orderId);
      const purchase = JSON.parse(
        requests.findLast((item) => item.route === "/api/portal/purchase").body,
      );
      assert.deepEqual(purchase.selection, { region: "default", purpose: "open", minutes: 30, autoSubmit: true });
      assert.equal(
        (await buyer.api("purchase", purchase)).orderId,
        order.orderId,
        "same request retries return original order",
      );
      assert.equal(
        (await buyer.api("orders")).items.length,
        orderIds.length,
        "retry creates no duplicate",
      );
      assert.equal(
        (await other.api("orders")).items.length,
        0,
        "separate customer sees no orders",
      );
      await other.api(
        "status",
        { orderId: order.orderId, action: "read" },
        404,
      );
      const queue = (await staffA.api("queue")).items;
      assert.equal(
        queue.find((item) => item.orderId === order.orderId).email,
        credentials.email,
        "account email owns order",
      );
      click("[data-go=support]");
      // Wait on actual server state instead of fixed sleeps.
      for (let attempt = 0; ; attempt++) {
        if (
          (await staffA.api("queue")).items.some(
            (item) => item.orderId === order.orderId && item.supportRequested,
          )
        )
          break;
        assert.ok(attempt < 30, "support request reaches staff");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await admin.api("contact", {
        wechat: "SyntheticHelp",
        email: "help@example.invalid",
      });
      await staffA.api("manage", { orderId: order.orderId, action: "resolve" });
      const link =
        "https://qr.alipay.com/SYNTHETIC_" + order.orderId.replaceAll("-", "");
      links.push(link);
      await staffB.api("manage", {
        orderId: order.orderId,
        action: "paylink",
        amount: price,
        value: link,
      });
      await refresh("awaiting_payment");
      assert.match(text(), /SyntheticHelp/);
      await until(
        () => get("#qr svg path") && get("[data-go=pay]"),
        "file-loaded payment QR and controls",
      );
      assert.ok(
        get("#qr svg path").getAttribute("d").length > 100,
        "QR contains encoded payment modules",
      );
      click("[data-go=pay]");
      await until(
        () => opened.length === orderIds.length,
        "intercepted payment click",
      );
      assert.equal(opened.at(-1).url, link);
      assert.equal(opened.at(-1).target, "_blank");
      assert.match(opened.at(-1).features, /noopener/);
      click("[data-go=reported]");
      await stage("reported");
      assert.equal(
        get("#qr svg"),
        null,
        "reported order no longer displays payment QR",
      );
      for (const [action, value] of [
        ["paid", "paid"],
        ["confirmed", "processing"],
        ["prepare", "processing"],
        ["submitted", "processing"],
        ["done", "done"],
      ]) {
        await staffB.api("manage", {
          orderId: order.orderId,
          action,
          ...(action === "paid" ? { amount: price } : {}),
          ...(action === "prepare" ? { revision:0, verified:true, channel:"manual" } : {}),
          ...(action === "submitted" ? { revision:1, receipt:"REF000"+orderIds.length } : {}),
          ...(action === "done" ? { revision:2 } : {}),
        });
        await refresh(value);
        if (action === "paid") {
          assert.equal(get('[data-go="claim"]'), null, "paid order needs no customer handoff");
          const status = await buyer.api("status", { orderId: order.orderId, action: "read" });
          assert.equal(status.fulfillment.autoSubmit, true);
          assert.equal(status.fulfillment.claimState, "claimed");
          assert.ok(Number.isInteger(status.fulfillment.claimedAt));
          assert.equal(Object.hasOwn(status.fulfillment, "cdk"), false);
          assert.equal(get(".claim-code"), null);
          assert.equal(get(".fulfillment-timer"), null);
          assert.equal(Object.hasOwn((await buyer.api("orders")).items.find((item) => item.orderId === order.orderId).fulfillment, "cdk"), false, "list omits private code");
          assert.equal(Object.hasOwn((await staffA.api("queue")).items.find((item) => item.orderId === order.orderId).fulfillment, "cdk"), false, "staff queue omits private code");
        }
      }
      assert.match(
        text(),
        /ChatGPT.*设置.*订阅/s,
        "delivery verification instructions",
      );
    }
    assert.equal(new Set(links).size, 2, "independent per-order payment links");
    assert.deepEqual(
      (await buyer.api("orders")).items
        .map((item) => item.price)
        .sort((a, b) => a - b),
      [117, 139],
      "catalog repricing preserves old order",
    );
    const oldCookie = [...buyer.jar.values()][0];
    click("[data-go=logout]");
    await until(
      () => get("[data-go=login]") && !get("[data-go=logout]"),
      "logout",
    );
    assert.equal(buyer.jar.size, 0, "logout clears session cookie");
    assert.equal((await buyer.api("session")).user, null);
    await mount("?orders=1");
    await until(
      () => get("form#login"),
      "public orders deep link requires login",
    );
    submit("form#login", {
      username: credentials.username,
      password: credentials.password,
    });
    await until(() => get("[data-order]"), "login returns to order list");
    assert.notEqual(
      [...buyer.jar.values()][0],
      oldCookie,
      "new login rotates session",
    );
    assert.equal(
      dom.window.document.querySelectorAll("[data-order]").length,
      2,
    );
    click(`[data-order="${orderIds[0]}"]`);
    await stage("done");
    await mount("");
    await until(
      () => get("[data-go=logout]"),
      "reload restores authenticated account",
    );
    click("[data-go=orders]");
    await until(() => get("[data-order]"), "orders navigation");
    assert.equal(dom.window.localStorage.length, 0);
    assert.equal(dom.window.sessionStorage.length, 0);
    assert.equal(
      requests.filter((item) => item.route === "/api/portal/purchase").length,
      4,
      "two submissions plus two idempotent retries",
    );
    assert.deepEqual(errors, []);

    click("[data-go=catalog]");
    await until(() => get("[data-filter=claude]"), "public catalog");
    assert.equal(dom.window.document.querySelectorAll(".product").length, 16);
    click("[data-filter=claude]");
    await until(
      () => get("[data-filter=claude]").getAttribute("aria-pressed") === "true",
      "filter products",
    );
    assert.equal(dom.window.document.querySelectorAll(".product").length, 3);
    click("[data-item=claude-pro]");
    await until(() => get("[data-go=buy]"), "product detail");
    assert.match(text(), /本人账号充值/);
    assert.match(text(), /没有账号/);
    click("[data-go=contact]");
    await until(() => get("#consult"), "presale inquiry");
    submit("#consult", { service: "claude-pro" });
    await until(
      () => get(".callout")?.textContent.includes("已预约"),
      "appointment",
    );
    const inquiry = (await staffA.api("queue")).consultations.find(
      (c) => c.email === credentials.email,
    );
    assert.equal(inquiry.service, "claude-pro");
    await staffA.api("resolve", { id: inquiry.id });
    assert.equal((await buyer.api("session")).consultation, null);
    assert.equal(
      (await buyer.api("orders")).items.length,
      2,
      "presale inquiry is not an order",
    );
    // Exercise the actual workbench module against the same Python server, not
    // a fixture returning invented administrator responses. Its jar starts empty.
    const operator = client();
    const { mountAdmin } = await import(
      pathToFileURL(path.join(__dirname, "admin.js")).href
    );
    adminDom = new JSDOM(
      readFileSync(path.join(__dirname, "admin.html"), "utf8"),
      { url: ready.origin + "/admin", pretendToBeVisual: true },
    );
    adminDom.window.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    adminDom.window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    adminDom.window.addEventListener("error", (event) =>
      errors.push(event.error || event.message),
    );
    const aq = (selector) => adminDom.window.document.querySelector(selector);
    async function adminUntil(predicate, label) {
      const end = Date.now() + 7000;
      while (!predicate()) {
        assert.ok(
          Date.now() < end,
          label + " timed out; " + aq("#admin").textContent,
        );
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.deepEqual(errors, [], "workbench script errors");
    }
    function adminSubmit(selector, values) {
      const form = aq(selector);
      assert.ok(form, "missing workbench " + selector);
      for (const [name, value] of Object.entries(values))
        form.elements.namedItem(name).value = value;
      assert.equal(
        form.checkValidity(),
        true,
        "workbench form validity " + selector,
      );
      form.dispatchEvent(
        new adminDom.window.Event("submit", {
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    async function confirmAdmin() {
      assert.equal(
        aq("dialog").open,
        true,
        "workbench requires explicit confirmation",
      );
      aq("#confirm-yes").click();
      await adminUntil(
        () => !aq("#refresh").disabled,
        "workbench operation completed",
      );
      assert.equal(
        aq("#message").classList.contains("error"),
        false,
        "workbench request succeeded",
      );
    }
    workbench = mountAdmin(aq("#admin"), {
      fetch: operator.fetch.bind(operator),
    });
    await workbench.ready;
    assert.ok(aq("#auth-form"), "anonymous workbench requires login");
    adminSubmit("#auth-form", {
      username: adminCredentials.username,
      password: adminCredentials.password,
    });
    await adminUntil(
      () =>
        aq("#settings") &&
        !aq("#settings").hidden &&
        aq("#current-price").textContent.includes("139") &&
        aq("#poll-note").textContent.includes("最近同步"),
      "actual administrator login and live catalog",
    );
    assert.match(aq("#identity").textContent, /test_admin.*管理员/);
    assert.notEqual(
      [...operator.jar.values()][0],
      [...admin.jar.values()][0],
      "workbench owns separate administrator session",
    );
    adminSubmit("#price-form", { service: "chatgpt-plus", price: "145" });
    await confirmAdmin();
    await adminUntil(
      () => aq("#current-price").textContent.includes("145"),
      "workbench displays saved live price",
    );
    assert.equal(
      (await (await operator.fetch("/api/catalog")).json()).items.find(
        (item) => item.id === "chatgpt-plus",
      ).price,
      145,
      "saved price read back from real server",
    );
    aq("#pricing-entry").click();
    await adminUntil(() => aq("#pricing-fx"), "private pricing read");
    const changeInput = (selector, value) => {
      const input = aq(selector);
      input.value = value;
      input.dispatchEvent(new adminDom.window.Event("input", { bubbles: true }));
    };
    const priceRow = '#pricing-rows input[aria-label^="ChatGPT Plus / "]';
    changeInput("#pricing-fx", "2");
    changeInput(priceRow + '[data-field="costUsd"]', "4");
    changeInput(priceRow + '[data-field="commissionCny"]', "3");
    assert.match(aq(priceRow).closest("tr").textContent, /134\.00/);
    adminSubmit("#pricing-form", {});
    await confirmAdmin();
    assert.equal((await operator.api("price", { action: "pricing" })).settings.fx, 2);
    aq(".pricing-heading button").click();
    adminSubmit("#contact-form", {
      wechat: "WorkbenchHelp",
      email: "workbench@example.invalid",
    });
    await confirmAdmin();
    assert.deepEqual((await buyer.api("session")).contact, {
      wechat: "WorkbenchHelp",
      email: "workbench@example.invalid",
    });
    assert.deepEqual(
      (await buyer.api("orders")).items
        .map((item) => item.price)
        .sort((a, b) => a - b),
      [117, 139],
      "workbench repricing preserves existing order amounts",
    );
    const newOrder = await other.api(
      "purchase",
      {
        requestId: randomUUID(),
        service: "chatgpt-plus",
        expectedPrice: 145,
        selection: { region: "default", purpose: "open", fee: 6, minutes: 30 },
        consent: true,
      },
      201,
    );
    await workbench.refresh();
    const newOrderButton = aq(`[aria-label="查看订单 ${newOrder.orderId}"]`);
    assert.ok(newOrderButton, "new real order reaches workbench");
    newOrderButton.click();
    assert.equal(aq("#detail .order-id").textContent, newOrder.orderId);
    assert.match(aq("#detail").textContent, /other@example.invalid/);
    assert.match(aq("#detail .profit-snapshot").textContent, /134\.00/);
    const staffOrder = (await staffA.api("queue")).items.find((o) => o.orderId === newOrder.orderId);
    assert.equal(Object.hasOwn(staffOrder, "profit"), false);
    assert.equal(
      aq("#quote-form"),
      null,
      "priced pending order offers no quote adjustment",
    );
    assert.ok(
      aq("#paylink-form"),
      "priced pending order offers its payment link",
    );
    const workbenchLink =
      "https://qr.alipay.com/WORKBENCH_" + newOrder.orderId.replaceAll("-", "");
    assert.ok(!links.includes(workbenchLink));
    adminSubmit("#paylink-form", { value: workbenchLink });
    assert.match(aq("#confirm-copy").textContent, /145/);
    await confirmAdmin();
    const sent = await other.api("status", {
      orderId: newOrder.orderId,
      action: "read",
    });
    assert.equal(sent.stage, "awaiting_payment");
    assert.equal(sent.price, 145);
    assert.equal(sent.paymentUrl, workbenchLink);
    assert.deepEqual(sent.contact, { kind: "wechat", value: "WorkbenchHelp" });
    assert.equal(
      aq("#paylink-form"),
      null,
      "issued payment link cannot be replaced",
    );
    assert.equal(aq("#quote-form"), null);
    assert.match(aq("#detail").textContent, /待付款/);
    // A selection without autoSubmit retains the v6 owner-only claim flow.
    await staffB.api("manage", { orderId: newOrder.orderId, action: "paid", amount: 145 });
    const legacy = await other.api("status", { orderId: newOrder.orderId, action: "read" });
    assert.equal(legacy.fulfillment.claimState, "ready");
    assert.match(legacy.fulfillment.cdk, /^FA-(?:[A-Z0-9]{5}-){3}[A-Z0-9]{5}$/);
    await staffB.api("manage", { orderId: newOrder.orderId, action: "confirmed" }, 409);
    await buyer.api("claim", { orderId: newOrder.orderId, cdk: legacy.fulfillment.cdk }, 404);
    await mount("?orders=1", other);
    await until(() => get(`[data-order="${newOrder.orderId}"]`), "legacy owner order list");
    click(`[data-order="${newOrder.orderId}"]`);
    await stage("paid");
    assert.equal(get(".claim-code code").textContent, legacy.fulfillment.cdk);
    assert.equal(get('input[name="cdk"]'), null, "owner does not retype legacy code");
    click('[data-go="claim"]');
    await until(() => get('[data-claim-state="claimed"]') && !get('[data-go="claim"]'), "legacy one-click owner handoff");
    const legacyClaim = JSON.parse(requests.findLast((item) => item.route === "/api/portal/claim").body);
    assert.deepEqual(legacyClaim, { orderId: newOrder.orderId, cdk: legacy.fulfillment.cdk });
    const claimed = await other.api("status", { orderId: newOrder.orderId, action: "read" });
    assert.equal(claimed.fulfillment.claimState, "claimed");
    assert.ok(Number.isInteger(claimed.fulfillment.claimedAt));
    await other.api("claim", legacyClaim);
    assert.equal((await other.api("status", { orderId: newOrder.orderId, action: "read" })).fulfillment.claimedAt, claimed.fulfillment.claimedAt, "retry preserves claim time");
    await staffB.api("manage", { orderId: newOrder.orderId, action: "confirmed" });
    assert.equal(adminDom.window.localStorage.length, 0);
    assert.equal(adminDom.window.sessionStorage.length, 0);
    assert.deepEqual(errors, []);
    console.log(
      "Portal integration passed: account and staff isolation, deep links, register/return, purchases/retries, QR and payment progress, single total, automatic paid handoff, legacy owner-only claim gate, repricing, login/reload; real workbench login, live price/contact changes, new order and confirmed payment link.",
    );
  } finally {
    workbench?.destroy();
    adminDom?.window.close();
    dom?.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    if (child.exitCode === null && !child.killed) {
      child.stdin.write('{"op":"stop"}\n');
      child.stdin.end();
    }
    const code = await exited;
    clearTimeout(deadline);
    assert.equal(code, 0, "Python cleanup failed: " + stderr);
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
