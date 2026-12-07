/**
 * Marvis "输入框没找到或写不进去" 回归。
 *
 * 现场：窗口被隐藏（我们发完会缩回任务栏），页面不可见 → DOM focus() 不生效，
 * activeElement 根本不是 .ProseMirror → execCommand('insertText') 被浏览器吞掉。
 * 实测窗口 visible=false 时必然复现；win.show()+focus() 之后 insertText 立刻生效。
 */
import fs from 'node:fs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

const src = fs.readFileSync('C:\\Enter\\dsh-plugins\\agent-gui-team\\src\\drivers\\marvis-chat.js', 'utf8')
const idx = (s, sub, from = 0) => s.indexOf(sub, from)

console.log('=== 写入前先唤醒窗口 ===')
ok('有 ensureVisible', idx(src, 'const ensureVisible = () => mainEval(') >= 0)
ok('会 show()', src.includes('if (!win.isVisible()) win.show()'))
ok('会 restore()', src.includes('if (win.isMinimized()) win.restore()'))
ok('会 focus 窗口与 webContents', src.includes('win.focus()') && src.includes('win.webContents.focus()'))
ok('有主进程执行通道', idx(src, 'const mainEval = async') >= 0)

console.log('=== 写入方式 ===')
const iType = idx(src, 'const typeInto = async (text) => {')
const iVis = idx(src, 'await ensureVisible()', iType)
const iIns = idx(src, 'win.webContents.insertText(', iType)
ok('typeInto 存在', iType >= 0)
ok('typeInto 第一步就 ensureVisible', iVis > iType && iVis < iIns, `vis=${iVis} ins=${iIns}`)
ok('用的是 webContents.insertText（真实输入通道）', iIns > 0)
ok('页面里不再用 document.execCommand 写', idx(src, 'document.execCommand(') < 0, '还有残留')
ok('写完校验编辑器真的非空', src.includes('EDITOR_LEN') && src.includes(') > 0'))
ok('聚焦后校验 activeElement', src.includes('document.activeElement === ed'))

console.log('=== 发送按钮同样先唤醒 ===')
const iClick = idx(src, 'const clickSend = async () => {')
const iClickVis = idx(src, 'await ensureVisible()', iClick)
ok('clickSend 先 ensureVisible', iClick >= 0 && iClickVis > iClick)

console.log('=== 其他 ===')
ok('LF 行尾未被破坏', !src.includes('\r\n'))
ok('不再直接抛"没找到或写不进去"之前不做事', src.includes("Marvis 的输入框没找到或写不进去"))

console.log(`\n通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
