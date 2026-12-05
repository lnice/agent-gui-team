/** 只读探针 2：摸清「新建任务」与工作目录选择的位置，不做任何点击。 */
import { connectPage } from '../src/drivers/cdp.js'

const page = await connectPage()
const dump = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const txt = el => (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40);

  const buttons = [...document.querySelectorAll('button,[role="button"],a')]
    .filter(vis).map(el => ({
      tag: el.tagName.toLowerCase(),
      text: txt(el),
      aria: el.getAttribute('aria-label'),
      testid: el.getAttribute('data-testid'),
      cls: String(el.className).slice(0, 48),
    })).filter(b => b.text || b.aria).slice(0, 80);

  const hits = [];
  const rx = /工作区|工作目录|文件夹|目录|项目/;
  for (const el of document.querySelectorAll('*')) {
    if (el.children.length > 3 || !vis(el)) continue;
    const t = (el.textContent || '').trim();
    if (t && t.length < 24 && rx.test(t)) hits.push({ tag: el.tagName.toLowerCase(), text: t, cls: String(el.className).slice(0, 40) });
  }

  // 左侧会话分组结构：找带 group 语义的容器
  const sidebar = document.querySelector('[class*="sidebar"],[class*="Sidebar"]');
  return {
    buttons,
    dirHits: hits.slice(0, 30),
    sidebarText: sidebar ? (sidebar.innerText || '').slice(0, 400) : null,
    globals: Object.keys(window).filter(k => /workbuddy|wb|aid|app|store|bridge/i.test(k)).slice(0, 40),
  };
})()`)

console.log('--- 可点元素 ---')
for (const b of dump.buttons) console.log(`  [${b.tag}] "${b.text}" aria=${b.aria} testid=${b.testid}`)
console.log('\n--- 含目录语义的短文本 ---')
for (const h of dump.dirHits) console.log(`  ${h.tag} "${h.text}"  .${h.cls}`)
console.log('\n--- 侧栏文字 ---\n' + dump.sidebarText)
console.log('\n--- window 上可疑全局 ---\n' + JSON.stringify(dump.globals))
page.close()
