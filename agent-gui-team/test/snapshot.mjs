/** 单次状态快照，用于确认「结束」长什么样。 */
import { connectPage } from '../src/drivers/cdp.js'
const page = await connectPage()
const s = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const doc = [...document.querySelectorAll('.cr-document')].find(vis);
  const text = doc ? (doc.innerText || '') : '';
  const btns = [...document.querySelectorAll('button')].filter(vis)
    .map(b => (b.getAttribute('aria-label') || b.innerText || '').replace(/\\s+/g,' ').trim()).filter(Boolean);
  return {
    stop: btns.filter(t => /停止|Stop/.test(t)),
    send: btns.filter(t => /发送/.test(t)),
    doneCount: (text.match(/已完成/g) || []).length,
    text: text.replace(/\\n{2,}/g, '\\n').slice(-1200),
  };
})()`)
console.log(JSON.stringify({ stop: s.stop, send: s.send, doneCount: s.doneCount }))
console.log('--- 消息区尾部 ---\n' + s.text)
page.close()
