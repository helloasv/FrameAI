/* Static local data only. No account access, telemetry, or network requests. */
(() => {
  'use strict';
  const config = Object.freeze({ repositoryUrl: 'https://github.com/helloasv/FrameAI' });
  const plans = Object.freeze([
    { category: 'desktop', name: 'FrameAI Desktop', icon: 'F', badge: '免费 · MIT 开源', description: '自己的 AI 桌面工作台。集中整理工具配置、账号与支持的平台额度，按官方授权流程使用。', meta: 'Windows x64 · 4.0.62', href: '#download', action: '下载桌面软件', featured: true },
    { category: 'chatgpt', name: 'ChatGPT', icon: '✳', badge: '第三方方案参考', description: 'Go、Plus、Pro 等个人套餐。日常使用可以从 Plus 开始比较，订阅与 API 独立计费。', meta: '套餐与价格以官方页面为准', href: 'https://chatgpt.com/', action: '前往 ChatGPT 官方' },
    { category: 'claude', name: 'Claude', icon: 'C', badge: '第三方方案参考', description: 'Pro 和 Max 等订阅方案。使用 Claude Code 时，请核对当前账号的用量窗口和重置时间。', meta: '套餐与价格以官方页面为准', href: 'https://claude.ai/', action: '前往 Claude 官方' },
    { category: 'google', name: 'Google / Gemini', icon: 'G', badge: '第三方方案参考', description: 'Google AI Pro、Ultra 等方案。实际可选档位、权益和费用取决于地区和账号。', meta: '官方方案 · 官方计费', href: 'https://gemini.google.com/', action: '前往 Google 官方' },
    { category: 'google', name: 'Antigravity', icon: 'A', badge: '第三方工具参考', description: 'Google 的智能开发工具。可用性、模型权限与配额按服务商当前政策执行。', meta: '工具参考 · 以官方说明为准', href: 'https://antigravity.google/', action: '前往 Antigravity 官方' },
    { category: 'api', name: 'Codex / OpenAI API', icon: '⌘', badge: '第三方方案参考', description: '编程工具与 API 服务入口。订阅权益和 API 账单分别核对，不将订阅额度视作 API 余额。', meta: '账号授权与 API 用量分别管理', href: 'https://developers.openai.com/', action: '查看官方开发者说明' },
  ]);
  function filterPlans(category = 'all', query = '') {
    const term = query.trim().toLocaleLowerCase();
    return plans.filter(plan => (category === 'all' || plan.category === category) && `${plan.name} ${plan.description} ${plan.meta}`.toLocaleLowerCase().includes(term));
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  }
  function renderPlan(plan) {
    const external = plan.href.startsWith('https://');
    return `<article class="plan-card${plan.featured ? ' featured' : ''}"><div class="plan-topline"><span class="plan-icon">${plan.featured ? '<img src="logo.svg" alt="">' : escapeHtml(plan.icon)}</span><span class="plan-badge">${escapeHtml(plan.badge)}</span></div><h3>${escapeHtml(plan.name)}</h3><p class="plan-description">${escapeHtml(plan.description)}</p><div class="plan-meta">${escapeHtml(plan.meta)}</div><a href="${escapeHtml(plan.href)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${escapeHtml(plan.action)}<span aria-hidden="true">${external ? '↗' : '↓'}</span></a></article>`;
  }
  const previews = Object.freeze({
    accounts: `<div class="account-row"><div class="account-name"><span class="provider-icon">✳</span>ChatGPT</div><span class="account-detail">个人工作 · 演示账号 A</span><span class="status">授权状态示意</span></div><div class="account-row"><div class="account-name"><span class="provider-icon">C</span>Claude</div><span class="account-detail">代码研究 · 演示配置 B</span><span class="status neutral">配置已整理</span></div><div class="account-row"><div class="account-name"><span class="provider-icon">G</span>Google</div><span class="account-detail">灵感探索 · 演示配置 C</span><span class="status neutral">待查询</span></div>`,
    usage: `<div class="usage-row"><span>ChatGPT · 示例周期</span><div class="meter" role="meter" aria-label="演示剩余比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="32"><span style="width:32%"></span></div><small>剩余 32%</small></div><div class="usage-row"><span>Claude · 示例周期</span><div class="meter" role="meter" aria-label="演示剩余比例" aria-valuemin="0" aria-valuemax="100" aria-valuenow="58"><span style="width:58%"></span></div><small>剩余 58%</small></div><div class="usage-row"><span>Google · 额度来源</span><span class="account-detail">当前示例未提供额度</span><small>未知</small></div>`,
  });
  function init() {
    let activeFilter = 'all';
    const search = document.getElementById('plan-search');
    const grid = document.getElementById('plan-grid');
    const filters = Array.from(document.querySelectorAll('[data-filter]'));
    const tabs = Array.from(document.querySelectorAll('[data-preview]'));
    function updatePlans() {
      const result = filterPlans(activeFilter, search.value);
      grid.innerHTML = result.length ? result.map(renderPlan).join('') : '<div class="empty-state">没有找到匹配的工具，试试其他名称或分类。</div>';
      document.getElementById('plan-count').textContent = `${result.length} 个工具与方案 · 官方信息优先`;
    }
    filters.forEach(button => button.addEventListener('click', () => {
      activeFilter = button.dataset.filter;
      filters.forEach(item => {
        item.classList.toggle('active', item === button);
        item.setAttribute('aria-pressed', String(item === button));
      });
      updatePlans();
    }));
    search.addEventListener('input', updatePlans);
    function selectTab(button) {
      tabs.forEach(item => {
        item.setAttribute('aria-selected', String(item === button));
        item.tabIndex = item === button ? 0 : -1;
      });
      const panel = document.getElementById('preview-content');
      panel.innerHTML = previews[button.dataset.preview];
      panel.setAttribute('aria-labelledby', button.id);
    }
    tabs.forEach((button, index) => {
      button.addEventListener('click', () => selectTab(button));
      button.addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
        selectTab(tabs[target]);
        tabs[target].focus();
      });
    });
    const repository = document.getElementById('project-repository');
    if (/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(config.repositoryUrl)) {
      repository.href = config.repositoryUrl;
      repository.hidden = false;
      repository.target = '_blank';
      repository.rel = 'noopener noreferrer';
    }
    selectTab(tabs[0]);
    updatePlans();
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { config, plans, filterPlans, renderPlan, previews, init };
  if (typeof document !== 'undefined') init();
})();
