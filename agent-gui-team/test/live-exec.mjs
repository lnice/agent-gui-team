/**
 * 真机联调脚本（会真的往 WorkBuddy 发一条消息，消耗额度）。
 *
 *   node test/live-exec.mjs
 *
 * 目的：把驱动要的四件事逐个验证——
 *   ① 聚焦 Slate 输入框并用 Input.insertText 投递
 *   ② 点发送
 *   ③ 观察「运行中 → 完成」的 DOM 信号
 *   ④ 确认产物以绝对路径落盘（不依赖会话工作区）
 */
import fs from 'node:fs'
import path from 'node:path'
import { connectPage } from '../src/drivers/cdp.js'

const OUT = path.resolve('.scratch/gui-test/output')
fs.mkdirSync(OUT, { recursive: true })
for (const f of fs.readdirSync(OUT)) fs.rmSync(path.join(OUT, f), { force: true })

const target = path.join(OUT, 'gui-hello.md')
const page = await connectPage()
const t0 = Date.now()

const state = () => page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const editable = [...document.querySelectorAll('[contenteditable="true"]')].find(vis);
  const sendBtn = [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === '发送');
  const stopBtn = [...document.querySelectorAll('button')].find(b => vis(b) && /停止|结束|Stop/.test((b.getAttribute('aria-label')||'') + (b.innerText||'')));
  const doc = [...document.querySelectorAll('.cr-document')].find(vis);
  const text = doc ? (doc.innerText || '') : '';
  return {
    editableFocused: !!editable && (document.activeElement === editable || editable.contains(document.activeElement)),
    sendVisible: !!sendBtn && vis(sendBtn),
    sendDisabled: sendBtn ? sendBtn.disabled : null,
    stop: stopBtn ? (stopBtn.getAttribute('aria-label') || stopBtn.innerText || '').trim().slice(0,10) : null,
    docChars: text.length,
    doneCount: (text.match(/已完成/g) || []).length,
    tail: text.replace(/\\s+/g, ' ').slice(-160),
  };
})()`)

console.log('初始:', JSON.stringify(await state()))

// ① 聚焦：点输入框中心，让 Slate 建立选区
const box = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const el = [...document.querySelectorAll('[contenteditable="true"]')].find(vis);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`)
if (!box) { console.log('没找到输入框'); process.exit(1) }
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 })
await new Promise(r => setTimeout(r, 300))

const text = [
  `请用文件写入工具新建一个文件，绝对路径固定为：${target}`,
  '文件内容三段：第一行「# GUI 通路验证」，第二行写入当前时间，第三行「驱动可用」。',
  '只做这一件事，不要改动其他文件，不要新建其他文件。',
].join('\n')

await page.send('Input.insertText', { text })
await new Promise(r => setTimeout(r, 500))
console.log('插入后:', JSON.stringify(await state()))

// ② 发送
const clicked = await page.evaluate(`(() => {
  const vis = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === '发送');
  if (!b || !vis(b) || b.disabled) return { ok: false, disabled: b ? b.disabled : null };
  const r = b.getBoundingClientRect();
  return { ok: true, x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) };
})()`)
console.log('发送按钮:', JSON.stringify(clicked))
if (!clicked.ok) { console.log('发送按钮不可点，中止'); process.exit(1) }
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: clicked.x, y: clicked.y, button: 'left', clickCount: 1 })
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: clicked.x, y: clicked.y, button: 'left', clickCount: 1 })

// ③ 观察状态变化
for (let i = 1; i <= 12; i += 1) {
  await new Promise(r => setTimeout(r, 2500))
  const s = await state()
  console.log(`+${((Date.now()-t0)/1000).toFixed(0)}s`, JSON.stringify(s))
  if (fs.existsSync(target) && i > 2) { console.log('文件已出现，继续观察到对话结束'); break }
}

// 等文件
const deadline = Date.now() + 180_000
while (!fs.existsSync(target) && Date.now() < deadline) await new Promise(r => setTimeout(r, 2000))
console.log('\n文件存在:', fs.existsSync(target))
if (fs.existsSync(target)) console.log('内容:\n' + fs.readFileSync(target, 'utf8'))
console.log('最终状态:', JSON.stringify(await state()))
page.close()
