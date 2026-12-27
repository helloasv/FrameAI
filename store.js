import { titles, symbol, validStatus, stages, deliveryGuide } from "./app.js";

const root = document.getElementById("membership");
const identity = document.getElementById("identity");
const notice = document.getElementById("notice");
const params = new URLSearchParams(location.search);
const features = ["chatgpt-plus", "claude-pro", "google-pro"];
const labels = {
  all: "全部",
  chatgpt: "ChatGPT",
  claude: "Claude",
  google: "Google AI",
  codex: "Codex",
  guide: "入门指导",
};
const about = {
  "chatgpt-go": "日常轻量问答、翻译和短文整理，适合先从基础套餐开始。",
  "chatgpt-plus":
    "日常写作、代码辅助和文件分析，适合经常使用 ChatGPT 的个人用户。",
  "chatgpt-pro-100":
    "面向频繁使用推理和编程工具的人。下单前请确认账号可选的 Pro 档位。",
  "chatgpt-pro-200":
    "适合长时间编程、复杂研究等高频任务。请先核对现有订阅及升级条件。",
  "chatgpt-pro-500":
    "为重度工作负载准备的高价档。请先让客服确认本账号可用档位及实际权益。",
  "claude-pro": "阅读文档、梳理思路与编程辅助，适合日常个人使用。",
  "claude-max":
    "适合多轮长对话和高频代码任务。先核对现有 Claude 套餐及升级条件。",
  "claude-ultra":
    "面向高强度使用需求。是否可办、对应等级及用量限制须先逐项核实。",
  "google-plus":
    "借助 Gemini 完成日常问答、创作和学习。先确认个人账号的订阅资格。",
  "google-pro": "面向常用 Gemini 进行研究、文档处理和创作的个人用户。",
  "google-ultra-5x":
    "适合高频多模态工作。先确认所需工具、地区可用性及额度规则。",
  "google-ultra-20x":
    "面向高强度创作需求，付款前逐项核对可用模型、额度和适用条件。",
  "codex-credits":
    "已有适用订阅时追加 250 点 Codex 用量。点数不能用来开通会员或抵扣 API 账单。",
  install:
    "指导你在 Windows 安装免费版 FrameAI，核对运行环境和首次启动。一对一安排一次。",
  setup:
    "协助整理工作区、配置已有工具和查看用量。你自行在官方页面完成登录与授权。",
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
const regions = { default: "本人账号适用地区 / 客服确认", US: "美国", PH: "菲律宾", CL: "智利", JP: "日本", EG: "埃及", DE: "德国", MX: "墨西哥", SE: "瑞典" };
const purposes = { open: "新开通", upgrade: "升级", renew: "续费" };
const autoMode = (mode) => ["alipay", "zpay"].includes(mode);
let offers = new Map(), region = "default", purpose = "open";
const selectedPrice = () => region === "default" ? prices.get(sku) : offers.get(sku)?.regions.find((entry) => entry.region === region)?.price;
const selection = () => offers.has(sku) && selectedPrice() != null ? { region, purpose, fee: offers.get(sku).fee, minutes: offers.get(sku).minutes } : undefined;
function cardPrice(id) {
  const totals = [prices.get(id), ...(offers.get(id)?.regions.map((entry) => entry.price) || [])].filter(Number.isSafeInteger);
  return totals.length ? money(Math.min(...totals)) + (new Set(totals).size > 1 ? " 起" : "") : money(prices.get(id));
}
function cardFee(id) {
  const offer = offers.get(id);
  if (!offer) return "";
  const totals = [prices.get(id), ...offer.regions.map((entry) => entry.price)].filter(Number.isSafeInteger);
  if (!totals.length) return "";
  const min = Math.min(...totals);
  return (new Set(totals).size > 1 ? "最低档 " : "") + "套餐 " + money(min - offer.fee) + " + 服务费 " + money(offer.fee);
}
function breakdown(total = selectedPrice(), offer = offers.get(sku)) {
  return offer && total != null ? `<p class="fee-breakdown">套餐 ${money(total - offer.fee)} + 服务费 ${money(offer.fee)} = <strong>实付 ${money(total)}</strong></p>` : "";
}
function choices() {
  const offer = offers.get(sku);
  if (!offer) return "";
  return `<section class="offer-choices"><h3>本人账号的适用地区</h3><p class="hint">请选择账号实际账单地区。如未列出，请在付款前${act("contact", "咨询客服")}确认适用价格。</p><div class="choice-chips" aria-label="适用地区">${[{region: "default", price: prices.get(sku)}, ...offer.regions].map((entry) => `<button data-region="${entry.region}" aria-pressed="${region === entry.region}">${regions[entry.region]}<small>${money(entry.price)}</small></button>`).join("")}</div><h3>本次办理用途</h3><div class="choice-chips" aria-label="办理用途">${Object.entries(purposes).map(([key, label]) => `<button data-purpose="${key}" aria-pressed="${purpose === key}">${label}</button>`).join("")}</div><p class="hint">提交办理后预计排队约 ${offer.minutes} 分钟；这是估算，实际以订单进度为准。</p></section>`;
}
const product = (
  id,
) => `<a class="product ${cat(id)}" href="?service=${id}#catalog" data-item="${id}">
   <span class="tile">${icon(id)}</span><h3>${titles.get(id)}</h3><p>${about[id]}</p>
   ${cardFee(id) ? `<small class="card-fee">${cardFee(id)}</small>` : ""}
   <span class="cost"><b>${cardPrice(id)}</b> / ${unit(id)}<i aria-hidden="true">↗</i></span></a>`;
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
    if (!offer || !["chatgpt", "claude", "google"].includes(cat(id))) continue;
    if (!Number.isSafeInteger(offer.fee) || offer.fee < 0 || !Number.isSafeInteger(offer.minutes) || offer.minutes < 1 || !Array.isArray(offer.regions)) throw Error("offer");
    const seen = new Set();
    for (const entry of offer.regions) {
      if (entry.region === "default" || !Object.hasOwn(regions, entry.region) || seen.has(entry.region) || !Number.isSafeInteger(entry.price) || entry.price <= offer.fee || entry.price > 100000) throw Error("region");
      seen.add(entry.region);
    }
    if (next.get(id) !== null && next.get(id) <= offer.fee) throw Error("fee");
    nextOffers.set(id, offer);
  }
  prices = next;
  offers = nextOffers;
  if (!offers.get(sku)?.regions.some((entry) => entry.region === region)) region = "default";
}
function frame(content, focus = true) {
  root.innerHTML = content;
  if (focus) {
    root.focus({ preventScroll: true });
    document.documentElement.scrollTop = 0;
  }
}
const steps = () =>
  `<section class="process"><div><span>01</span><b>选好套餐</b><p>查看价格、时长和申请条件。</p></div><div><span>02</span><b>确认后付款</b><p>${autoMode(checkoutMode) ? "符合条件的有价订单自动生成支付宝付款码。" : "客服核对资格，再提供本单支付宝入口。"}</p></div><div><span>03</span><b>在原账号验收</b><p>随时查进度，办理后回到对应平台核对。</p></div></section>`;
function home() {
  return `<section class="hero">
    <div class="pitch"><span class="eyebrow"><span class="dot"></span> FRAMEAI　/　会员商店</span>
      <h1>常用 AI 会员，<br><em>一处选购。</em></h1>
      <p>比较套餐，用自己的账号充值。<br>付款前先核对，办理进度随时查。</p>
      <div class="actions">${act("catalog", "浏览全部商品　→", "btn")}${act("contact", "咨询客服", "outline")}</div>
    </div>
    <div class="showcase" aria-label="会员精选">${features.map((id, i) => `<a href="?service=${id}#catalog" class="pass ${cat(id)}" data-item="${id}"><span class="pass-icon">${icon(id)}</span><span><strong>${titles.get(id)}</strong><small>${intent(id)} · ${unit(id)}${cardFee(id) ? `<br>${cardFee(id)}` : ""}</small></span><b>${cardPrice(id)}</b><span>↗</span></a>`).join("")}</div>
  </section>${steps()}
  <div class="strip"><img src="/logo.svg" width="40" height="40" alt=""><div><strong>FrameAI 桌面端</strong><p>免费开源，一处管理常用 AI 工具与用量。</p></div><a class="link" href="downloads/FrameAI-CC-4.0.62-win-x64.zip" download>下载 Windows 版 ↓</a></div>`;
}
function catalog() {
  const items = [...titles.keys()].filter(
    (id) => group === "all" || cat(id) === group,
  );
  return `<header class="intro"><div><h1>选购套餐</h1><p>按份购买，网站不会自动续费。选择商品查看办理条件。</p></div>${act("contact", "不确定选哪款？问客服 →")}</header>
    <div class="filters" aria-label="商品分类">${Object.entries(labels)
      .map(
        ([id, label]) =>
          `<button data-filter="${id}" aria-pressed="${id === group}">${label}</button>`,
      )
      .join("")}</div>
    <div class="grid">${items.map(product).join("")}</div>`;
}
function detail() {
  const key = cat(sku),
    [brand, site, plans] = providers[key],
    price = selectedPrice();
  const guide = key === "guide",
    credits = key === "codex";
  const related = [...titles.keys()].filter((id) => cat(id) === key);
  return `<div class="crumb">${act("catalog", "‹　全部商品")}<span>/</span>${brand}</div>
    <div class="split"><article class="paper ${key}">
    <div class="tile">${icon(sku)}</div><h1>${titles.get(sku)}</h1><p class="lead">${about[sku]}</p>
    ${related.length > 1 ? `<div class="options">${related.map((id) => `<button data-item="${id}" aria-pressed="${sku === id}">${titles.get(id).replace(brand + " ", "")} · ${cardPrice(id)}</button>`).join("")}</div>` : ""}
    ${choices()}
    <section class="facts">
      <h3>${guide ? "需要准备什么" : "我能购买吗？"}</h3>
      <p>${guide ? "请准备 Windows 电脑、稳定网络和可用邮箱。软件本身免费，费用仅包含本次人工指导。" : `你需要能自行登录本人 ${brand} 账号，且所在地和账号符合平台条件。${credits ? "需已有支持点数加购的订阅。" : "已有订阅请先核对到期日及原扣款渠道，避免重复付费。"}`}</p>
      ${guide ? "" : `<p>没有账号？${external(site, "前往官方注册")}　这里不出售成品账号或共享账号。</p>`}
      <h3>交付内容</h3><p>${guide ? "人工确认时间后通过联系邮箱安排指导。实际操作由你完成。" : credits ? "为已有账号办理一次 250 点加购，不含订阅或 API 余额。" : `本人账号的 ${titles.get(sku)} 会员办理一次，期限 1 个月。不含 API 余额或第三方账号。订单内办理码仅用于提交本单人工办理。`}</p>
      <p>${guide ? "" : `档位名称为本站商品标识，实际权益和额度以适用的${external(plans, "平台方案")}为准。`}${deliveryGuide(sku)}</p>
      <h3>多久能办好？</h3><p>${autoMode(checkoutMode) ? "符合条件的有价订单提交后自动出码、到账后自动核销并提醒客服充值。询价及旧订单按原人工流程办理。充值由客服人工完成，不承诺即时到账；账号资格、权益或售后条件不明确时，请先咨询再付款。" : "客服会在收款前确认能否办理、预计时间和售后条件。现阶段由人工核销与办理，不承诺即时到账。无法确认时请勿付款。"}</p>
      <h3>如果没有到账</h3><p>在“我的订单”请求客服，保留订单号和商户付款记录。工作人员核对后处理补办或退款问题。请勿重复付款。</p>
    </section></article>
    <aside class="paper checkout"><span class="kicker">本单合计</span><div class="price">${money(price)} <small>/ ${unit(sku)}</small></div>
    ${breakdown(price)}<dl><dt>商品类型</dt><dd>${intent(sku)}</dd><dt>购买数量</dt><dd>1 份</dd><dt>付款方式</dt><dd>${checkoutMode === "zpay" ? "ZPAY 支付宝" : "支付宝"} · 按单支付</dd><dt>交付方式</dt><dd>人工确认办理</dd></dl>
    <button class="btn wide" data-go="buy" ${price === undefined ? "disabled" : ""}>${price === null ? "申请报价" : user ? "确认购买" : "注册后购买"}　→</button>
    ${user ? "" : `<p class="center">已有账号？${act("login", "直接登录")}</p>`}
    <div class="minor">${act("contact", "先咨询客服")}${act("share", "复制商品链接")}</div>
    <p class="hint">${guide ? "指导全程由你操作。" : "请先确认本人账号可办理。"}切勿向任何人提供密码、验证码、会话或密钥。</p></aside></div>`;
}
function accountForm(register) {
  return `<section class="paper narrow"><span class="kicker">FRAMEAI　/　个人账号</span>
  <h1>${register ? "创建账号" : "登录 FrameAI"}</h1>
  <p>${resume === "detail" ? "继续查看 " + titles.get(sku) + "，在个人中心跟进办理进度。" : "保存自己的订单，随时查看付款入口与办理进度。"}</p>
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
  return `<section class="paper narrow">${act("detail", "‹　商品详情")}<h1>确认订单</h1>
  <div class="line">${icon(sku)}<strong>${titles.get(sku)}</strong><b>${money(selectedPrice())}</b></div>
  ${breakdown()}${selection() ? `<div class="selection-summary">${esc(regions[region])} · ${purposes[purpose]}<p>预计排队约 ${offers.get(sku).minutes} 分钟，提交办理后开始计算。</p></div>` : ""}
  <dl><dt>内容</dt><dd>${intent(sku)} · ${unit(sku)}</dd><dt>联系邮箱</dt><dd>${esc(user.email)}</dd><dt>付款</dt><dd>${autoMode(checkoutMode) && selectedPrice() !== null ? "自动生成本单支付宝付款码" : "人工确认后，支付宝支付"}</dd></dl>
  <p>提交后可在“我的订单”查看，此时不会扣款。${autoMode(checkoutMode) ? "有价新订单自动出码，支付成功自动核销并通知客服人工充值，无需上报。请先核对本人账号资格、商品权益、售后条件及预计办理时间；不确定时先咨询。询价和旧单仍需人工确认。" : "付款前请与客服确认适用条件、收款商户和交付时间。"}</p>
  ${selection() ? `<p class="hint">到账核实后，请在订单详情点“一键提交办理”。无需向客服提供第三方密码或验证码。</p>` : ""}
  <form id="purchase" method="post"><label class="check"><input type="checkbox" name="consent" required>我已核对商品与价格，了解人工办理方式及售后流程，同意为本次服务保留订单信息 30 天。</label>
  <button class="btn wide">${selectedPrice() === null ? "申请报价" : "提交订单"}　→</button></form></section>`;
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
    <h3>我没有账号怎么办？</h3><p>FrameAI 账号用来查单。会员需要你另有符合条件的本人平台账号，商品详情提供官方入口。本站不售卖成品账号。</p>
    <h3>付款后在哪里充值？</h3><p>这些套餐由客服人工办理。${autoMode(checkoutMode) ? "自动收款订单支付后无需上报，到账自动核销并提醒客服充值。保留订单页等待进度；二维码失效或异常时请求客服查账，不要重复付款。旧订单与人工订单仍按订单内提示申请核对。" : "返回订单点“我已付款，申请核对”，等待核销并跟进进度。"}会员订单显示办理码后，请在订单内点“一键提交办理”。办理码只用于本人的 FrameAI 订单，无需复制到其他网站。</p>
    <h3>订单内的办理码怎么用？</h3><p>付款核销后，在订单详情点击“一键提交办理”，无需抄写办理码，也无需前往其他兑换网站。提交后查看预计排队时间与真实进度，超时可请求客服。办理码仅供本单使用，请勿公开分享。</p>
    <h3>我应该什么时候付款？</h3><p>先确认商品、实际权益、办理时间与退改条件。仅在本单出现支付宝入口后，核对商户和金额再支付。如果商户、金额或商品不符，请停止付款并请求客服。</p>
    <h3>如果未到账或需要退款？</h3><p>从订单页请求人工客服，保留支付记录，等待核对。取消订单并不会自动退款。请勿重复付款，或向客服提供第三方登录信息。</p>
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
      <span>${money(item.price)}</span><span class="badge">${esc(item.fulfillment?.claimState === "ready" && item.stage === "paid" ? "已付款 · 待提交办理" : item.fulfillment?.claimState === "claimed" && item.stage === "paid" ? "已提交 · 等待办理" : autoMode(item.paymentMode) && item.stage === "paid" ? "已收款 · 待充值" : stages[item.stage]?.[0])}</span><span>›</span>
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
  const summary = `<p>${esc(regions[f.region])} · ${esc(purposes[f.purpose])}</p>${breakdown(data.price, f)}`;
  if (!paid || f.claimState === "unpaid") return `<section class="fulfillment">${summary}<p>尚未核实收款，付款核销后显示本单办理码。</p></section>`;
  if (f.claimState === "ready") return `<section class="fulfillment" data-claim-state="ready"><h2>本单办理码</h2>${summary}<p>办理码（CDK）已绑定本单，无需手动输入。</p>${f.cdk && !legacyEmail ? `<div class="claim-code"><code>${esc(f.cdk)}</code>${copy(f.cdk, "复制办理码")}</div>${act("claim", "一键提交办理", "btn wide")}` : `<p>办理码正在准备，请刷新进度或请求客服。</p>`}<p class="hint">提交后预计排队约 ${f.minutes} 分钟，以实际办理进度为准。</p></section>`;
  const overdue = data.stage !== "done" && f.claimedAt && Date.now() / 1000 >= f.claimedAt + f.minutes * 60;
  return `<section class="fulfillment" data-claim-state="claimed"><h2>${data.stage === "done" ? "已标记完成 · 请核对权益" : data.stage === "processing" ? "已提交 · 人工办理中" : "办理进度"}</h2>${summary}<p>预计排队约 ${f.minutes} 分钟${f.claimedAt ? `，提交于 ${moment(f.claimedAt)}` : ""}。${data.stage === "done" ? "请前往官方平台验收。" : "预计时间不代表已经完成，请以真实进度为准。"}</p>${overdue ? `<p class="callout">已超过预计时间，请请求客服核对办理进度。${act("support", "请求客服")}</p>` : ""}</section>`;
}
function renderProgress(data, auto) {
  const { stage, service, price, paymentUrl, supportRequested } = data;
  const automatic = autoMode(data.paymentMode);
  const pay =
    paymentUrl &&
    stage === "awaiting_payment" &&
    (!automatic || data.paymentState === "waiting");
  let [label, description] = stages[stage];
  if (automatic) {
    if (stage === "paid")
      [label, description] = [
        "已收款 · 待充值",
        "收款已自动核销，已提醒客服人工充值，请等待办理。无需上报或另找兑换页面。",
      ];
    else if (["pending", "awaiting_payment"].includes(stage)) {
      [label, description] =
        data.paymentState === "creating"
          ? ["正在生成付款码", "请稍候，本页会自动刷新。请勿重复下单或付款。"]
          : data.paymentState === "waiting"
            ? [
                "等待支付宝付款",
                "核对商户、商品和金额后支付；支付后可返回“我的订单”，系统将自动核销并通知客服充值，无需上报。",
              ]
            : [
                "收款待人工查账",
                "付款码暂不可用或已失效。请请求客服核对；如已付款，请勿重复付款。",
              ];
    }
  }
  if (data.fulfillment?.claimState === "ready" && ["paid", "processing", "done"].includes(stage)) {
    [label, description] = ["已付款 · 待提交办理", "本单收款已核销。请在下方一键提交办理，无需再次付款或手动输入办理码。"];
  } else if (data.fulfillment?.claimState === "claimed" && stage === "paid") {
    [label, description] = ["已提交 · 等待人工办理", "收款已核销，办理申请已提交。请查看下方预计排队时间，实际进度由工作人员更新。"];
  }
  const route = [
    "pending",
    "awaiting_payment",
    "reported",
    "paid",
    "processing",
    "done",
  ];
  const progress = route.indexOf(stage);
  const site = providers[cat(service)][1];
  frame(
    `<div class="crumb">${act(legacyEmail ? "legacy" : "orders", "‹　返回查单")}<span>/</span>订单详情</div>
    <div class="split" data-stage="${stage}"><section class="paper">
      <div class="line">${icon(service)}<strong>${titles.get(service)}</strong><b>${money(price)}</b></div>
      <h1>${label}</h1><p>${description}</p>
      ${progress < 0 ? "" : `<ol class="progress">${["提交", "付款", "核对", "到账", "办理", "完成"].map((name, i) => `<li class="${i <= progress ? "on" : ""}" ${i === progress ? 'aria-current="step"' : ""}>${name}</li>`).join("")}</ol>`}
      ${stage === "pending" && !automatic ? '<div class="callout">客服确认可办理后，本页会出现专属支付宝付款按钮和二维码。现在无需付款。</div>' : ""}
      ${pay ? `<section class="pay"><div id="qr"></div><div><b>${data.paymentMode === "zpay" ? "ZPAY 支付宝" : "支付宝"} · ${money(price)}</b><p>${automatic ? `核准商户和金额后支付，返回本页等待自动核销。${data.fulfillment ? "到账后点「一键提交办理」。" : ""}无需上报。二维码失效或异常时请求客服查账，切勿重复付款。` : "核准商户和金额后支付，随后返回本页。未付款请勿上报。"}</p>${act("pay", "进入支付宝付款 ↗", "btn")}${automatic ? "" : act("reported", "我已付款，申请核对", "outline")}</div></section>` : ""}
      ${fulfillmentPanel(data)}
      ${(stage === "done" || (!data.fulfillment && ["paid","processing"].includes(stage))) ? `<div class="callout">${deliveryGuide(service)} ${cat(service) !== "guide" ? external(site, "前往对应平台") : ""}</div>` : ""}
      <p class="hint">办理完成后，请在本人账号内核对实际权益。无需前往其他兑换网站。</p>
      <div class="serial">${data.orderId} ${copy(data.orderId, "复制单号")}</div>
      <div class="minor">${act("refresh", "刷新进度")}<small>页面打开时定时更新</small></div>
    </section><aside class="paper checkout"><h2>订单客服</h2>${contacts(data.contact)}
    <p>${supportRequested ? "已进入客服待办，工作人员会通过下单邮箱联系你。" : "未收到服务或对付款有疑问？点下方按钮，客服会收到这笔订单的请求。"}</p>
    <button data-go="support" class="outline wide" ${supportRequested ? "disabled" : ""}>${supportRequested ? "已请求客服" : "请求客服"}</button>
    <p class="hint">不要分享验证码、密码、会话或 API 密钥。</p></aside></div>`,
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
      : 30000,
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
    const f = data.fulfillment;
    const overdue = f?.claimedAt && data.stage !== "done" && Date.now() / 1000 >= f.claimedAt + f.minutes * 60;
    if (auto && JSON.stringify(last) === JSON.stringify(data) &&
        Boolean(overdue) === Boolean(root.querySelector(".fulfillment .callout"))) return;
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
    if (!user || !form.elements.namedItem("consent").checked) return;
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
    if (sku !== item) { region = "default"; purpose = "open"; draft = null; }
    sku = item;
    return navigate("detail");
  }
  if (nextRegion && offers.has(sku) && (nextRegion === "default" || offers.get(sku).regions.some((entry) => entry.region === nextRegion))) {
    region = nextRegion; draft = null; return show("detail");
  }
  if (nextPurpose && Object.hasOwn(purposes, nextPurpose) && offers.has(sku)) {
    purpose = nextPurpose; draft = null; return show("detail");
  }
  if (go === "claim" && !legacyEmail && last?.fulfillment?.claimState === "ready" && ["paid", "processing", "done"].includes(last.stage) && last.fulfillment.cdk) {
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
  if (go === "buy") return navigate(user ? "confirm" : "register");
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
