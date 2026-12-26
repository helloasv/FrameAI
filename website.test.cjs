const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = { module: { exports: {} } };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8'), context);
const { config, plans, filterPlans, renderPlan, previews, init } = context.module.exports;
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
assert.equal(config.repositoryUrl, 'https://github.com/helloasv/FrameAI');
assert.equal(filterPlans().length, 6);
assert.equal(filterPlans('google').length, 2);
assert.equal(filterPlans('chatgpt', 'Plus').length, 1);
assert.equal(filterPlans('claude', 'Max').length, 1);
assert.equal(filterPlans('google', 'Ultra').length, 1);
assert.equal(filterPlans('google', 'Antigravity')[0].name, 'Antigravity');
assert.equal(filterPlans('claude', 'ChatGPT').length, 0);
assert.equal(filterPlans('all', '  CODEX  ').length, 1);
assert.equal(filterPlans('all', '不存在的工具').length, 0);
assert.equal(filterPlans('desktop')[0].featured, true);
for (const plan of plans) {
  const rendered = renderPlan(plan);
  assert.ok(rendered.includes(plan.name));
  if (plan.category !== 'desktop') assert.ok(rendered.includes('rel="noopener noreferrer"'));
}
assert.ok(renderPlan({ ...plans[0], name: '<script>alert(1)</script>' }).includes('&lt;script&gt;'));
for (const file of ['styles.css', 'app.js', 'logo.svg']) {
  assert.ok(html.includes(file));
  assert.ok(fs.statSync(path.join(__dirname, file)).isFile());
}
for (const file of ['FrameAI-CC-4.0.62-win-x64.zip', 'SHA256SUMS.txt', 'FrameAI-CC-4.0.62-source.zip']) assert.ok(html.includes(`href="downloads/${file}"`));
assert.ok(html.includes('https://github.com/farion1231/cc-switch'));
assert.ok(html.includes('合成演示'));
assert.ok(!/<(?:script|img)[^>]+src="https?:/i.test(html));
for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) if (!tag.includes('rel="canonical"')) assert.ok(!/href="https?:/i.test(tag));
for (const [, anchor] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes(`id="${anchor}"`), `Missing anchor ${anchor}`);
const elements = new Map();
function element(id, dataset = {}) {
  const e = { id, dataset, value: '', hidden: true, innerHTML: '', attributes: {}, events: {}, focused: false,
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener(k, callback) { this.events[k] = callback; },
    classList: { toggle() {} }, focus() { this.focused = true; } };
  elements.set(id, e); return e;
}
['plan-search', 'plan-grid', 'plan-count', 'preview-content', 'project-repository'].forEach(id => element(id));
const filters = ['all', 'desktop', 'chatgpt', 'claude', 'google', 'api'].map(filter => element(`filter-${filter}`, { filter }));
const tabs = ['accounts', 'usage'].map(preview => element(`tab-${preview}`, { preview }));
context.document = { getElementById: id => elements.get(id), querySelectorAll: selector => selector === '[data-filter]' ? filters : tabs };
init();
assert.ok(elements.get('plan-count').textContent.startsWith('6'));
assert.equal(elements.get('preview-content').innerHTML, previews.accounts);
filters[4].events.click();
assert.ok(elements.get('plan-count').textContent.startsWith('2'));
elements.get('plan-search').value = 'Antigravity';
elements.get('plan-search').events.input();
assert.ok(elements.get('plan-count').textContent.startsWith('1'));
assert.ok(!elements.get('plan-grid').innerHTML.includes('Google / Gemini'));
elements.get('plan-search').value = '<unknown>';
elements.get('plan-search').events.input();
assert.ok(elements.get('plan-grid').innerHTML.includes('没有找到'));
tabs[1].events.click();
assert.equal(elements.get('preview-content').innerHTML, previews.usage);
assert.equal(tabs[1].attributes['aria-selected'], 'true');
assert.equal(tabs[0].tabIndex, -1);
tabs[1].events.keydown({ key: 'ArrowRight', preventDefault() {} });
assert.equal(elements.get('preview-content').innerHTML, previews.accounts);
assert.equal(tabs[0].focused, true);
tabs[0].events.keydown({ key: 'End', preventDefault() {} });
assert.equal(elements.get('preview-content').innerHTML, previews.usage);
assert.equal(elements.get('project-repository').href, config.repositoryUrl);
assert.equal(elements.get('project-repository').hidden, false);
delete context.document;
console.log('Website checks passed: resource and download contracts, 6 catalogue entries, compound search, safe rendering, filter events, tabs and keyboard navigation.');
