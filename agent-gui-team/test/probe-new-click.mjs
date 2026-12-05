/**
 * 点一下主「新建任务」按钮，然后连拍 6 次状态，看界面到底怎么变。
 *   node test/probe-new-click.mjs
 */
import { connectPage, waitForPort } from '../src/drivers/cdp.js'

await waitForPort(9222, 10_000)
const page = await connectPage({ port: 9222, match: 'WorkBuddy' })
const READ = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const cards = [...document.querySelectorAll('.cb-agent-card')].filter(vis).map(el => ({
    label: (el.innerText||'').replace(/\\s+/g,' ').trim(),
    selected: /_selected_/.test((el.className||'').toString()),
  }));
  const doc = [...document.querySelectorAll('.cr-document')].find(vis);
  const ed = [...document.querySelectorAll('[contenteditable="true"]')].find(vis);
  const tab = [...document.querySelectorAll('button')].filter(vis).find(b => {
    const l = ((b.getAttribute('aria-label')||'') + (b.innerText||'')).replace(/\\s+/g,'');
    return l === '新建任务' && /conversation-list-tab-button/.test((b.className||'').toString());
  });
  let tabBox = null;
  if (tab) { const r = tab.getBoundingClientRect(); tabBox = { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; }
  return { n: cards.length, sel: cards.find(c => c.selected)?.label || '', chars: doc ? doc.innerText.length : -1, editable: !!ed, tabBox, tabCls: tab ? tab.className.toString() : '' };
})()`

const before = await page.evaluate(READ)
console.log('点前', JSON.stringify(before))
const b = before.tabBox
for (const type of ['mousePressed', 'mouseReleased']) {
  await page.send('Input.dispatchMouseEvent', { type, x: b.x, y: b.y, button: 'left', clickCount: 1 })
}
for (let i = 0; i < 6; i += 1) {
  await new Promise(r => setTimeout(r, 800))
  console.log(`+${i + 1}`, JSON.stringify(await page.evaluate(READ)))
}
page.close()
