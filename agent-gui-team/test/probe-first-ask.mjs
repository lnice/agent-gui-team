/**
 * 在「新建任务」页里说一句话，看它变成正式会话后卡片怎么出现。
 *   node test/probe-first-ask.mjs
 */
import { connectPage, waitForPort } from '../src/drivers/cdp.js'

await waitForPort(9222, 10_000)
const page = await connectPage({ port: 9222, match: 'WorkBuddy' })
const sleep = ms => new Promise(r => setTimeout(r, ms))

const READ = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const cards = [...document.querySelectorAll('.cb-agent-card')].filter(vis).map(el => ({
    label: (el.innerText||'').replace(/\\s+/g,' ').replace(/\\s*(刚刚|\\d+\\s*秒前|\\d+\\s*分钟前|\\d+\\s*小时前)\\s*$/,'').trim(),
    selected: /_selected_/.test((el.className||'').toString()),
  }));
  const ed = [...document.querySelectorAll('[contenteditable="true"]')].find(vis);
  const send = [...document.querySelectorAll('button[aria-label="发送"]')].find(vis);
  const stop = [...document.querySelectorAll('button')].filter(vis).find(b => /停止|Stop/.test((b.getAttribute('aria-label')||'')+(b.innerText||'')));
  const doc = [...document.querySelectorAll('.cr-document')].find(vis);
  const box = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) } };
  return {
    n: cards.length, cards, sel: cards.find(c=>c.selected)?.label || '',
    editable: ed ? box(ed) : null, sendEnabled: !!(send && !send.disabled), send: send&&!send.disabled ? box(send) : null,
    running: !!stop, text: doc ? doc.innerText : '',
  };
})()`

const s0 = await page.evaluate(READ)
console.log('投递前', JSON.stringify({ n: s0.n, editable: s0.editable, textLen: s0.text.length }))

for (const type of ['mousePressed', 'mouseReleased']) {
  await page.send('Input.dispatchMouseEvent', { type, x: s0.editable.x, y: s0.editable.y, button: 'left', clickCount: 1 })
}
await sleep(200)
await page.send('Input.insertText', { text: '只回一句话：通道已就绪。不要写文件，不要做别的事。' })
await sleep(400)
const s1 = await page.evaluate(READ)
console.log('插入后 sendEnabled=', s1.sendEnabled)
for (const type of ['mousePressed', 'mouseReleased']) {
  await page.send('Input.dispatchMouseEvent', { type, x: s1.send.x, y: s1.send.y, button: 'left', clickCount: 1 })
}

for (let i = 0; i < 20; i += 1) {
  await sleep(3000)
  const s = await page.evaluate(READ)
  console.log(`+${(i+1)*3}s n=${s.n} sel=${JSON.stringify(s.sel)} running=${s.running} len=${s.text.length}`)
  if (!s.running && s.text.length > s0.text.length + 5 && i > 1) break
}
const end = await page.evaluate(READ)
console.log('--- 结束态 ---')
console.log(JSON.stringify({ n: end.n, sel: end.sel, cards: end.cards.map(c=>c.label), tail: end.text.slice(-400) }, null, 2))
page.close()
