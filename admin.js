// Static templates only; untrusted API values are inserted with textContent.
export const products = new Map([
  ["chatgpt-plus", "ChatGPT Plus"],
  ["chatgpt-go", "ChatGPT Go"],
  ["chatgpt-pro-100", "ChatGPT Pro 100"],
  ["chatgpt-pro-200", "ChatGPT Pro 200"],
  ["chatgpt-pro-500", "ChatGPT Pro 500"],
  ["claude-pro", "Claude Pro"],
  ["claude-max", "Claude Max 5×"],
  ["claude-ultra", "Claude Ultra"],
  ["google-pro", "Google AI Pro"],
  ["google-plus", "Google AI Plus"],
  ["google-ultra-5x", "Google AI Ultra 5×"],
  ["google-ultra-20x", "Google AI Ultra 20×"],
  ["codex-credits", "Codex 点数 · 250 点"],
  ["install", "FrameAI 安装指导"],
  ["setup", "FrameAI 配置指导"],
]);
const stages = {
  pending: "待确认",
  awaiting_payment: "待付款",
  reported: "付款待核对",
  paid: "已核账",
  processing: "办理中",
  done: "已完成",
  cancelled: "已取消",
  legacy_confirmed: "旧单待核实",
  legacy_done: "旧单完成 · 未核账",
};
const money = (n) => (n === null ? "询价" : "¥" + n.toLocaleString("zh-CN"));
const terminal = (o) => ["done", "cancelled", "legacy_done"].includes(o.stage);
const needsRecharge = (o) => o.stage === "paid";
const stageLabel = (o) =>
  needsRecharge(o) ? "已收款 · 待充值" : stages[o.stage];
const paymentPattern = /^https:\/\/qr\.alipay\.com\/[A-Za-z0-9_-]{6,160}$/;
const errors = {
  unauthorized: "会话已过期，请重新登录。",
  forbidden: "此账号没有客服权限。",
  invalid_credentials: "用户名或密码不正确。",
  invalid_login: "用户名或密码不正确。",
  username_taken: "此用户名已被使用，请换一个。",
  invalid_transition: "订单状态不允许此操作，请刷新后核对。",
  invalid_invite: "邀请码无效或已过期。",
  rate_limited: "操作频繁，请稍后重试。",
  conflict: "订单状态已变化，请刷新后核对。",
  invalid_request: "请检查填写内容与订单状态。",
};

export function mountAdmin(root, options = {}) {
  const doc = root.ownerDocument,
    win = doc.defaultView;
  const fetcher = options.fetch || win.fetch.bind(win);
  const identity = doc.querySelector("#identity");
  let user = null,
    items = [],
    selected = null,
    filter = "todo",
    search = "",
    timer,
    busy = false,
    dead = false,
    dirty = false,
    baseline = false;
  let seen = new Set(),
    notices = 0,
    paidSeen = new Set(),
    pending = null,
    catalog = [],
    generation = 0;
  let catalogVersion = 0,
    currentContact = null;
  let refreshing = false,
    refreshToken = 0;
  const staleMessage = "请求已失效。";
  const q = (s) => root.querySelector(s);
  const el = (tag, text, cls) => {
    const n = doc.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  async function api(endpoint, body = {}) {
    const version = generation;
    let r;
    try {
      r = await fetcher("/api/portal/" + endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
    } catch {
      throw new Error("暂时无法连接服务，请检查网络后重试。");
    }
    if (dead || version !== generation) throw new Error(staleMessage);
    if (r.status === 401 || r.status === 403) {
      clearAccess();
      let denied;
      try {
        denied = await r.json();
      } catch {
        /* Access is cleared even for malformed errors. */
      }
      throw new Error(
        errors[denied?.error] ||
          errors[r.status === 401 ? "unauthorized" : "forbidden"],
      );
    }
    let data;
    try {
      data = await r.json();
    } catch {
      throw new Error("服务响应异常，请稍后重试。");
    }
    if (dead || version !== generation) throw new Error(staleMessage);
    if (!r.ok || data.error) {
      throw new Error(
        errors[data.error] ||
          (r.status === 429
            ? errors.rate_limited
            : "操作未完成，请核对信息后重试。"),
      );
    }
    return data;
  }
  function message(text, error = false) {
    if (dead || text === staleMessage) return;
    const n = q("#message");
    if (n) {
      n.textContent = text;
      n.hidden = !text;
      n.classList.toggle("error", error);
    }
  }
  function stop() {
    if (timer) win.clearInterval(timer);
    timer = null;
    baseline = false;
    notices = 0;
    doc.title = "客服工作台 · FrameAI";
  }
  function resetIdentity() {
    identity.replaceChildren();
  }
  function clearAccess() {
    generation++;
    catalogVersion++;
    refreshToken++;
    refreshing = false;
    stop();
    user = null;
    items = [];
    selected = null;
    pending = null;
    catalog = [];
    currentContact = null;
    dirty = false;
    search = "";
    filter = "todo";
    seen.clear();
    paidSeen.clear();
    busy = false;
    if (!dead) auth();
  }
  function pageHide() {
    clearAccess();
  }
  async function pageShow(event) {
    if (!event.persisted || dead) return;
    clearAccess();
    try {
      await enter(await api("session"));
    } catch (e) {
      message(e.message, true);
    }
  }
  win.addEventListener("pagehide", pageHide);
  win.addEventListener("pageshow", pageShow);
  function auth(mode = "login") {
    resetIdentity();
    root.innerHTML = `<section class="panel auth"><div class="tabs" role="tablist" aria-label="账号操作"><button type="button" data-mode="login" role="tab">登录</button><button type="button" data-mode="register" role="tab">凭邀请开通</button></div><h1>欢迎回到工作台</h1><p class="muted">使用独立客服账号，安全处理每一笔订单。</p><div id="message" class="notice" role="status" hidden></div><form id="auth-form"><label>用户名<input name="username" required minlength="4" maxlength="32" pattern="[A-Za-z0-9_-]{4,32}" autocomplete="username"></label><label>密码<input name="password" type="password" required minlength="10" maxlength="96"></label><div id="register-fields"><label>工作邮箱<input name="email" type="email" maxlength="254"></label><label>客服邀请码<input name="invite" maxlength="256" autocomplete="off"></label></div><button class="primary" type="submit"></button></form><p class="footer-note">仅限获邀客服与管理员。请勿收集客户密码或第三方登录资料。</p></section>`;
    q("h1").textContent =
      mode === "register" ? "开启你的客服工作台" : "欢迎回到工作台";
    q("#register-fields").hidden = mode !== "register";
    for (const input of q("#register-fields").querySelectorAll("input"))
      input.required = mode === "register";
    q("[name=password]").autocomplete =
      mode === "register" ? "new-password" : "current-password";
    q("[type=submit]").textContent =
      mode === "register" ? "凭邀请开通" : "登录工作台";
    for (const b of root.querySelectorAll("[data-mode]")) {
      b.setAttribute("aria-selected", String(b.dataset.mode === mode));
      b.addEventListener("click", () => auth(b.dataset.mode));
    }
    q("#auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const button = q("[type=submit]");
      button.disabled = true;
      const form = e.currentTarget,
        body = {
          username: form.elements.username.value,
          password: form.elements.password.value,
        };
      if (mode === "register") {
        body.email = form.elements.email.value;
        body.invite = form.elements.invite.value;
      }
      try {
        const data = await api(mode, body);
        form.reset();
        await enter(data);
      } catch (err) {
        message(err.message, true);
      } finally {
        busy = false;
        button.disabled = false;
      }
    });
  }
  async function enter(data) {
    generation++;
    user = data.user;
    if (!user) {
      auth();
      return;
    }
    if (!["staff", "admin"].includes(user.role)) {
      root.innerHTML =
        '<section class="panel auth"><h1>需要客服权限</h1><p>当前账号为客户账号。请退出后使用获邀客服账号登录。</p><div id="message" role="status" class="notice" hidden></div></section>';
      renderIdentity();
      return;
    }
    root.innerHTML = `<section class="intro"><div><h1>订单工作台</h1><p class="muted">核对收款，及时人工充值与交付。</p></div><div class="tools"><button id="notifications">开启系统提醒</button><button id="refresh">刷新订单</button></div></section><div id="message" class="notice" role="status" hidden></div><div id="alerts" class="notice" role="status" hidden></div><p class="note" id="poll-note">请保留此页面。每 15 秒检查新订单、客服请求与付款上报；页面关闭后不会通知。</p><div class="workspace"><section class="panel"><div class="filters"><input id="search" type="search" aria-label="搜索订单" placeholder="搜索订单号、商品或邮箱"><select id="filter" aria-label="订单筛选"><option value="todo">全部待办</option><option value="reported">付款待核对</option><option value="support">客服请求</option><option value="pending">待确认</option><option value="paid">已收款 · 待充值</option><option value="processing">办理中</option><option value="all">全部历史</option></select></div><div class="table-wrap"><table><thead><tr><th>订单 / 商品</th><th>进度</th><th>创建时间</th><th>金额</th></tr></thead><tbody id="orders"></tbody></table></div><p id="empty" class="empty" hidden>这里暂时没有订单。</p><p id="count" class="count"></p></section><aside id="detail" class="panel detail" aria-label="订单详情"><p class="empty">选择一笔订单查看详情</p></aside></div><details id="settings" class="panel settings" hidden><summary>管理设置</summary><div class="settings-grid"><form id="price-form"><h3>未来订单价格</h3><label>商品<select name="service"></select></label><label>售价（元）<input name="price" type="number" min="1" step="1" placeholder="留空恢复询价"></label><p id="current-price" class="note"></p><button type="submit">保存价格</button></form><form id="contact-form"><h3>全局人工联系方式</h3><label>客服微信<input name="wechat" maxlength="64" autocomplete="off"></label><label>客服邮箱<input name="email" type="email" maxlength="254"></label><p class="note">允许留空。客户可在订单页查看。</p><button type="submit">保存联系方式</button></form><form id="invite-form"><h3>邀请客服</h3><p class="note">生成后通过可信渠道私下交给同事。请勿公开邀请码。</p><button type="submit">生成客服邀请码</button><output id="invite-result"></output></form></div></details><dialog class="confirmation" aria-labelledby="confirm-title"><h2 id="confirm-title">确认操作</h2><p id="confirm-copy"></p><div class="tools"><button id="confirm-cancel">返回检查</button><button id="confirm-yes" class="primary">确认执行</button></div></dialog>`;
    q(".intro .muted").textContent =
      data.checkoutMode === "alipay"
        ? "网站新单自动收款 · 到账核销后由客服人工办理"
        : "网站收款方式 · 人工发送收款链接与核销";
    const consultations = el("section", undefined, "panel consultations");
    consultations.innerHTML =
      '<h2>售前回访</h2><p class="note">仅记录咨询意向；请通过邮箱人工联系，不涉及订单付款。</p><div id="consultations"></div>';
    q(".workspace").before(consultations);
    const recharge = el(
      "button",
      "已收款 · 待充值 0 笔",
      "notice recharge-todo",
    );
    recharge.id = "recharge-todo";
    recharge.type = "button";
    q(".workspace").before(recharge);
    recharge.addEventListener("click", () => {
      filter = "paid";
      search = "";
      q("#filter").value = filter;
      q("#search").value = "";
      renderList();
    });
    renderIdentity();
    q("#filter").value = filter;
    q("#search").value = search;
    q("#search").addEventListener("input", (e) => {
      search = e.target.value;
      renderList();
    });
    q("#filter").addEventListener("change", (e) => {
      filter = e.target.value;
      renderList();
    });
    q("#refresh").addEventListener("click", () => refresh());
    q("#notifications").addEventListener("click", enableNotifications);
    q("#alerts").addEventListener("click", () => {
      notices = 0;
      q("#alerts").hidden = true;
      doc.title = "客服工作台 · FrameAI";
    });
    q("#confirm-cancel").addEventListener("click", closeConfirm);
    q("dialog").addEventListener("cancel", () => {
      pending = null;
    });
    q("#confirm-yes").addEventListener("click", async () => {
      if (!pending || busy) return;
      const task = pending;
      closeConfirm();
      await mutate(task.endpoint, task.body, task.success);
    });
    if (user.role === "admin") setupSettings(data.contact);
    seen.clear();
    paidSeen.clear();
    baseline = false;
    await refresh();
    if (!dead && user && ["staff", "admin"].includes(user.role))
      timer = win.setInterval(() => refresh(), 15000);
  }
  function renderIdentity() {
    resetIdentity();
    identity.append(
      el(
        "span",
        user.username +
          " · " +
          (user.role === "admin"
            ? "管理员"
            : user.role === "staff"
              ? "客服"
              : "客户"),
      ),
    );
    const button = el("button", "退出");
    identity.append(button);
    button.addEventListener("click", async () => {
      if (busy) return;
      busy = true;
      button.disabled = true;
      try {
        await api("logout");
        clearAccess();
      } catch (e) {
        message(e.message, true);
      } finally {
        busy = false;
        button.disabled = false;
      }
    });
  }
  function closeConfirm() {
    pending = null;
    q("dialog").close();
  }
  function confirm(endpoint, body, text, success) {
    pending = { endpoint, body, success };
    q("#confirm-copy").textContent = text;
    q("dialog").showModal();
  }
  async function mutate(endpoint, body, success = "操作已保存。") {
    if (busy) return;
    busy = true;
    for (const b of root.querySelectorAll("button")) b.disabled = true;
    try {
      if (endpoint === "price") catalogVersion++;
      const result = await api(endpoint, body);
      if (endpoint === "manage" && body.action === "recheck") {
        success = result.verified
          ? "支付宝已确认收款，订单已核销。"
          : "暂时没有查到成功支付记录。请勿重复收款。";
      }
      if (endpoint === "price") await loadCatalog();
      if (endpoint === "contact") {
        currentContact = { ...body };
        renderContact();
      }
      if (endpoint === "manage") dirty = false;
      await refresh(endpoint === "manage");
      message(success);
    } catch (e) {
      message(e.message, true);
    } finally {
      busy = false;
      for (const b of root.querySelectorAll("button")) b.disabled = false;
    }
  }
  async function refresh(force = false) {
    if (dead || refreshing || !user || !["staff", "admin"].includes(user.role))
      return;
    refreshing = true;
    const version = generation,
      token = ++refreshToken;
    try {
      const data = await api("queue");
      if (dead || version !== generation) return;
      if (
        !Array.isArray(data.items) ||
        !data.items.every(
          (o) =>
            o &&
            typeof o.orderId === "string" &&
            products.has(o.service) &&
            Object.hasOwn(stages, o.stage) &&
            (o.price === null ||
              (Number.isSafeInteger(o.price) && o.price > 0)) &&
            typeof o.email === "string" &&
            Number.isFinite(o.createdAt) &&
            typeof o.supportRequested === "boolean",
        )
      )
        throw new Error("订单数据异常，请刷新重试。");
      const events = [],
        nextSeen = new Set();
      for (const o of data.items) {
        const keys = [o.orderId + ":new"];
        if (needsRecharge(o) && !paidSeen.has(o.orderId)) {
          events.push(o.orderId + ":paid");
          paidSeen.add(o.orderId);
        }
        if (o.supportRequested) keys.push(o.orderId + ":support");
        if (o.stage === "reported") keys.push(o.orderId + ":reported");
        for (const key of keys) {
          if (
            baseline &&
            !seen.has(key) &&
            !(key === o.orderId + ":new" && paidSeen.has(o.orderId))
          )
            events.push(key);
          nextSeen.add(key);
        }
      }
      if (
        data.consultations !== undefined &&
        (!Array.isArray(data.consultations) ||
          !data.consultations.every(
            (c) =>
              c &&
              typeof c.id === "string" &&
              typeof c.email === "string" &&
              (c.service === null || typeof c.service === "string") &&
              Number.isFinite(c.createdAt),
          ))
      )
        throw new Error("回访数据异常，请刷新重试。");
      for (const c of data.consultations || []) {
        const key = "consultation:" + c.id;
        if (baseline && !seen.has(key)) events.push(key);
        nextSeen.add(key);
      }
      seen = nextSeen;
      renderConsultations(data.consultations || []);
      if (events.length)
        announce(
          events.length,
          events.some((key) => key.endsWith(":paid")),
        );
      baseline = true;
      items = data.items;
      renderList();
      const order = items.find((o) => o.orderId === selected);
      if (!order && selected) {
        selected = null;
        dirty = false;
        q("#detail").replaceChildren(
          el("p", "订单已不在当前队列中。", "empty"),
        );
      } else if (
        order &&
        (force ||
          (!dirty &&
            !q("#detail").contains(doc.activeElement) &&
            !q("dialog").open))
      )
        renderDetail(order);
      q("#poll-note").textContent =
        "请保留此页面。每 15 秒检查新消息；最近同步 " +
        new Date().toLocaleTimeString("zh-CN") +
        "。关闭页面后不会通知。";
    } catch (e) {
      if (!dead) message(e.message, true);
    } finally {
      if (token === refreshToken) refreshing = false;
    }
  }
  function announce(count, paid) {
    notices += count;
    doc.title = "(" + notices + ") 客服工作台 · FrameAI";
    q("#alerts").hidden = false;
    q("#alerts").textContent =
      "有 " +
      notices +
      " 项新动态（新单 / 客服请求 / 付款上报 / 已收款待充值 / 售前咨询），请查看工作台。点此清除提醒。";
    if (win.Notification?.permission === "granted") {
      try {
        new win.Notification(
          paid ? "FrameAI 已收款 · 待办理" : "FrameAI 工作台有新动态",
          {
            body: paid
              ? "请到工作台查看已收款待办，核实商品后人工交付。"
              : "请返回工作台查看并人工处理。",
            tag: "frameai-workbench",
          },
        );
      } catch {
        /* Page reminders remain available. */
      }
    }
  }
  async function enableNotifications() {
    if (!win.Notification) {
      message("此浏览器不支持系统提醒，请保留页面查看页内提醒。");
      return;
    }
    try {
      const permission = await win.Notification.requestPermission();
      message(
        permission === "granted"
          ? "系统提醒已开启。请保留此页面，通知不会包含客户资料。"
          : "系统提醒未开启。请保留页面查看页内提醒。",
      );
    } catch {
      message("系统提醒未开启，请保留页面查看页内提醒。");
    }
  }
  function renderList() {
    q("#recharge-todo").textContent =
      "已收款 · 待充值 " +
      items.filter(needsRecharge).length +
      " 笔 → 优先办理";
    const needle = search.trim().toLowerCase();
    const visible = items.filter(
      (o) =>
        (filter === "all" ||
          (filter === "todo"
            ? !terminal(o) || o.supportRequested
            : filter === "support"
              ? o.supportRequested
              : o.stage === filter)) &&
        [o.orderId, products.get(o.service), o.email]
          .join(" ")
          .toLowerCase()
          .includes(needle),
    );
    visible.sort(
      (a, b) =>
        Number(needsRecharge(b)) - Number(needsRecharge(a)) ||
        Number(b.supportRequested) - Number(a.supportRequested) ||
        Number(b.stage === "reported") - Number(a.stage === "reported") ||
        b.createdAt - a.createdAt,
    );
    const list = q("#orders");
    list.replaceChildren();
    for (const o of visible) {
      const row = el("tr");
      row.classList.toggle("selected", selected === o.orderId);
      const main = el("td"),
        button = el("button", products.get(o.service), "order-open");
      button.type = "button";
      button.setAttribute("aria-label", "查看订单 " + o.orderId);
      main.append(button, el("small", o.orderId.slice(0, 8) + " · " + o.email));
      button.addEventListener("click", () => {
        if (dirty) {
          message("请先完成当前编辑，或点击「放弃编辑并更新」后再切换订单。");
          return;
        }
        selected = o.orderId;
        dirty = false;
        renderDetail(o);
        renderList();
      });
      const status = el("td");
      status.append(
        el(
          "span",
          stageLabel(o),
          "badge " +
            (o.stage === "reported"
              ? "attention"
              : ["paid", "processing", "done"].includes(o.stage)
                ? "active"
                : ""),
        ),
      );
      if (o.paymentState === "review")
        status.append(el("div", "支付待查账", "support"));
      if (o.supportRequested)
        status.append(el("div", "请求人工客服", "support"));
      row.append(
        main,
        status,
        el(
          "td",
          new Date(o.createdAt * 1000).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          }),
        ),
        el("td", money(o.price)),
      );
      list.append(row);
    }
    q("#empty").hidden = visible.length > 0;
    q("#count").textContent =
      "显示 " +
      visible.length +
      " 笔 · 最近 " +
      items.length +
      " 笔历史（最多 1000 笔）";
  }
  function renderConsultations(consultations) {
    const area = q("#consultations");
    area.replaceChildren();
    if (!consultations.length) {
      area.append(el("p", "暂无待回访咨询。", "note"));
      return;
    }
    for (const c of consultations) {
      const row = el("div", undefined, "consultation");
      row.append(
        el("span", c.email),
        el("span", products.get(c.service) || "商品咨询", "muted"),
        el(
          "span",
          new Date(c.createdAt * 1000).toLocaleString("zh-CN"),
          "muted",
        ),
      );
      const b = el("button", "已联系");
      b.type = "button";
      row.append(b);
      b.addEventListener("click", () =>
        confirm(
          "resolve",
          { id: c.id },
          "确认已通过邮箱联系这位咨询客户？确认后清除本次回访待办。\n" +
            c.email,
        ),
      );
      area.append(row);
    }
  }
  function renderDetail(o) {
    const detail = q("#detail");
    detail.innerHTML =
      '<h2></h2><p class="order-id"></p><dl></dl><p class="note">所有收款和交付均需人工核实；不接收客户密码或第三方登录资料。</p><button id="discard" type="button">放弃编辑并更新</button><div class="actions"></div>';
    detail.querySelector("h2").textContent = products.get(o.service);
    detail.querySelector(".order-id").textContent = o.orderId;
    if (o.paymentMode === "alipay")
      detail.querySelector(".note").textContent = needsRecharge(o)
        ? "已自动核销收款，请优先人工充值。完成后核对实际交付，不会自动调用第三方充值服务。"
        : "本单自动收款，不能人工发链接或核销。收款异常请按商户账单查账；充值与交付仍由客服人工完成。";
    const dl = detail.querySelector("dl");
    for (const [key, value] of [
      ["进度", stageLabel(o)],
      ["金额", money(o.price)],
      ["邮箱", o.email],
      ["创建", new Date(o.createdAt * 1000).toLocaleString("zh-CN")],
    ])
      dl.append(el("dt", key), el("dd", value));
    q("#discard").addEventListener("click", () => {
      dirty = false;
      const current = items.find((x) => x.orderId === selected);
      if (current) renderDetail(current);
    });
    const actions = detail.querySelector(".actions");
    function action(label, actionName, copy) {
      const b = el("button", label);
      b.type = "button";
      actions.append(b);
      b.addEventListener("click", () =>
        confirm(
          "manage",
          { orderId: o.orderId, action: actionName },
          copy + "\n订单：" + o.orderId,
        ),
      );
    }
    if (o.paymentMode === "alipay") {
      dl.append(el("dt", "商户单号"), el("dd", o.orderId.replaceAll("-", "")));
      if (o.paymentState === "review")
        detail.querySelector(".note").textContent =
          "付款码已停用或收款状态待核对。请用原商户单号查账。不要重复发码、重新收款或提前交付。";
      if (
        ["waiting", "review"].includes(o.paymentState) &&
        ["pending", "awaiting_payment"].includes(o.stage)
      )
        action(
          "向支付宝查单",
          "recheck",
          "按原商户单号查询。仅在支付宝确认该单已支付且金额相符后核销，不会发起新交易。",
        );
    }
    if (o.supportRequested)
      action(
        "已处理客服请求",
        "resolve",
        "确认已通过下单邮箱或已约定渠道回应客户？这会清除客服待办标记。",
      );
    if (o.stage === "paid")
      action("开始人工办理", "confirmed", "确认实际开始办理此订单？");
    if (o.stage === "processing")
      action(
        "确认已实际交付",
        "done",
        "请核对实际交付结果。确认已完成本单服务？",
      );
    if (o.stage === "pending" && o.paymentMode !== "alipay")
      action(
        "取消未发链接订单",
        "cancelled",
        "仅取消尚未发付款链接的订单。本操作不处理退款。确认取消？",
      );
    function form(id, title, fields, label, handler) {
      const f = el("form");
      f.id = id;
      f.append(el("h3", title));
      for (const field of fields) {
        const l = el("label", field.label),
          input = el("input");
        Object.assign(input, {
          name: field.name,
          type: field.type || "text",
          required: true,
          ...field.attrs,
        });
        l.append(input);
        f.append(l);
      }
      const submit = el("button", label, "primary");
      submit.type = "submit";
      f.append(submit);
      detail.append(f);
      f.addEventListener("input", () => {
        dirty = true;
      });
      f.addEventListener("submit", (e) => {
        e.preventDefault();
        handler(f);
      });
    }
    const amountField = {
      name: "amount",
      type: "number",
      label: "金额（元，整数）",
      attrs: { min: "1", step: "1" },
    };
    if (o.stage === "pending" && o.paymentMode !== "alipay") {
      if (o.price === null)
        form(
          "quote-form",
          "确认本单报价",
          [amountField],
          "保存本单报价",
          (f) => {
            const amount = Number(f.elements.amount.value);
            confirm(
              "manage",
              { orderId: o.orderId, action: "quote", amount },
              "将本单报价调整为 " +
                money(amount) +
                "？仅影响此订单。\n订单：" +
                o.orderId,
            );
          },
        );
      if (o.price !== null)
        form(
          "paylink-form",
          "发送本单支付宝商户链接",
          [
            {
              name: "value",
              type: "url",
              label: "专用支付宝链接",
              attrs: { placeholder: "https://qr.alipay.com/…", maxLength: 190 },
            },
          ],
          "核对并发链接",
          (f) => {
            const value = f.elements.value.value.trim();
            if (!paymentPattern.test(value)) {
              message("请填写有效的 qr.alipay.com 商户链接。", true);
              return;
            }
            confirm(
              "manage",
              { orderId: o.orderId, action: "paylink", amount: o.price, value },
              "请核准收款商户、本单专用链接与金额 " +
                money(o.price) +
                "。发送后链接不可替换。\n订单：" +
                o.orderId +
                "\n" +
                value,
            );
          },
        );
    }
    if (
      o.paymentMode !== "alipay" &&
      ["awaiting_payment", "reported", "legacy_confirmed"].includes(o.stage) &&
      o.price !== null
    ) {
      form(
        "paid-form",
        "人工核销到账",
        [
          {
            ...amountField,
            label: "手动输入实际到账金额（元）",
            attrs: { min: "1", step: "1", autocomplete: "off" },
          },
        ],
        "核对实收并继续",
        (f) => {
          const amount = Number(f.elements.amount.value);
          if (amount !== o.price) {
            message(
              "实收金额与订单金额不一致，请先在商户端核对，不得核销。",
              true,
            );
            return;
          }
          confirm(
            "manage",
            { orderId: o.orderId, action: "paid", amount },
            "已在商户端核对实际到账 " +
              money(amount) +
              "？客户付款上报不是到账证明。\n订单：" +
              o.orderId +
              "\n此操作会将订单标记为已核账。",
          );
        },
      );
      if (o.stage === "reported") {
        const b = el("button", "核实未到账，恢复原链接");
        actions.append(b);
        b.addEventListener("click", () =>
          confirm(
            "manage",
            { orderId: o.orderId, action: "reopen", amount: o.price },
            "仅在商户端确认未到账后恢复原付款链接。不会创建新链接。\n订单：" +
              o.orderId,
          ),
        );
      }
    }
    if (o.stage.startsWith("legacy"))
      detail.append(
        el(
          "p",
          "旧单状态不代表已核账。请查验原始记录，避免重复收款。",
          "notice",
        ),
      );
  }
  function renderCurrentPrice() {
    const select = q("#price-form [name=service]");
    if (!select) return;
    const item = catalog.find((x) => x.id === select.value);
    q("#current-price").textContent = item
      ? "当前售价：" + money(item.price) + "；新价格仅适用于未来订单。"
      : "价格尚未加载；新价格仅适用于未来订单。";
  }
  async function loadCatalog() {
    const version = ++catalogVersion,
      sessionVersion = generation;
    try {
      const r = await fetcher("/api/catalog", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok) throw new Error();
      const data = await r.json();
      if (
        dead ||
        version !== catalogVersion ||
        sessionVersion !== generation ||
        user?.role !== "admin"
      )
        return;
      if (
        !Array.isArray(data.items) ||
        !data.items.every(
          (item) =>
            products.has(item.id) &&
            (item.price === null || Number.isSafeInteger(item.price)),
        )
      )
        throw new Error();
      catalog = data.items;
      renderCurrentPrice();
    } catch {
      if (dead || version !== catalogVersion || sessionVersion !== generation)
        return;
      catalog = [];
      if (q("#current-price"))
        q("#current-price").textContent =
          "当前售价读取失败，请刷新页面核实，勿依据旧价格操作。";
    }
  }
  function renderContact() {
    if (!q("#contact-form")) return;
    q("#contact-form [name=wechat]").value = currentContact?.wechat || "";
    q("#contact-form [name=email]").value = currentContact?.email || "";
  }
  function setupSettings(contact) {
    q("#settings").hidden = false;
    const select = q("#price-form [name=service]");
    for (const [id, title] of products) {
      const option = el("option", title);
      option.value = id;
      select.append(option);
    }
    select.addEventListener("change", renderCurrentPrice);
    loadCatalog();
    currentContact = contact;
    renderContact();
    q("#price-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = e.currentTarget,
        price =
          f.elements.price.value === "" ? null : Number(f.elements.price.value);
      confirm(
        "price",
        { service: select.value, price },
        "确认将 " +
          products.get(select.value) +
          " 的未来订单价格设为 " +
          money(price) +
          "？已有订单价格保持原值。",
      );
    });
    q("#contact-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = e.currentTarget;
      confirm(
        "contact",
        {
          wechat: f.elements.wechat.value.trim(),
          email: f.elements.email.value.trim(),
        },
        "确认更新客户订单页显示的全局客服联系方式？空值将清除对应联系方式。",
      );
    });
    q("#invite-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy) return;
      busy = true;
      const b = e.currentTarget.querySelector("button");
      b.disabled = true;
      try {
        const data = await api("invite");
        q("#invite-result").textContent =
          "邀请码：" +
          data.invite +
          "\n有效期至：" +
          new Date(data.expiresAt * 1000).toLocaleString("zh-CN");
      } catch (err) {
        message(err.message, true);
      } finally {
        busy = false;
        b.disabled = false;
      }
    });
  }
  const ready = api("session")
    .then(enter)
    .catch((e) => {
      if (dead || e.message === staleMessage) return;
      auth();
      message(e.message, true);
    });
  return {
    ready,
    refresh,
    destroy() {
      dead = true;
      clearAccess();
      win.removeEventListener("pagehide", pageHide);
      win.removeEventListener("pageshow", pageShow);
      root.replaceChildren();
      resetIdentity();
    },
  };
}

if (typeof document !== "undefined" && document.querySelector("#admin"))
  mountAdmin(document.querySelector("#admin"));
