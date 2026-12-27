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
  ["registration-help", "新账号注册指导"],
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
const regions = new Map([
  ["PH", "菲律宾"],
  ["US", "美国"],
  ["CL", "智利"],
  ["JP", "日本"],
  ["EG", "埃及"],
  ["DE", "德国"],
  ["MX", "墨西哥"],
  ["SE", "瑞典"],
]);
const hasRegionalPrices = (item) => item.id.startsWith("chatgpt-");
const purposes = { open: "开通", upgrade: "升级", renew: "续费" };
const automatic = (o) => ["alipay", "zpay"].includes(o.paymentMode);
const balanceNotice = "收款账户可用余额不足，请管理员补足余额，再让顾客在原单重新获取付款码，无需重下单。";
const regionLabel = (region) =>
  region === "default" ? "默认地区" : `${regions.get(region)}（${region}）`;
const validFulfillment = (f, total) =>
  f === undefined ||
  (!!f &&
    (f.region === "default" || regions.has(f.region)) &&
    Object.hasOwn(purposes, f.purpose) &&
    Number.isSafeInteger(f.fee) &&
    f.fee >= 0 &&
    f.fee <= 9999 &&
    (total === null || f.fee < total) &&
    Number.isSafeInteger(f.minutes) &&
    f.minutes >= 1 &&
    f.minutes <= 10080 &&
    (f.autoSubmit === undefined || typeof f.autoSubmit === "boolean") &&
    ["unpaid", "ready", "claimed"].includes(f.claimState) &&
    (f.claimedAt === null ||
      (Number.isSafeInteger(f.claimedAt) && f.claimedAt > 0)) &&
    (f.claimState !== "claimed" || f.claimedAt !== null));
// Manual receipts stay in order management. Billing and handoff must both
// be complete before a gateway order is offered to an operator.
const manualOrder = (o) => (o.paymentMode == null || o.paymentMode === "manual") && o.paymentState == null;
const settled = (o) => automatic(o) && o.paymentState === "paid";
const needsRecharge = (o) => o.stage === "paid" && (manualOrder(o) || settled(o));
const guidance = (o) => ["registration-help", "install", "setup"].includes(o.service);
const workLabels = { claimed: "已接单", submitted: "已提交渠道", hold: "异常待核实", done: "已交付" };
const deliveryActions = new Set(["confirmed", "prepare", "reserve", "sent", "resume", "submitted", "hold", "takeover", "done"]);
const canWork = (o, user) => o.stage === "processing" && !!o.operator && o.operator === user.username;
const stageLabel = (o) =>
  needsRecharge(o)
    ? o.fulfillment
      ? o.fulfillment.claimState === "claimed"
        ? "已收款 · 待人工办理"
        : o.fulfillment.autoSubmit
          ? "已收款 · 待同步办理状态"
          : "已收款·待客户提交"
      : guidance(o) ? "已收款 · 待指导" : "已收款 · 待充值"
    : o.stage === "processing" && ["submitted", "hold"].includes(o.workState)
      ? workLabels[o.workState]
      : stages[o.stage];
const paymentPattern = /^https:\/\/qr\.alipay\.com\/[A-Za-z0-9_-]{6,160}$/;
const errors = {
  unauthorized: "会话已过期，请重新登录。",
  forbidden: "此账号没有工作台权限。客户请返回官网查看订单；工作人员请联系管理员核对权限。",
  invalid_credentials: "用户名或密码不正确。",
  invalid_login: "用户名或密码不正确。",
  username_taken: "此用户名已被使用，请换一个。",
  invalid_transition: "订单状态不允许此操作，请刷新后核对。",
  stale_order: "经办人或进度已变化，请核对最新状态。",
  invalid_invite: "邀请码无效或已过期。",
  rate_limited: "操作频繁，请稍后重试。",
  conflict: "订单状态已变化，请刷新后核对。",
  invalid_request: "请检查填写内容与订单状态。",
  invalid_execution: "请检查办理方式、核对选项和渠道单号格式。",
  execution_conflict: "进度已变化。请先查原交易，勿重复充值。",
  handoff_required: "顾客还未提交办理账号。请让顾客在原订单内补充资料。",
  verification_required: "请先核查原交易结果及会员权益。",
  invalid_reference: "请填渠道提供的业务单号，勿填兑换码、登录资料或站内订单号。",
  supply_conflict: "这笔渠道发起单已关联其他订单。请核查原单，勿重复发起。",
  redemption_conflict: "办理进度或业务单号不匹配，请刷新后核对渠道原单。",
  subscription_conflict: "现有订阅情况不适合直接办理。请先核对套餐和到期情况。",
  receipt_conflict: "此渠道单号已用于其他工单，请核对原交易。",
  pricing_changed: "定价已被其他操作更新。草稿仍保留，请重新载入后核对，不能覆盖旧版本。",
};

// Exact decimal rationals avoid rounding intermediate funding and collection fees.
export function calculatePricing(settings, row) {
  if (settings.fx === null || row.costUsd === null) return null;
  const dec = (v) => {
    const [a, b = ""] = String(v).split(".");
    return [BigInt(a + b), 10n ** BigInt(b.length)];
  };
  const add = ([a, b], [c, d]) => [a * d + c * b, b * d];
  const mul = ([a, b], [c, d]) => [a * c, b * d];
  const div = ([a, b], [c, d]) => [a * d, b * c];
  const round = ([a, b]) => Number((a * 200n + b) / (b * 2n)) / 100;
  const funding = dec(settings.fundingPct), collection = dec(settings.collectionPct);
  const usd = add(add(dec(row.costUsd), dec(settings.serviceUsd)), dec(settings.cardUsd));
  const base = add(add(div(mul(usd, dec(settings.fx)), [100n * funding[1] - funding[0], 100n * funding[1]]), dec(settings.collectionCny)), dec(row.commissionCny));
  const cost = round(add(base, mul(dec(row.price), [collection[0], collection[1] * 100n])));
  const breakEven = round(div(base, [100n * collection[1] - collection[0], 100n * collection[1]]));
  const profit = Math.round((row.price - cost) * 100) / 100;
  return { cost, profit, margin: profit / row.price * 100, breakEven };
}
const pricingNumber = (value, decimals = 2, max = 100000, nullable = false) =>
  (nullable && value === null) || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max &&
    new RegExp("^\\d+(?:\\.\\d{1," + decimals + "})?$").test(String(value)));
const validPricing = (data) => {
  if (!data || typeof data.revision !== "string" || !data.revision || !data.settings || !Array.isArray(data.rows)) return false;
  const s = data.settings;
  if (!pricingNumber(s.fx, 6, 100000, true) || s.fx === 0 ||
      !["fundingPct", "collectionPct"].every((k) => pricingNumber(s[k], 2, 99.99)) ||
      !["serviceUsd", "cardUsd", "collectionCny"].every((k) => pricingNumber(s[k]))) return false;
  const keys = new Set();
  return data.rows.every((r) => {
    const key = r?.service + ":" + r?.region;
    if (!r || !products.has(r.service) || !(regions.has(r.region) || r.region === "default") || keys.has(key) ||
        !Number.isInteger(r.price) || r.price <= 0 || r.price > 100000 || !pricingNumber(r.costUsd, 2, 100000, true) || !pricingNumber(r.commissionCny)) return false;
    keys.add(key);
    return true;
  });
};

// The queue suggests work. Only a server-confirmed transition can change a live job.
const reasonNames = {
  unknown: "结果待核实", balance: "渠道余额不足", account: "账号待核对",
  region: "地区不匹配", rejected: "渠道未受理",
};
const channelNames = { manual: "人工办理", partner: "授权合作渠道" };
const specFor = (o) => [products.get(o.service),
  o.fulfillment?.region && o.fulfillment.region !== "default" ? regionLabel(o.fulfillment.region) : "",
  purposes[o.fulfillment?.purpose]].filter(Boolean).join(" · ");
const serialPattern = /^(?!.*(?:sk[-_]|token|secret|password|bearer|session|cookie|api[-_]?key))(?=.*[0-9])[a-z0-9][a-z0-9_-]{5,31}$/i;
const releasedMembership = (o) => !guidance(o) && o.service !== "codex-credits" &&
  o.fulfillment?.claimState === "claimed" &&
  Number.isSafeInteger(o.fulfillment.claimedAt) && o.fulfillment.claimedAt > 0 &&
  ["paid", "processing", "done"].includes(o.stage);
const isJob = (o) => settled(o) && releasedMembership(o);
const manualJob = (o) => manualOrder(o) && releasedMembership(o);
const taskState = (o) => o.stage === "processing" ? o.execution?.state || "unavailable" : o.stage;
const subscriptionLabels = { inactive: "无有效订阅", active: "有有效订阅", unknown: "暂不确定" };
// Operator checks only. Never pass customer/order fields to an external site.
const channelGuide = [
  ["chatgpt", "ChatGPT", "核对实际套餐、账单地区与原订阅。确认渠道支持顾客本人操作并能查询结果。", "https://help.zovocard.com/zhcn/help/cdk/"],
  ["claude", "Claude", "核对 Pro、Max 的具体档位。身份验证由顾客本人完成。Ultra 不自动对应 Max 20×。", "https://support.claude.com/en/articles/14328960-identity-verification-on-claude"],
  ["google", "Gemini", "核对个人 Google 账号与现有 Google One 方案。AI 会员、额外点数与 Workspace 分开办理。", "https://one.google.com/about/google-ai-plans/"],
  ["grok", "Grok", "核对原订阅的购买平台。区分网页、应用商店订阅及 API 余额。", "https://docs.grok.com/grok/faq"],
  ["hermes", "Hermes", "区分 Agent 订阅、云托管与按量使用的 API 点数。", "https://portal.nousresearch.com/"],
  ["opencode", "OpenCode", "核对工作区、个人或团队方案与席位数。区分 Go 订阅和按量计费。", "https://opencode.ai/docs/console/go/"],
];
const needsTarget = o => o.handoffRequired && !o.handoff && ["paid","ready"].includes(taskState(o));
const needsReview = o => o.handoffRequired && o.handoff && o.service.startsWith("chatgpt-") &&
  o.handoff.subscription !== "inactive";
const handoffPrompt = o => "您好，" + specFor(o) + " 已收款。请登录 FrameAI，打开「我的订单」中尾号 " +
  o.orderId.slice(-6) + " 的订单，填写实际办理账号和现有订阅情况。请在订单里提交，不要回复密码、验证码或登录凭据。\nhttps://ai.thelinkfx.com/?orders=1";

function deskPriority(o, user) {
  const state = taskState(o);
  // Priority is independent of the amount, payment screenshots or how old the order is.
  if (o.stage === "done") return ["done", "已交付", "gray", 10];
  if (o.stage === "processing" && !canWork(o, user))
    return ["others", o.operator ? "同事办理中" : "待接管", "gray", o.operator ? 9 : 4];
  if (state === "hold") return ["issue", reasonNames[o.execution.reason] || "待核查", "red", 0];
  if (state === "started" && o.redemption) {
    const phase = o.redemption.phase;
    if (phase === "sent") return ["mine", "等顾客回填", "amber", 8];
    if (phase === "reported") return ["mine", "顾客已回填", "teal", 1];
    if (phase === "reserved") return ["mine", "待通知顾客", "blue", 2];
    return ["mine", "待关联渠道", "blue", 2];
  }
  if (state === "started") return ["mine", "待录回执", "blue", 1];
  if (state === "submitted") return ["mine", "待验收", "blue", 2];
  if (needsTarget(o)) return [state === "paid" ? "ready" : "mine", "待补资料", "amber", 7];
  if (needsReview(o)) return [state === "paid" ? "ready" : "mine", "核对订阅", "amber", 4];
  if (state === "ready") return ["mine", "待核对", "teal", 3];
  if (state === "paid" && o.handoff) return ["ready", "资料已提交", "teal", 5];
  if (state === "paid")
    return ["ready", o.accountTarget === "same" ? "可接单" : "待联系", o.accountTarget === "same" ? "teal" : "amber", o.accountTarget === "same" ? 5 : 6];
  return ["others", "待核对经办记录", "gray", 8];
}

// A file is an untrusted suggestion only. No addresses, account credentials, amounts or
// completion flags are imported. Require an exact two-column match against an active job.
export function matchReceipts(csv, jobs, user) {
  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const invalid = () => { throw new Error("请使用「工单号,渠道单号」两列，最多 200 行。单号须唯一，且与已登记回执一致。"); };
  if (lines.shift() !== "工单号,渠道单号" || !lines.length || lines.length > 200) invalid();
  const available = new Map(jobs.filter((o) => isJob(o) && !o.redemption && canWork(o, user) &&
    ["started", "hold"].includes(taskState(o))).map(o => [o.orderId, o]));
  const matches = new Map(), ids = new Set(), refs = new Set();
  for (const line of lines) {
    const [id, receipt, ...extra] = line.split(",");
    if (!extra.length && receipt === "") continue;
    if (extra.length || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ||
        !receipt || !serialPattern.test(receipt) || ids.has(id) || refs.has(receipt.toUpperCase())) invalid();
    ids.add(id);
    refs.add(receipt.toUpperCase());
    const job = available.get(id);
    if (!job) continue;
    if (job.execution.receipt && job.execution.receipt !== receipt) invalid();
    matches.set(id, { receipt, revision: job.execution.revision });
  }
  return matches;
}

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
  let pricing = null, pricingDirty = false, pricingEdit = 0, pricingLoad = 0, legacyRevision = null;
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
  // Keep the work surface mounted across 15s polls. Never reuse a draft on
  // another order, another assignee, or a newer revision of the same job.
  let desk;
  const rechecks = new Map();
  let checkTimer;
  function recheckStatus() {
    win.clearTimeout(checkTimer);
    const button = q('#detail [data-action="recheck"]');
    if (!button) return;
    const until = rechecks.get(button.dataset.order) || 0;
    const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    button.disabled = busy || remaining > 0;
    button.textContent = remaining ? "查单间隔 · " + remaining + " 秒后可再查" : "向支付宝查单";
    if (remaining) checkTimer = win.setTimeout(recheckStatus, 1000);
    else rechecks.delete(button.dataset.order);
  }
  function setupDesk() {
    const nav = el("nav", undefined, "ops-nav");
    nav.setAttribute("aria-label", "工作台导航");
    const surface = el("section");
    surface.id = "ops-desk";
    surface.innerHTML = `
      <div class="ops-toolbar">
        <div><strong id="ops-summary">正在读取订单</strong><small id="ops-hint"></small></div>
        <div class="ops-tools">
          <button id="ops-next" type="button" class="primary">下一笔待办 →</button>
        </div>
      </div>
      <div class="ops-layout">
        <aside class="ops-rail" aria-label="充值队列">
          <div class="ops-find"><input type="search" id="ops-search" placeholder="搜索商品、邮箱、订单或回执" aria-label="搜索充值任务" autocomplete="off"></div>
          <div class="ops-tabs" role="group" aria-label="任务筛选"></div>
          <div class="ops-list"></div>
        </aside>
        <article class="ops-ticket" id="ops-ticket" aria-label="办理单"></article>
      </div>
      <details id="ops-batch" class="ops-more">
        <summary>批量匹配渠道回执</summary>
        <p>仅在本机读取两列 CSV，匹配你正在办理的工单。核实后逐单保存。请勿上传原始账单。</p>
        <div class="ops-tools">
          <button id="ops-export" type="button">导出我的待回填单号</button>
          <label>导入工单号与渠道单号 <input id="ops-file" type="file" accept=".csv,text/csv"></label>
          <button id="ops-clear" type="button">清空匹配</button>
        </div>
        <p id="ops-matched" role="status"></p>
      </details>
      <details id="ops-guide" class="ops-more">
        <summary>各产品办理条件</summary>
        <p>下单前核对渠道权限、实时报价与可用余额。链接仅用于查看说明，不发送订单资料。</p>
        <div class="guide-grid"></div>
      </details>`;
    for (const [key, name, note, url] of channelGuide) {
      const item = el("article");
      item.dataset.product = key;
      const link = el("a", name + " ↗");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const offered = Array.from(products.keys()).some(id => id.startsWith(key + "-"));
      item.append(link, el("small", offered ? "人工核对" : "待核实 · 未上架"), el("p",note));
      surface.querySelector(".guide-grid").append(item);
    }
    q(".intro").after(nav);
    q("#poll-note").after(surface);
    const ticket = q("#ops-ticket"), list = q(".ops-list"), input = q("#ops-search");
    let active = null, lane = "open", last = "", cardsKey = "", suggested = new Map();
    let previousView = "desk", fileVersion = 0, pinned = false;
    const btn = (text, run, cls) => {
      const b = el("button", text, cls);
      b.type = "button";
      b.addEventListener("click", run);
      return b;
    };
    const line = (...nodes) => {
      const n = el("div", undefined, "ops-line");
      n.append(...nodes);
      return n;
    };
    const badge = (text, tone) => {
      const n = el("span", text, "ops-badge");
      n.dataset.tone = tone;
      return n;
    };
    const copy = (label, text) => {
      const b = btn(label, async () => {
        try {
          await win.navigator.clipboard.writeText(text);
          b.textContent = "已复制";
          win.setTimeout(() => { b.textContent = label; }, 1600);
        } catch {
          const fallback = el("code", text, "ops-handoff");
          b.replaceWith(fallback);
        }
      }, "ops-link");
      return b;
    };
    const icons = {
      desk: "M4 5h16v14H4z M4 10h16 M10 10v9",
      orders: "M8 5h12M8 12h12M8 19h12M4 5h.1M4 12h.1M4 19h.1",
      pricing: "M3 18l7-8 4 4 7-9M14 5h7v7",
      settings: "M3 7h4m5 0h9M3 17h9m5 0h4M7 5h5v4H7zM12 15h5v4h-5z",
    };
    const titles = { desk: "充值台", orders: "订单与客服", pricing: "定价与利润", settings: "管理设置" };
    function view(name) {
      if (name === "pricing" && root.dataset.view !== "pricing") previousView = root.dataset.view || "desk";
      if (root.dataset.view !== name && q("#message")?.dataset.scope === "recheck") message("");
      root.dataset.view = name;
      surface.hidden = name !== "desk";
      q(".intro h1").textContent = titles[name];
      q(".intro .muted").hidden = name !== "orders";
      for (const b of nav.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.viewTo === name));
      if (name === "settings") q("#settings").open = true;
      if (name !== "pricing" && q("#pricing-panel")) {
        q("#pricing-panel").hidden = true;
        q("#pricing-entry").setAttribute("aria-expanded", "false");
      }
      if (name === "desk") draw();
    }
    for (const name of Object.keys(titles)) {
      if (["settings", "pricing"].includes(name) && user.role !== "admin") continue;
      const b = name === "pricing" ? q("#pricing-entry") : btn(titles[name], () => view(name));
      b.dataset.viewTo = name;
      const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("fill", "none");
      icon.setAttribute("stroke", "currentColor");
      icon.setAttribute("stroke-width", "1.8");
      icon.setAttribute("stroke-linecap", "round");
      icon.setAttribute("stroke-linejoin", "round");
      const path = doc.createElementNS(icon.namespaceURI, "path");
      path.setAttribute("d", icons[name]);
      icon.append(path);
      b.prepend(icon);
      nav.append(b);
    }
    const synced = el("span", "正在同步", "ops-sync");
    synced.title = "每 15 秒刷新一次。请保持页面打开以接收提醒。";
    nav.append(synced);
    const filters = { open: "待办", ready: "待接", mine: "在办", issue: "异常", others: "同事", done: "已交付" };
    for (const [key, label] of Object.entries(filters)) {
      const b = btn(label, () => {
        lane = key;
        pinned = false;
        active = null;
        input.value = "";
        draw();
      });
      b.dataset.lane = key;
      b.append(el("b", "0"));
      q(".ops-tabs").append(b);
    }
    const source = () => items.filter(isJob);
    const attention = (o) => ["ready", "mine", "issue"].includes(deskPriority(o, user)[0]);
    const ordered = () => source().sort((a,b) => deskPriority(a, user)[3] - deskPriority(b, user)[3] ||
      (a.fulfillment.claimedAt || a.createdAt) - (b.fulfillment.claimedAt || b.createdAt) ||
      a.orderId.localeCompare(b.orderId));
    function choose(id) {
      if (!items.some(o => o.orderId === id && isJob(o))) return;
      active = id;
      pinned = true;
      lane = "open";
      input.value = "";
      view("desk");
      list.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
      if (win.matchMedia?.("(max-width: 780px)").matches) ticket.scrollIntoView?.({ block: "start" });
    }
    function next() {
      const jobs = ordered().filter(attention);
      const index = jobs.findIndex(o => o.orderId === active);
      const pick = jobs[index + 1] || jobs[0];
      if (pick) choose(pick.orderId);
      else { active = null; pinned = false; lane = "open"; input.value = ""; draw(); }
    }
    function showOrder(o) {
      if (dirty && selected !== o.orderId) {
        view("orders");
        message("先保存订单编辑，或放弃编辑后重新打开。");
        return;
      }
      view("orders");
      selected = o.orderId;
      filter = "all";
      search = o.orderId;
      q("#search").value = search;
      q("#filter").value = filter;
      renderList();
      if (!dirty) renderDetail(o);
      q(".workspace").scrollIntoView?.({ block: "start" });
    }
    q("#ops-next").onclick = next;
    input.oninput = () => { active = null; pinned = false; draw(); };
    function matchable() {
      return items.filter(o => isJob(o) && !o.redemption && canWork(o, user) && ["started","hold"].includes(taskState(o))
        && /^[0-9a-f-]{36}$/.test(o.orderId));
    }
    q("#ops-export").onclick = () => {
      const jobs = matchable();
      if (!jobs.length) return message("没有需要回填的工单。");
      if (jobs.length > 200) return message("请先处理部分待回填单，单次最多可导出 200 笔。", true);
      const text = "\uFEFF工单号,渠道单号\r\n" + jobs.slice(0,200).map(o => o.orderId + "," + (o.execution.receipt || "")).join("\r\n");
      const url = win.URL.createObjectURL(new win.Blob([text], { type: "text/csv;charset=utf-8" }));
      const a = el("a"); a.download = "FrameAI-receipts.csv"; a.href = url; a.click();
      win.setTimeout(() => win.URL.revokeObjectURL(url), 1000);
    };
    q("#ops-file").onchange = async (e) => {
      const f = e.target.files[0], version = ++fileVersion;
      e.target.value = "";
      if (!f) return;
      suggested.clear();
      draw();
      try {
        if (f.size > 32768 || !/\.csv$/i.test(f.name)) throw new Error("请选择 32 KB 以内的 CSV 文件。");
        const text = await f.text();
        if (!surface.isConnected || version !== fileVersion) return;
        suggested = matchReceipts(text, items, user);
        q("#ops-matched").textContent = "匹配 " + suggested.size + " 笔。打开对应工单，核实后保存。";
        if (suggested.size) { last = ""; choose(suggested.keys().next().value); }
      } catch (error) {
        if (surface.isConnected && version === fileVersion) q("#ops-matched").textContent = error.message;
      }
    };
    q("#ops-clear").onclick = () => {
      fileVersion++;
      suggested.clear();
      last = "";
      q("#ops-matched").textContent = "";
      draw();
    };
    function draw() {
      if (!user || !surface.isConnected) return;
      const jobs = ordered();
      for (const [id, s] of suggested) {
        if (!items.some(o => o.orderId === id && isJob(o) && canWork(o,user) && o.execution?.revision === s.revision))
          suggested.delete(id);
      }
      const count = group => jobs.filter(o => deskPriority(o,user)[0] === group).length;
      const amount = jobs.filter(attention).length;
      if (!jobs.length) { lane = "open"; input.value = ""; }
      surface.classList.toggle("ops-clear", !jobs.length);
      q("#ops-summary").textContent = amount ? count("ready") + " 笔待接 · " + count("mine") + " 笔在办 · " + count("issue") + " 笔异常" : "当前没有待办充值";
      q("#ops-hint").textContent = amount ? "优先处理异常与在办工单" : "平台确认到账后自动入队";
      q("#ops-next").hidden = !amount;
      q("#ops-batch").hidden = !matchable().length;
      const calls = items.filter(o => o.supportRequested || (!terminal(o) && (!o.fulfillment || manualJob(o) || o.paymentState === "review" || o.stage === "reported"))).length +
        q("#consultations").querySelectorAll(".consultation").length;
      const ordersTab = q('[data-view-to="orders"]');
      let countTag = ordersTab.querySelector("b");
      if (!countTag) { countTag = el("b"); ordersTab.append(countTag); }
      countTag.textContent = calls ? String(calls) : "";
      countTag.hidden = !calls;
      const matches = (o, group) => group === "open" ? !terminal(o) : deskPriority(o,user)[0] === group;
      for (const b of q(".ops-tabs").children) {
        b.querySelector("b").textContent = jobs.filter(o=>matches(o,b.dataset.lane)).length;
        b.setAttribute("aria-pressed", String(lane === b.dataset.lane));
      }
      const needle = input.value.trim().toLowerCase();
      const visible = jobs.filter(o => matches(o,lane) &&
        [o.orderId, o.email, specFor(o), o.execution?.receipt, ...(canWork(o,user) ?
          [o.handoff?.email, o.redemption?.supplyRef, o.redemption?.reference] : [])].join(" ").toLowerCase().includes(needle));
      const held = pinned && jobs.find(o => o.orderId === active);
      if (!held) pinned = false;
      if (held && !visible.includes(held)) visible.unshift(held);
      const current = held || visible[0];
      for (const item of surface.querySelectorAll(".guide-grid article"))
        item.classList.toggle("current", !!current?.service.startsWith(item.dataset.product + "-"));
      active = current?.orderId || null;
      const key = JSON.stringify([active, visible.map(o => [o.orderId,o.service,o.stage,o.price,o.accountTarget,o.handoffRequired,o.handoff?.revision,
        o.supportRequested,o.operator,o.execution?.revision,o.paymentState,o.fulfillment?.claimState,suggested.has(o.orderId)])]);
      if (cardsKey !== key) {
        cardsKey = key;
        const scroll = list.scrollTop;
        list.replaceChildren();
        for (const o of visible) {
          const [,tag,tone] = deskPriority(o, user);
          const b = btn("", () => {
            active = o.orderId;
            pinned = true;
            draw();
            if (win.matchMedia?.("(max-width: 780px)").matches) ticket.scrollIntoView?.({block:"start"});
          }, "ops-row");
          b.setAttribute("aria-pressed", String(active === o.orderId));
          const time = new Date(o.createdAt * 1000).toLocaleString("zh-CN", {month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"});
          b.append(line(el("strong",products.get(o.service)),el("b",money(o.price))),
            line(el("span", [regions.get(o.fulfillment.region), purposes[o.fulfillment.purpose]].filter(Boolean).join(" · ")),el("time",time)),
            line(badge(suggested.has(o.orderId) ? "回执待确认" : tag,tone), el("small", (o.supportRequested ? "客户求助 · " : "") + "#" + o.orderId.slice(0,8))));
          list.append(b);
        }
        if (!visible.length) list.append(el("p", needle ? "没有匹配的工单" : "此队列已清空", "ops-empty"));
        list.scrollTop = scroll;
      }
      const fingerprint = JSON.stringify([current, suggested.get(active), jobs.length === 0, lane, needle && !current]);
      if (fingerprint === last) return;
      last = fingerprint;
      ticket.replaceChildren();
      ticket.dataset.state = current ? taskState(current) : "empty";
      if (current?.redemption) ticket.dataset.redemption = current.redemption.phase;
      else delete ticket.dataset.redemption;
      if (!current) {
        const empty = el("div",undefined,"ops-empty");
        empty.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 26l6-15h24l6 15v11H6zM6 26h12l3 4h6l3-4h12M19 19l4 4 7-7"/></svg>';
        empty.append(el("h2", needle ? "没有匹配结果" : lane !== "open" ? "该队列暂无工单" : "暂无待办充值"),
          el("p", needle ? "试试完整单号或联系邮箱。" : lane !== "open" ? "可以切换到其他队列。" : "平台确认到账后，会员订单会自动出现在这里。"));
        if (lane !== "open" || needle) empty.append(btn("返回待办", next,"primary"));
        ticket.append(empty);
        return;
      }
      renderTask(current);
    }
    function renderTask(o, target = ticket) {
      const embedded = target !== ticket;
      if (embedded ? !manualJob(o) : !isJob(o)) return;
      const prefix = embedded ? "manual-" : "ops-";
      const state = taskState(o), x = o.execution, own = canWork(o,user);
      const handoff = o.handoffRequired ? o.handoff : null;
      const redemption = o.redemption;
      const targetEmail = own ? handoff?.email : null;
      const subscription = subscriptionLabels[handoff?.subscription] || "待核实";
      const [,tag,tone] = deskPriority(o,user);
      const f = o.fulfillment, same = o.accountTarget === "same";
      const done = o.stage === "done";
      const top = line(badge(tag,tone));
      if (!embedded) top.append(btn(o.supportRequested ? "处理客户求助 →" : "订单详情 →", () => showOrder(o),"ops-link"));
      const product = el("div",undefined,"ops-product");
      const img = el("img");
      img.alt = "";
      img.src = "/art/" + ({chatgpt:"chatgpt",claude:"claude",google:"google"}[o.service.split("-")[0]] || "tools") + ".webp";
      const title = el("div");
      title.append(el("h2",products.get(o.service)),el("p",[regions.get(f.region),purposes[f.purpose],embedded ? "人工核销" : "已到账"].filter(Boolean).join(" · ")));
      product.append(img, title, el("strong",money(o.price)));
      const steps = el("ol",undefined,"ops-steps");
      const index = done ? 4 : state === "submitted" && x.receipt ? 3 : ["started","hold","submitted"].includes(state) ? 2 : o.stage === "processing" ? 1 : 0;
      ["接单","核对账号","渠道办理","交付"].forEach((label,i)=>{
        const li = el("li",label,i < index ? "done" : "");
        if (i === index) li.setAttribute("aria-current","step");
        steps.append(li);
      });
      const facts = el("div",undefined,"ops-facts");
      function fact(label,value,copyValue) {
        const n = el("div");
        n.append(el("small",label),el("strong",value));
        if (copyValue) n.append(copy("复制",copyValue));
        facts.append(n);
      }
      if (handoff) {
        fact("办理账号" + (targetEmail ? "" : " · 已隐藏"), targetEmail || handoff.emailHint, targetEmail);
        fact("顾客填写的订阅情况", subscription);
        if (!handoff.same) fact("联系邮箱 · 仅供联系",o.email,o.email);
      } else {
        fact(o.handoffRequired ? "联系邮箱 · 仅供联系" : same ? "客户选用的下单邮箱" :
          x?.channel ? "联系邮箱 · 另行核对" : "联系邮箱 · 需另核对账号",o.email,o.email);
      }
      fact("经办人", o.operator || (o.stage === "processing" ? "待管理员接管" : "未接单"));
      if (x?.legacy && !done) fact("历史工单","先核查原交易");
      if (x?.channel) fact("办理方式",channelNames[x.channel] || "历史记录");
      if (x?.receipt) fact("渠道单号",x.receipt,x.receipt);
      if (own && redemption?.supplyRef) fact("渠道发起单号",redemption.supplyRef,redemption.supplyRef);
      if (own && redemption?.deferredRef) fact("出单方式","顾客兑换后出单");
      const pane = el("section",undefined,"ops-action");
      pane.dataset.tone = tone;
      const tools = el("div",undefined,"ops-tools");
      const tip = (heading,desc) => pane.append(el("h3",heading),el("p",desc));
      const action = (name,label,explain,extra=()=>({}),cls="primary") => {
        const b = btn(label, () => {
          if (busy || pending || !b.isConnected || o.orderId !== (embedded ? selected : active)) return;
          const current = items.find(item => item.orderId === o.orderId);
          if (!current || (embedded ? !manualJob(current) : !isJob(current))) return;
          if (current.execution?.revision !== x?.revision) return;
          const body = { orderId:o.orderId, action:name, ...(name === "confirmed" ? {} : {revision:x?.revision}), ...extra() };
          if (!embedded) pinned = true;
          confirm("manage",body,explain + "\n" + specFor(o) + " · " + money(o.price) +
            (handoff ? "\n办理账号 " + handoff.emailHint + " · " + subscription : "") +
            (body.supplyRef ? "\n渠道发起单号 " + body.supplyRef : "") +
            "\n工单 " + o.orderId + (body.receipt || x?.receipt ? "\n渠道单号 " + (body.receipt || x.receipt) : ""));
        },cls);
        b.dataset.op = name;
        tools.append(b);
        return b;
      };
      target.append(top,product,steps,facts,pane);
      const contactText = needsTarget(o) ? handoffPrompt(o) : "您好，您购买的 " + specFor(o) + " 已收款。请核对本人账号、订阅状态和账单地区。" +
        (o.accountTarget ? "如需本人操作，我们会与您确认。" : "请在 FrameAI「我的订单」选择办理账号。") +
        "请勿发送密码、验证码或登录信息。";
      if (done) {
        tip("充值已交付", "原订单已同步完成状态。");
        if (ordered().some(attention)) tools.append(btn("处理下一笔",next,"primary"));
      } else if (o.stage === "paid") {
        if (needsTarget(o)) tip("等待顾客补充资料", "可先接单。顾客在原订单提交办理账号后，这里会自动更新。");
        else if (handoff) tip("顾客已提交资料", "接单后查看办理账号，核对现有订阅、套餐和适用地区。");
        else tip("可以接单",same ? "顾客已选下单邮箱。接单后核对套餐、地区与本人授权。" :
          "接单后先联系客户确认办理账号。联系邮箱不能直接当作充值账号。");
        action("confirmed","接单办理","由你负责这笔充值？接单后，同事可以看到经办人。");
      } else if (!x) {
        tip("正在核对执行记录","缺少有效的执行记录。请刷新工作台，核实结果前勿重复充值。");
      } else if (!own) {
        tip(o.operator ? o.operator + " 正在办理" : "需要管理员接管","接管前请联系原经办人，确认当前办理情况，避免重复充值。");
        if (user.role === "admin") action("takeover","接管工单","已与原经办人核实并停止原操作？本次接管会保留原执行记录。",()=>({expectedOperator:o.operator ?? null}));
      } else if (state === "ready" && o.handoffRequired && !targetEmail) {
        if (needsTarget(o)) {
          tip("等待顾客提交办理账号","请顾客打开「我的订单」，填写账号和订阅情况。提交后本页自动更新。");
          tools.append(copy("复制填写指引",contactText));
        } else {
          tip("请刷新办理资料","暂时无法核对办理账号。请刷新并核实经办人，勿使用联系邮箱代替。");
        }
        if (ordered().some(j => j.orderId !== o.orderId && attention(j) && !needsTarget(j)))
          tools.append(btn("处理下一笔",next,"primary"));
      } else if (state === "ready") {
        if (needsReview(o)) tip("先核对原订阅","顾客仍有订阅或状态不明。请核对有效期、升级或续费条件。核实前不要重复购买。");
        else if (handoff) {
          const guide = channelGuide.find(([key])=>o.service.startsWith(key + "-"));
          tip("核对办理条件", guide?.[2] || "请由顾客本人完成渠道授权，核对账号、套餐与账单地区。");
        }
        else tip(same ? "核对办理账号与地区" : "先向顾客核实办理账号",
          same ? "客户已选下单邮箱。请确认实际账号符合本次办理条件。" : "请用联系邮箱核对目标账号。登录和授权由用户本人完成。");
        const route = el("label","办理方式");
        const select = el("select"); select.id = prefix + "channel";
        for (const [id,label] of Object.entries(channelNames)) {
          if (id === "partner" && needsReview(o)) continue;
          const opt = el("option",label); opt.value = id; select.append(opt);
        }
        route.append(select);
        const check = el("label",undefined,"ops-check");
        const verified = el("input"); verified.type="checkbox"; verified.id = prefix + "verified";
        check.append(verified,el("span",handoff ? "已核对办理账号、套餐与适用地区，渠道支持本人办理" : "已向客户核对本人账号、授权、套餐及适用地区"));
        pane.append(route,check);
        const go = action("prepare","生成办理单","核对无误并锁定这笔办理单？这一步不会向渠道下单。",()=>({verified:verified.checked,channel:select.value}));
        go.disabled = true;
        verified.onchange = () => { go.disabled = !verified.checked; };
        select.onchange = () => { verified.checked = false; go.disabled = true; };
        tools.append(copy("复制核对话术",handoff ? "您好，请确认 " + handoff.emailHint + " 的订阅情况，以及 " +
          specFor(o) + " 是否正确。如需更正，请在原订单内修改。登录或验证请本人完成，切勿分享登录凭据。" : contactText));
      } else if (redemption && state === "hold" && !x.receipt) {
        tip("先查原单，再继续", "确认授权和渠道办理进度，排除异常后从暂停处继续。已关联的发起单会保留，请勿重复下单。");
        action("resume","恢复办理","已查清原单并排除异常，继续这笔办理？");
      } else if (state === "started" && redemption?.phase === "reserve") {
        tip("在渠道发起本人办理", "按本单规格发起一次本人授权或自助兑换。若渠道要求客服代收登录凭据，请暂停办理。");
        const field = el("label","渠道发起单号");
        const supply = el("input");
        supply.id = prefix + "supply-ref";
        supply.autocomplete = "off";
        supply.spellcheck = false;
        supply.placeholder = "6–32 位业务编号，至少含一位数字";
        field.append(supply);
        pane.append(field,el("small","仅填可查单的业务编号。请勿粘贴兑换码、卡号、链接或账号凭据。"));
        const bind = action("reserve","关联渠道原单","确认发起单与本次办理一致？关联后将锁定发起单号。",
          () => ({supplyRef:supply.value.trim()}));
        const deferred = action("reserve","兑换后才出单号","确认渠道已经发起，且顾客兑换后才生成业务单号？请保留渠道原记录，核验时需逐项比对。",
          () => ({supplyRef:null,verified:true}),"secondary");
        deferred.dataset.op = "defer-reference";
        supply.oninput = () => {
          const value = supply.value.trim();
          deferred.disabled = !!value;
          bind.disabled = !serialPattern.test(value) || /cdk[-_]|zc[-_]|jwt/i.test(value) ||
            /^[A-Za-z0-9]{4,8}(?:-[A-Za-z0-9]{4,8}){2,}$/.test(value) ||
            value.replaceAll("-","").toLowerCase() === o.orderId.replaceAll("-","").toLowerCase();
          supply.setAttribute("aria-invalid",String(!!value && bind.disabled));
        };
        supply.oninput();
      } else if (state === "started" && ["reserved","sent"].includes(redemption?.phase)) {
        const waiting = redemption.phase === "sent";
        const note = "您好，您购买的 " + specFor(o) + " 已进入办理。请核实本单的渠道通知，在自己的设备上完成授权或兑换。" +
          "完成后请回到 FrameAI「我的订单」尾号 " + o.orderId.slice(-6) +
          "，填写渠道结果页的业务单号。不要发送任何密码、验证码或登录凭据。\nhttps://ai.thelinkfx.com/?orders=1";
        if (waiting) {
          tip("等待顾客回填", "顾客本人完成操作并回填业务单号后，本页会提醒你核查原单。未收到通知时请核对联系邮箱，勿重复发起。");
        } else {
          tip("通知顾客本人操作", "通过渠道发送本人操作邀请，并用下单联系邮箱告知顾客如何回填。下方按钮仅记录已通知，不会自动发送邮件。");
          const check = el("label",undefined,"ops-check");
          const sent = el("input"); sent.type = "checkbox"; sent.id = prefix + "sent";
          check.append(sent,el("span","已核对收件人，并发出本单的本人操作指引"));
          pane.append(check);
          const record = action("sent","已通知，开放回填","确认顾客已获本人操作指引？原订单将开放业务单号回填。");
          sent.onchange = () => { record.disabled = !sent.checked || !(redemption.supplyRef || redemption.deferredRef); };
          sent.onchange();
        }
        tools.append(copy("复制联系邮箱",o.email),copy("复制回填指引",note));
      } else if (state === "submitted" && x.receipt) {
        tip("核查会员是否到账","已登记原渠道单号。请核实客户对应套餐已经生效，再确认交付。");
        const entitlement = el("input");
        const deliver = action("done","已到账，完成交付","确认已核实权益实际到账？提交后，顾客会看到已完成。",
          () => handoff ? {verified:entitlement.checked} : {});
        if (handoff) {
          const check = el("label",undefined,"ops-check");
          entitlement.type = "checkbox";
          entitlement.id = prefix + "entitlement";
          entitlement.onchange = () => { deliver.disabled = !entitlement.checked || !targetEmail; };
          entitlement.onchange();
          check.append(entitlement,el("span","已核对渠道最终结果，并确认该账号的会员权益已生效"));
          pane.append(check);
        }
        tools.append(copy("复制验收话术","您好，您的 " + specFor(o) + " 已提交办理。请在本人账号查看订阅是否生效，如未到账请回复此消息。"));
      } else if (["started","hold","submitted"].includes(state)) {
        const reconcile = state !== "started";
        const hints = {
          balance: "先核查原交易是否扣款，联系管理员处理余额。请勿重复提交。",
          account: "请与顾客核对目标账号并查看原交易。请勿索取登录信息。",
          region: "请核对原账号适用地区与订单规格，不匹配时联系客户处理。",
          rejected: "核实渠道的拒绝原因及扣款结果。未受理时不能确认交付。",
        };
        if (redemption) {
          tip("核对渠道原单", (redemption.deferredRef ? "在渠道后台查找本次兑换记录，" : "请按发起单号查询渠道后台，") +
            "核对顾客、套餐、授权与受理结果。只录入渠道实际返回的业务单号，若不一致，请联系顾客更正。");
          pane.append(el("div","顾客回填 · 待核实　" + (redemption.reference || "待更新"),"ops-returned-ref"));
        } else tip(reconcile ? "核对原渠道记录" : "办理单已锁定",
          reconcile ? hints[x.reason] || "只查询原交易。核实已受理后登记原渠道单号，不要再次发起充值。" :
          "在有权限的渠道人工办理一次，再把渠道单号填回这里。生成办理单不会自动充值。");
        const packet = specFor(o) + (handoff ? "\n办理账号 " + handoff.emailHint + " · 顾客填写 " + subscription : "") +
          "\n工单号 " + o.orderId;
        if (!reconcile && !redemption) pane.append(el("div",packet,"ops-handoff"), copy("复制办理单",packet));
        const field = el("label",reconcile ? "原渠道单号" : "渠道单号");
        const serial = el("input");
        serial.id = prefix + "receipt";
        serial.autocomplete = "off";
        serial.spellcheck = false;
        serial.placeholder = "6–32 位业务编号，至少含一位数字";
        const match = embedded || redemption ? null : suggested.get(o.orderId);
        if (match) {
          serial.value = match.receipt;
          pane.append(badge("已匹配回执 · 请核实","blue"));
        }
        field.append(serial);
        pane.append(field,el("small","仅填业务单号。勿填卡号、验证码或登录凭据。"));
        const matched = el("input");
        if (redemption) {
          const check = el("label",undefined,"ops-check");
          matched.type = "checkbox"; matched.id = prefix + "matched-ref";
          check.append(matched,el("span","已独立核对渠道原记录与业务单，账号及套餐一致，渠道已受理"));
          pane.append(check);
        }
        const save = action("submitted",reconcile ? "已核实原单，恢复验收" : "登记受理回执",
          reconcile ? "确认已核实原交易受理，且异常已排除？" : "确认渠道已受理此单？登记回执后，仍需核实权益到账。",
          ()=>({receipt:serial.value.trim(), ...(redemption ? {verified:matched.checked} : {})}));
        matched.onchange = serial.oninput = () => {
          const value = serial.value.trim();
          const invalid = !serialPattern.test(value) || !!(x.receipt && value !== x.receipt) ||
            !!(redemption && (!(redemption.supplyRef || redemption.deferredRef) || value.toUpperCase() !== redemption.reference?.toUpperCase()));
          save.disabled = invalid || !!(redemption && !matched.checked);
          serial.setAttribute("aria-invalid",String(!!value && invalid));
        };
        serial.oninput();
      }
      pane.append(tools);
      if (own && redemption && !done && o.service.startsWith("chatgpt-")) {
        const help = el("div",undefined,"ops-channel");
        for (const [label,url] of [["打开 Zovo 办理台 ↗","https://zovocard.com/developer/gpt-direct"],
            ["发码及查单说明 ↗","https://help.zovocard.com/zhcn/help/cdk/"]]) {
          const link = el("a",label);
          link.href = url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          help.append(link);
        }
        pane.append(help);
      }
      if (own && ["started","submitted"].includes(state)) {
        const problem = el("details",undefined,"ops-more");
        problem.append(el("summary","遇到问题，暂停办理"));
        const reason = el("select"); reason.id = prefix + "reason";
        reason.setAttribute("aria-label","异常原因");
        for (const [id,name] of Object.entries(reasonNames)) {
          const opt = el("option",name); opt.value=id; reason.append(opt);
        }
        const hold = action("hold","暂停并查原单","暂停办理并保留原交易，核实前不再充值？",()=>({reason:reason.value}),"ops-warn");
        problem.append(reason,hold);
        target.append(problem);
      }
      target.append(line(el("small","工单 " + o.orderId),copy("复制单号",o.orderId)));
    }
    ticket.addEventListener("input", () => { pinned = true; });
    ticket.addEventListener("focusin", () => { pinned = true; });
    view("desk");
    return {
      view, choose, draw,
      manual(o, container) { renderTask(o, container); },
      closePrices: () => view(previousView),
      sync: (ok) => {
        synced.dataset.offline = String(!ok);
        synced.textContent = ok ? "已同步 · " + new Date().toLocaleTimeString("zh-CN") : "同步中断 · 请刷新";
        if (ok) draw();
      },
      restore: () => {
        for (const prefix of ["ops", "manual"]) {
          q("#" + prefix + "-verified")?.onchange();
          q("#" + prefix + "-entitlement")?.onchange();
          q("#" + prefix + "-supply-ref")?.oninput();
          q("#" + prefix + "-sent")?.onchange();
          q("#" + prefix + "-receipt")?.oninput();
        }
      },
    };
  }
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
    if (r.status === 429 && endpoint === "manage" && body.action === "recheck")
      throw new Error("查单请求过于频繁，稍后可在原单重查。收款确认后会自动更新。");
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
  function message(text, error = false, scope = "") {
    if (dead || text === staleMessage) return;
    const n = q("#message");
    if (n) {
      n.textContent = text;
      n.dataset.scope = scope;
      n.hidden = !text;
      n.classList.toggle("error", error);
    }
  }
  function stop() {
    if (timer) win.clearInterval(timer);
    win.clearTimeout(checkTimer);
    rechecks.clear();
    timer = null;
    baseline = false;
    notices = 0;
    doc.title = "客服工作台 · FrameAI";
  }
  function resetIdentity() {
    identity.replaceChildren();
  }
  function clearAccess() {
    desk = null;
    delete root.dataset.view;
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
    pricing = null;
    legacyRevision = null;
    pricingDirty = false;
    pricingEdit++;
    pricingLoad++;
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
  function auth(mode = win.location.hash === "#activate" ? "register" : "login") {
    resetIdentity();
    root.innerHTML = `<section class="panel auth"><div class="tabs" role="tablist" aria-label="账号操作"><button type="button" data-mode="login" role="tab">已有账号登录</button><button type="button" data-mode="register" role="tab">凭邀请开通</button></div><h1></h1><p id="auth-help" class="muted"></p><div id="message" class="notice" role="status" hidden></div><form id="auth-form"><label for="auth-username">用户名<input id="auth-username" name="username" required minlength="4" maxlength="32" pattern="[A-Za-z0-9_\\-]{4,32}" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="username-help"></label><p id="username-help" class="note">4–32 位字母、数字、下划线或连字符。登录使用用户名，工作邮箱仅用于联系。</p><label for="auth-password">密码</label><div class="password-field"><input id="auth-password" name="password" type="password" required minlength="10" maxlength="96" aria-describedby="password-help"><button id="password-toggle" type="button" aria-controls="auth-password" aria-pressed="false">显示密码</button></div><p id="password-help" class="note">10–96 个字符。请使用独立密码。</p><div id="register-fields"><label>工作邮箱（联系用）<input name="email" type="email" maxlength="254" autocomplete="email" autocapitalize="none" spellcheck="false"></label><label>邀请码<input name="invite" type="password" maxlength="256" autocomplete="off" autocapitalize="none" spellcheck="false"></label><p class="note">向管理员领取有效邀请，私下粘贴到此处。邀请不会通过网址读取。</p></div><button class="primary" type="submit"></button></form><p class="footer-note">仅限获邀客服与管理员。忘记用户名、密码或邀请失效，请联系管理员核验身份后处理。</p><a href="/">客户查单：返回官网</a></section>`;
    q("h1").textContent = mode === "register" ? "首次使用，凭邀请开通" : "登录工作台";
    q("#auth-help").textContent = mode === "register"
      ? "填写邀请并设置自己的用户名和密码，开通后即可登录。"
      : "管理员和客服使用已开通的用户名、密码登录，可重复使用，无需再次填写邀请码。新客服凭邀请首次开通。";
    q("#register-fields").hidden = mode !== "register";
    for (const input of q("#register-fields").querySelectorAll("input")) {
      input.required = mode === "register";
      input.disabled = mode !== "register";
    }
    q("[name=password]").autocomplete = mode === "register" ? "new-password" : "current-password";
    q("[type=submit]").textContent = mode === "register" ? "凭邀请开通" : "登录工作台";
    q("#password-toggle").addEventListener("click", () => {
      const show = q("[name=password]").type === "password";
      q("[name=password]").type = show ? "text" : "password";
      q("#password-toggle").textContent = show ? "隐藏密码" : "显示密码";
      q("#password-toggle").setAttribute("aria-pressed", String(show));
    });
    for (const b of root.querySelectorAll("[data-mode]")) {
      b.setAttribute("aria-selected", String(b.dataset.mode === mode));
      b.addEventListener("click", () => { if (!busy) auth(b.dataset.mode); });
    }
    q("#auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (busy || !e.currentTarget.reportValidity()) return;
      busy = true;
      const button = q("[type=submit]");
      button.disabled = true;
      const form = e.currentTarget,
        body = {
          username: form.elements.username.value.trim(),
          password: form.elements.password.value,
        };
      if (mode === "register") {
        body.email = form.elements.email.value.trim();
        body.invite = form.elements.invite.value.trim();
      }
      try {
        const data = await api(mode, body);
        form.reset();
        await enter(data);
      } catch (err) {
        message(err.message, true);
      } finally {
        form.elements.password.value = "";
        form.elements.invite.value = "";
        if (form.isConnected) {
          form.elements.password.type = "password";
          q("#password-toggle").textContent = "显示密码";
          q("#password-toggle").setAttribute("aria-pressed", "false");
        }
        busy = false;
        button.disabled = false;
      }
    });
  }
  function activationHash() {
    if (!user && !busy && win.location.hash === "#activate") auth("register");
  }
  win.addEventListener("hashchange", activationHash);
  async function enter(data) {
    generation++;
    user = data.user;
    if (!user) {
      auth();
      return;
    }
    if (!["staff", "admin"].includes(user.role)) {
      root.innerHTML =
        '<section class="panel auth"><h1>需要客服权限</h1><p>当前账号未获客服或管理员权限。客户可返回官网查看自己的订单；工作人员请联系管理员核对邀请与权限，再退出并使用已开通的工作账号登录。</p><a href="/">返回官网查单</a><div id="message" role="status" class="notice" hidden></div></section>';
      renderIdentity();
      return;
    }
    root.innerHTML = `<section class="intro"><div><h1>订单工作台</h1><p class="muted">核对收款，及时人工充值与交付。</p></div><div class="tools"><button id="notifications">开启系统提醒</button><button id="refresh">刷新订单</button></div></section><div id="message" class="notice" role="status" hidden></div><div id="alerts" class="notice" role="status" hidden></div><p class="note" id="poll-note">请保留此页面。每 15 秒检查新订单、客服请求与付款上报；页面关闭后不会通知。</p><div class="workspace"><section class="panel"><div class="filters"><input id="search" type="search" aria-label="搜索订单" placeholder="搜索订单号、商品或邮箱"><select id="filter" aria-label="订单筛选"><option value="todo">全部待办</option><option value="reported">付款待核对</option><option value="support">客服请求</option><option value="pending">待确认</option><option value="paid">已收款 · 待办理</option><option value="processing">办理中</option><option value="all">全部历史</option></select></div><div class="table-wrap"><table><thead><tr><th>订单 / 商品</th><th>进度</th><th>创建时间</th><th>金额</th></tr></thead><tbody id="orders"></tbody></table></div><p id="empty" class="empty" hidden>这里暂时没有订单。</p><p id="count" class="count"></p></section><aside id="detail" class="panel detail" aria-label="订单详情"><p class="empty">选择一笔订单查看详情</p></aside></div><details id="settings" class="panel settings" hidden><summary>管理设置</summary><div class="settings-grid"><form id="price-form"><h3>未来订单价格</h3><label>商品<select name="service"></select></label><label>售价（元）<input name="price" type="number" min="1" step="1" placeholder="留空恢复询价"></label><p id="current-price" class="note"></p><button type="submit">保存价格</button></form><form id="contact-form"><h3>全局人工联系方式</h3><label>客服微信<input name="wechat" maxlength="64" autocomplete="off"></label><label>客服邮箱<input name="email" type="email" maxlength="254"></label><p class="note">允许留空。客户可在订单页查看。</p><button type="submit">保存联系方式</button></form><form id="invite-form"><h3>邀请客服</h3><p class="note">生成后通过可信渠道私下交给同事。请勿公开邀请码。</p><button type="submit">生成客服邀请码</button><output id="invite-result"></output></form></div></details><dialog class="confirmation" aria-labelledby="confirm-title"><h2 id="confirm-title">确认操作</h2><p id="confirm-copy"></p><div class="tools"><button id="confirm-cancel">返回检查</button><button id="confirm-yes" class="primary">确认执行</button></div></dialog>`;
    q(".intro .muted").textContent = ["alipay", "zpay"].includes(
      data.checkoutMode,
    )
      ? "支付宝自动收款 · 新会员订单核账后自动进入人工办理队列"
      : "网站收款方式 · 人工发送收款链接与核销";
    const consultations = el("section", undefined, "panel consultations");
    consultations.innerHTML =
      '<h2>售前回访</h2><p class="note">仅记录咨询意向；请通过邮箱人工联系，不涉及订单付款。</p><div id="consultations"></div>';
    q(".workspace").before(consultations);
    const queuePanel = el("section", undefined, "panel recharge-queue");
    queuePanel.setAttribute("aria-labelledby", "queue-title");
    queuePanel.innerHTML = '<div class="queue-heading"><div><h2 id="queue-title">收款与充值</h2><p class="note">核对到账后接单，交付后确认完成。</p></div></div><div class="queue-filters" role="group" aria-label="收款与充值快捷筛选"><button type="button" data-queue="reported"><span>查账</span><strong data-queue-count="reported">0 笔</strong><small>付款上报 / 支付待查</small></button><button type="button" id="recharge-todo" data-queue="paid"><span>已收款 · 待办理</span><strong data-queue-count="paid">0 笔</strong><small>核对商品后领取办理</small></button><button type="button" data-queue="processing"><span>办理中</span><strong data-queue-count="processing">0 笔</strong><small>含渠道待确认和异常</small></button><button type="button" data-queue="done"><span>已完成</span><strong data-queue-count="done">0 笔</strong><small>交付已确认</small></button></div><p id="queue-hint" class="note queue-hint" role="status"></p>';
    consultations.before(queuePanel);
    const completeOption = el("option", "已完成");
    completeOption.value = "done";
    q('#filter option[value="all"]').before(completeOption);
    q('#filter option[value="reported"]').textContent = "查账 / 付款待核对";
    for (const button of queuePanel.querySelectorAll("[data-queue]")) {
      button.addEventListener("click", () => {
        filter = button.dataset.queue;
        search = "";
        q("#filter").value = filter;
        q("#search").value = "";
        renderList();
      });
    }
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
      if (task.reloadPricing) { await loadPricing(true); return; }
      if (["price", "offer"].includes(task.endpoint) && task.body.action !== "savePricing" && pricingDirty) {
        message("定价草稿尚未保存，请先完成定价编辑再重新确认此操作。", true);
        return;
      }
      if (task.pricingEdit !== undefined && task.pricingEdit !== pricingEdit) {
        message("定价草稿已变化，请重新检查并保存。", true);
        return;
      }
      await mutate(task.endpoint, task.body, task.success);
      if (task.body.action === "confirmed" && items.some(o => o.orderId === task.body.orderId && isJob(o)))
        desk?.choose(task.body.orderId);
    });
    if (user.role === "admin") setupSettings(data.contact);
    desk = setupDesk();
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
    const profile = el("details", undefined, "profile");
    profile.append(el("summary", "个人资料"));
    const details = el("dl");
    for (const [key, value] of [
      ["用户名", user.username],
      ["角色", user.role === "admin" ? "管理员" : user.role === "staff" ? "客服" : "客户"],
      ["工作邮箱", typeof user.email === "string" && user.email ? user.email : "未提供"],
    ]) details.append(el("dt", key), el("dd", value));
    profile.append(details);
    identity.append(profile);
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
    if (endpoint === "manage" && body.action === "recheck") {
      const now = Date.now();
      if (rechecks.get(body.orderId) > now) return;
      rechecks.set(body.orderId, now + 30000);
    }
    busy = true;
    for (const b of root.querySelectorAll("button")) b.disabled = true;
    for (const input of root.querySelectorAll("#pricing-panel input, #pricing-panel select")) input.disabled = true;
    try {
      if (["price", "offer"].includes(endpoint)) catalogVersion++;
      const result = await api(endpoint, body);
      if (endpoint === "price" && body.action === "savePricing") {
        acceptPricing(result);
        pricingDirty = false;
        renderPricing();
      }
      if (endpoint === "manage" && body.action === "recheck") {
        success = result.verified
          ? "支付服务已确认收款，订单已核销。"
          : "暂时没有查到成功支付记录。请勿重复收款。";
      }
      if (endpoint === "manage" && deliveryActions.has(body.action)) {
        success = {
          prepare: "办理单已锁定。请在渠道人工办理，保留业务单号。",
          reserve: body.supplyRef ? "已关联原单。请通过渠道通知顾客本人操作。" : "已记录兑换后出单。请通知顾客本人操作。",
          sent: "原订单已开放业务单号回填。",
          resume: "已恢复原单，继续办理前请核对进度。",
          confirmed: "已接单。请核对经办人和商品后办理。",
          takeover: "已接管。先和原经办人核对进度，避免重复办理。",
          submitted: "已记录提交，请核对原渠道结果。",
          hold: "本单已标记异常，保留经办人和原单。",
          done: "已确认交付，客户订单已同步。",
        }[body.action];
      }
      if (["price", "offer"].includes(endpoint)) {
        if (pricing && body.action !== "savePricing") await loadPricing();
        else await loadCatalog(body.action === "savePricing" ? result.revision : undefined);
      }
      if (endpoint === "contact") {
        currentContact = { ...body };
        renderContact();
      }
      if (endpoint === "manage" && body.orderId === selected) dirty = false;
      if ((await refresh(endpoint === "manage")) === false && endpoint === "manage") {
        message("操作已保存，进度刷新失败。请先刷新订单，不要重复办理。", true);
        return;
      }
      message(success, false, body.action === "recheck" ? "recheck" : "");
    } catch (e) {
      const updatingWork = endpoint === "manage" && deliveryActions.has(body.action);
      if (updatingWork && !dead && user) await refresh(true);
      message(e.message + (updatingWork && user ? " 请核实经办人与当前状态，勿重复提交充值。" : ""), true,
        body.action === "recheck" ? "recheck" : "");
    } finally {
      busy = false;
      for (const b of root.querySelectorAll("button")) b.disabled = false;
      desk?.restore();
      recheckStatus();
      for (const input of root.querySelectorAll("#pricing-panel input, #pricing-panel select")) input.disabled = false;
    }
  }
  async function refresh(force = false) {
    if (dead || (!force && refreshing) || !user || !["staff", "admin"].includes(user.role))
      return;
    refreshing = true;
    const version = generation,
      token = ++refreshToken;
    try {
      const data = await api("queue");
      if (dead || version !== generation || token !== refreshToken) return;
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
            typeof o.supportRequested === "boolean" &&
            (o.operator == null || typeof o.operator === "string") &&
            (o.workState === undefined || Object.hasOwn(workLabels, o.workState)) &&
            validFulfillment(o.fulfillment, o.price),
        )
      )
        throw new Error("订单数据异常，请刷新重试。");
      const events = [],
        nextSeen = new Set();
      for (const o of data.items) {
        // A gateway order awaiting payment is not a task. Explicit requests for
        // support and incoming legacy orders still belong in the service inbox.
        const keys = automatic(o) && o.fulfillment && !settled(o) ? [] : [o.orderId + ":new"];
        let paidAlert = false;
        if (needsRecharge(o) && !paidSeen.has(o.orderId)) {
          events.push(o.orderId + ":paid");
          paidAlert = true;
          paidSeen.add(o.orderId);
        }
        if (needsRecharge(o) && o.fulfillment?.claimState === "claimed") {
          const key = o.orderId + ":claimed:paid";
          if (!paidSeen.has(key)) {
            if (!paidAlert) events.push(key);
            paidSeen.add(key);
          }
        }
        if (o.supportRequested) keys.push(o.orderId + ":support");
        if (canWork(o,user) && o.redemption?.phase === "reported" && o.execution?.state === "started")
          keys.push(o.orderId + ":report:" + o.redemption.revision);
        if (o.handoffRequired && o.handoff && ["paid", "processing"].includes(o.stage))
          keys.push(o.orderId + ":handoff:" + o.handoff.revision);
        else if (o.accountTarget === "same" && ["paid", "processing"].includes(o.stage))
          keys.push(o.orderId + ":target");
        if (o.stage === "reported") keys.push(o.orderId + ":reported");
        for (const key of keys) {
          if (
            baseline &&
            !seen.has(key) &&
            !(key === o.orderId + ":new" && paidSeen.has(o.orderId)) &&
            !(paidAlert && key.startsWith(o.orderId + ":handoff:"))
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
      const previous = items.find((o) => o.orderId === selected);
      items = data.items;
      desk?.sync(true);
      const feedback = q("#message")?.dataset.scope;
      if (feedback === "sync" || (feedback === "recheck" && items.some(o => o.orderId === selected && settled(o)))) message("");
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
        ((force && !(dirty && manualJob(order))) ||
          previous?.operator !== order.operator || previous?.workState !== order.workState ||
          previous?.paymentMode !== order.paymentMode || previous?.paymentState !== order.paymentState ||
          ((automatic(order) || previous?.execution) && previous?.stage !== order.stage) ||
          previous?.accountTarget !== order.accountTarget || previous?.handoff?.revision !== order.handoff?.revision ||
          previous?.execution?.revision !== order.execution?.revision ||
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
      if (!dead && token === refreshToken) { desk?.sync(false); message(e.message, true, "sync"); }
      return false;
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
      " 项新动态，请查看充值台或订单与客服。点此清除提醒。";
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
    const matchesQueue = (o, value) => value === "reported"
      ? o.paymentState === "review" || o.stage === "reported"
      : o.stage === value;
    for (const button of root.querySelectorAll("[data-queue]")) {
      const value = button.dataset.queue;
      button.querySelector("[data-queue-count]").textContent = items.filter((o) => matchesQueue(o, value)).length + " 笔";
      button.setAttribute("aria-pressed", String(filter === value));
    }
    const hints = {
      reported: "暂无待查账订单。遇到顾客已扣款时，请先核对原单与商户账单。",
      paid: "暂无已收款待办。收款核实后，订单会出现在这里。",
      processing: "暂无办理中订单。从已收款待办选择订单，核对商品后开始办理。",
      done: "暂无已完成订单。确认实际到账与交付后，再将订单标记完成。",
    };
    const queueCount = items.filter((o) => matchesQueue(o, filter)).length;
    q("#queue-hint").textContent = hints[filter]
      ? queueCount ? "已选「" + ({ reported: "查账", paid: "已收款 · 待办理", processing: "办理中", done: "已完成" })[filter] + "」，在下方选择订单继续处理。" : hints[filter]
      : "选择队列查看订单。";
    const needle = search.trim().toLowerCase();
    const visible = items.filter(
      (o) =>
        (filter === "all" ||
          (filter === "todo"
            ? !terminal(o) || o.supportRequested
            : filter === "support"
              ? o.supportRequested
              : matchesQueue(o, filter))) &&
        [o.orderId, products.get(o.service), o.email, o.operator]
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
      row.addEventListener("click", () => {
        if (dirty) {
          message("请先完成当前编辑，或点击「放弃编辑并更新」后再切换订单。");
          return;
        }
        if (o.orderId !== selected && q("#message")?.dataset.scope === "recheck") message("");
        selected = o.orderId;
        dirty = false;
        renderDetail(o);
        renderList();
        q("#detail").scrollTop = 0;
        if (win.matchMedia?.("(max-width: 780px)").matches)
          q("#detail").scrollIntoView?.({ block: "start" });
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
      if (o.paymentMode === "zpay" && o.paymentIssue === "balance")
        status.append(el("div", balanceNotice, "support"));
      else if (o.paymentState === "review")
        status.append(el("div", "支付待查账", "support"));
      if (o.supportRequested)
        status.append(el("div", "请求人工客服", "support"));
      if (o.stage === "processing")
        status.append(el("small", o.operator ? "经办 · " + o.operator : "待管理员接管"));
      if (o.fulfillment && ["paid", "processing"].includes(o.stage) &&
          !["hold", "submitted"].includes(o.workState))
        status.append(el("small", o.handoffRequired ? (o.handoff ? "资料已提交" : "待补资料") : o.accountTarget === "same" ? "顾客已确认账号"
          : o.accountTarget === "contact" ? "其他账号 · 需联系" : "请核对账号"));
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
    q("#empty").textContent = needle
      ? "未找到匹配订单。请更换关键词，或点击上方队列清除搜索。"
      : hints[filter] || "暂无待办订单。";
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
    area.closest(".consultations").hidden = !consultations.length;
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
  function workPanel(o, actions) {
    const panel = el("section", undefined, "work-panel");
    panel.setAttribute("aria-label", "收款与交付进度");
    const processing = o.stage === "processing";
    const own = canWork(o, user);
    const paid = ["paid", "processing", "done"].includes(o.stage);
    const membership = !!o.fulfillment;
    const requiresClaim = membership && o.fulfillment.claimState !== "claimed";
    const title = guidance(o) ? "指导" : "充值";
    const receipt = automatic(o) ? "支付宝自动核销" : "人工收款核销";
    const header = el("div", undefined, "work-heading");
    header.append(el("strong", title + "与交付"), el("span", receipt, "work-channel"));
    const strip = el("ol", undefined, "work-steps");
    const step = o.stage === "done" ? 3 : processing ? 2 : paid ? 1 : 0;
    ["核销收款", "接单", title + "办理", "已交付"].forEach((text, i) => {
      const li = el("li", text, i < step || step === 3 ? "finished" : "");
      if (i === step) li.setAttribute("aria-current", "step");
      strip.append(li);
    });
    const message = el("p", undefined, "work-next");
    panel.append(header);
    if (!["legacy_done", "cancelled"].includes(o.stage)) panel.append(strip);
    panel.append(message);
    if (terminal(o)) {
      message.textContent = o.stage === "done" ? "交付已确认，客户可在原订单查看结果。" : stageLabel(o);
    } else if (!paid) {
      message.textContent = automatic(o)
        ? "还未核实到账。查单只查询原交易，核销后才可接单。"
        : "先核对实际收款，再接单办理。";
    } else if (!processing) {
      message.textContent = requiresClaim
        ? (o.fulfillment.autoSubmit ? "已收款，等待同步办理状态。" : "已收款，等待客户在原订单提交办理。")
        : "款项已核销。接单后由你负责" + title + "和确认交付。";
    } else if (!own) {
      message.textContent = o.operator
        ? o.operator + " 正在经办，请勿重复办理。"
        : "未找到原经办人。请管理员先核对进度，再接管。";
    } else {
      message.textContent = o.workState === "hold"
        ? "异常待核实。请查原渠道记录，核对结果前不要再次提交或确认交付。"
        : o.workState === "submitted"
          ? "已记录渠道提交。请查原单，确认会员权益实际到账后再交付。"
          : membership
            ? "你已接单。核对客户授权、套餐与地区，在有权限的渠道办理，再记录提交结果。"
            : "你已接单。实际完成" + title + "后，请确认交付。";
      if (membership && o.workState === "claimed" && !o.execution) {
        const f = o.fulfillment;
        const summary = [products.get(o.service), regionLabel(f.region), purposes[f.purpose]].join(" · ");
        const prep = el("div", undefined, "channel-brief");
        const copy = el("button", "复制办理规格");
        copy.id = "copy-spec";
        copy.type = "button";
        copy.addEventListener("click", async () => {
          try {
            await win.navigator.clipboard.writeText(summary);
            copy.textContent = "已复制规格";
          } catch {
            copy.textContent = "请手动复制规格";
          }
        });
        prep.append(el("strong", summary), copy);
        if (o.service.startsWith("chatgpt-")) {
          const help = el("a", "ZovoCard 权限说明 ↗");
          help.href = "https://help.zovocard.com/zhcn/help/zc-reseller-illustrated/";
          help.target = "_blank";
          help.rel = "noopener noreferrer";
          prep.append(help, el("small", "未接入直充 API。ZovoCard 不支持中国大陆地区用户使用。"));
        }
        panel.append(prep);
      }
    }
    if (membership && processing && own && o.execution && !terminal(o)) {
      message.textContent = manualJob(o) ? "此单由人工核销，请在本页继续办理。" : "在充值台查看核对记录、办理单和渠道回执。";
    }
    if (membership && paid && !terminal(o) && !requiresClaim && o.handoffRequired) {
      const info = el("div", undefined, "work-target");
      if (o.handoff) {
        info.append(el("strong", "办理账号　" + o.handoff.emailHint),
          el("span", "顾客填写　" + subscriptionLabels[o.handoff.subscription]));
      } else if (needsTarget(o)) {
        info.append(el("strong","待顾客提交办理账号"),el("span","顾客可在「我的订单」中补充资料。"));
      } else {
        info.append(el("strong","已锁定的历史工单"),el("span","请按原办理记录核查。"));
      }
      panel.insertBefore(info, message);
    } else if (membership && paid && !terminal(o) && !requiresClaim) {
      const info = el("div", undefined, "work-target");
      const same = o.accountTarget === "same";
      info.append(el("strong", same ? "顾客已选下单邮箱对应的账号"
        : o.accountTarget === "contact" ? "其他账号 · 请先联系顾客" : "待核对 · 请先联系顾客"),
        el("span", (same ? "办理账号　" : "联系邮箱　") + o.email));
      if (!same && own && o.workState === "claimed" && o.execution?.state !== "started") {
        const contact = el("button", "复制核对话术");
        contact.type = "button";
        contact.id = "copy-contact";
        contact.addEventListener("click", async () => {
          const template = "您好，您购买的 " + products.get(o.service) +
            " 已收款。请在 FrameAI「我的订单」核对办理账号。如需使用其他账号，请回复确认。需要登录或授权时请本人操作，请勿发送密码、验证码或登录信息。";
          try {
            await win.navigator.clipboard.writeText(template);
            contact.textContent = "已复制话术";
          } catch {
            contact.textContent = "复制失败，请重试";
          }
        });
        info.append(contact);
      }
      panel.insertBefore(info, message);
    }
    if (processing || o.stage === "done") {
      panel.append(el("small", "经办人 · " + (o.operator || "未记录") + "　" + (workLabels[o.workState] || stageLabel(o))));
    }
    panel.append(actions);
    return panel;
  }
  function renderDetail(o) {
    const detail = q("#detail");
    dirty = false;
    function markEdited() {
      dirty = true;
      q("#discard").hidden = false;
    }
    const keepOpen = detail.dataset.id === o.orderId && detail.querySelector(".work-more")?.open;
    detail.dataset.id = o.orderId;
    detail.innerHTML =
      '<h2></h2><p class="order-id"></p><dl></dl><p class="note">所有收款和交付均需人工核实；不接收客户密码或第三方登录资料。</p><button id="discard" type="button">放弃编辑并更新</button><div class="actions"></div>';
    const heading = detail.querySelector("h2");
    heading.textContent = products.get(o.service);
    heading.append(el("span", money(o.price), "detail-price"));
    detail.querySelector(".order-id").textContent = o.orderId;
    if (guidance(o) && needsRecharge(o))
      detail.querySelector(".note").textContent = "收款已核实。请通过下单邮箱联系客户安排指导。由客户本人操作，切勿索取密码、验证码或会话。";
    else if (automatic(o))
      detail.querySelector(".note").textContent = ["paid", "processing", "done"].includes(o.stage)
        ? "已自动核销收款。请勿收集客户密码、会话或验证码。"
        : "本单自动核销。收款异常请按商户单号查账。";
    const dl = detail.querySelector("dl");
    for (const [key, value] of [
      ["进度", stageLabel(o)],
      ["金额", money(o.price)],
      ["邮箱", o.email],
      ["创建", new Date(o.createdAt * 1000).toLocaleString("zh-CN")],
    ])
      dl.append(el("dt", key), el("dd", value));
    if (user.role === "admin") {
      const p = o.profit;
      const known = p && ["costCny", "commissionCny", "profitCny", "marginPct"].every((key) => typeof p[key] === "number" && Number.isFinite(p[key]));
      const snapshot = el("p", known
        ? `下单时估算快照（非实际核账）：总成本 ¥${p.costCny.toFixed(2)}（已含佣金 ¥${p.commissionCny.toFixed(2)}）；贡献利润 ¥${p.profitCny.toFixed(2)}；利润率 ${p.marginPct.toFixed(2)}%。`
        : "利润未知。下单时未录入成本或汇率，或历史订单没有完整成本快照。", "notice profit-snapshot");
      snapshot.classList.toggle("loss", !!known && p.profitCny < 0);
      detail.insertBefore(snapshot, q("#discard"));
    }
    if (o.fulfillment) {
      const f = o.fulfillment;
      for (const [key, value] of [
        ["用途", purposes[f.purpose]],
        ["地区", regionLabel(f.region)],
        ["预计办理", `${f.minutes} 分钟（${f.autoSubmit ? "自核账入队起" : "自客户提交起"}，人工办理估算）`],
      ])
        dl.append(el("dt", key), el("dd", value));
      const wait = el("p", undefined, "notice fulfillment-wait");
      if (terminal(o))
        wait.textContent = "本单" + stageLabel(o) + "，预计办理计时已结束。";
      else if (f.claimState !== "claimed")
        wait.textContent =
          f.autoSubmit
            ? f.claimState === "ready"
              ? "已收款，办理状态尚未同步。请刷新核对；持续异常请联系管理员。"
              : "等待核实收款；核账后自动进入人工办理队列，预计时间尚未开始。"
            : f.claimState === "ready"
            ? "已收款·待客户提交。客户尚未提交办理请求，预计时间尚未开始。"
            : "等待收款与客户提交，预计时间尚未开始。";
      else {
        const elapsed = Math.max(
          0,
          Math.floor((Date.now() / 1000 - f.claimedAt) / 60),
        );
        const late = elapsed >= f.minutes;
        wait.textContent = `${f.autoSubmit ? "核账入队已" : "客户已提交"} ${elapsed} 分钟 · ${late ? "已超过预计时间，请及时跟进" : "预计还需约 " + (f.minutes - elapsed) + " 分钟"}。预计时间不代表实际完成承诺，以人工交付结果为准。`;
        wait.classList.toggle("late", late);
      }
      if (f.claimedAt !== null)
        dl.append(
          el("dt", f.autoSubmit ? "核账入队" : "客户提交"),
          el("dd", new Date(f.claimedAt * 1000).toLocaleString("zh-CN")),
        );
      detail.insertBefore(wait, q("#discard"));
      detail.querySelector(".note").textContent =
        "实际办理均由客服人工完成。请勿收集客户密码、会话令牌或短信验证码。";
      const ticket = [
        "FrameAI 人工办理工单",
        "订单：" + o.orderId,
        "商品：" + products.get(o.service),
        "用途：" + purposes[f.purpose],
        "地区：" + regionLabel(f.region),
        "金额：" + (o.price === null ? "待报价" : money(o.price)),
        "预计：" + f.minutes + (f.autoSubmit ? " 分钟（自核账入队起）" : " 分钟（自客户提交起）"),
        "进度：" + stageLabel(o),
      ].join("\n");
      const copy = el("button", "复制工单摘要");
      copy.type = "button";
      copy.id = "copy-ticket";
      copy.addEventListener("click", async () => {
        try {
          await win.navigator.clipboard.writeText(ticket);
          message("办理工单已复制（不含客户邮箱或兑换凭据）。");
        } catch {
          message("无法访问剪贴板，请手动核对订单摘要。", true);
        }
      });
      detail.insertBefore(copy, q("#discard"));
    }
    q("#discard").addEventListener("click", () => {
      dirty = false;
      const current = items.find((x) => x.orderId === selected);
      if (current) renderDetail(current);
    });
    q("#discard").hidden = true;
    const actions = detail.querySelector(".actions");
    function action(label, actionName, copy) {
      const b = el("button", label);
      b.dataset.action = actionName;
      if (["recheck", "confirmed", "submitted", "done"].includes(actionName))
        b.className = "primary";
      b.type = "button";
      actions.append(b);
      if (actionName === "recheck") {
        b.dataset.order = o.orderId;
        recheckStatus();
      }
      b.addEventListener("click", () =>
        confirm(
          "manage",
          { orderId: o.orderId, action: actionName,
            ...(actionName === "takeover" ? { expectedOperator: o.operator ?? null } : {}) },
          copy + "\n" + products.get(o.service) + " · " + money(o.price) + "\n订单：" + o.orderId,
        ),
      );
    }
    if (automatic(o)) {
      const merchantOrder = o.merchantOrder || (o.paymentMode === "alipay" ? o.orderId.replaceAll("-", "") : "待核对");
      dl.append(el("dt", "商户单号"), el("dd", merchantOrder));
      if (o.paymentMode === "zpay" && o.paymentIssue === "balance")
        detail.querySelector(".note").textContent = balanceNotice;
      else if (o.paymentState === "review")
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
    if (
      needsRecharge(o) &&
      (!o.fulfillment || isJob(o) || manualJob(o))
    )
      action("开始人工办理", "confirmed", "接下此单，由你负责办理和交付？请先确认接单成功，再执行实际操作。");
    if (isJob(o) && !terminal(o)) {
      const open = el("button", "转到充值台", "primary");
      open.type = "button";
      open.onclick = () => desk.choose(o.orderId);
      actions.append(open);
    }
    if (!o.fulfillment && o.stage === "processing" && !canWork(o, user) && user.role === "admin")
      action("接管办理", "takeover", "已与原经办人核对进度且确认停止原操作？接管会转移办理权限，不会撤回已提交的充值。");
    if (!o.fulfillment && canWork(o, user))
      action("确认已实际交付","done","请核对实际交付结果。确认已完成本单服务？");
    const panel = workPanel(o, actions);
    detail.insertBefore(panel, dl);
    // Existing manual orders never enter the automatic fulfillment queue.
    if (manualJob(o) && o.stage === "processing" && o.execution) {
      const manual = el("section", undefined, "manual-ticket");
      panel.replaceChildren(el("strong",specFor(o)),manual,actions);
      desk.manual(o, manual);
      manual.addEventListener("input", markEdited);
      manual.addEventListener("change", markEdited);
    }
    if (o.fulfillment && (["paid", "processing", "done"].includes(o.stage))) {
      const more = el("details", undefined, "work-more");
      more.open = !!keepOpen;
      more.append(el("summary", "订单明细与工单"));
      for (const child of [...detail.children])
        if (child !== heading && child.id !== "discard" && !child.matches(".work-panel"))
          more.append(child);
      detail.insertBefore(more, q("#discard"));
    }
    if (o.stage === "pending" && !automatic(o))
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
      f.addEventListener("input", markEdited);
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
    if (o.stage === "pending" && !automatic(o)) {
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
      !automatic(o) &&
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
  function renderOffer() {
    const form = q("#offer-form");
    if (!form) return;
    const choices = catalog.filter((item) => item.offer);
    const select = form.elements.service;
    const previous = select.value;
    select.replaceChildren();
    for (const item of choices) {
      const option = el("option", products.get(item.id));
      option.value = item.id;
      select.append(option);
    }
    if (choices.some((item) => item.id === previous)) select.value = previous;
    form.hidden = !choices.length;
    fillOffer();
  }
  function fillOffer() {
    const form = q("#offer-form");
    const item = catalog.find(
      (item) => item.id === form.elements.service.value,
    );
    if (!item?.offer) return;
    form.elements.fee.value = item.offer.fee;
    form.elements.minutes.value = item.offer.minutes;
    const regional = hasRegionalPrices(item);
    q("#offer-region-settings").replaceChildren();
    q("#offer-help").textContent = regional
      ? "各地区填写最终售价。内部预留只供管理使用，不会向顾客另收。"
      : "请在「未来订单价格」修改售价。调整内部预留和跟进时间不会改变售价。";
    if (regional) setupRegionFields(form, item);
    previewOffer();
  }
  function previewOffer() {
    const form = q("#offer-form");
    const item = catalog.find(
      (item) => item.id === form.elements.service.value,
    );
    if (!item) return;
    q("#offer-preview").textContent =
      `${hasRegionalPrices(item) ? "默认总价" : "售价"}：${item.price === null ? "询价" : money(item.price)}。`;
    if (!hasRegionalPrices(item)) return;
    for (const code of regions.keys()) {
      const value = form.elements["region-" + code].value;
      q("#offer-preview-" + code).textContent =
        value === "" ? "未开放" : money(Number(value));
    }
  }
  function setupOffer() {
    const form = el("form");
    form.id = "offer-form";
    form.hidden = true;
    form.innerHTML =
      '<h3>会员办理设置</h3><p id="offer-help" class="note"></p><label>会员商品<select name="service"></select></label><div class="offer-fields"><label>内部预留（元）<input name="fee" type="number" min="0" max="9999" step="1" required></label><label>内部跟进参考（分钟）<input name="minutes" type="number" min="1" max="10080" step="1" required></label></div><p id="offer-preview" class="note" aria-live="polite"></p><div id="offer-region-settings"></div><button type="submit">保存办理设置</button>';
    q(".settings-grid").append(form);
    form.elements.service.addEventListener("change", fillOffer);
    form.addEventListener("input", previewOffer);
    form.addEventListener("submit", submitOffer);
  }
  function setupRegionFields(form, item) {
    q("#offer-region-settings").innerHTML =
      '<h3>地区售价</h3><p class="note">各地区总价独立保存，留空即关闭该地区。有地区报价时，官网只开放已填写的地区。全部留空后，官网使用默认总价或询价。桌面版也使用默认总价。在「未来订单价格」单独修改默认总价，不会联动地区价格。</p><button id="fill-region-prices" type="button">将当前默认总价填入全部地区</button><p class="note">此操作覆盖本页地区输入；核对后仍需保存并确认才生效。</p><div id="offer-regions" class="offer-regions"></div>';
    for (const [code, label] of regions) {
      const field = el("label", `${label}（${code}）`);
      const input = el("input");
      Object.assign(input, {
        name: "region-" + code,
        type: "number",
        min: "1",
        max: "100000",
        step: "1",
        placeholder: "留空关闭",
      });
      const preview = el("small", "", "note");
      preview.id = "offer-preview-" + code;
      field.append(input, preview);
      input.value = item.offer.regions.find((r) => r.region === code)?.price ?? "";
      q("#offer-regions").append(field);
    }
    q("#fill-region-prices").addEventListener("click", () => {
      const item = catalog.find((item) => item.id === form.elements.service.value);
      if (!item || !hasRegionalPrices(item)) return;
      if (!Number.isSafeInteger(item?.price) || item.price <= 0 || item.price > 100000) {
        message("请先设置有效的默认售价，再填入地区。", true);
        return;
      }
      for (const code of regions.keys()) form.elements["region-" + code].value = item.price;
      previewOffer();
      message("已填入全部地区，尚未保存。请核对价格后保存并确认。");
    });
  }
  function submitOffer(e) {
    e.preventDefault();
    if (pricingDirty) return message("请先保存或放弃定价草稿，再修改办理设置。", true);
    if (!legacyRevision) return message("价格版本尚未加载，请稍后重新检查。", true);
    const form = e.currentTarget;
    const item = catalog.find(
      (item) => item.id === form.elements.service.value,
    );
    if (!item?.offer) return;
    const fee = Number(form.elements.fee.value),
      minutes = Number(form.elements.minutes.value);
    const prices = [];
    if (hasRegionalPrices(item)) {
      for (const code of regions.keys()) {
        const raw = form.elements["region-" + code].value;
        if (raw !== "") prices.push({ region: code, price: Number(raw) });
      }
    }
    if (
      form.elements.fee.value === "" ||
      form.elements.minutes.value === "" ||
      !Number.isSafeInteger(fee) ||
      fee < 0 ||
      fee > 9999 ||
      !Number.isSafeInteger(minutes) ||
      minutes < 1 ||
      minutes > 10080 ||
      (item.price !== null && fee >= item.price) ||
      prices.some((r) => !Number.isSafeInteger(r.price) || r.price <= fee || r.price > 100000)
    ) {
      message(
        "请填写有效整数：内部预留 0–9999 元，预计 1–10080 分钟；每个售价都必须大于内部预留。",
        true,
      );
      return;
    }
    confirm(
      "offer",
      { service: item.id, fee, minutes, regions: prices, revision: legacyRevision },
      `确认保存 ${products.get(item.id)} 的办理设置？\n内部预留 ${fee} 元；预计 ${minutes} 分钟。${hasRegionalPrices(item) ? "默认总价保持原值，留空地区将关闭。" : "售价保持原值；在「未来订单价格」修改总价。"}仅影响未来订单。`,
    );
  }
  function acceptPricing(data) {
    if (!validPricing(data)) throw new Error("定价数据异常，请重新载入核对。");
    pricing = { revision: data.revision, settings: { ...data.settings }, rows: data.rows.map(({ service, region, price, costUsd, commissionCny }) => ({ service, region, price, costUsd, commissionCny })) };
    pricingEdit++;
  }
  async function loadPricing(discard = false) {
    if (pricingDirty && !discard) return;
    const token = ++pricingLoad, edit = pricingEdit;
    try {
      const data = await api("price", { action: "pricing" });
      if (token !== pricingLoad || edit !== pricingEdit || user?.role !== "admin") return;
      acceptPricing(data);
      pricingDirty = false;
      renderPricing();
      await loadCatalog(data.revision);
    } catch (e) { message(e.message, true); }
  }
  function setupPricing() {
    const panel = el("section", undefined, "panel pricing-panel");
    panel.id = "pricing-panel";
    panel.hidden = true;
    panel.innerHTML = '<div class="pricing-heading"><div><h2>定价与利润</h2><p class="note">售价即顾客支付的金额。以下成本和利润估算仅管理员可见。</p></div><span id="pricing-status" class="badge"></span></div><form id="pricing-form"><div id="pricing-settings" class="pricing-settings"></div><div class="pricing-toolbar"><label>商品<select id="pricing-service"><option value="">全部商品</option></select></label><label>地区<select id="pricing-region"><option value="">全部地区</option><option value="default">统一价</option></select></label></div><div class="table-wrap"><table class="pricing-table"><thead><tr><th>商品 / 地区</th><th>采购 USD</th><th>售价 ¥</th><th>提成 ¥</th><th>总成本 ¥</th><th>贡献利润 ¥ / %</th><th>保本价 ¥</th></tr></thead><tbody id="pricing-rows"></tbody></table></div><p id="pricing-summary" class="notice" aria-live="polite"></p><p class="note">成本 =（采购 + 开卡 + 服务 USD）× 汇率 ÷（1 − 入金费率）+ 收款固定费 + 售价 × 收款费率 + 佣金。总成本已含佣金；利润率 = 贡献利润 ÷ 售价。最终成本四舍五入到分；保本价为连续金额估算，实际售价只允许整数。固定收款费和比例费率会相加，若只按比例收费，请将固定费设为 0。未填采购成本或汇率时不推算利润。</p><div class="tools"><button id="pricing-save" class="primary" type="submit">保存定价与成本</button><button id="pricing-reload" type="button">放弃草稿并重新载入</button></div></form>';
    q(".workspace").before(panel);
    const entry = el("button", "定价与利润", "primary");
    entry.id = "pricing-entry";
    entry.setAttribute("aria-controls", panel.id);
    entry.setAttribute("aria-expanded", "false");
    q(".intro .tools").prepend(entry);
    const open = async () => {
      desk?.view("pricing");
      panel.hidden = false;
      entry.setAttribute("aria-expanded", "true");
      if (!pricing) await loadPricing();
      panel.scrollIntoView?.({ behavior: "smooth", block: "start" });
    };
    const collapse = el("button", "收起");
    collapse.type = "button";
    q(".pricing-heading").append(collapse);
    collapse.addEventListener("click", () => {
      desk?.closePrices();
      panel.hidden = true;
      entry.setAttribute("aria-expanded", "false");
      entry.textContent = pricingDirty ? "定价与利润 · 未保存" : "定价与利润";
      entry.focus();
    });
    entry.addEventListener("click", open);
    const settingsEntry = el("button", "打开定价与利润");
    settingsEntry.type = "button";
    settingsEntry.addEventListener("click", open);
    q(".settings-grid").prepend(settingsEntry);
    for (const [id, title] of products) {
      const option = el("option", title); option.value = id; q("#pricing-service").append(option);
    }
    for (const [code, title] of regions) {
      const option = el("option", `${title}（${code}）`); option.value = code; q("#pricing-region").append(option);
    }
    for (const id of ["#pricing-service", "#pricing-region"]) q(id).addEventListener("change", renderPricingRows);
    q("#pricing-reload").addEventListener("click", () => {
      if (busy) return;
      if (pricingDirty) {
        q("#confirm-copy").textContent = "确认放弃尚未保存的全部定价草稿并读取最新数据？";
        pending = { reloadPricing: true };
        q("dialog").showModal();
      } else loadPricing();
    });
    q("#pricing-form").addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy || !pricing || !validPricing(pricing)) return message("请检查全部输入：汇率最多六位小数，其余最多两位；费率为 0–99.99%，售价为大于内部预留的整数。", true);
      if (!pricingDirty) return message("定价没有未保存的修改。");
      const invalidFee = pricing.rows.some((row) => row.price <= (catalog.find((item) => item.id === row.service)?.offer?.fee ?? 0));
      if (invalidFee) return message("售价必须大于商品内部预留。", true);
      confirm("price", { action: "savePricing", ...JSON.parse(JSON.stringify(pricing)) }, `确认保存 ${pricing.rows.length} 项启用报价及成本参数？\n将修改未来订单售价及估算成本；已有订单快照保持原值。`, "定价与成本已保存，未来订单使用新报价。");
      pending.pricingEdit = pricingEdit;
    });
  }
  function pricingInput(value, label, decimals, nullable, update) {
    const input = el("input");
    Object.assign(input, { type: "text", inputMode: "decimal", value: value ?? "", autocomplete: "off" });
    input.disabled = busy;
    input.setAttribute("aria-label", label);
    input.placeholder = nullable ? (decimals === 6 ? "未填汇率" : "未录成本") : "0";
    input.addEventListener("input", () => {
      const raw = input.value;
      const pattern = new RegExp("^\\d+(?:\\.\\d{1," + Math.max(1, decimals) + "})?$");
      const valid = nullable && raw === "" || (decimals === 0 ? /^\d+$/.test(raw) : pattern.test(raw)) && Number(raw) <= 100000;
      input.setAttribute("aria-invalid", String(!valid));
      pricingDirty = true;
      pricingEdit++;
      update(valid ? raw === "" ? null : Number(raw) : NaN);
      updatePricingResults();
    });
    return input;
  }
  function renderPricing() {
    if (!pricing || !q("#pricing-panel")) return;
    const fields = q("#pricing-settings"); fields.replaceChildren();
    for (const [key, title] of [["fx", "美元汇率（CNY / USD）"], ["fundingPct", "入金手续费（%）"], ["serviceUsd", "每单服务成本（USD）"], ["cardUsd", "开卡摊销（USD / 单）"], ["collectionCny", "收款固定费（元）"], ["collectionPct", "收款费率（%）"]]) {
      const label = el("label", title);
      const input = pricingInput(pricing.settings[key], title, key === "fx" ? 6 : 2, key === "fx", (v) => { pricing.settings[key] = v; });
      input.id = "pricing-" + key;
      label.append(input); fields.append(label);
    }
    renderPricingRows();
  }
  function renderPricingRows() {
    if (!pricing) return;
    const body = q("#pricing-rows"); body.replaceChildren();
    for (const [index, row] of pricing.rows.entries()) {
      if (q("#pricing-service").value && row.service !== q("#pricing-service").value || q("#pricing-region").value && row.region !== q("#pricing-region").value) continue;
      const tr = el("tr"); tr.dataset.index = index;
      const title = products.get(row.service) + " / " + (row.region === "default" ? "统一价" : regionLabel(row.region));
      tr.append(el("td", title));
      for (const [key, name, decimals, nullable] of [["costUsd", "采购成本", 2, true], ["price", "售价", 0, false], ["commissionCny", "佣金", 2, false]]) {
        const td = el("td");
        const input = pricingInput(row[key], title + " " + name, decimals, nullable, (v) => { row[key] = v; });
        input.dataset.field = key;
        td.append(input); tr.append(td);
      }
      for (const key of ["cost", "profit", "breakEven"]) { const td = el("td"); td.dataset.result = key; tr.append(td); }
      body.append(tr);
    }
    if (!body.children.length) {
      const tr = el("tr"), cell = el("td", "没有匹配的报价，请切换商品或地区。");
      cell.colSpan = 7;
      tr.append(cell);
      body.append(tr);
    }
    updatePricingResults();
  }
  function updatePricingResults() {
    if (!pricing) return;
    const valid = validPricing(pricing);
    let losses = 0, unknown = 0;
    const results = pricing.rows.map((row) => {
      if (!valid) return null;
      const result = calculatePricing(pricing.settings, row);
      if (!result) unknown++; else if (result.profit < 0) losses++;
      return result;
    });
    for (const tr of q("#pricing-rows").children) {
      if (!tr.hasAttribute("data-index")) continue;
      const result = results[Number(tr.dataset.index)];
      tr.classList.toggle("loss", !!result && result.profit < 0);
      for (const key of ["cost", "profit", "breakEven"]) tr.querySelector(`[data-result="${key}"]`).textContent = result
        ? key === "profit" ? `${result.profit.toFixed(2)} / ${result.margin.toFixed(2)}%${result.profit < 0 ? " · 亏损" : ""}` : result[key].toFixed(2)
        : valid ? "未知" : "检查输入";
    }
    q("#pricing-status").textContent = pricingDirty ? "草稿 · 尚未保存" : "已载入保存版本";
    q("#pricing-entry").textContent = pricingDirty ? "定价与利润 · 未保存" : "定价与利润";
    q("#pricing-summary").textContent = valid ? `${pricing.rows.length} 项启用报价 · ${losses} 项估算亏损 · ${unknown} 项成本未知。${pricingDirty ? "当前为草稿，确认保存后才生效。" : "修改输入即可实时试算。"}` : "输入无效，估算暂停。请核对金额、汇率和费率；所有草稿均尚未保存。";
    q("#pricing-summary").classList.toggle("error", losses > 0 || !valid);
  }
  function setupMarginCalculator() {
    const panel = el("details");
    panel.id = "margin-calculator";
    panel.innerHTML =
      '<summary>试算到账与毛利</summary><p id="margin-note" class="note">1.6% 为可编辑的参考样例，并非商户合同费率。渠道成本按售价估算，不会另行收取。仅在本页试算，不保存、不改变订单或售价。</p><div class="margin-fields"><label for="margin-total">售价（元）<input id="margin-total" type="text" inputmode="decimal" autocomplete="off" aria-describedby="margin-note"></label><label for="margin-rate">渠道费率（%）<input id="margin-rate" type="text" inputmode="decimal" autocomplete="off" value="1.6" aria-describedby="margin-note"></label><label for="margin-cost">采购成本（元，可留空）<input id="margin-cost" type="text" inputmode="decimal" autocomplete="off" placeholder="留空表示未知"></label></div><output id="margin-result" for="margin-total margin-rate margin-cost" aria-live="polite" aria-atomic="true"></output>';
    q(".settings-grid").append(panel);
    const totalInput = q("#margin-total"),
      rateInput = q("#margin-rate"),
      costInput = q("#margin-cost"),
      result = q("#margin-result");
    // Parse decimal text as integer hundredths; never round user input silently.
    const hundredths = (text) => {
      if (!/^(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})?$/.test(text))
        return null;
      const [whole, fraction = ""] = text.split(".");
      return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    };
    const yuan = (fen) => (fen / 100).toFixed(2) + " 元";
    const preview = () => {
      const total = hundredths(totalInput.value),
        rate = hundredths(rateInput.value),
        cost = costInput.value === "" ? null : hundredths(costInput.value);
      if (total === null || total <= 0 || rate === null || rate > 10000 ||
          (costInput.value !== "" && cost === null)) {
        result.textContent = "请填写大于零的售价、0–100% 的渠道费率及可选的非负采购成本，最多两位小数。";
        return;
      }
      const channelFee = Math.floor((total * rate + 5000) / 10000),
        net = total - channelFee;
      result.textContent = `渠道费（总价 × ${rateInput.value}%）：${yuan(channelFee)}；扣渠道费后到账：${yuan(net)}。` +
        (cost === null
          ? "采购成本未知，毛利与毛利率待核实。"
          : `扣渠道费及采购成本后毛利：${yuan(net - cost)}；毛利率（毛利 ÷ 售价）：${((net - cost) / total * 100).toFixed(2)}%。`) +
        "金额四舍五入到分；其他成本及税费未计入。";
    };
    panel.addEventListener("input", preview);
    preview();
  }
  function renderCurrentPrice() {
    const select = q("#price-form [name=service]");
    if (!select) return;
    const item = catalog.find((x) => x.id === select.value);
    q("#current-price").textContent = item
      ? "当前售价：" +
        money(item.price) +
        "。新价格仅适用于未来订单。"
      : "价格尚未加载；新价格仅适用于未来订单。";
  }
  async function loadCatalog(knownRevision) {
    legacyRevision = null;
    const version = ++catalogVersion,
      sessionVersion = generation;
    try {
      const snapshot = knownRevision ? { revision: knownRevision } : await api("price", { action: "pricing" });
      if (typeof snapshot.revision !== "string" || !snapshot.revision) throw new Error();
      const r = await fetcher("/api/catalog", {
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-FrameAI-Offers": "1", "X-FrameAI-Admin": "1" },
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
            (item.price === null ||
              (Number.isSafeInteger(item.price) && item.price > 0)) &&
            (item.offer === undefined ||
              (item.offer &&
                Number.isSafeInteger(item.offer.fee) &&
                item.offer.fee >= 0 &&
                item.offer.fee <= 9999 &&
                (item.price === null || item.offer.fee < item.price) &&
                Number.isSafeInteger(item.offer.minutes) &&
                item.offer.minutes >= 1 &&
                item.offer.minutes <= 10080 &&
                (!hasRegionalPrices(item) ||
                  (Array.isArray(item.offer.regions) &&
                    new Set(item.offer.regions.map((r) => r.region)).size ===
                      item.offer.regions.length &&
                    item.offer.regions.every(
                      (r) =>
                        regions.has(r.region) &&
                        Number.isSafeInteger(r.price) &&
                        r.price > item.offer.fee,
                    ))))),
        )
      )
        throw new Error();
      catalog = data.items;
      legacyRevision = snapshot.revision;
      renderCurrentPrice();
      renderOffer();
    } catch {
      if (dead || version !== catalogVersion || sessionVersion !== generation)
        return;
      catalog = [];
      legacyRevision = null;
      renderOffer();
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
    setupOffer();
    setupMarginCalculator();
    setupPricing();
    loadCatalog();
    currentContact = contact;
    renderContact();
    q("#price-form").addEventListener("submit", (e) => {
      e.preventDefault();
      if (pricingDirty) return message("请先保存或放弃定价草稿，再修改单项价格。", true);
      if (!legacyRevision) return message("价格版本尚未加载，请稍后重新检查。", true);
      const f = e.currentTarget,
        price =
          f.elements.price.value === "" ? null : Number(f.elements.price.value);
      confirm(
        "price",
        { service: select.value, price, revision: legacyRevision },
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
      win.removeEventListener("hashchange", activationHash);
      root.replaceChildren();
      resetIdentity();
    },
  };
}

if (typeof document !== "undefined" && document.querySelector("#admin"))
  mountAdmin(document.querySelector("#admin"));
