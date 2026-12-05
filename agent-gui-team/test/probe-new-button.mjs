/**
 * 只读：把所有「新建任务」候选按钮的类名、位置、可见性列出来。
 *   node test/probe-new-button.mjs
 */
import { connectPage, waitForPort } from '../src/drivers/cdp.js'

await waitForPort(9222, 10_000)
const page = await connectPage({ port: 9222, match: 'WorkBuddy' })
const info = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const out = [];
  document.querySelectorAll('button').forEach((b, i) => {
    const label = ((b.getAttribute('aria-label') || '') + '|' + (b.innerText || '')).replace(/\\s+/g, ' ').trim();
    if (!label.includes('新建')) return;
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    out.push({
      i, label, visible: vis(b),
      cls: (b.className || '').toString().slice(0, 120),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      disabled: b.disabled,
      pe: cs.pointerEvents, op: cs.opacity,
    });
  });
  return out;
})()`)
console.log(JSON.stringify(info, null, 2))
page.close()
