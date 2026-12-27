import { titles, symbol, validStatus, stages, deliveryGuide } from "./app.js";

const root = document.getElementById("membership");
const identity = document.getElementById("identity");
const notice = document.getElementById("notice");
const params = new URLSearchParams(location.search);
const labels = {
  all: "全部",
  chatgpt: "ChatGPT",
  claude: "Claude",
  google: "Google AI",
  codex: "Codex",
  guide: "入门指导",
};
const about = {
  "chatgpt-go": "随时翻译、润色短文，整理日常笔记。",
  "chatgpt-plus": "写作、分析文件和调试代码，日常工作一站完成。",
  "chatgpt-pro-100": "为频繁的推理、研究和编程任务而选。",
  "chatgpt-pro-200": "适合长时间写代码和反复推敲复杂问题。",
  "chatgpt-pro-500": "适合密集开发、多项目并行的工作日。",
  "claude-pro": "读长文、理思路，让初稿更快成形。",
  "claude-max": "通读项目代码，在多轮对话里打磨方案。",
  "claude-ultra": "为高频分析和大型代码项目准备。",
  "google-plus": "用 Gemini 处理日常问答、学习和创作。",
  "google-pro": "从资料研究到文档整理，串起日常创作。",
  "google-ultra-5x": "适合反复尝试图像、视频和文字创意。",
  "google-ultra-20x": "适合持续进行多媒体创作的重度用户。",
  "codex-credits": "为支持加购的现有订阅补充 250 点 Codex 用量。",
  install: "一对一指导安装 Windows 版 FrameAI，完成首次启动。",
  setup: "一对一整理工作区，配置工具和用量查看。",
};
const providers = {
  chatgpt: ["ChatGPT", "https://chatgpt.com/", "https://chatgpt.com/pricing/"],
  claude: ["Claude", "https://claude.ai/", "https://claude.com/pricing"],
  google: [
    "Google AI",
    "https://one.google.com/",
    "https://one.google.com/about/google-ai-plans/",
  ],
  codex: ["Codex", "https://chatgpt.com/codex", "https://chatgpt.com/codex"],
  guide: [
    "FrameAI",
    "https://ai.thelinkfx.com/",
    "https://github.com/helloasv/FrameAI",
  ],
};
const cat = (id) =>
  ["install", "setup"].includes(id) ? "guide" : id.split("-")[0];
const unit = (id) =>
  cat(id) === "guide" ? "一次指导" : cat(id) === "codex" ? "250 点" : "1 个月";
const intent = (id) =>
  cat(id) === "guide"
    ? "远程指导"
    : cat(id) === "codex"
      ? "已有订阅加购"
      : "本人账号充值";
const icon = (id) =>
  cat(id) === "guide"
    ? '<img src="/logo.svg" width="34" height="34" alt="">'
    : symbol(cat(id));
const money = (n) =>
  n === null
    ? "待报价"
    : Number.isInteger(n)
      ? "¥" + n.toLocaleString("zh-CN")
      : "价格待更新";
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const act = (go, text, style = "link") =>
  `<button type="button" class="${style}" data-go="${go}">${text}</button>`;
const external = (url, text) =>
  `<a class="link" href="${url}" target="_blank" rel="noopener noreferrer">${text} ↗</a>`;
const moment = (t) =>
  esc(
    new Date(t * 1000).toLocaleString("zh-CN", {
      hour12: false,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }),
  );
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const regions = {
  PH: "菲律宾", US: "美国", CL: "智利", JP: "日本",
  EG: "埃及", DE: "德国", MX: "墨西哥", SE: "瑞典",
};
const purposes = { open: "新开通", upgrade: "升级", renew: "续费" };
const autoMode = (mode) => ["alipay", "zpay"].includes(mode);
const membership = (id) => ["chatgpt", "claude", "google"].includes(cat(id));
const regional = (id) => ["chatgpt-go", "chatgpt-plus", "chatgpt-pro-100", "chatgpt-pro-200", "chatgpt-pro-500"].includes(id);
const sortedRegions = (id) => [...(offers.get(id)?.regions || [])].sort((a, b) => a.price - b.price || (a.region === "PH" ? -1 : b.region === "PH" ? 1 : 0));
const selectionLabel = (code, use) => [regions[code], purposes[use]].filter(Boolean).map(esc).join(" · ");
let offers = new Map(), region = "default", purpose = "open";
function available(id) {
  const offer = offers.get(id);
  if (membership(id) && !offer) return [];
  return regional(id) && offer?.regions.length ? sortedRegions(id) : [{ region: "default", price: prices.get(id) }];
}
const selectedPrice = () => available(sku).find((entry) => entry.region === region)?.price;
function selection() {
  const offer = offers.get(sku);
  if (!offer || selectedPrice() == null) return;
  return { region, purpose, fee: offer.fee, minutes: offer.minutes, autoSubmit: true };
}
function cardPrice(id) {
  const entries = available(id);
  const totals = entries.map((entry) => entry.price).filter(Number.isSafeInteger);
  return totals.length ? money(Math.min(...totals)) + (regional(id) && offers.get(id)?.regions.length ? " 起" : "") : money(entries[0]?.price);
}
function lowestRegion(id) {
  const entries = regional(id) ? sortedRegions(id) : [];
  return entries.length ? `<small class="price-region">${regions[entries[0].region]}${entries.some((entry) => entry.price > entries[0].price) ? " · 最低价" : ""}</small>` : "";
}
function breakdown(total = selectedPrice(), offer = offers.get(sku)) {
  return offer && total != null ? `<p class="fee-breakdown">套餐 ${money(total - offer.fee)} + 服务费 ${money(offer.fee)} = <strong>实付 ${money(total)}</strong></p>` : "";
}
function artwork(id, eager = false) {
  const name = membership(id) ? cat(id) : "tools";
  return `<img class="artwork" src="/art/${name}.webp" width="1024" height="1024" loading="${eager ? "eager" : "lazy"}" decoding="async" alt="">`;
}
function choices() {
  const offer = offers.get(sku);
  if (!offer) return "";
  const entries = regional(sku) ? sortedRegions(sku) : [];
  const cheaper = entries.some((entry) => entry.price > entries[0].price);
  return `<section class="offer-choices">
    ${entries.length ? `<div class="option-title"><h2>充值地区</h2><span>按本人账号的账单地区选择</span></div>
    <div class="region-list" role="group" aria-label="充值地区">${entries.map(({ region: code, price }, i) =>
      `<button type="button" data-region="${code}" aria-pressed="${region === code}">${regions[code]}<small>${money(price)}</small>${i === 0 && cheaper ? '<small class="lowest-label">最低价</small>' : ""}</button>`
    ).join("")}</div>` : ""}
    ${regional(sku) && selectedPrice() === undefined && region !== "default" ? `<p class="callout">${regions[region]}报价已下架，${entries.length ? "请重新选择地区。" : act("resetRegion", "重新查看当前报价")}</p>` : ""}
    ${selectedPrice() === null ? "" : `<div class="purpose" role="group" aria-label="办理用途">${Object.entries(purposes).map(([key, label]) =>
      `<button type="button" data-purpose="${key}" aria-pressed="${purpose === key}">${label}</button>`
    ).join("")}</div>`}
  </section>`;
}
function product(id) {
  return `<a class="product ${cat(id)}" href="?service=${id}#catalog" data-item="${id}">
    <div class="cover">${artwork(id)}<span>${unit(id)}</span></div>
    <h3>${titles.get(id)}</h3><p>${about[id]}</p>
    <span class="cost"><b>${cardPrice(id)}${lowestRegion(id)}</b><i aria-hidden="true">↗</i></span></a>`;
}
const selected = params.get("service");
let sku = titles.has(selected) ? selected : "chatgpt-plus";
let user = null,
  contact = {},
  consultation = null,
  checkoutMode = "manual",
  prices = new Map();
let page = "",
  resume = "catalog",
  group = "all",
  orderId = "",
  legacyEmail = "",
  last = null;
let epoch = 0,
  timer,
  toastTimer,
  busy = false,
  draft = null,
  sessionReady = false;
function say(text) {
  clearTimeout(toastTimer);
  notice.textContent = text;
  notice.hidden = false;
  toastTimer = setTimeout(() => {
    notice.hidden = true;
  }, 4500);
}
async function api(endpoint, payload = {}) {
  const catalog = endpoint === "catalog";
  const url = catalog
    ? "/api/catalog"
    : endpoint === "legacy"
      ? "/api/order-status"
      : "/api/portal/" + endpoint;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      method: catalog ? "GET" : "POST",
      mode: "same-origin",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
      referrerPolicy: "no-referrer",
      ...(catalog
        ? { headers: { "X-FrameAI-Offers": "1" } }
        : {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok)
      throw Object.assign(new Error("request"), {
        status: res.status,
        code: data.error,
      });
    return data;
  } finally {
    clearTimeout(timeout);
  }
}
function message(e) {
  if (e.code === "invalid_contact") return "请核对联系邮箱的格式。";
  if (e.status === 429) return "操作较频繁，请稍后重试。";
  if (e.status === 401) return "用户名或密码不正确，或登录已过期。";
  if (e.status === 404)
    return "没有找到有效订单。请核对查单方式、订单号和原邮箱。";
  if (e.status === 400)
    return "请核对所填内容，用户名仅支持英文字母、数字、下划线和短横线。";
  if (e.status === 409 && page === "register")
    return "这个用户名暂不可用，请选择其他用户名。";
  if (e.status === 409) return "订单信息已变化，请刷新后核对。";
  return "服务暂时没有响应，请稍后重试。若已经提交，请先查看我的订单。";
}
function applySession(data) {
  sessionReady = true;
  user = data.user;
  checkoutMode = autoMode(data.checkoutMode) ? data.checkoutMode : "manual";
  contact = data.contact || {};
  consultation = data.consultation || null;
  identity.innerHTML = user
    ? `${user.role !== "customer" ? '<a href="/admin">工作台</a>' : ""}<button class="account" data-go="orders">${esc(user.username)}</button>${act("logout", "退出", "plain")}`
    : act("login", "登录", "plain") + act("register", "注册", "btn small");
}
async function loadPrices() {
  const { items } = await api("catalog");
  const next = new Map(items.map(({ id, price }) => [id, price]));
  for (const id of titles.keys()) {
    const p = next.get(id);
    if (p !== null && !(Number.isSafeInteger(p) && p >= 1 && p <= 100000))
      throw Error("price");
  }
  const nextOffers = new Map();
  for (const { id, offer } of items) {
    if (!offer || !membership(id)) continue;
    if (!Number.isSafeInteger(offer.fee) || offer.fee < 0 || !Number.isSafeInteger(offer.minutes) || offer.minutes < 1 || (regional(id) && !Array.isArray(offer.regions))) throw Error("offer");
    const seen = new Set();
    for (const entry of regional(id) ? offer.regions : []) {
      if (entry.region === "default" || !Object.hasOwn(regions, entry.region) || seen.has(entry.region) || !Number.isSafeInteger(entry.price) || entry.price <= offer.fee || entry.price > 100000) throw Error("region");
      seen.add(entry.region);
    }
    if (next.get(id) !== null && next.get(id) <= offer.fee) throw Error("fee");
    nextOffers.set(id, { ...offer, regions: regional(id) ? offer.regions : [] });
  }
  prices = next;
  offers = nextOffers;
  if (!regional(sku)) region = "default";

}
function frame(content, focus = true) {
  root.innerHTML = content;
  if (focus) {
    root.focus({ preventScroll: true });
    document.documentElement.scrollTop = 0;
  }
}
function priceLink(id, label) {
  return `<a class="price-link" href="?service=${id}#catalog" data-item="${id}">
    <span>${label}</span><span class="cost"><b>${cardPrice(id)}${lowestRegion(id)}</b><span aria-hidden="true">›</span></span>
  </a>`;
}
function home() {
  const ids = [...titles.keys()];
  const panels = ["chatgpt", "claude", "google"].map((key) => {
    const plans = ids.filter((id) => cat(id) === key);
    const brand = providers[key][0];
    return `<section class="plan-panel ${key}" aria-labelledby="brand-${key}">
      <div class="cover">${artwork(plans[0], true)}<span>1 个月</span></div>
      <h2 id="brand-${key}">${icon(plans[0])}${brand}</h2>
      ${plans.map((id) => priceLink(id, titles.get(id).replace(brand + " ", ""))).join("")}
    </section>`;
  });
  return `<header class="shop-intro"><div><span class="kicker">FRAMEAI　/　会员商店</span>
    <h1>选择你的 AI 会员</h1></div>
    ${act("catalog", "查看全部商品　→", "outline")}</header>
    <div class="grid picks">${panels.join("")}</div>
    <section class="extras" aria-label="点数与指导">${ids.filter((id) => !membership(id)).map((id) => priceLink(id, titles.get(id))).join("")}</section>
    <div class="strip"><img src="/logo.svg" width="40" height="40" alt=""><div><strong>FrameAI 桌面端</strong><p>免费开源，一处管理常用 AI 工具与用量。</p></div><a class="link" href="downloads/FrameAI-CC-4.0.62-win-x64.zip" download>下载 Windows 版 ↓</a></div>`;
}
function catalog() {
  const items = [...titles.keys()].filter(
    (id) => group === "all" || cat(id) === group,
  );
  return `<header class="intro"><div><h1>选购套餐</h1><p>一次购买，不自动续费。</p></div>${act("contact", "不确定选哪款？问客服 →")}</header>
    <div class="filters" aria-label="商品分类">${Object.entries(labels)
      .map(
        ([id, label]) =>
          `<button data-filter="${id}" aria-pressed="${id === group}">${label}</button>`,
      )
      .join("")}</div>
    <div class="grid">${items.map(product).join("")}</div>`;
}
function orderTotal() {
  const price = selectedPrice();
  const needsRegion = price === undefined && regional(sku) && offers.get(sku)?.regions.length;
  const display = needsRegion ? cardPrice(sku) : money(price);
  const label = needsRegion ? "请选择地区" : price === null ? "申请报价" : price === undefined ? "暂无报价" : "立即购买　→";
  return `<div><strong class="total">${display}</strong>${needsRegion ? lowestRegion(sku) : ""}
    ${price != null && offers.has(sku) ? breakdown(price) : `<p class="fee-breakdown">${needsRegion ? "选择后查看明细" : unit(sku)}</p>`}</div>
    <button class="btn buy" data-go="buy" ${price === undefined && !needsRegion ? "disabled" : ""}>${label}</button>`;
}
function detail() {
  const key = cat(sku);
  const [brand, site, plans] = providers[key];
  const related = [...titles.keys()].filter((id) => cat(id) === key);
  return `<div class="crumb">${act("catalog", "‹　全部商品")}<span>/</span>${brand}</div>
    <div class="showroom ${key}">
      <div class="portrait">${artwork(sku, true)}<span>${icon(sku)} ${brand}</span></div>
      <article class="config">
        <div class="edition">${intent(sku)}　·　${unit(sku)}</div>
        <h1>${titles.get(sku)}</h1><p class="lead">${about[sku]}</p>
        ${related.length > 1 ? `<div class="plans" role="group" aria-label="选择套餐">${related.map((id) => `<button type="button" data-item="${id}" aria-pressed="${sku === id}">${titles.get(id).replace(brand + " ", "")}</button>`).join("")}</div>` : ""}
        ${choices()}
        <div class="buy-row" aria-live="polite">${orderTotal()}</div>
        <div class="buy-note">${checkoutMode === "zpay" ? "ZPAY 支付宝" : "支付宝"} · ${autoMode(checkoutMode) && available(sku).some((entry) => entry.price != null) ? "下单自动出码" : "客服确认后付款"} · ${key === "guide" ? "人工指导" : "客服办理"}</div>
        <div class="minor">${act("contact", "咨询客服")}${key !== "guide" ? external(site, "没有账号？") : ""}${external(plans, key === "guide" ? "软件介绍" : "查看权益")}${act("share", "分享")}</div>
      </article>
    </div>`;
}
function updateSelection() {
  for (const button of root.querySelectorAll("[data-region],[data-purpose]")) {
    const active = button.dataset.region === region || button.dataset.purpose === purpose;
    button.setAttribute("aria-pressed", String(active));
  }
  if (selectedPrice() !== undefined) root.querySelector(".offer-choices .callout")?.remove();
  root.querySelector(".buy-row").innerHTML = orderTotal();
}
function accountForm(register) {
  return `<section class="paper narrow"><span class="kicker">FRAMEAI　/　个人账号</span>
  <h1>${register ? "创建账号" : "登录 FrameAI"}</h1>
  <p>${["confirm", "detail"].includes(resume) ? "继续选购 " + titles.get(sku) + "，已为你保留选择。" : "保存自己的订单，随时查看付款入口与办理进度。"}</p>
  <form id="${register ? "register" : "login"}" method="post">
    <label>用户名<input name="username" autocomplete="username" minlength="4" maxlength="32" pattern="[A-Za-z0-9_\\-]{4,32}" placeholder="4–32 位英文字母、数字、_ 或 -" required></label>
    ${register ? '<label>联系邮箱<input name="email" type="email" maxlength="254" autocomplete="email" placeholder="用于接收客服回复" required></label>' : ""}
    <label>FrameAI 密码<input name="password" type="password" minlength="10" maxlength="96" autocomplete="${register ? "new" : "current"}-password" placeholder="${register ? "至少 10 位，请使用独立密码" : "请输入密码"}" required></label>
    ${register ? `<label class="check"><input type="checkbox" name="consent" required>同意保存账号资料用于登录、查单和客服回访。订单及预约保留 30 天。</label>` : ""}
    <button class="btn wide">${register ? "创建并继续" : "登录"}</button>
  </form>
  <div class="minor">${register ? act("login", "已有账号，登录") : act("register", "创建新账号")}${act("legacy", "旧订单 / 桌面查单")}</div>
  <p class="hint">请保存好用户名和密码。联系邮箱不用于登录或自动找回。${act("privacy", "隐私说明")}</p></section>`;
}
function confirmPage() {
  const automatic = autoMode(checkoutMode) && selectedPrice() !== null;
  return `<section class="paper narrow receipt">${act("detail", "‹　商品详情")}<h1>确认订单</h1>
  <div class="line">${artwork(sku, true)}<strong>${titles.get(sku)}</strong><b>${money(selectedPrice())}</b></div>
  ${breakdown()}${selection() ? `<div class="selection-summary">${selectionLabel(region, purpose)}</div>` : ""}
  <dl><dt>内容</dt><dd>${intent(sku)} · ${unit(sku)}</dd><dt>联系邮箱</dt><dd>${esc(user.email)}</dd><dt>付款</dt><dd>${automatic ? "下单后扫码支付" : "客服确认后，支付宝支付"}</dd></dl>
  <p>${automatic ? "支付宝到账后自动核对，无需上报。" : "提交订单不会扣款。"}${selection() ? "确认收款后，客服直接办理。" : "客服会联系你确认安排。"}</p>
  <form id="purchase" method="post"><label class="check"><input type="checkbox" name="consent" required>我已核对商品与价格，同意保留订单信息 30 天。</label>
  <button class="btn wide">${selectedPrice() === null ? "申请报价" : automatic ? "提交并获取付款码" : "提交订单"}　→</button></form>
  <div class="minor">${act("contact", "咨询客服")}${act("help", "购买与售后")}</div></section>`;
}
const copy = (value, label) =>
  `<button class="link" data-copy="${esc(value)}">${label}</button>`;
function contacts(specific) {
  const info = { ...contact };
  if (specific) info[specific.kind] = specific.value;
  return `${info.wechat ? `<div class="line"><span>客服微信</span><strong>${esc(info.wechat)}</strong>${copy(info.wechat, "复制")}</div>` : ""}
    ${info.email ? `<div class="line"><span>客服邮箱</span><strong>${esc(info.email)}</strong>${copy(info.email, "复制")}</div>` : ""}`;
}
function assistance() {
  return `<article class="paper narrow"><span class="kicker">FRAMEAI　/　人工服务</span><h1>联系客服</h1>
    <p>想确认套餐能不能办、需要多久或如何验收？可以先预约回访，无需付款。</p>
    ${contacts()}
    <h3>售前咨询</h3>
    ${consultation ? `<p class="callout">已预约 · ${esc(titles.get(consultation.service))}。客服将通过你的联系邮箱回访。重新预约会更新这条请求。</p>` : ""}
    <form id="consult" method="post"><label>想了解的商品<select name="service">${[...titles].map(([key, name]) => `<option value="${key}" ${sku === key ? "selected" : ""}>${name}</option>`).join("")}</select></label>
    <p>${user ? "回访邮箱　" + esc(user.email) : "使用 FrameAI 账号登记，客服会通过你的联系邮箱回复。"}</p>
    <button class="btn wide">${user ? (consultation ? "更新预约" : "预约人工回访") : "登录后预约"}</button></form>
    <h3>已下单，需要售后？</h3><p>${act("orders", "我的订单 →")}　打开对应订单后点“请求客服”。</p>
    <p class="hint">客服不会要求你交出第三方密码、验证码、登录会话或支付密码。只通过订单内的支付宝入口付款。</p></article>`;
}
function help() {
  return `<article class="paper narrow"><h1>购买与售后</h1>
    <h3>可以用自己的账号吗？</h3><p>会员充值需要本人可正常使用的账号。ChatGPT 套餐请按真实账单地区选择，未列出的地区可以先咨询客服。其他会员按所选套餐办理。FrameAI 账号只用来下单和查进度。</p>
    <h3>付款后如何办理？</h3><p>按订单提示付款。客服核实到账后就会办理，新会员单无需兑换。若旧单显示办理码，点“一键提交办理”即可。</p>
    <h3>在哪里看结果？</h3><p>打开“我的订单”查看进度，完成后在原平台核对权益。请勿提供密码、验证码或登录会话。</p>
    <h3>需要售后或退款？</h3><p>在订单里点“请求客服”，我们会核对支付记录与办理情况。取消订单不会自动退款。</p>
    <div class="actions">${act("orders", "查看我的订单", "btn")}${act("contact", "联系客服")}</div></article>`;
}
function privacy() {
  return `<article class="paper narrow"><h1>隐私说明</h1><p>FrameAI 保存用户名、密码的加盐摘要和联系邮箱，供账号登录、查单和人工联系。浏览器使用必要的登录 Cookie，不在本地存储订单或第三方账号资料。</p>
    <h3>订单与售前咨询</h3><p>保存商品、地区、办理用途、含服务费总价、办理码、提交时间、联系邮箱、办理进度、专用付款入口和咨询记录，供本人与授权工作人员查看。订单及预约创建 30 天后按日清理。账号资料独立保存，不随订单清除。</p>
    <h3>付款信息</h3><p>启用 ZPAY 时，支付服务接收付款人的 IP、支付流水号、商品名称和实付总额，用于生成付款入口与核账。本站不保存原始客户端 IP。请仅在订单内进入支付页面。</p>
    <h3>你的选择</h3><p>商品介绍无需登录。可随时退出账号，联系人工客服申请更正或删除个人资料。支付宝及各产品官网使用其自己的隐私规则。</p>
    <p>请勿提供第三方登录密码、验证码、会话或银行卡资料。</p>${act("contact", "联系客服 →")}</article>`;
}
function oldLookup() {
  return `<section class="paper narrow"><h1>旧订单与桌面订单</h1>
    <p>仅查询未绑定网站账号的历史订单或 Windows 公测版订单。网站新订单请登录后查看。</p>
    <form id="legacy" method="post"><label>订单号<input name="orderId" maxlength="36" required></label>
    <label>下单邮箱<input name="email" type="email" maxlength="254" required></label>
    <button class="btn wide">查看进度</button></form><div class="minor">${act("orders", "我的订单")}</div></section>`;
}
function orders(items) {
  return `<header class="intro"><div><h1>我的订单</h1><p>最近 30 天 · ${esc(user.email)}</p></div>${act("legacy", "查旧订单 / 桌面订单")}</header>
    ${consultation ? `<div class="callout">已预约 ${esc(titles.get(consultation.service))} 回访　${act("contact", "查看客服")}</div>` : ""}
    <section class="paper history">${
      items.length
        ? items
            .map(
              (
                item,
              ) => `<button class="history-row ${cat(item.service)}" data-order="${esc(item.orderId)}">
      <span class="tile">${icon(item.service)}</span><span><b>${esc(titles.get(item.service))}</b><small>${moment(item.createdAt)}　·　尾号 ${esc(item.orderId.slice(-6))}</small></span>
      <span>${money(item.price)}</span><span class="badge">${esc(item.fulfillment?.claimState === "ready" && item.stage === "paid" ? "已付款 · 待提交办理" : item.fulfillment?.claimState === "claimed" && item.stage === "paid" ? "已收款 · 待充值" : autoMode(item.paymentMode) && item.stage === "paid" ? "已收款 · 待充值" : stages[item.stage]?.[0])}</span><span>›</span>
    </button>`,
            )
            .join("")
        : `<div class="empty"><h2>还没有网站订单</h2><p>选好套餐后，付款与办理进度都会显示在这里。</p>${act("catalog", "去选购", "btn")}</div>`
    }</section>`;
}
function fulfillmentPanel(data) {
  const f = data.fulfillment;
  if (!f) return "";
  const paid = ["paid", "processing", "done"].includes(data.stage);
  const summary = `<p>${selectionLabel(f.region, f.purpose)}</p>${breakdown(data.price, f)}`;
  const canClaim = paid && f.claimState === "ready" && !f.autoSubmit && f.cdk && !legacyEmail;
  return `<section class="fulfillment" data-claim-state="${f.claimState}">${summary}
    ${canClaim ? `<div class="claim-code"><code>${esc(f.cdk)}</code>${copy(f.cdk, "复制办理码")}</div>${act("claim", "一键提交办理", "btn wide")}` : ""}
  </section>`;
}
function renderProgress(data, auto) {
  const { stage, service, price, paymentUrl, supportRequested } = data;
  const automatic = autoMode(data.paymentMode);
  const pay =
    paymentUrl &&
    stage === "awaiting_payment" &&
    (!automatic || data.paymentState === "waiting");
  let [label, description] = stages[stage];
  if (stage === "pending" && !automatic)
    [label, description] = ["订单已提交", "客服确认后，支付宝付款入口会显示在这里。"];
  if (stage === "awaiting_payment" && !automatic)
    [label, description] = ["请付款", "核对商户和金额，支付后返回本页申请核对。"];
  if (stage === "reported")
    [label, description] = ["正在核对付款", "已收到你的付款反馈，无需重复支付。"];
  if (automatic && ["pending", "awaiting_payment"].includes(stage)) {
    [label, description] = data.paymentState === "creating"
      ? ["正在生成付款码", "本页会自动刷新。"]
      : data.paymentState === "waiting"
        ? ["请付款", "付款后自动核对，无需上报。"]
        : ["待人工查账", "暂时无法确认付款状态，请联系客服，避免重复支付。"];
  }
  if (stage === "paid") {
    [label, description] = data.fulfillment?.claimState === "ready"
      ? ["已付款 · 待提交办理", "点下方按钮提交本单，无需另行兑换。"]
      : [cat(service) === "guide" ? "已收款" : "已收款 · 待充值", "订单已交给客服。需要补充信息时，我们会通过下单邮箱联系你。"];
  }
  if (stage === "processing")
    [label, description] = ["正在办理", "客服已接单，完成后会在这里更新。"];
  if (stage === "done")
    [label, description] = ["办理完成", deliveryGuide(service)];
  const progress = ["pending", "awaiting_payment", "reported", "paid", "processing", "done"].indexOf(stage);
  const site = providers[cat(service)][1];
  frame(
    `<div class="crumb">${act(legacyEmail ? "legacy" : "orders", "‹　返回查单")}<span>/</span>订单详情</div>
    <div class="split receipt" data-stage="${stage}"><section class="paper">
      <div class="line">${artwork(service, true)}<strong>${titles.get(service)}</strong><b>${money(price)}</b></div>
      <div role="status"><h1>${label}</h1><p>${description}</p></div>
      ${progress < 0 ? "" : `<ol class="progress" aria-label="办理进度">${["下单", "付款", "核对", "收款", "办理", "完成"].map((name, i) => `<li class="${i <= progress ? "on" : ""}" ${i === progress ? 'aria-current="step"' : ""}>${name}</li>`).join("")}</ol>`}
      ${pay ? `<section class="pay"><div id="qr"></div><div><b>${data.paymentMode === "zpay" ? "ZPAY 支付宝" : "支付宝"} · ${money(price)}</b>
        ${act("pay", "进入支付宝付款 ↗", "btn")}${automatic ? "" : act("reported", "我已付款，申请核对", "outline")}</div></section>` : ""}
      ${stage === "done" && cat(service) !== "guide" ? external(site, "前往" + providers[cat(service)][0] + " 核对") : ""}
      ${fulfillmentPanel(data)}
      <div class="serial">${data.orderId} ${copy(data.orderId, "复制单号")}</div>
      <div class="minor">${act("refresh", "刷新进度")}<small>自动更新</small></div>
    </section><aside class="paper checkout"><h2>订单客服</h2>${contacts(data.contact)}
    <p>${supportRequested ? "已收到请求，客服会通过下单邮箱联系你。" : "需要帮助？客服可以直接查看这笔订单。"}</p>
    <button data-go="support" class="outline wide" ${supportRequested ? "disabled" : ""}>${supportRequested ? "已请求客服" : "请求客服"}</button>
    <p class="hint">无需提供密码或验证码。</p></aside></div>`,
    !auto,
  );
  if (pay) {
    const node = document.getElementById("qr");
    import("./order-qr.js")
      .then(({ renderPaymentQR }) => {
        if (node.isConnected && last === data)
          renderPaymentQR(node, paymentUrl, data.paymentMode);
      })
      .catch(() => {
        node.textContent = "请使用付款按钮";
      });
  }
}
function resetProgress() {
  clearTimeout(timer);
  last = null;
}
function schedule() {
  clearTimeout(timer);
  timer = window.setTimeout(
    () => {
      if (page !== "status") return;
      if (!document.hidden && !busy) void progress("read", true).catch(failed);
      else schedule();
    },
    autoMode(last?.paymentMode) &&
      ["creating", "waiting"].includes(last.paymentState)
      ? 5000
      : ["pending", "paid", "reported", "processing"].includes(last?.stage) ? 10000 : 30000,
  );
}
async function progress(action, auto = false) {
  const key = ++epoch;
  clearTimeout(timer);
  try {
    const data = await api(legacyEmail ? "legacy" : "status", {
      orderId,
      action,
      ...(legacyEmail ? { email: legacyEmail } : {}),
    });
    if (key !== epoch) return;
    if (!validStatus(data, orderId)) throw Error("status");
    page = "status";
    if (auto && JSON.stringify(last) === JSON.stringify(data)) return;
    last = data;
    renderProgress(data, auto);
  } finally {
    if (key === epoch && page === "status") schedule();
  }
}
function navigate(target, replace = false) {
  if (target === "orders" && !user) {
    resume = "orders";
    target = "login";
  } else if (
    (target === "login" || target === "register") &&
    !["register", "login"].includes(page)
  ) {
    resume = ["detail", "contact", "orders"].includes(page) ? page : "catalog";
  }
  const url =
    target === "detail"
      ? "/?service=" + sku + "#catalog"
      : target === "orders"
        ? "/?orders=1"
        : target === "home"
          ? "/"
          : "/#" + target;
  if (!["confirm", "login", "register"].includes(target)) {
    window.history[replace ? "replaceState" : "pushState"](null, "", url);
  }
  return show(target);
}
async function show(target) {
  const key = ++epoch;
  resetProgress();
  legacyEmail = "";
  page = target;
  if (page === "orders") {
    if (!user) {
      resume = "orders";
      return show("login");
    }
    frame('<div class="empty">正在读取订单…</div>');
    const [info, result] = await Promise.all([api("session"), api("orders")]);
    if (key !== epoch) return;
    applySession(info);
    if (!user) return show("login");
    return frame(orders(result.items));
  }
  if (page === "contact") {
    const info = await api("session");
    if (key !== epoch) return;
    applySession(info);
  }
  if (page === "confirm" && !user) return show("login");
  if (page === "confirm" && selectedPrice() === undefined) return show("detail");
  const views = {
    home,
    catalog,
    detail,
    confirm: confirmPage,
    contact: assistance,
    legacy: oldLookup,
    help,
    privacy,
    login: () => accountForm(false),
    register: () => accountForm(true),
  };
  frame((views[target] || home)());
}
function restore() {
  const url = new URL(location.href);
  const item = url.searchParams.get("service");
  if (titles.has(item)) {
    if (item !== sku) { region = "default"; purpose = "open"; draft = null; }
    sku = item;
    return show("detail");
  }
  if (url.searchParams.get("orders") === "1") return show("orders");
  const hash = url.hash.slice(1);
  return show(
    ["contact", "catalog", "privacy", "legacy", "help"].includes(hash)
      ? hash
      : "home",
  );
}
function failed(e) {
  if (page === "status" && autoMode(last?.paymentMode)) {
    const data = { ...last, paymentUrl: null, paymentState: "review" };
    last = data;
    renderProgress(data, true);
  }
  if (e.status === 401 && user) {
    applySession({ user: null, contact });
    draft = null;
    resume = "orders";
    void show("login");
  } else if (page === "orders") {
    frame(
      `<section class="paper narrow"><h2>订单暂时无法加载</h2>${act("orders", "重试")}</section>`,
    );
  }
  say(message(e));
}
async function perform(task) {
  if (busy) return;
  busy = true;
  root.setAttribute("aria-busy", "true");
  try {
    await task();
  } catch (e) {
    failed(e);
  } finally {
    busy = false;
    root.removeAttribute("aria-busy");
  }
}
async function finishForm(form) {
  const read = (name) => form.elements.namedItem(name).value.trim();
  if (form.id === "register" || form.id === "login") {
    const data = {
      username: read("username"),
      password: form.elements.namedItem("password").value,
    };
    if (form.id === "register") data.email = read("email");
    const info = await api(form.id, data);
    applySession(info);
    form.reset();
    draft = null;
    return navigate(resume, true);
  }
  if (form.id === "purchase") {
    if (!user || !form.elements.namedItem("consent").checked || selectedPrice() === undefined) return;
    const current = await api("session");
    if (current.user?.username !== user.username) {
      draft = null;
      applySession(current);
      await show("detail");
      return say("当前登录账号已变化，请核对身份后重新确认。");
    }
    if (
      !draft ||
      draft.service !== sku ||
      draft.expectedPrice !== selectedPrice() ||
      JSON.stringify(draft.selection) !== JSON.stringify(selection())
    ) {
      draft = {
        service: sku,
        expectedPrice: selectedPrice(),
        ...(selection() ? { selection: selection() } : {}),
        requestId: crypto.randomUUID(),
        consent: true,
      };
    }
    let receipt;
    try {
      receipt = await api("purchase", draft);
    } catch (e) {
      if (e.code !== "price_changed") throw e;
      draft = null;
      await loadPrices();
      await show("detail");
      return say("商品价格已更新，请重新核对后下单。");
    }
    if (!validId.test(receipt.orderId)) throw Error("receipt");
    orderId = receipt.orderId;
    draft = null;
    window.history.pushState(null, "", "/?orders=1");
    page = "status";
    frame(
      `<article class="paper narrow"><h2>订单已提交</h2>${act("orders", "返回我的订单")}</article>`,
    );
    return progress("read");
  }
  if (form.id === "legacy") {
    orderId = read("orderId").toLowerCase();
    if (!validId.test(orderId)) return say("请核对完整的订单号。");
    legacyEmail = read("email");
    return progress("read");
  }
  if (form.id === "consult") {
    const consultSku = read("service");
    if (!user) return navigate("login");
    await api("consult", { service: consultSku });
    await show("contact");
    return say("已预约人工回访，请留意你的联系邮箱。");
  }
}
async function click(node) {
  const { go, item, order, filter, region: nextRegion, purpose: nextPurpose, copy: value } = node.dataset;
  if (item && titles.has(item)) {
    if (sku === item && page === "detail") return;
    if (sku !== item) {
      if (page !== "detail" || cat(sku) !== cat(item)) {
        region = "default";
        purpose = "open";
      }
      draft = null;
    }
    sku = item;
    if (!available(sku).some((entry) => entry.region === region)) region = "default";
    if (page === "detail") {
      window.history.replaceState(null, "", "/?service=" + sku + "#catalog");
      frame(detail(), false);
      root.querySelector(".plans [aria-pressed=true]")?.focus({ preventScroll: true });
      return;
    }
    return navigate("detail");
  }
  if (nextRegion && regional(sku) && offers.has(sku) && offers.get(sku).regions.some((entry) => entry.region === nextRegion)) {
    region = nextRegion; draft = null; return updateSelection();
  }
  if (nextPurpose && Object.hasOwn(purposes, nextPurpose) && offers.has(sku)) {
    purpose = nextPurpose; draft = null; return updateSelection();
  }
  if (go === "claim" && !legacyEmail && !last?.fulfillment?.autoSubmit && last?.fulfillment?.claimState === "ready" && ["paid", "processing", "done"].includes(last.stage) && last.fulfillment.cdk) {
    const cdk = last.fulfillment.cdk;
    await api("claim", { orderId, cdk });
    return progress("read");
  }
  if (filter && Object.hasOwn(labels, filter)) {
    group = filter;
    return show("catalog");
  }
  if (order && validId.test(order)) {
    orderId = order;
    legacyEmail = "";
    return progress("read");
  }
  if (value || go === "share") {
    const str = value || location.origin + "/?service=" + sku + "#catalog";
    try {
      await navigator.clipboard.writeText(str);
      say("已复制");
    } catch {
      say("请手动复制 " + str);
    }
    return;
  }
  if (go === "resetRegion") {
    region = "default";
    draft = null;
    return show("detail");
  }
  if (go === "buy") {
    if (selectedPrice() === undefined) {
      root.querySelector("[data-region]")?.focus();
      return say("请选择账号的账单地区。");
    }
    if (user) return navigate("confirm");
    resume = "confirm";
    return show("register");
  }
  if (go === "logout") {
    applySession(await api("logout"));
    draft = null;
    orderId = "";
    resume = "catalog";
    return navigate("home", true);
  }
  if (go === "pay" && last?.paymentUrl && validStatus(last, orderId)) {
    // Re-read before opening so an expired/review code is never reused.
    if (autoMode(last.paymentMode)) await progress("read", true);
    if (
      !last?.paymentUrl ||
      last.stage !== "awaiting_payment" ||
      (autoMode(last.paymentMode) && last.paymentState !== "waiting")
    )
      return;
    // Verification can outlast browser popup activation. The back link is the
    // authenticated order list, never a URL with an email or payment token.
    if (autoMode(last.paymentMode)) window.location.assign(last.paymentUrl);
    else window.open(last.paymentUrl, "_blank", "noopener,noreferrer");
    return;
  }
  if (go === "reported" && autoMode(last?.paymentMode)) return;
  if (go === "support" || go === "reported" || go === "refresh")
    return progress(go === "refresh" ? "read" : go);
  if (go === "catalog" || go === "detail") {
    try {
      await loadPrices();
    } catch {
      prices.clear();
      offers.clear();
      region = "default";
      draft = null;
      say("价目暂时无法更新，请稍后重新打开商品。");
    }
  }
  if (go) return navigate(go);
}
document.addEventListener("submit", (ev) => {
  ev.preventDefault();
  if (ev.target.checkValidity()) void perform(() => finishForm(ev.target));
});
document.addEventListener("click", (ev) => {
  const node = ev.target.closest(
    "[data-go],[data-order],[data-copy],[data-item],[data-filter],[data-region],[data-purpose]",
  );
  if (!node || node.disabled || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
  ev.preventDefault();
  if (!sessionReady) return say("正在连接商店，请稍后重试。");
  void perform(() => click(node));
});
window.addEventListener("popstate", () => {
  if (!busy) void restore().catch(failed);
});
window.addEventListener("pagehide", () => {
  ++epoch;
  resetProgress();
});
window.addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
async function start() {
  const [session, market] = await Promise.allSettled([
    api("session"),
    loadPrices(),
  ]);
  if (session.status === "fulfilled") applySession(session.value);
  else {
    applySession({ user: null });
    say("无法读取登录状态，请重新登录。");
  }
  if (market.status === "rejected") say("实时价格暂不可用，请稍后重试。");
  await restore();
}
void start().catch(failed);
