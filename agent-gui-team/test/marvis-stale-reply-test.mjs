/**
 * Marvis "新问题回的还是上一条答案" 回归。
 *
 * 现场（2026-12-08 16:06）：群聊里问 TapTap 游戏，Bot 回的是 14:57 那段 3D 游戏方案。
 * GUI 里其实答对了（会话里躺着 468 + 1299 字两段 TapTap 回答），是驱动读错了。
 *
 * 两条病根：
 *   1) openConversation 只死睡 1200ms，切会话的历史还在异步渲染；ask 这时取 before
 *      读到空串，随后渲染出来的上一轮答案「文本变了」，被当成新回答返回。
 *   2) waitReply 只看「最后一块助手文本变没变」，没有「新消息真的进了会话」这个维度。
 *
 * 修法：since 最后一条用户消息之后取本轮答案 + 用用户气泡数做硬门槛 + 切会话等渲染完成。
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

console.log('=== 本轮答案只取最后一条用户消息之后的块 ===')
ok('READ_CHAT 按文档顺序合并助手与用户节点', src.includes('q.assistant + \',\' + q.user'))
ok('定位最后一条用户消息', src.includes('lastUserAt'))
ok('只有用户消息之后的助手块算本轮', src.includes('ordered.slice(lastUserAt + 1)'))
ok('回传用户气泡数', src.includes('userCount: document.querySelectorAll(q.user).length'))
ok('回传本轮累计长度', src.includes('afterLen:'))

console.log('=== 提问前等界面静下来 ===')
ok('有 settled 辅助', idx(src, 'const settled = async') >= 0)
const iAsk = idx(src, 'const ask = async (prompt')
const iSettled = idx(src, 'await settled(3_000)', iAsk)
const iType = idx(src, 'await typeInto(prompt)', iAsk)
ok('ask 先 settled 再 typeInto', iAsk >= 0 && iSettled > iAsk && iSettled < iType, `settled=${iSettled} type=${iType}`)
ok('基准用 settled 的结果', src.includes('const before = pre?.text ??') && src.includes('const baseUsers = pre?.userCount ?? 0'))
ok('不再直接 read() 取 before', !src.includes("const before = (await read().catch(() => null))?.text"))

console.log('=== 切会话等渲染完成 ===')
ok('有 waitOpened 辅助', idx(src, 'const waitOpened = async') >= 0)
ok('openConversation 用 waitOpened', src.includes('if (ok) await waitOpened(String(label))'))
ok('waitOpened 校验选中卡是目标', src.includes("if (active === label)"))
ok('waitOpened 要求连续两次稳定', src.includes('if (same >= 1) return s'))
ok('不再死睡 1200ms 切会话', !src.includes('if (ok) await sleep(1200)'))

console.log('=== 判据带上新消息门槛 ===')
const iWait = idx(src, 'const waitReply = async')
ok('waitReply 接收 baseUsers', idx(src, 'baseUsers = 0 }) => {', iWait) > iWait)
ok('要求用户气泡数涨过提问前', src.includes('users > baseUsers && text && text !== before'))
ok('超时兜底也要求新消息已进会话', src.includes('if (last && users > baseUsers)'))
ok('ask 把 baseUsers 传给 waitReply', src.includes('waitReply(before, { signal, timeoutMs, baseUsers })'))

console.log('=== 其他 ===')
ok('LF 行尾未被破坏', !src.includes('\r\n'))
ok('语法外壳完整', src.includes('export function createChatGui') && src.trimEnd().endsWith('}'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
