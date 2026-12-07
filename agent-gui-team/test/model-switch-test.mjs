/**
 * 模型选择被覆盖的回归（Trae 选 Kuka-T，投递后又变回 DeepSeek-V4.1-Flash）。
 *
 * 两处成因：
 *   ① 驱动 ask() 里有一句无参 ensureModel()，用 cfg.model（默认 DeepSeek）兜底，
 *      每轮投递都把用户选好的模型盖掉。
 *   ② ACP deliver 里"切模型"排在 ensureConversation 之前，而新建会话会把 GUI
 *      的模型重置回默认，先切后建等于白切。
 */
import fs from 'node:fs'

let pass = 0
let fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

const root = 'C:\\Enter\\dsh-plugins\\agent-gui-team\\'
const trae = fs.readFileSync(root + 'src\\drivers\\trae-chat.js', 'utf8')
const qoder = fs.readFileSync(root + 'src\\drivers\\qoder-chat.js', 'utf8')
const sv = fs.readFileSync(root + 'src\\acp\\server.js', 'utf8')

console.log('=== 驱动不再用默认模型兜底 ===')
ok('trae ask 里没有无参 ensureModel()', !/await ensureModel\(\)/.test(trae), '还有残留')
ok('qoder ask 里没有无参 ensureModel()', !/await ensureModel\(\)/.test(qoder), '还有残留')
ok('trae 仍保留按名字切的能力', /async function ensureModel\(name = cfg\.model\)/.test(trae))
ok('qoder 仍保留按名字切的能力', /async function ensureModel\(name = cfg\.model\)/.test(qoder))

console.log('=== 先定会话卡，再切模型 ===')
const iConv = sv.indexOf('await ensureConversation(acpId, entry.cwd)')
const iModel = sv.indexOf('await chat.ensureModel(wantName)')
ok('两处都存在', iConv >= 0 && iModel >= 0, `conv=${iConv} model=${iModel}`)
ok('切模型在 ensureConversation 之后', iModel > iConv, `conv=${iConv} model=${iModel}`)
ok('切模型在 chat.ask 之前', iModel < sv.indexOf('res = await chat.ask(outText'), '顺序不对')
ok('wantName 按用户选的 modelId 取', /const wantName = entry\.modelId \? guiNameOf\(models\.find/.test(sv))

console.log(`\n通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
