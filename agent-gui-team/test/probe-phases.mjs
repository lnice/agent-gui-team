/**
 * 诊断：投递一个真实的活，每 700ms 打一次界面状态，看"完成"到底长什么样。
 *   node test/probe-phases.mjs
 */
import { createChatGui } from '../src/drivers/workbuddy-chat.js'

const gui = createChatGui({ port: 9222 })
const sleep = ms => new Promise(r => setTimeout(r, ms))

console.log('新建会话…')
await gui.newConversation()

const prompt = '请把下面这句话写进一个文件，文件名「诊断.md」，放在当前工作目录：WorkBuddy 通道诊断通过。写完只回一句"写好了"。'
let s = await gui.read()
const before = s.text
console.log('发送前 chars =', before.length, 'running =', s.running)

// 直接借 ask 的发送逻辑不合适（它会一直等到自己判定的完成），这里自己发
const box = s.editing
for (const type of ['mousePressed', 'mouseReleased']) {
  await (await gui.raw()).send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'left', clickCount: 1 })
}
await sleep(300)
await (await gui.raw()).send('Input.insertText', { text: prompt })
await sleep(400)
s = await gui.read()
console.log('插入后发送键可用 =', s.sendEnabled)
for (const type of ['mousePressed', 'mouseReleased']) {
  await (await gui.raw()).send('Input.dispatchMouseEvent', { type, x: s.sendBox.x, y: s.sendBox.y, button: 'left', clickCount: 1 })
}

const t0 = Date.now()
for (let i = 0; i < 90; i += 1) {
  await sleep(700)
  const cur = await gui.read()
  const tail = cur.text.slice(-90).replace(/\n/g, ' ⏎ ')
  const done = (cur.text.match(/已完成/g) ?? []).length
  console.log(`${String(((Date.now() - t0) / 1000).toFixed(1)).padStart(5)}s running=${cur.running ? 'Y' : 'n'} chars=${String(cur.chars).padStart(5)} 已完成x${done} | ${tail}`)
  if (!cur.running && done > 0 && i > 3) break
}
gui.close()
