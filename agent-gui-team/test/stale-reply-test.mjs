/**
 * "Bot 收到上一轮的答案"回归。
 *
 * 事故：WorkBuddy AI 被问「你当前是什么模型」，GUI 明明回了 DeepSeek-V4.1-Flash，
 * Bot 收到的却是上一轮"红米 12C 刷 Linux"的整段方案。
 *
 * 成因有两层，这里各锁一条：
 *   ① 驱动判"说完了"太早（看见过停止按钮 + 2.1 秒静止就收工），于是
 *      extractReply 取到的"最后一个已完成"其实是上一轮的。
 *   ② ds-bot 的探活卡（probeCwd 在 Temp）被当成正式会话接回来，历史特别长。
 */
import fs from 'node:fs'
import { isProbeLabel } from '../src/acp/server.js'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

const root = 'C:\\Enter\\dsh-plugins\\agent-gui-team\\'
const wb = fs.readFileSync(root + 'src\\drivers\\workbuddy-chat.js', 'utf8')

console.log('=== 探针卡判定 ===')
ok('dsb-probe 临时目录卡', isProbeLabel('[工作目录] C:\\Users\\99342\\AppData\\Local\\Temp\\dsb-probe-woDXm2。文件操作只用这个目录…'))
ok('记忆审阅提示词开头的卡', isProbeLabel('You keep the long-term memory of one Bot in DS Bot, an app where a team of AI Bots works for the user.'))
ok('正常工作目录卡不误伤', !isProbeLabel('[工作目录] C:\\Enter\\dsh-work。文件操作只用这个目录下的绝对路径，不要读写别处。'))
ok('普通标题不误伤', !isProbeLabel('确认角色变更与工作目录'))
ok('空值不误伤', !isProbeLabel('') && !isProbeLabel(null) && !isProbeLabel(undefined))

console.log('=== 结束判据 ===')
ok('不再凭"看见过停止按钮"收工', !/sawRunning/.test(wb), '还残留 sawRunning')
ok('兜底必须本轮真的动过', /const moved = cur\.text !== before\s*\n\s*if \(moved && still >= 8\)/.test(wb), '没找到 moved && still >= 8')
ok('兜底静默窗口 >= 5 秒', /still >= 8/.test(wb), '窗口太短')
ok('主判据仍是新增「已完成」', /if \(done > baseDone\) \{ finished = true; break \}/.test(wb))
ok('返回前校验本轮有产出', /countDone\(end\.text\) <= baseDone && end\.text === before/.test(wb), '缺少 GUI_NO_REPLY 校验')
ok('错误码可辨认', /GUI_NO_REPLY/.test(wb))
ok('CRLF 行尾未被破坏', wb.includes('\r\n'))

console.log('=== 接卡时跳过探针 ===')
const sv = fs.readFileSync(root + 'src\\acp\\server.js', 'utf8')
ok('known 先过滤', /const known = remembered && !isProbeCard\(remembered\) \? remembered : ''/.test(sv), 'known 没过滤')
ok('复用前也过滤', /reused && !isProbeCard\(reused\)/.test(sv), 'reused 没过滤')
ok('Bot 名去掉角色后缀', /const cleanBotName = name => String\(name \?\? ''\)\.split\(','\)\[0\]\.trim\(\)/.test(sv), '缺少 cleanBotName')

console.log(`\n通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
