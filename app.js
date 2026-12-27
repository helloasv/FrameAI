// Shared product data, progress validation, and the legacy desktop storefront.
// Only fixed copy is rendered as HTML. All server and user values use textContent.
export const groups = [
  { id: 'chatgpt', name: 'ChatGPT', subtitle: 'Go、Plus 与 Pro 系列', items: [
    ['chatgpt-plus', 'Plus'], ['chatgpt-go', 'Go'], ['chatgpt-pro-100', 'Pro 100'],
    ['chatgpt-pro-200', 'Pro 200'], ['chatgpt-pro-500', 'Pro 500'],
  ]},
  { id: 'claude', name: 'Claude', subtitle: 'Pro、Max 与 Ultra 系列', items: [
    ['claude-pro', 'Pro'], ['claude-max', 'Max 5×'], ['claude-ultra', 'Ultra'],
  ]},
  { id: 'google', name: 'Google AI', subtitle: 'Gemini 个人会员', items: [
    ['google-pro', 'Pro'], ['google-plus', 'Plus'], ['google-ultra-5x', 'Ultra 5×'],
    ['google-ultra-20x', 'Ultra 20×'],
  ]},
];
const extras = [
  ['codex-credits', 'Codex 点数加购 · 250 点'], ['install', 'FrameAI 安装指导'], ['setup', 'FrameAI 配置指导'],
];
export const titles = new Map([
  ...groups.flatMap(g => g.items.map(([id, name]) => [id, g.name + ' ' + name])),
  ...extras,
]);

export function symbol(group) {
  const icons = {
    chatgpt: Array.from({length:6}, (_, i) => '<path transform="rotate(' + i * 60 + ' 20 20)" d="M20 24.6 11.5 19.7V10.8C11.5 2 24.8-.8 28.1 9.6" />').join(''),
    claude: Array.from({length:13}, (_, i) => '<path stroke-width="4.3" stroke-linecap="square" transform="rotate(' + i * 360/13 + ' 20 20)" d="M20 20 19 ' + (i % 2 ? 4 : 5.8) + '" />').join(''),
    google: '<path fill="currentColor" stroke="none" d="M20 0C22 12 28 18 40 20 28 22 22 28 20 40 18 28 12 22 0 20 12 18 18 12 20 0Z"/>',
    codex: '<path d="m12 11-8 9 8 9m16-18 8 9-8 9M23 6l-6 28" />',
  };
  return '<svg class="ms-symbol ms-' + group + '" width="34" height="34" aria-hidden="true" fill="none" viewBox="0 0 40 40" stroke="currentColor" stroke-linecap="round" stroke-width="2.8">' + icons[group] + '</svg>';
}

const priceText = price => price === null ? '询价' : '¥' + price.toLocaleString('zh-CN');
const unitText = id => id === 'codex-credits' ? '250 点 / 份 · 需已有可用订阅' : ['install', 'setup'].includes(id) ? '1 次指导 / 份' : '1 个月 / 份';
const orderIdPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const paymentPattern = /^https:\/\/qr\.alipay\.com\/[A-Za-z0-9_-]{6,160}(?![\s\S])/;
export const stages = {
  pending: ['待人工确认 · 未付款', '等待人工确认价格和办理方式，暂不付款。'],
  awaiting_payment: ['待付款', '请在支付宝核对收款商户及本单准确金额。付款后返回本页申请人工核对。'],
  reported: ['已上报付款 · 待人工核对', '上报不代表已付款。请勿重复付款，等待人工核对实际到账。'],
  paid: ['已核对收款', '人工已核对收款，等待安排办理。'],
  processing: ['人工办理中', '请等待人工办理，并留意下单邮箱中的联系信息。'],
  done: ['人工已标记完成', '请按下方官方入口核对实际结果，如有疑问请请求客服。'],
  cancelled: ['订单已取消', '本单已停止办理，请勿付款。如有疑问请请求客服。'],
  legacy_confirmed: ['旧单 · 已人工确认', '旧单确认记录不代表已付款；请联系人工核实付款和办理情况。'],
  legacy_done: ['旧单 · 已标记完成', '旧单没有可核实的收款记录；请核对实际结果或请求客服。'],
};
export function validStatus(body, id) {
  return body && body.orderId === id && orderIdPattern.test(body.orderId) && (titles.has(body.service) || body.service === 'registration-help') &&
    (body.price === null || (Number.isSafeInteger(body.price) && body.price >= 1 && body.price <= 100000)) &&
    Object.hasOwn(stages, body.stage) && typeof body.supportRequested === 'boolean' &&
    (body.paymentDisplay === undefined || ['qr', 'link'].includes(body.paymentDisplay)) &&
    (body.paymentIssue === undefined || body.paymentIssue === null || ['unavailable', 'balance'].includes(body.paymentIssue)) &&
    (body.canRequestQr === undefined || typeof body.canRequestQr === 'boolean') &&
    (body.paymentUrl === null || (body.stage === 'awaiting_payment' && body.price !== null && typeof body.paymentUrl === 'string' && (paymentPattern.test(body.paymentUrl) || (['alipay', 'zpay'].includes(body.paymentMode) && body.paymentState === 'waiting' && /^https:\/\/zpayz\.cn\/pay\/[A-Za-z0-9\/_-]{1,160}(?![\s\S])/.test(body.paymentUrl)) || (['alipay', 'zpay'].includes(body.paymentMode) && body.paymentState === 'waiting' && /^https:\/\/ai\.thelinkfx\.com\/api\/zpay\/pay\/[a-f0-9]{48}(?![\s\S])/.test(body.paymentUrl))))) &&
    (body.fulfillment === undefined || (body.fulfillment &&
    (body.fulfillment.autoSubmit === undefined || (body.fulfillment.autoSubmit === true &&
      body.fulfillment.cdk === undefined && body.fulfillment.claimState !== 'ready' &&
      (!['paid', 'processing', 'done'].includes(body.stage) || (body.fulfillment.claimState === 'claimed' && body.fulfillment.claimedAt != null)))) &&
    ['default', 'US', 'PH', 'CL', 'JP', 'EG', 'DE', 'MX', 'SE'].includes(body.fulfillment.region) && ['open', 'upgrade', 'renew'].includes(body.fulfillment.purpose) && (body.fulfillment.fee === undefined || (Number.isSafeInteger(body.fulfillment.fee) && body.fulfillment.fee >= 0)) && Number.isSafeInteger(body.fulfillment.minutes) && body.fulfillment.minutes > 0 && ['unpaid', 'ready', 'claimed'].includes(body.fulfillment.claimState) && (body.fulfillment.claimedAt === null || (Number.isSafeInteger(body.fulfillment.claimedAt) && body.fulfillment.claimedAt > 0)) && (body.fulfillment.cdk === undefined || (['paid', 'processing', 'done'].includes(body.stage) && body.fulfillment.claimState !== 'unpaid' && typeof body.fulfillment.cdk === 'string' && /^FA-(?:[A-Z0-9]{5}-){3}[A-Z0-9]{5}(?![\s\S])/.test(body.fulfillment.cdk))))) &&
    (body.contact === null || (['wechat', 'email'].includes(body.contact?.kind) && typeof body.contact.value === 'string' && body.contact.value.trim().length > 0 && body.contact.value.length <= 254 && !/[\u0000-\u001f\u007f]/.test(body.contact.value)));
}
export function deliveryGuide(service) {
  if (service === 'registration-help') return '注册指导已结束。请用本人邮箱登录，核对绑定信息和找回方式。需要继续协助，请在本单请求客服。';
  if (service.startsWith('chatgpt-')) return '官方核对：打开 ChatGPT → 设置 → 订阅，核对当前方案与有效期。';
  if (service.startsWith('claude-')) return '官方核对：打开 Claude → 设置 → Billing，核对当前方案与账单。';
  if (service.startsWith('google-')) return '官方核对：打开 Google One → 会员方案，核对当前方案与有效期。';
  if (service === 'codex-credits') return '官方核对：打开 Codex → 用量 / 点数，核对可用点数。';
  return '指导服务：请查收下单邮箱中的人工联系与指导安排。';
}
function card(group) {
  return `<article class="ms-card">
    <header>${symbol(group.id)}<div><h2>${group.name}</h2><p>${group.subtitle}</p></div></header>
    <div class="ms-rows">${group.items.map(([id, name]) =>
      `<button type="button" class="ms-sku" data-item="${id}" disabled>
         <span class="ms-product"><span>${name}</span><small>${unitText(id)}</small></span><span class="ms-buy"><span class="ms-price">…</span><span class="ms-action">获取价格</span></span><span class="ms-arrow" aria-hidden="true">↗</span>
       </button>`).join('')}</div>
  </article>`;
}

export function mountShop(root, api) {
  root.innerHTML = `<section class="ms" aria-label="会员充值">
    <div class="ms-intro"><div><h1>AI 会员与点数</h1><p>提交订单后，我们会通过邮件确认办理方式。</p></div>
      <div class="ms-intro-actions"><button type="button" class="ms-orders ms-primary">我的订单</button><button type="button" class="ms-refresh">刷新价格</button></div>
    </div>
    <div class="ms-load" role="status">正在获取最新价格…</div>
    <div class="ms-grid">${groups.map(card).join('')}</div>
    <button class="ms-credit" type="button" data-item="codex-credits" disabled>
      ${symbol('codex')}<span class="ms-product"><span>Codex 点数加购</span><small>${unitText('codex-credits')}</small></span><span class="ms-buy"><span class="ms-price">…</span><span class="ms-action">获取价格</span></span><span class="ms-arrow" aria-hidden="true">↗</span>
    </button>
    <p class="ms-note">每次下单购买 1 份，不自动续费或扣款。具体服务范围、期限与资格由人工按平台规则确认。下单无需提供密码或验证码。</p>
    <details class="ms-help"><summary>需要软件安装或配置指导？</summary>
      <div>${extras.slice(1).map(([id,name]) => `<button type="button" data-item="${id}" disabled><span class="ms-product"><span>${name}</span><small>${unitText(id)}</small></span><span class="ms-buy"><span class="ms-price">…</span><span class="ms-action">获取价格</span></span> ↗</button>`).join('')}</div>
    </details>
    <dialog class="ms-modal" aria-labelledby="ms-title">
      <div class="ms-modal-top"><span>FrameAI</span><button type="button" class="ms-close" aria-label="关闭">×</button></div>
      <span class="ms-eyebrow">确认订单</span><h2 id="ms-title"></h2>
      <form class="ms-order" method="dialog">
        <p class="ms-order-unit"></p>
        <p class="ms-total"></p>
        <label>联系邮箱<input required type="email" autocomplete="email" maxlength="254" placeholder="name@example.com"></label>
        <p class="ms-fine">仅用于人工确认和联系。请勿提交密码、授权码或登录信息。</p>
        <label class="ms-consent"><input required type="checkbox"><span>同意 FrameAI 保存邮箱与订单信息用于本次服务，满 30 天后按日清理。</span></label>
        <p role="alert" class="ms-error" hidden></p>
        <button type="submit" class="ms-primary"></button>
        <small>一次购买 · 提交后生成订单号 · 未付款，不自动扣款</small>
      </form>
      <div class="ms-receipt" role="status" hidden>
        <span class="ms-status">待人工确认 · 未付款</span>
        <p class="ms-receipt-detail"></p>
        <p>请保存订单号，点下方“查看订单与付款”。客服确认可办理后，会在本单提供支付宝付款入口。尚未付款或开通服务，本页不自动发送邮件。</p>
        <div class="ms-receipt-actions"><small>订单号</small><button type="button" class="ms-copy">复制订单号</button></div>
        <output></output>
        <button type="button" class="ms-primary ms-view-order">查看订单与付款</button>
        <button type="button" class="ms-secondary ms-done">稍后查看</button>
      </div>
    </dialog>
    <dialog class="ms-orders-modal" aria-labelledby="ms-orders-title">
      <div class="ms-modal-top"><span>FrameAI</span><button type="button" class="ms-orders-close ms-close" aria-label="关闭我的订单">×</button></div>
      <h2 id="ms-orders-title">我的订单</h2>
      <p class="ms-fine ms-lookup-tip">用订单号和下单邮箱查看进度。仅在本页内存暂存，离开后请重新填写。无需 CDK、密码或登录凭据。</p>
      <form class="ms-lookup" autocomplete="off">
        <label>订单号<input class="ms-lookup-id" required maxlength="36" autocomplete="off" spellcheck="false"></label>
        <label>下单邮箱<input class="ms-lookup-email" required type="email" maxlength="254" autocomplete="off"></label>
        <button class="ms-primary ms-lookup-submit" type="submit">查询订单</button>
      </form>
      <p class="ms-lookup-error ms-error" role="alert" hidden></p>
      <div class="ms-order-status" role="status" hidden>
        <div class="ms-order-key"><span></span><button type="button" class="ms-change-order">换一单</button></div>
        <p class="ms-order-summary"></p><p class="ms-order-stage"></p><p class="ms-order-next"></p>
        <p class="ms-payment-note" hidden></p>
        <div class="ms-payment-qr" hidden></div>
        <button type="button" class="ms-primary ms-pay" hidden>进入支付宝付款</button>
        <button type="button" class="ms-secondary ms-report" hidden>我已付款，申请核对</button>
        <p class="ms-delivery" hidden></p>
        <p class="ms-contact" hidden></p><button type="button" class="ms-secondary ms-contact-copy" hidden>复制客服联系方式</button>
        <p class="ms-support-note"></p>
        <div class="ms-status-actions"><button type="button" class="ms-secondary ms-status-refresh">刷新进度</button><button type="button" class="ms-secondary ms-support">请求人工客服</button></div>
      </div>
    </dialog>
  </section>`;
  const get = selector => root.querySelector(selector);
  const buttons = [...root.querySelectorAll('[data-item]')];
  const modal = get('dialog');
  const form = get('form');
  const email = get('[type=email]');
  const consent = get('[type=checkbox]');
  const submit = get('[type=submit]');
  const error = get('.ms-error');
  const receipt = get('.ms-receipt');
  const load = get('.ms-load');
  const reload = get('.ms-refresh');
  const close = get('.ms-close');
  const copy = get('.ms-copy');
  copy.addEventListener('click', async () => {
    const id = get('output').textContent;
    if (!id || receipt.hidden || !modal.open) return;
    let label;
    try {
      await navigator.clipboard.writeText(id);
      label = '已复制';
    } catch {
      label = '请选中下方编号手动复制';
    }
    if (!dead && id === get('output').textContent) copy.textContent = label;
  });
  let prices = new Map(), selection, attempt, pending = false, dead = false;
  let currentLoad, preset = api.preset;
  let lastOrder, orderStatus, statusBusy = false, statusEpoch = 0, refreshTimer;
  const ordersModal = get('.ms-orders-modal');
  const lookup = get('.ms-lookup');
  const lookupId = get('.ms-lookup-id');
  const lookupEmail = get('.ms-lookup-email');
  const statusPanel = get('.ms-order-status');
  const view = root.ownerDocument.defaultView;
  function compactOrder(compact) {
    lookup.hidden = compact;
    get('.ms-lookup-tip').hidden = compact;
  }
  function stopWatch() {
    if (refreshTimer !== undefined) view.clearTimeout(refreshTimer);
    refreshTimer = undefined;
  }
  function watch(body) {
    stopWatch();
    if (!body.supportRequested && ['done', 'cancelled', 'legacy_done'].includes(body.stage)) return;
    refreshTimer = view.setTimeout(async () => {
      if (dead || !ordersModal.open || orderStatus !== body || statusBusy) return;
      if (root.ownerDocument.hidden) return watch(body);
      const epoch = statusEpoch;
      try {
        const result = await api.status({...lastOrder, action:'read'});
        if (dead || epoch !== statusEpoch || !ordersModal.open || orderStatus !== body) return;
        if (result.status !== 200 || !validStatus(result.body, body.orderId)) throw new Error();
        if (JSON.stringify(body) === JSON.stringify(result.body)) watch(body);
        else renderStatus(result.body);
      } catch {
        if (dead || epoch !== statusEpoch || !ordersModal.open || orderStatus !== body) return;
        orderStatus = undefined;
        clearQR();
        compactOrder(false);
        statusPanel.hidden = true;
        lookupError('自动刷新中断，请重新查询订单。已付款请勿重复支付。');
      }
    }, 45000);
  }
  const lookupError = message => { get('.ms-lookup-error').textContent = message; get('.ms-lookup-error').hidden = !message; };
  function renderStatus(body) {
    orderStatus = body;
    compactOrder(true);
    get('.ms-order-key span').textContent = body.orderId;
    watch(body);
    statusPanel.hidden = false;
    get('.ms-order-summary').textContent = titles.get(body.service) + ' · 1 份 · 订单金额：' + (body.price === null ? '待人工报价' : priceText(body.price));
    get('.ms-order-stage').textContent = stages[body.stage][0];
    get('.ms-order-next').textContent = stages[body.stage][1];
    const automatic = ['alipay', 'zpay'].includes(body.paymentMode);
    const payable = body.stage === 'awaiting_payment' && (!automatic || body.paymentState === 'waiting') && !body.paymentUrl?.startsWith('https://ai.thelinkfx.com/api/zpay/pay/');
    get('.ms-pay').hidden = !(payable && body.paymentUrl);
    get('.ms-report').hidden = !payable || automatic;
    get('.ms-payment-note').hidden = !payable;
    get('.ms-payment-note').textContent = body.paymentUrl ? '本单金额 ' + priceText(body.price) + '。进入支付宝后请核对收款商户和准确金额；不符请停止并请求客服。' : '本单尚未配置有效的商户付款链接，请请求客服，勿向其他链接付款。';
    clearQR();
    if (payable && body.paymentUrl && !(automatic && body.paymentDisplay === 'link')) {
      void import('./order-qr.js?v=f3a41e4b99f4').then(({renderPaymentQR}) => {
        if (dead || orderStatus !== body || !ordersModal.open) return;
        renderPaymentQR(get('.ms-payment-qr'), body.paymentUrl, body.paymentMode);
        get('.ms-payment-qr').hidden = false;
      }).catch(() => { /* The validated payment button remains available. */ });
    }
    get('.ms-delivery').hidden = !['paid', 'processing', 'done', 'legacy_done'].includes(body.stage);
    get('.ms-delivery').textContent = deliveryGuide(body.service);
    get('.ms-contact').hidden = !body.contact;
    get('.ms-contact-copy').hidden = !body.contact;
    get('.ms-contact').textContent = body.contact ? '客服' + (body.contact.kind === 'wechat' ? '微信：' : '邮箱：') + body.contact.value : '';
    get('.ms-contact-copy').textContent = '复制客服联系方式';
    get('.ms-support-note').textContent = body.supportRequested ? '客服请求已进入管理员待办，人工将通过下单邮箱联系您。' : '需要协助可请求人工客服，人工将通过下单邮箱联系您。';
    get('.ms-support').disabled = body.supportRequested;
  }
  function clearQR() { get('.ms-payment-qr').replaceChildren(); get('.ms-payment-qr').hidden = true; }
  async function queryOrder(action = 'read') {
    if (dead || statusBusy || !ordersModal.open || !lookup.reportValidity()) return;
    const identity = {orderId: lookupId.value.trim(), email: lookupEmail.value.trim()};
    if (!orderIdPattern.test(identity.orderId)) return lookupError('请检查订单号格式。');
    if (!api.status) return lookupError('当前版本暂不支持查单，请使用官网的“我的订单”。');
    if (action !== 'read' && (!orderStatus || !lastOrder || lastOrder.orderId !== identity.orderId || lastOrder.email !== identity.email)) return;
    if (action === 'reported' && (orderStatus.stage !== 'awaiting_payment' || ['alipay', 'zpay'].includes(orderStatus.paymentMode))) return;
    if (action === 'support' && orderStatus.supportRequested) return;
    stopWatch();
    lastOrder = identity;
    statusBusy = true;
    const epoch = ++statusEpoch;
    lookupError('');
    const fields = [...lookup.querySelectorAll('input,button'), ...statusPanel.querySelectorAll('button')];
    fields.forEach(field => { field.disabled = true; });
    // Discard stale actions immediately, including when a refresh fails.
    orderStatus = undefined;
    clearQR();
    statusPanel.hidden = true;
    try {
      const {status, body} = await api.status({...identity, action});
      if (dead || epoch !== statusEpoch || !ordersModal.open) return;
      if (status === 404) return lookupError('未找到匹配订单，请核对订单号与下单邮箱。');
      if (status === 409) return lookupError('订单状态已变化，请重新查询进度后操作。');
      if (status === 429) return lookupError('查询太频繁，请稍后重试。');
      if (status === 400 || status === 422) return lookupError('请检查订单号与下单邮箱。');
      if (status !== 200 || !validStatus(body, identity.orderId)) throw new Error();
      renderStatus(body);
    } catch {
      if (!dead && epoch === statusEpoch) lookupError('暂时无法查询订单，请稍后重试。');
    } finally {
      if (epoch === statusEpoch) {
        if (!orderStatus) compactOrder(false);
        statusBusy = false;
        fields.forEach(field => { field.disabled = false; });
        get('.ms-support').disabled = !!orderStatus?.supportRequested;
      }
    }
  }
  function openOrders(read = false) {
    if (dead || pending || ordersModal.open) return;
    if (modal.open) modal.close();
    if (lastOrder) { lookupId.value = lastOrder.orderId; lookupEmail.value = lastOrder.email; }
    ordersModal.showModal();
    lookupId.focus();
    if (read) void queryOrder();
  }
  get('.ms-orders').addEventListener('click', () => openOrders(!!lastOrder));
  get('.ms-view-order').addEventListener('click', () => openOrders(true));
  get('.ms-change-order').addEventListener('click', () => {
    stopWatch();
    orderStatus = lastOrder = undefined;
    clearQR();
    lookup.reset();
    compactOrder(false);
    statusPanel.hidden = true;
    lookupError('');
    lookupId.focus();
  });
  lookup.addEventListener('submit', event => { event.preventDefault(); void queryOrder(); });
  lookup.addEventListener('input', () => { orderStatus = undefined; clearQR(); statusPanel.hidden = true; lookupError(''); });
  get('.ms-orders-close').addEventListener('click', () => ordersModal.close());
  ordersModal.addEventListener('close', () => {
    stopWatch();
    compactOrder(false);
    ++statusEpoch; statusBusy = false; orderStatus = undefined; clearQR(); statusPanel.hidden = true;
    lookup.reset(); lookupError('');
    ordersModal.querySelectorAll('button,input').forEach(field => { field.disabled = false; });
  });
  get('.ms-status-refresh').addEventListener('click', () => { void queryOrder(); });
  get('.ms-support').addEventListener('click', () => { void queryOrder('support'); });
  get('.ms-report').addEventListener('click', () => { void queryOrder('reported'); });
  get('.ms-pay').addEventListener('click', async () => {
    const body = orderStatus;
    if (dead || statusBusy || !ordersModal.open || body?.stage !== 'awaiting_payment' || (['alipay', 'zpay'].includes(body.paymentMode) && body.paymentState !== 'waiting') || !paymentPattern.test(body.paymentUrl) || !api.openPayment) return;
    try { await api.openPayment(body.paymentUrl); }
    catch { if (!dead && orderStatus === body) lookupError('未能打开支付宝，请允许打开付款页面后重试，或请求客服。'); }
  });
  get('.ms-contact-copy').addEventListener('click', async () => {
    const contact = orderStatus?.contact;
    if (!contact || !ordersModal.open) return;
    try { await navigator.clipboard.writeText(contact.value); if (!dead && orderStatus?.contact === contact) get('.ms-contact-copy').textContent = '已复制'; }
    catch { if (!dead) lookupError('请选中显示的客服联系方式手动复制。'); }
  });
  function setError(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  function updatePrice() {
    const quote = prices.get(selection);
    get('.ms-total').textContent = quote === null ? '人工报价 · 暂不收款' : priceText(quote) + ' · 待人工确认';
    get('.ms-order-unit').textContent = '购买数量 1 份 · ' + unitText(selection) + ' · 一次购买';
    submit.textContent = quote === null ? '提交询价' : '提交订单';
  }
  function open(id) {
    if (dead || modal.open || ordersModal.open || !prices.has(id)) return;
    selection = id;
    get('#ms-title').textContent = titles.get(id);
    form.reset();
    setError('');
    updatePrice();
    form.hidden = false;
    receipt.hidden = true;
    submit.disabled = false;
    modal.showModal();
    email.focus();
  }
  function refresh() {
    if (dead || modal.open) return Promise.resolve();
    if (currentLoad) return currentLoad;
    reload.disabled = true;
    load.hidden = false;
    load.textContent = '正在获取最新价格…';
    get('.ms-grid').setAttribute('aria-busy', 'true');
    buttons.forEach(b => { b.disabled = true; });
    currentLoad = (async () => {
      try {
        const {status, body} = await api.catalog();
        if (dead) return;
        if (status !== 200 || !Array.isArray(body?.items)) throw new Error();
        const next = new Map();
        for (const {id, price} of body.items) {
          if (!titles.has(id)) continue;
          if (next.has(id) || !(price === null || (Number.isSafeInteger(price) && price >= 1 && price <= 100000))) throw new Error();
          next.set(id, price);
        }
        if (next.size !== titles.size) throw new Error();
        prices = next;
        for (const button of buttons) {
          const id = button.dataset.item;
          const price = priceText(prices.get(id));
          button.querySelector('.ms-price').textContent = price;
          const action = prices.get(id) === null ? '询价' : '购买';
          button.querySelector('.ms-action').textContent = action;
          button.setAttribute('aria-label', titles.get(id) + ' · ' + unitText(id) + ' · ' + price + ' · ' + action);
          button.disabled = false;
        }
        load.hidden = true;
        if (preset && titles.has(preset) && !api.orders) open(preset);
        preset = null;
      } catch {
        if (dead) return;
        prices.clear();
        load.hidden = false;
        load.textContent = '暂时无法确认价格，请点击刷新价格重试。';
        buttons.forEach(b => {
          b.querySelector('.ms-price').textContent = '待刷新';
          b.querySelector('.ms-action').textContent = '暂不可购买';
          b.removeAttribute('aria-label');
        });
      } finally {
        currentLoad = undefined;
        reload.disabled = false;
        get('.ms-grid')?.setAttribute('aria-busy', 'false');
      }
    })();
    return currentLoad;
  }
  for (const button of buttons) button.addEventListener('click', () => open(button.dataset.item));
  reload.addEventListener('click', refresh);
  modal.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  const dismiss = () => { if (!pending) modal.close(); };
  close.addEventListener('click', dismiss);
  get('.ms-done').addEventListener('click', dismiss);
  modal.addEventListener('close', () => { form.reset(); get('output').textContent = ''; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (dead || !modal.open || pending || form.hidden || submit.disabled || !consent.checked || !form.reportValidity()) return;
    if (!globalThis.crypto?.randomUUID) return setError('请使用支持安全连接的新版浏览器重试。');
    const contact = email.value.trim();
    const price = prices.get(selection);
    if (!attempt || attempt.email !== contact || attempt.service !== selection || attempt.expectedPrice !== price) {
      attempt = {service: selection, email: contact, expectedPrice: price, requestId: globalThis.crypto.randomUUID(), consent: true};
    }
    const fields = [email, consent, submit, close];
    setError('');
    pending = true;
    fields.forEach(field => { field.disabled = true; });
    submit.textContent = '提交中…';
    let changed = false;
    try {
      const {status, body} = await api.submit(attempt);
      if (dead) return;
      if (status === 409) {
        changed = true;
        attempt = undefined;
        setError('价格或订单信息已变化。请关闭窗口，刷新价格后重新确认。');
        return;
      }
      if (status === 429) return setError('操作太快，请稍后重试。');
      if (status === 400 || status === 422) return setError('请检查邮箱格式与套餐。');
      if (![200, 201].includes(status) || body?.status !== 'pending' || body.price !== price ||
          typeof body.orderId !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.orderId)) throw new Error();
      get('output').textContent = body.orderId;
      lastOrder = {orderId: body.orderId, email: contact};
      copy.textContent = '复制订单号';
      get('.ms-receipt-detail').textContent = titles.get(selection) + ' · 1 份 · ' + unitText(selection) + ' · ' + (price === null ? '待报价' : priceText(price));
      form.hidden = true;
      form.reset();
      receipt.hidden = false;
      attempt = undefined;
      get('.ms-done').focus();
    } catch {
      if (!dead) setError('没有收到回执。请保留当前页面重试，同一笔请求只登记一次。');
    } finally {
      pending = false;
      fields.forEach(field => { field.disabled = false; });
      submit.disabled = changed;
      updatePrice();
      if (changed) {
        get('.ms-total').textContent = '价格待刷新 · 暂不可提交';
        prices.clear();
        buttons.forEach(b => { b.disabled = true; });
        load.hidden = false;
        load.textContent = '价格有变动，请刷新价格。';
      }
    }
  });
  void refresh();
  if (api.orders) openOrders();
  return {
    refresh,
    destroy() {
      stopWatch();
      dead = true;
      attempt = undefined;
      lastOrder = undefined;
      orderStatus = undefined;
      ++statusEpoch;
      if (ordersModal.open) ordersModal.close();
      if (modal.open) modal.close();
      root.replaceChildren();
    },
  };
}
