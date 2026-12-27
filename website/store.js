import { titles, symbol, validStatus, stages, deliveryGuide } from "./app.js?v=df91126392cc";

// Keep the desktop catalog stable. The website also offers personal onboarding.
const webTitles = new Map([...titles, ["registration-help", "新账号注册指导"]]);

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
  "registration-help": "一对一指导你注册本人账号，设置登录和找回方式。",
  install: "一对一指导安装 Windows 版 FrameAI，完成首次启动。",
  setup: "一对一整理工作区，配置工具和用量查看。",
};
const guideId = "registration-help";
const features = {
  "chatgpt-go": "适合日常问答、翻译和短文写作，偶尔上传文件或生成图片。",
  "chatgpt-plus": "分析文件、生成图片、研究资料，也能用 Codex 辅助编程。适合每天使用 ChatGPT 的人。",
  "chatgpt-pro-100": "需要经常处理复杂推理、深度研究和编程任务时，可从这档 Pro 开始。",
  "chatgpt-pro-200": "比 Pro 100 提供更高的用量，适合反复调试代码、持续分析多个长文档。",
  "chatgpt-pro-500": "三档 Pro 中用量最高的一档，适合密集开发、多项目并行和长时间研究。",
  "claude-pro": "用 Claude 阅读长文、整理资料和编写代码。适合日常写作和开发。",
  "claude-max": "适合在 Claude 和 Claude Code 中连续工作、经常触及 Pro 用量上限的人。",
  "claude-ultra": "面向高频使用者。请先让客服核实账号可开通的具体套餐与权益。",
  "google-plus": "在 Gemini 里整理资料、概括长文，辅助日常写作和学习。",
  "google-pro": "适合使用 Gemini 研究资料、编写代码和分析文件。",
  "google-ultra-5x": "面向频繁制作图像、视频和多媒体内容的个人创作者。",
  "google-ultra-20x": "适合持续高强度创作。请先确认账号支持所需的工具和用量档位。",
  "codex-credits": "为已有订阅加购 250 点 Codex 用量。可完成的任务数取决于模型和任务复杂度。",
  install: "协助在一台 Windows 电脑上安装并打开 FrameAI，核对运行环境和首次启动结果。",
  setup: "围绕你的工作区做一次配置指导，检查工具连接和使用入口。密钥由你在自己的设备上输入。",
  "registration-help": "一次指导覆盖一个平台的一个个人账号。客服陪你走完注册步骤，检查登录和找回方式。你本人填写资料、验证并保管账号。",
};
const useAdvice = {
  open: "适合免费用户或原订阅已到期的账号。",
  upgrade: "更换更高档位前，请先核对原套餐及升级条件。",
  renew: "请核对原订阅渠道和到期日，避免与自动续费重复扣款。",
};
function termsFor(id) {
  if (id === guideId) return {
    scope: "费用仅含一对一指导。请自备邮箱和本人可用的验证方式。会员需另购，平台自行审核注册资格。",
    receive: "客服通过下单邮箱约定指导。全程由你本人操作，不交接账号或密码。",
    check: "确认可以自行登录、收取验证邮件并找回账号。",
    risk: "注册资格、身份验证和审核结果由相应平台决定。不能代为验证，也无法保证通过。",
  };
  if (cat(id) === "guide") return {
    scope: "请准备可使用的 Windows 电脑。仅含一次操作指导，第三方订阅和 API 费用另计。",
    receive: "客服通过下单邮箱联系你，约定指导内容。请在本人设备上操作。",
    check: id === "install" ? "完成后确认 FrameAI 可以正常启动。" : "按约定的配置清单逐项核对连接状态。",
    risk: "企业设备权限、系统版本或网络策略可能影响配置。请先确认有权安装或修改设置。",
  };
  if (id === "codex-credits") return {
    scope: "需要已经支持购买点数的本人订阅。仅增加点数，不延长会员有效期，也不计入 API 余额。",
    receive: "核账后转交客服办理，点数加到符合条件的原账号。无需另行兑换。",
    check: "在 Codex 的用量页面核对点数变动。",
    risk: "各模型的点数消耗会变化。可加购资格、可用模型和用量规则由平台决定。",
  };
  return {
    scope: "为本人现有账号办理 1 个月会员。一次下单，FrameAI 不自动续费。费用不含新账号或单独的 API 余额。",
    receive: "核账后请在原订单确认办理账号、会员状态和授权。客服核对可用渠道后，通过下单联系邮箱发送独立渠道的邀请或办理说明；需要授权时，由你本人在自己的设备上完成。仅按订单提示回填不含秘密的渠道业务单号，等待客服核实权益。请勿分享 Session、密码、验证码或兑换码。",
    check: {chatgpt:"在 ChatGPT 的设置中核对订阅档位和有效期。",claude:"在 Claude 设置的 Billing 页面核对套餐与账单。",google:"在 Google One 会员页面核对套餐和有效期。"}[cat(id)],
    risk: `原平台可能调整模型、配额、可用功能和${cat(id) === "chatgpt" ? "地区" : "开通"}资格。系统故障或账号限制也可能影响使用，我们无法承诺固定次数、速度或解除限制。`,
  };
}
function introduction(id) {
  const info = termsFor(id);
  return `<section class="product-info" aria-label="商品介绍">
    <h2>服务内容</h2><p>${info.scope}</p>
    <details open><summary>付款后去哪里查看？</summary>
      <p>${info.receive}</p><p>进入「我的订单」查看进度。${info.check}</p></details>
    <details><summary>售后与服务范围</summary>
      <p>未到账、重复付款、交付与订单不符或权益提前失效，请在原订单点「请求客服」。请保留订单号，截图先遮住个人信息。</p>
      <p>客服会核对收款和办理记录，通过下单邮箱回复。因我方操作错误导致的问题由我们负责纠正，重复收款或无法履约时核实退款，不影响你依法享有的权利。</p>
      <p>订单保留 30 天。记录清理后仍可通过「咨询客服」提供订单号，请勿重复付款。</p>
      <p>${info.risk}</p>
      <p>请勿发送密码、验证码、会话或银行卡资料。</p>
      <div class="minor">${act("orders","我的订单")}${act("help","查看售后说明")}</div>
    </details></section>`;
}
function registrationLink() {
  const price = prices.get(guideId);
  if (price === undefined) return "";
  return `<a class="start-guide" href="?service=${guideId}#catalog" data-item="${guideId}"><span>没有账号？<strong>一对一注册指导</strong></span><b>${money(price)}　›</b></a>`;
}
const providerName = (key) => key === "guide" ? "FrameAI" : labels[key];
const cat = (id) =>
  ["install", "setup", "registration-help"].includes(id) ? "guide" : id.split("-")[0];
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
  return { region, purpose, minutes: offer.minutes, autoSubmit: true };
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
    ).join("")}</div><p class="purpose-note">${useAdvice[purpose]}</p>`}
  </section>`;
}
function product(id) {
  return `<a class="product ${cat(id)}" href="?service=${id}#catalog" data-item="${id}">
    <div class="cover">${artwork(id)}<span>${unit(id)}</span></div>
    <h3>${webTitles.get(id)}</h3><p>${about[id]}</p>
    <span class="cost"><b>${cardPrice(id)}${lowestRegion(id)}</b><i aria-hidden="true">↗</i></span></a>`;
}
const selected = params.get("service");
let sku = webTitles.has(selected) ? selected : "chatgpt-plus";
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
let handoffDraft = null;
let redemptionDraft = null;
const subscriptions = { inactive: "无有效会员 / 已到期", active: "已有有效会员", unknown: "不确定，需客服核对" };
const deliveryCopy = {
  waiting: ["等待客服接单", "确认账号后，请留意下单邮箱和本页进度。"],
  ready: ["客服已接单", "客服正在核对账号、套餐和地区，生成办理单前可修改确认信息。"],
  started: ["正在办理", "账号信息已锁定。如需更正，请在本单请求客服。需要登录时仅由你本人操作。"],
  submitted: ["已登记受理，等待核实", "受理记录不代表权益到账，请等待客服核实原交易。"],
  hold: ["办理暂停，待核对", "请在本单请求客服并留意下单邮箱。请勿重复付款或重复办理。"],
  done: ["办理完成", "请在本人账号核对套餐与有效期。如有不符，请在本单请求客服。"],
};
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
  const timeout = setTimeout(() => controller.abort(), endpoint === "purchase" ? 40000 : endpoint === "payment-code" ? 65000 : 15000);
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
  if (e.code === "invalid_reference") return "请仅填写不含秘密的渠道业务单号，勿提交登录资料、链接或兑换码。";
  if (e.code === "redemption_conflict") return "本单当前不能回填，请刷新进度或请求本单客服。";
  if (e.code === "handoff_locked") return "办理信息已锁定，请刷新进度；需要更正时请请求本单客服。";
  if (e.code === "stale_order") return "办理信息已更新，请刷新后重新核对确认。";
  if (e.code === "contact_required") return "请先填写联系邮箱，方便客服跟进订单。";
  if (e.code === "invalid_contact") return "请核对联系邮箱的格式。";
  if (e.code === "contact_changed") return "账号的联系邮箱已更新。请先查看我的订单，确认后再下单。";
  if (e.status === 429) return "操作较频繁，请稍后重试。";
  if (e.status === 401) return "用户名或密码不正确，或登录已过期。";
  if (e.status === 404)
    return "没有找到有效订单。请核对查单方式、订单号和原邮箱。";
  if (e.status === 400 && e.code === "invalid_credentials" && ["register", "login"].includes(page))
    return "请核对用户名和密码。用户名仅支持英文字母、数字、下划线和短横线。";
  if (e.status === 400 && page === "confirm")
    return "订单信息未通过校验，请返回商品详情核对套餐和价格。";
  if (e.status === 400) return "请核对填写的内容后重试。";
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
  for (const id of webTitles.keys()) {
    const p = next.get(id);
    if (p !== null && !(Number.isSafeInteger(p) && p >= 1 && p <= 100000))
      throw Error("price");
  }
  const nextOffers = new Map();
  for (const { id, offer } of items) {
    if (!offer || !membership(id)) continue;
    if ((offer.fee !== undefined && (!Number.isSafeInteger(offer.fee) || offer.fee < 0)) || !Number.isSafeInteger(offer.minutes) || offer.minutes < 1 || (regional(id) && !Array.isArray(offer.regions))) throw Error("offer");
    const seen = new Set();
    for (const entry of regional(id) ? offer.regions : []) {
      if (entry.region === "default" || !Object.hasOwn(regions, entry.region) || seen.has(entry.region) || !Number.isSafeInteger(entry.price) || entry.price <= (offer.fee ?? 0) || entry.price > 100000) throw Error("region");
      seen.add(entry.region);
    }
    if (next.get(id) !== null && next.get(id) <= (offer.fee ?? 0)) throw Error("fee");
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
  const ids = [...webTitles.keys()];
  const panels = ["chatgpt", "claude", "google"].map((key) => {
    const plans = ids.filter((id) => cat(id) === key);
    const brand = providerName(key);
    return `<section class="plan-panel ${key}" aria-labelledby="brand-${key}">
      <div class="cover">${artwork(plans[0], true)}<span>1 个月</span></div>
      <h2 id="brand-${key}">${icon(plans[0])}${brand}</h2>
      ${plans.map((id) => priceLink(id, webTitles.get(id).replace(brand + " ", ""))).join("")}
    </section>`;
  });
  return `<header class="shop-intro"><div><span class="kicker">FRAMEAI　/　会员商店</span>
    <h1>选择你的 AI 会员</h1></div>
    ${act("catalog", "查看全部商品　→", "outline")}</header>
    <div class="grid picks">${panels.join("")}</div>
    <section class="extras" aria-label="点数与指导">${ids.filter((id) => !membership(id)).map((id) => priceLink(id, webTitles.get(id))).join("")}</section>
    <div class="strip"><img src="/logo.svg" width="40" height="40" alt=""><div><strong>FrameAI 桌面端</strong><p>免费开源，一处管理常用 AI 工具与用量。</p></div><a class="link" href="downloads/FrameAI-CC-4.0.62-win-x64.zip" download>下载 Windows 版 ↓</a></div>`;
}
function catalog() {
  const items = [...webTitles.keys()].filter(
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
    ${needsRegion ? `<p class="hint">选择地区后确认价格</p>` : ""}</div>
    <button class="btn buy" data-go="buy" ${price === undefined && !needsRegion ? "disabled" : ""}>${label}</button>`;
}
function detail() {
  const key = cat(sku);
  const brand = providerName(key);
  const related = [...webTitles.keys()].filter((id) => cat(id) === key);
  return `<div class="crumb">${act("catalog", "‹　全部商品")}<span>/</span>${brand}</div>
    <div class="showroom ${key}">
      <div class="portrait">${artwork(sku, true)}<span>${icon(sku)} ${brand}</span></div>
      <article class="config">
        <div class="edition">${intent(sku)}　·　${unit(sku)}</div>
        <h1>${webTitles.get(sku)}</h1><p class="lead">${features[sku]}</p>
        ${related.length > 1 ? `<div class="plans" role="group" aria-label="选择套餐">${related.map((id) => `<button type="button" data-item="${id}" aria-pressed="${sku === id}">${webTitles.get(id).replace(brand + " ", "")}</button>`).join("")}</div>` : ""}
        ${choices()}
        <div class="buy-row" aria-live="polite">${orderTotal()}</div>
        <div class="buy-note">支付宝 · ${autoMode(checkoutMode) && available(sku).some((entry) => entry.price != null) ? "下单自动出码" : "客服确认后付款"} · ${key === "guide" ? "人工指导" : "客服办理"}</div>
        ${membership(sku) ? registrationLink() : ""}
        <div class="minor">${act("contact", "咨询客服")}${act("help", "购买与售后")}${act("share", "分享")}</div>
      </article>
      ${introduction(sku)}
    </div>`;
}
function updateSelection() {
  for (const button of root.querySelectorAll("[data-region],[data-purpose]")) {
    const active = button.dataset.region === region || button.dataset.purpose === purpose;
    button.setAttribute("aria-pressed", String(active));
  }
  if (selectedPrice() !== undefined) root.querySelector(".offer-choices .callout")?.remove();
  const advice = root.querySelector(".purpose-note");
  if (advice) advice.textContent = useAdvice[purpose];
  root.querySelector(".buy-row").innerHTML = orderTotal();
}
function accountForm(register) {
  return `<section class="paper narrow"><span class="kicker">FRAMEAI　/　个人账号</span>
  <h1>${register ? "创建账号" : "登录 FrameAI"}</h1>
  <p>${["confirm", "detail"].includes(resume) ? "继续选购 " + webTitles.get(sku) + "，已为你保留选择。" : "保存自己的订单，随时查看付款入口与办理进度。"}</p>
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
  const email = user.email?.trim();
  return `<section class="paper narrow receipt">${act("detail", "‹　商品详情")}<h1>确认订单</h1>
  <div class="line">${artwork(sku, true)}<strong>${webTitles.get(sku)}</strong><b>${money(selectedPrice())}</b></div>
  ${selection() ? `<div class="selection-summary">${selectionLabel(region, purpose)}</div>` : ""}
  <form id="purchase" method="post">
  <dl class="purchase-summary">
    <dt>内容</dt><dd>${intent(sku)} · ${unit(sku)}</dd>
    ${email ? `<dt>联系邮箱</dt><dd>${esc(email)}</dd>` :
      `<dt class="email-title"><label for="checkout-email">联系邮箱</label></dt>
       <dd class="email-entry">
         <input id="checkout-email" type="email" name="contactEmail" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="请输入联系邮箱" aria-describedby="contact-note" required>
         <small id="contact-note" class="hint">用于接收客服回复。下单后保存，下次无需再填。</small>
       </dd>`}
    <dt>付款</dt><dd>${automatic ? "下单后扫码支付" : "客服确认后，支付宝支付"}</dd>
  </dl>
  <p class="checkout-help">${automatic ? "支付宝到账后自动核对，无需上报。" : "提交订单不会扣款。"}${termsFor(sku).receive}</p>
  <details class="terms-check"><summary>服务范围与售后</summary><p>${termsFor(sku).scope}</p>
  <p>${termsFor(sku).risk}</p><p>如未到账、重复付款或交付有误，在原订单点「请求客服」。我们会核实并纠正差错，无法履约时核实退款。</p></details>
  <label class="check"><input type="checkbox" name="consent" required>我已核对商品与价格，${email ? "" : "同意将邮箱保存为此账号的联系邮箱，并"}同意保留订单信息 30 天。</label>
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
    ${consultation ? `<p class="callout">已预约 · ${esc(webTitles.get(consultation.service))}。客服将通过你的联系邮箱回访。重新预约会更新这条请求。</p>` : ""}
    <form id="consult" method="post"><label>想了解的商品<select name="service">${[...webTitles].map(([key, name]) => `<option value="${key}" ${sku === key ? "selected" : ""}>${name}</option>`).join("")}</select></label>
    <p>${user ? "回访邮箱　" + esc(user.email) : "使用 FrameAI 账号登记，客服会通过你的联系邮箱回复。"}</p>
    <button class="btn wide">${user ? (consultation ? "更新预约" : "预约人工回访") : "登录后预约"}</button></form>
    <h3>已下单，需要售后？</h3><p>${act("orders", "我的订单 →")}　打开对应订单后点“请求客服”。</p>
    <p class="hint">客服不会要求你交出第三方密码、验证码、登录会话或支付密码。只通过订单内的支付宝入口付款。</p></article>`;
}
function help() {
  return `<article class="paper narrow"><h1>购买与售后</h1>
    <h3>可以用自己的账号吗？</h3><p>会员充值需要本人可正常使用的账号。ChatGPT 套餐请按真实账单地区选择，未列出的地区可以先咨询客服。其他会员按所选套餐办理。FrameAI 账号只用来下单和查进度。</p>
    <h3>付款后如何办理？</h3><p>到账后打开「我的订单」，在会员订单里确认办理账号和当前订阅。客服锁单前可以修改。若需要本人授权，客服会通过下单邮箱发送独立渠道说明。请自行核实渠道身份并亲自操作，完成后仅回填渠道业务单号；回填不代表已交付。若旧单显示办理码，请先点「一键提交办理」。</p>
    <h3>在哪里看结果？</h3><p>打开“我的订单”查看进度，完成后在原平台核对权益。请勿提供密码、验证码或登录会话。</p>
    <h3>还没有平台账号？</h3><p>注册 FrameAI 商城账号免费。需要专人指导开通个人账号时，可单独购买注册指导。服务按次计费，会员另购，平台审核由本人完成。</p>${registrationLink()}
    <h3>未到账、重复付款或交付有误</h3><p>请勿重复支付。在「我的订单」打开原订单，点「请求客服」。保留单号、发生时间和已遮挡个人信息的截图，我们会通过下单邮箱联系你。订单记录保留 30 天，请及时保存单号。找不到原单也可联系客服。</p>
    <h3>订阅期间遇到问题</h3><p>提前失效、套餐不符或用量未更新时，我们会核对办理记录。因我方差错导致的问题由我们负责纠正，无法履约或确认重复收款时核实退款。取消订单不会自动退款，请与客服确认处理结果。</p>
    <h3>哪些情况会影响使用？</h3><p>模型效果、限额、原平台故障、地区资格或账号审核可能变化。我们会协助排查，但不能保证解除限制或恢复特定功能。这些说明不影响你依法享有的权利。</p>
    <div class="actions">${act("orders", "查看我的订单", "btn")}${act("contact", "联系客服")}</div></article>`;
}
function privacy() {
  return `<article class="paper narrow"><h1>隐私说明</h1><p>FrameAI 保存用户名、密码的加盐摘要和联系邮箱，供账号登录、查单和人工联系。浏览器使用必要的登录 Cookie，不在本地存储订单或第三方账号资料。</p>
    <h3>订单与售前咨询</h3><p>保存商品、地区、办理用途、订单总价、办理码、提交时间、联系邮箱、办理进度、专用付款入口和咨询记录。付款后的会员账号确认还保存实际办理账号邮箱、当前会员状态和授权确认。完整办理账号邮箱仅供授权工作人员核对，本人订单页显示遮挡后的邮箱。本人授权办理还保存不含秘密的渠道业务单号，用于人工核对；本人订单页仅显示遮挡后的单号。FrameAI 不接收渠道邀请链接、登录资料、会话或兑换码。订单及预约创建 30 天后按日清理。商城账号资料独立保存，不随订单清除。请勿提交 Session、密码或验证码，第三方登录与验证仅由你本人操作。</p>
    <h3>付款信息</h3><p>付款时，支付服务接收付款人的 IP、支付流水号、商品名称和订单总额，用于生成付款入口与核账。本站不保存原始客户端 IP。请仅在订单内进入支付页面。</p>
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
const redemptionCopy = {
  reserve: ["等待发送办理说明", "客服正在核对独立渠道的受理条件，请留意下单联系邮箱。暂时无需操作或重复付款。"],
  reserved: ["等待发送办理说明", "客服已准备本单，将通过下单联系邮箱发送独立渠道邀请或办理说明。请等待通知。"],
  sent: ["请本人完成渠道操作", "客服已通过下单联系邮箱发送办理说明。请按下方步骤由本人操作。"],
  reported: ["业务单号已回填 · 待人工核对", "客服将核对渠道原单和实际权益。回填单号不代表渠道已受理或权益已到账。核实前可更正单号。"],
  verified: ["渠道记录已核实 · 待确认交付", "客服已核实渠道记录，仍需核对本人账号的套餐与有效期，随后确认交付。"],
  done: ["办理完成", "客服已核实权益并确认交付。请在本人账号检查套餐与有效期，有问题请请求本单客服。"],
};
function redemptionState(data) {
  return data?.redemption && Object.hasOwn(redemptionCopy, data.redemption.phase) ? data.redemption : null;
}
function canReportRedemption(data) {
  const r = redemptionState(data);
  return !!r && !legacyEmail && !!user && !data.statusReadFailed &&
    data.stage === "processing" && data.deliveryState === "started" && !!data.handoff &&
    ["sent", "reported"].includes(r.phase) && Number.isSafeInteger(r.revision) && r.revision > 0;
}
function validRedemptionReference(value) {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{5,31}$/.test(value) && /[0-9]/.test(value) &&
    !/(?:session|cookie|token|secret|password|bearer|api[-_]?key|jwt|cdk[-_]|zc[-_]|sk[-_])/i.test(value) &&
    !/^[A-Za-z0-9]{4,8}(?:-[A-Za-z0-9]{4,8}){2,}$/.test(value);
}
function redemptionPanel(data) {
  const r = redemptionState(data);
  if (!r || legacyEmail || !user || !["paid", "processing", "done"].includes(data.stage)) return "";
  const held = data.deliveryState === "hold", editable = canReportRedemption(data);
  if (!editable) redemptionDraft = null;
  else if (!redemptionDraft || redemptionDraft.orderId !== data.orderId || redemptionDraft.revision !== r.revision || redemptionDraft.phase !== r.phase)
    redemptionDraft = { orderId: data.orderId, revision: r.revision, phase: r.phase, reference: "" };
  const [label, description] = held ? deliveryCopy.hold : redemptionCopy[r.phase];
  return `<section class="account-target redemption"><h2>${label}</h2><p>${description}</p>
    ${r.referenceHint ? `<p>已回填业务单号：<strong>${esc(r.referenceHint)}</strong></p>` : ""}
    ${editable ? `<ol class="redemption-steps"><li>查看下单联系邮箱中的客服通知，核实渠道身份及本单套餐；未收到或信息不符，请请求本单客服。</li><li>在自己的设备上，按独立渠道的说明亲自完成登录、授权或兑换。FrameAI 不提供渠道登录入口，也不接收授权资料。</li><li>完成后，仅回填渠道提供的不含秘密的业务单号，等待客服核对原单与权益。</li></ol>
    <form id="redemption-form" method="post"><label>渠道业务单号<input name="reference" type="text" minlength="6" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" value="${esc(redemptionDraft.reference)}" aria-describedby="redemption-note" required></label>
    <p class="hint" id="redemption-note">仅限 6–32 位英文字母、数字、_ 或 -，须含数字。不要填写链接、Session、密码、验证码、兑换码、密钥或任何登录资料。不确定是否为业务单号时，请先请求客服。</p>
    <button class="btn" type="submit">${r.phase === "reported" ? "更正业务单号" : "提交业务单号待核对"}</button></form>` : ""}
    ${held ? '<p class="hint">本单已暂停，暂不能提交新单号。请请求本单客服，避免重复操作。</p>' : ""}</section>`;
}
function captureRedemption() {
  const form = document.getElementById("redemption-form");
  if (form && redemptionDraft) redemptionDraft.reference = form.elements.namedItem("reference").value;
}
function orderBadge(item) {
  if (redemptionState(item) && ["paid", "processing", "done"].includes(item.stage))
    return item.deliveryState === "hold" ? deliveryCopy.hold[0] : redemptionCopy[item.redemption.phase][0];
  if (item.handoffRequired && item.handoffEditable && !item.handoff) return "已收款 · 待确认账号";
  if (item.handoffRequired && item.stage === "processing" && deliveryCopy[item.deliveryState])
    return deliveryCopy[item.deliveryState][0];
  if (item.stage === "paid") {
    if (item.fulfillment?.claimState === "ready") return "已付款 · 待提交办理";
    if (item.fulfillment?.claimState === "claimed") return item.handoff ? "已提交 · 待接单" : "已收款 · 待充值";
    if (cat(item.service) === "guide") return "已收款 · 待指导";
    if (autoMode(item.paymentMode)) return "已收款 · 待充值";
  }
  return stages[item.stage]?.[0];
}
function orders(items) {
  return `<header class="intro"><div><h1>我的订单</h1><p>最近 30 天 · ${esc(user.email)}</p></div>${act("legacy", "查旧订单 / 桌面订单")}</header>
    ${consultation ? `<div class="callout">已预约 ${esc(webTitles.get(consultation.service))} 回访　${act("contact", "查看客服")}</div>` : ""}
    <section class="paper history">${
      items.length
        ? items
            .map(
              (
                item,
              ) => `<button class="history-row ${cat(item.service)}" data-order="${esc(item.orderId)}">
      <span class="tile">${icon(item.service)}</span><span><b>${esc(webTitles.get(item.service))}</b><small>${moment(item.createdAt)}　·　尾号 ${esc(item.orderId.slice(-6))}</small></span>
      <span>${money(item.price)}</span><span class="badge">${esc(orderBadge(item))}</span><span>›</span>
    </button>`,
            )
            .join("")
        : `<div class="empty"><h2>还没有网站订单</h2><p>选好套餐后，付款与办理进度都会显示在这里。</p>${act("catalog", "去选购", "btn")}</div>`
    }</section>`;
}
function canChooseTarget(data) {
  return !legacyEmail && !!user && !data?.statusReadFailed && !data?.accountTarget &&
    data?.targetAvailable === true && typeof data.targetHint === "string" && !!data.targetHint &&
    ["paid", "processing"].includes(data.stage) && data.fulfillment?.claimState === "claimed";
}
function accountTargetPanel(data) {
  if (data.handoffRequired === true) return handoffPanel(data);
  if (legacyEmail || !user || !["paid", "processing"].includes(data.stage)) return "";
  if (data.accountTarget === "same" || data.accountTarget === "contact") {
    const note = data.accountTarget === "same"
      ? "已选择下单邮箱对应的账号。如需更正，请先联系客服。"
      : "已选择其他账号。请留意下单邮箱，客服会与你核对。";
    return `<div class="account-target"><b>办理账号</b><p>${note}</p></div>`;
  }
  if (!canChooseTarget(data)) return "";
  return `<div class="account-target">
    <h2>确认办理账号</h2>
    <p>要为 <strong>${esc(data.targetHint)}</strong> 对应的账号办理吗？</p>
    <div class="target-choices">${act("target_same", "是，使用这个账号", "btn")}${act("target_contact", "其他账号，联系客服", "outline")}</div>
    <p class="hint">这里只核对账号。若需授权，请本人操作，切勿发送登录凭据。</p>
  </div>`;
}
function canEditHandoff(data) {
  return !legacyEmail && !!user && data?.handoffRequired === true &&
    data.handoffEditable === true && !data.statusReadFailed &&
    ["paid", "processing"].includes(data.stage);
}
function handoffPanel(data) {
  if (legacyEmail || !user || !["paid", "processing", "done"].includes(data.stage)) return "";
  const editable = canEditHandoff(data), saved = data.handoff;
  const [label, next] = deliveryCopy[data.deliveryState] || deliveryCopy.waiting;
  const summary = `<div class="handoff-status" role="status"><b>${label}</b><p>${next}</p></div>`;
  if (!editable) {
    handoffDraft = null;
    return `<section class="account-target"><h2>办理账号确认</h2>${saved ? `<p>已确认：<strong>${esc(saved.emailHint)}</strong> · ${esc(subscriptions[saved.subscription])}</p><p class="hint">确认信息已锁定。更正或交付问题请请求本单客服。</p>` : '<p>暂不能修改账号信息，请刷新进度或请求本单客服核对。</p>'}${summary}</section>`;
  }
  if (!handoffDraft || handoffDraft.orderId !== data.orderId || handoffDraft.revision !== (saved?.revision ?? 0)) handoffDraft = {
    orderId: data.orderId, revision: saved?.revision ?? 0,
    choice: saved?.same === false ? "different" : "same", email: "",
    subscription: saved?.subscription || "", confirmed: false,
  };
  const d = handoffDraft;
  return `<section class="account-target"><h2>${saved ? "办理资料已提交" : "确认办理账号"}</h2>
    ${saved ? `<p><strong>${esc(saved.emailHint)}</strong> · ${esc(subscriptions[saved.subscription])}</p>
      <details class="handoff-edit" ${d.editing ? "open" : ""}><summary>修改办理资料</summary>
      ${saved.same ? "" : '<p class="hint">如需修改，请重新填写完整的办理账号邮箱。</p>'}` : ""}
    <p>本次办理 <strong>${esc(webTitles.get(data.service))}</strong> · ${selectionLabel(data.fulfillment?.region,data.fulfillment?.purpose)}</p>
    <form id="handoff-form" method="post">
      <fieldset><legend>办理账号</legend><label class="handoff-option"><input type="radio" name="targetChoice" value="same" ${d.choice === "same" ? "checked" : ""}>下单邮箱对应的账号 ${esc(data.targetHint)}</label>
      <label class="handoff-option"><input type="radio" name="targetChoice" value="different" ${d.choice === "different" ? "checked" : ""}>其他账号邮箱</label>
      <label class="handoff-email" ${d.choice === "same" ? "hidden" : ""}>实际账号邮箱<input type="email" name="targetEmail" maxlength="254" autocomplete="off" value="${esc(d.email)}" ${d.choice === "different" ? "required" : "disabled"} placeholder="请输入实际办理账号的邮箱"></label></fieldset>
      <label>当前会员状态<select name="subscription" required><option value="">请选择</option>${Object.entries(subscriptions).map(([value, text]) => `<option value="${value}" ${d.subscription === value ? "selected" : ""}>${text}</option>`).join("")}</select></label>
      <label class="handoff-option handoff-consent"><input name="confirmed" type="checkbox" required ${d.confirmed ? "checked" : ""}>我确认这是本人或已获授权的账号，并已核对本单套餐及适用地区。</label>
      <p class="hint">请勿提交 Session、密码或验证码。需要登录或验证时，仅由你本人在自己的设备上操作。客服生成办理单前可修改。</p>
      <button type="submit" class="btn">${saved ? "保存修改" : "确认并提交"}</button>
    </form>${saved ? "</details>" : ""}${summary}</section>`;
}
function captureHandoff() {
  const form = document.getElementById("handoff-form");
  if (!form || !handoffDraft) return;
  handoffDraft.choice = form.elements.namedItem("targetChoice").value;
  handoffDraft.editing = form.closest("details")?.open;
  handoffDraft.email = form.elements.namedItem("targetEmail").value;
  handoffDraft.subscription = form.elements.namedItem("subscription").value;
  handoffDraft.confirmed = form.elements.namedItem("confirmed").checked;
}
function fulfillmentPanel(data) {
  const f = data.fulfillment;
  if (!f) return redemptionPanel(data);
  const paid = ["paid", "processing", "done"].includes(data.stage);
  const summary = `<p>${selectionLabel(f.region, f.purpose)}</p>`;
  const canClaim = paid && f.claimState === "ready" && !f.autoSubmit && f.cdk && !legacyEmail;
  return `<section class="fulfillment" data-claim-state="${f.claimState}">${summary}
    ${redemptionState(data) ? `${accountTargetPanel(data)}${redemptionPanel(data)}` : canClaim ? `<div class="claim-code"><code>${esc(f.cdk)}</code>${copy(f.cdk, "复制办理码")}</div>${act("claim", "一键提交办理", "btn wide")}` : accountTargetPanel(data)}
  </section>`;
}
function renderProgress(data, auto) {
  captureHandoff();
  captureRedemption();
  const focused = document.activeElement?.closest("#handoff-form, #redemption-form") ? document.activeElement : null;
  const focusForm = focused?.form?.id;
  const focusName = focused?.name, selectionStart = focused?.selectionStart, selectionEnd = focused?.selectionEnd;
  const { stage, service, price, paymentUrl, supportRequested } = data;
  const automatic = autoMode(data.paymentMode);
  const hosted = typeof paymentUrl === "string" && paymentUrl.startsWith("https://ai.thelinkfx.com/api/zpay/pay/");
  const linkOnly = hosted || (automatic && data.paymentDisplay === "link");
  const pay =
    validStatus(data, data.orderId) && (!hosted || !legacyEmail) &&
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
    if (data.paymentState === "review" && data.paymentIssue === "unavailable")
      [label, description] = ["暂时无法获取付款码", "已保留原单，请稍后重试或联系客服，无需重新下单。"];
  }
  if (data.statusReadFailed)
    [label, description] = ["暂时无法读取付款状态", "付款入口已暂时隐藏，请稍后刷新重试，避免重复支付。"];
  if (stage === "paid") {
    [label, description] = data.fulfillment?.claimState === "ready"
      ? ["已付款 · 待提交办理", "点下方按钮提交本单，无需另行兑换。"]
      : [cat(service) === "guide" ? "已收款" : "已收款 · 待充值", "订单已交给客服。需要补充信息时，我们会通过下单邮箱联系你。"];
  }
  if (stage === "paid" && service === guideId)
    [label, description] = ["已收款 · 待指导", termsFor(service).receive];
  if (stage === "processing")
    [label, description] = ["正在办理", "客服已接单，完成后会在这里更新。"];
  if (stage === "done")
    [label, description] = ["办理完成", deliveryGuide(service)];
  if (canEditHandoff(data) && !data.handoff)
    [label, description] = ["已收款 · 待确认账号", "请在下方确认办理账号、会员状态和授权，方便客服核对。"];
  else if (data.handoffRequired && stage === "processing" && ["submitted", "hold"].includes(data.deliveryState))
    [label, description] = deliveryCopy[data.deliveryState];
  if (redemptionState(data) && ["paid", "processing", "done"].includes(stage))
    [label, description] = data.deliveryState === "hold" ? deliveryCopy.hold : redemptionCopy[data.redemption.phase];
  const progress = ["pending", "awaiting_payment", "reported", "paid", "processing", "done"].indexOf(stage);
  frame(
    `<div class="crumb">${act(legacyEmail ? "legacy" : "orders", "‹　返回查单")}<span>/</span>订单详情</div>
    <div class="split receipt" data-stage="${stage}"><section class="paper">
      <div class="line">${artwork(service, true)}<strong>${webTitles.get(service)}</strong><b>${money(price)}</b></div>
      <div role="status"><h1>${label}</h1><p>${description}</p></div>
      ${progress < 0 ? "" : `<ol class="progress" aria-label="办理进度">${["下单", "付款", "核对", "收款", "办理", "完成"].map((name, i) => `<li class="${i <= progress ? "on" : ""}" ${i === progress ? 'aria-current="step"' : ""}>${name}</li>`).join("")}</ol>`}
      ${pay ? `<section class="pay">${linkOnly ? "" : '<div id="qr"></div>'}<div><b>支付宝 · ${money(price)}</b>
        ${act("pay", hosted ? "打开支付宝收银台" : "进入支付宝付款 ↗", "btn")}${automatic ? "" : act("reported", "我已付款，申请核对", "outline")}</div></section>` : ""}
      ${canRequestQr(data) ? act("payment-code", "重新获取付款码", "btn") : ""}
      ${fulfillmentPanel(data)}
      <div class="serial">${data.orderId} ${copy(data.orderId, "复制单号")}</div>
      <div class="minor">${act("refresh", "刷新进度")}<small>自动更新</small></div>
    </section><aside class="paper checkout"><h2>订单客服</h2>${contacts(data.contact)}
    <p>${supportRequested ? "已收到请求，客服会通过下单邮箱联系你。" : "需要帮助？客服可以直接查看这笔订单。"}</p>
    <button data-go="support" class="outline wide" ${supportRequested ? "disabled" : ""}>${supportRequested ? "已请求客服" : "请求客服"}</button>
    <p class="hint">无需提供密码或验证码。</p></aside></div>`,
    !auto,
  );
  if (focusName && auto) {
    const field = document.getElementById(focusForm)?.elements.namedItem(focusName);
    if (field?.focus) {
      field.focus({ preventScroll: true });
      if (selectionStart != null && field.type !== "email") field.setSelectionRange?.(selectionStart, selectionEnd);
    }
  }
  if (pay && !linkOnly) {
    const node = document.getElementById("qr");
    import("./order-qr.js?v=f3a41e4b99f4")
      .then(({ renderPaymentQR }) => {
        if (node.isConnected && last === data)
          renderPaymentQR(node, paymentUrl, data.paymentMode);
      })
      .catch(() => {
        node.textContent = "请使用付款按钮";
      });
  }
}
function canRequestQr(data) {
  return !legacyEmail && !data.statusReadFailed && validStatus(data, orderId) &&
    autoMode(data.paymentMode) && data.canRequestQr === true &&
    data.paymentState === "review" && data.paymentIssue === "unavailable" &&
    ["pending", "awaiting_payment"].includes(data.stage);
}
function resetProgress() {
  clearTimeout(timer);
  last = null;
  handoffDraft = null;
  redemptionDraft = null;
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
  if (webTitles.has(item)) {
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
    const data = { ...last, paymentUrl: null, statusReadFailed: true };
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
  if (form.id === "redemption-form") {
    if (!canReportRedemption(last) || last.orderId !== orderId || !form.isConnected) return;
    captureRedemption();
    const reference = read("reference"), revision = last.redemption.revision, requestedId = orderId;
    if (!validRedemptionReference(reference)) return say("请仅填写不含秘密的渠道业务单号，勿提交登录资料、链接或兑换码。");
    const key = ++epoch;
    clearTimeout(timer);
    form.querySelector('button[type="submit"]').disabled = true;
    try {
      const data = await api("status", { orderId: requestedId, action: "redeem_report", reference, revision });
      if (key !== epoch || page !== "status" || orderId !== requestedId) return;
      if (!validStatus(data, requestedId)) throw Error("status");
      form.remove();
      redemptionDraft = null;
      last = data;
      renderProgress(data, true);
      say("业务单号已提交，等待客服人工核对。");
    } catch (error) {
      if (key !== epoch || page !== "status" || orderId !== requestedId) return;
      if (error.status === 409) {
        form.remove(); redemptionDraft = null;
        await progress("read", true);
        return say("办理进度已更新，请核对最新状态后再操作。");
      }
      throw error;
    } finally {
      if (key === epoch && page === "status") {
        form.querySelector('button[type="submit"]').disabled = false;
        schedule();
      }
    }
    return;
  }
  if (form.id === "handoff-form") {
    if (!canEditHandoff(last) || last.orderId !== orderId || !form.isConnected) return;
    captureHandoff();
    const d = { ...handoffDraft }, requestedId = orderId;
    if (!d.confirmed || !Object.hasOwn(subscriptions, d.subscription)) return;
    if (d.choice === "different" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email.trim()))
      return say("请核对实际办理账号的完整邮箱。");
    const key = ++epoch;
    clearTimeout(timer);
    form.querySelector('button[type="submit"]').disabled = true;
    try {
      const data = await api("status", { orderId: requestedId, action: "handoff", targetEmail: d.choice === "same" ? "same" : d.email.trim(), subscription: d.subscription, confirmed: true, revision: d.revision });
      if (key !== epoch || page !== "status" || orderId !== requestedId) return;
      if (!validStatus(data, requestedId)) throw Error("status");
      // Discard the full typed email once the server has accepted the handoff.
      document.getElementById("handoff-form")?.remove();
      handoffDraft = null;
      last = data;
      renderProgress(data, true);
      say("账号确认已保存，请留意订单进度。");
    } catch (error) {
      if (key !== epoch || page !== "status" || orderId !== requestedId) return;
      if (error.status === 409) {
        document.getElementById("handoff-form")?.remove();
        handoffDraft = null;
        await progress("read", true);
        return say("办理信息已更新，请核对最新状态后重新确认。需更正时请请求客服。");
      }
      throw error;
    } finally {
      if (key === epoch && page === "status") {
        form.querySelector('button[type="submit"]').disabled = false;
        schedule();
      }
    }
    return;
  }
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
    const field = form.elements.namedItem("contactEmail");
    const contactEmail = field?.value.trim();
    if (field && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      field.focus();
      return say(message({ code: "invalid_contact" }));
    }
    const current = await api("session");
    if (current.user?.username !== user.username) {
      draft = null;
      applySession(current);
      await show("detail");
      return say("当前登录账号已变化，请核对身份后重新确认。");
    }
    if ((current.user.email?.trim() || "") !== (user.email?.trim() || "") &&
        (!contactEmail || current.user.email?.trim() !== contactEmail)) {
      applySession(current);
      await show("confirm");
      return say(message({ code: "contact_changed" }));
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
    const submit = form.querySelector("button");
    const submitLabel = submit.textContent;
    submit.disabled = true;
    submit.textContent = autoMode(checkoutMode) ? "正在创建订单并获取付款码…" : "正在创建订单…";
    try {
      receipt = await api("purchase", contactEmail ? { ...draft, contactEmail } : draft);
    } catch (e) {
      if (e.code === "invalid_contact" || e.code === "contact_required") field?.focus();
      if (e.code === "contact_changed") {
        applySession(await api("session"));
        await show(user ? "confirm" : "login");
        return say(message(e));
      }
      if (e.code !== "price_changed") throw e;
      draft = null;
      await loadPrices();
      await show("detail");
      return say("商品价格已更新，请重新核对后下单。");
    } finally {
      if (submit.isConnected) {
        submit.disabled = false;
        submit.textContent = submitLabel;
      }
    }
    if (!validId.test(receipt.orderId)) throw Error("receipt");
    if (contactEmail) user.email = contactEmail;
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
  if (item && webTitles.has(item)) {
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
    handoffDraft = null;
    redemptionDraft = null;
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
  if (go === "payment-code") {
    if (!last || !canRequestQr(last)) return;
    await progress("read", true);
    if (!canRequestQr(last)) return;
    last = { ...last, canRequestQr: false, paymentUrl: null, paymentState: "creating" };
    renderProgress(last, true);
    clearTimeout(timer);
    try {
      const result = await api("payment-code", { orderId });
      if (result.ok !== true) throw Error("payment-code");
    } catch (e) {
      say(message(e));
    } finally {
      await progress("read");
    }
    return;
  }
  if (go === "pay" && last?.paymentUrl && validStatus(last, orderId)) {
    // Re-read before opening so an expired/review code is never reused.
    if (autoMode(last.paymentMode)) await progress("read", true);
    if (
      !last?.paymentUrl ||
      !validStatus(last, orderId) ||
      (legacyEmail && last.paymentUrl.startsWith("https://ai.thelinkfx.com/api/zpay/pay/")) ||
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
  if (go === "target_same" || go === "target_contact") {
    if (!canChooseTarget(last) || last.orderId !== orderId) return;
    try {
      await progress(go, true);
    } catch (error) {
      if (error.status !== 409) throw error;
      await progress("read", true);
      say("订单已更新，请核对最新进度。如需更正，请联系客服。");
    }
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
document.addEventListener("input", (ev) => {
  if (ev.target.closest("#handoff-form")) captureHandoff();
  if (ev.target.closest("#redemption-form")) captureRedemption();
});
document.addEventListener("change", (ev) => {
  const form = ev.target.closest("#handoff-form");
  if (!form) return;
  captureHandoff();
  const different = handoffDraft.choice === "different";
  const field = form.elements.namedItem("targetEmail");
  field.disabled = !different;
  field.required = different;
  field.closest("label").hidden = !different;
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
  if (!busy || document.querySelector("#handoff-form, #redemption-form")) void restore().catch(failed);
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
