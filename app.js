// Identical storefront on the website and in the desktop client.
// Only fixed copy is rendered as HTML. All server and user values use textContent.
export const groups = [
  { id: 'chatgpt', name: 'ChatGPT', subtitle: '含 Codex 相关方案', items: [
    ['chatgpt-plus', 'Plus'], ['chatgpt-go', 'Go'], ['chatgpt-pro-100', 'Pro 100'],
    ['chatgpt-pro-200', 'Pro 200'], ['chatgpt-pro-500', 'Pro 500'],
  ]},
  { id: 'claude', name: 'Claude', subtitle: '含 Claude Code 相关方案', items: [
    ['claude-pro', 'Pro'], ['claude-max', 'Max'], ['claude-ultra', 'Ultra'],
  ]},
  { id: 'google', name: 'Google AI', subtitle: 'Gemini · Antigravity', items: [
    ['google-pro', 'Pro'], ['google-plus', 'Plus'], ['google-ultra-5x', 'Ultra 5×'],
    ['google-ultra-20x', 'Ultra 20×'],
  ]},
];
const extras = [
  ['codex-credits', 'Codex 点数加购'], ['install', 'FrameAI 安装指导'], ['setup', 'FrameAI 配置指导'],
];
export const titles = new Map([
  ...groups.flatMap(g => g.items.map(([id, name]) => [id, g.name + ' ' + name])),
  ...extras,
]);

function symbol(group) {
  const icons = {
    chatgpt: Array.from({length:6}, (_, i) => '<path transform="rotate(' + i * 60 + ' 20 20)" d="M20 24.6 11.5 19.7V10.8C11.5 2 24.8-.8 28.1 9.6" />').join(''),
    claude: Array.from({length:13}, (_, i) => '<path stroke-width="4.3" stroke-linecap="square" transform="rotate(' + i * 360/13 + ' 20 20)" d="M20 20 19 ' + (i % 2 ? 4 : 5.8) + '" />').join(''),
    google: '<path fill="currentColor" stroke="none" d="M20 0C22 12 28 18 40 20 28 22 22 28 20 40 18 28 12 22 0 20 12 18 18 12 20 0Z"/>',
    codex: '<path d="m12 11-8 9 8 9m16-18 8 9-8 9M23 6l-6 28" />',
  };
  return '<svg class="ms-symbol ms-' + group + '" width="34" height="34" aria-hidden="true" fill="none" viewBox="0 0 40 40" stroke="currentColor" stroke-linecap="round" stroke-width="2.8">' + icons[group] + '</svg>';
}

const priceText = price => price === null ? '询价' : '¥' + price.toLocaleString('zh-CN');
function card(group) {
  return `<article class="ms-card">
    <header>${symbol(group.id)}<div><h2>${group.name}</h2><p>${group.subtitle}</p></div></header>
    <div class="ms-rows">${group.items.map(([id, name]) =>
      `<button type="button" class="ms-sku" data-item="${id}" disabled>
         <span>${name}</span><span class="ms-price">…</span><span class="ms-arrow" aria-hidden="true">↗</span>
       </button>`).join('')}</div>
  </article>`;
}

export function mountShop(root, api) {
  root.innerHTML = `<section class="ms" aria-label="会员充值">
    <div class="ms-intro"><div><h1>AI 会员充值</h1><p>选择套餐，提交需求。人工邮件确认价格和办理方式后再付款。</p></div>
      <button type="button" class="ms-refresh">刷新价格</button>
    </div>
    <div class="ms-load" role="status">正在获取最新价格…</div>
    <div class="ms-grid">${groups.map(card).join('')}</div>
    <button class="ms-credit" type="button" data-item="codex-credits" disabled>
      ${symbol('codex')}<span>Codex 点数加购</span><span class="ms-price">…</span><span class="ms-arrow" aria-hidden="true">↗</span>
    </button>
    <p class="ms-note">套餐按月咨询，点数单独确认。服务范围与资格以各平台规则为准。下单无需提供密码或验证码。</p>
    <details class="ms-help"><summary>需要软件安装或配置指导？</summary>
      <div>${extras.slice(1).map(([id,name]) => `<button type="button" data-item="${id}" disabled>${name}<span class="ms-price">…</span> ↗</button>`).join('')}</div>
    </details>
    <dialog class="ms-modal" aria-labelledby="ms-title">
      <div class="ms-modal-top"><span>FrameAI</span><button type="button" class="ms-close" aria-label="关闭">×</button></div>
      <h2 id="ms-title"></h2>
      <form class="ms-order" method="dialog">
        <p class="ms-total"></p>
        <label>联系邮箱<input required type="email" autocomplete="email" maxlength="254" placeholder="name@example.com"></label>
        <p class="ms-fine">仅用于人工确认和联系。请勿提交密码、授权码或登录信息。</p>
        <label class="ms-consent"><input required type="checkbox"><span>同意 FrameAI 保存邮箱与订单信息用于本次服务，满 30 天后按日清理。</span></label>
        <p role="alert" class="ms-error" hidden></p>
        <button type="submit" class="ms-primary"></button>
        <small>提交后生成订单号，本页不扣款。</small>
      </form>
      <div class="ms-receipt" role="status" hidden>
        <p>已收到，等待人工确认。请保存订单号，留意联系邮箱。</p>
        <output></output>
        <button type="button" class="ms-primary ms-done">完成</button>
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
  let prices = new Map(), selection, attempt, pending = false, dead = false;
  let currentLoad, preset = api.preset;
  function setError(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  function updatePrice() {
    const quote = prices.get(selection);
    get('.ms-total').textContent = quote === null ? '人工报价 · 暂不收款' : priceText(quote) + ' · 待人工确认';
    submit.textContent = quote === null ? '提交询价' : '提交订单';
  }
  function open(id) {
    if (dead || modal.open || !prices.has(id)) return;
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
          button.setAttribute('aria-label', titles.get(id) + ' · ' + price);
          button.disabled = false;
        }
        load.hidden = true;
        if (preset && titles.has(preset)) open(preset);
        preset = null;
      } catch {
        if (dead) return;
        load.hidden = false;
        load.textContent = '暂时无法确认价格，请点击刷新价格重试。';
        buttons.forEach(b => {
          b.querySelector('.ms-price').textContent = '待刷新';
          b.removeAttribute('aria-label');
        });
      } finally {
        currentLoad = undefined;
        reload.disabled = false;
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
        prices.clear();
        buttons.forEach(b => { b.disabled = true; });
        load.hidden = false;
        load.textContent = '价格有变动，请刷新价格。';
      }
    }
  });
  void refresh();
  return {
    refresh,
    destroy() {
      dead = true;
      attempt = undefined;
      if (modal.open) modal.close();
      root.replaceChildren();
    },
  };
}
