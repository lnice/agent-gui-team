/**
 * 切到某张会话卡之后，输入框到底有几个、点哪个能收字。
 *   node test/probe-insert.mjs
 */
import { connectPage, waitForPort } from '../src/drivers/cdp.js'

await waitForPort(9222, 10_000)
const page = await connectPage({ port: 9222, match: 'WorkBuddy' })
const sleep = ms => new Promise(r => setTimeout(r, ms))

const EDITABLES = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  return [...document.querySelectorAll('[contenteditable="true"]')].map((el, i) => {
    const r = el.getBoundingClientRect();
    return {
      i, visible: vis(el),
      box: { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), w: Math.round(r.width), h: Math.round(r.height) },
      focused: document.activeElement === el || el.contains(document.activeElement),
      text: (el.innerText || '').slice(0, 40),
      cls: (el.className || '').toString().slice(0, 80),
      dataSlate: !!el.getAttribute('data-slate-editor'),
    };
  });
})()`

const SENDS = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  return [...document.querySelectorAll('button[aria-label="发送"]')].map((b, i) => ({
    i, visible: vis(b), disabled: b.disabled, cls: (b.className||'').toString().slice(0,60),
  }));
})()`

const CARDS = `(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  return [...document.querySelectorAll('.cb-agent-card')].filter(vis).map((el, i) => {
    const r = el.getBoundingClientRect();
    return { i, label: (el.innerText||'').replace(/\\s+/g,' ').trim().slice(0,30), sel: /_selected_/.test((el.className||'').toString()),
      box: { x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2) } };
  });
})()`

const click = async box => {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
  }
}

const cards = await page.evaluate(CARDS)
console.log('卡片', JSON.stringify(cards))
const target = cards.find(c => !c.sel) || cards[0]
console.log('切到', target.label)
await click(target.box)
await sleep(2500)
console.log('切后卡片', JSON.stringify(await page.evaluate(CARDS)).slice(0, 300))
const eds = await page.evaluate(EDITABLES)
console.log('可编辑', JSON.stringify(eds))
console.log('发送键', JSON.stringify(await page.evaluate(SENDS)))

const main = eds.filter(e => e.visible && e.dataSlate).sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)[0]
console.log('选中的输入框', JSON.stringify(main))
await click(main.box)
await sleep(400)
await page.send('Input.insertText', { text: '探针测试文字' })
await sleep(800)
console.log('插入后', JSON.stringify(await page.evaluate(EDITABLES)))
console.log('发送键', JSON.stringify(await page.evaluate(SENDS)))
page.close()
