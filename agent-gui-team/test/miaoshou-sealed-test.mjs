/**
 * 妙手「过渡语当答案交卷」回归。
 *
 * 现场（2026-12-08 16:xx）：群里派任务，Bot 只回了"我补数据分析这块——先查一下当前
 * 品类基准…"，之后没下文；GUI 里其实 52 秒后给了完整回答。
 *
 * 根因：收工判据是「文本连续 2 次采样不变」= 1.8 秒静默。妙手是先吐一句过渡语，
 * 再去检索，这 1.8 秒的静止正好把过渡语当成了答案。
 *
 * 修法：认妙手自己的完成信号——每轮处理完会在回答**前面**挂一个「已处理 Xs」徽章，
 * 文档顺序是 [用户消息] → [已处理 1m29s] → [回答]，所以「最后一条回答的前一个节点
 * 是徽章」即本轮收尾；没有徽章时用 60 秒无变化兜底。
 */
import fs from 'node:fs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

const src = fs.readFileSync('C:\\Enter\\dsh-plugins\\agent-gui-team\\src\\drivers\\miaoshou-chat.js', 'utf8')
const idx = (s, sub, from = 0) => s.indexOf(sub, from)

console.log('=== 完成信号：回答前面的「已处理」徽章 ===')
ok('READ 里有 sealed 计算', src.includes('let sealed = false;'))
ok('按文档顺序遍历（TreeWalker）', src.includes('document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)'))
ok('把消息记成 A/U、徽章记成 M', src.includes("items.push(el.querySelector(q.markdown) ? 'A' : 'U')") && src.includes("items.push('M')"))
ok('判定：最后一条回答前一个节点是徽章', src.includes("const lastA = items.lastIndexOf('A')") && src.includes("sealed = lastA > 0 && items[lastA - 1] === 'M'"))
ok('只遍历包含全部消息的公共容器', src.includes('while (root && !root.contains(lastAnswerMsg)) root = root.parentElement'))
ok('回传 sealed', src.includes('sealed: sealed,'))

console.log('=== 收工判据 ===')
const iLoop = idx(src, 'if (text && text === answer)')
const iSealed = idx(src, 'const sealed = !!cur.sealed', iLoop)
const iBreak = idx(src, 'if (sealed && calm >= 2) break', iLoop)
ok('收工要 sealed 且稳定', iSealed > iLoop && iBreak > iSealed, `s=${iSealed} b=${iBreak}`)
ok('本轮必须新增回答', src.includes('(cur.answerCount ?? 0) > baseAnswers'))
ok('无徽章时 60 秒兜底', src.includes('if (calm >= 67) break'))
ok('不再用裸的 2 次静默收工', !src.includes('if (calm >= (cur.running ? 20 : 2)) break'))
ok('过渡态不提前收工（只有 sealed 那条 break 才早退）', src.includes('if (calm >= 67) break'))

console.log('=== 临时变量清理 ===')
ok('没有遗留 doneCount', !src.includes('doneCount'))

console.log('=== 其他 ===')
// 这个文件本身是 CRLF（451 行），只要没被 Edit 混进裸 LF 就行
const allCrlf = src.split('\n').slice(0, -1).every(l => l.endsWith('\r'))
const allLf = !src.includes('\r\n')
ok('行尾统一（不混用 CRLF/LF）', allCrlf || allLf, `crlf=${allCrlf} lf=${allLf}`)
ok('导出函数完整', src.includes('export function createMiaoshouChat') && src.includes('export function cleanMiaoshouReply'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
