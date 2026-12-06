#!/usr/bin/env node
/**
 * 给 ds-bot 的界面做两处文本级改写（它没有插件点能插到这些位置）：
 *
 *   补丁 A（本地 Agent 分组）：把 GUI 项单独拎到「Agent GUI」一组
 *     1. `function CliList(` 改名成 CliList_Vanilla
 *     2. 插入 CliList_Groups：按路由把 GUI 项分出来，先画标题再画列表
 *     3. 两处 `createElement(CliList,` 换成 CliList_Groups
 *
 *   补丁 B（模型列表里的倍率）：模型名里 `名 · 0.06x` / `名 · 免费` 的倍率段单独上色，
 *     「免费」用绿色；其余倍率用浅色。名字本身是插件侧的 displayNameOf() 拼的。
 *
 *   node bin/patch-dsbot-ui.mjs           # 打补丁（已有的补丁会跳过）
 *   node bin/patch-dsbot-ui.mjs --revert  # 撤销（用最近的备份）
 *   node bin/patch-dsbot-ui.mjs --print   # 只看会改什么
 *
 * ds-bot 升级会覆盖 client.js，升级后重跑一次即可（脚本幂等）。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const args = new Set(process.argv.slice(2))
const dryRun = args.has('--print')
const revert = args.has('--revert')

const dshHome = process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
const candidates = [
  path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'ds-bot', 'client.js'),
  path.join(process.cwd(), 'client.js'),
]
const file = candidates.find(p => fs.existsSync(p))
if (!file) {
  process.stderr.write('找不到 ds-bot 的 client.js，确认插件装在 ~/.dsh/profiles/desktop\n')
  process.exit(1)
}
const dir = path.dirname(file)
const backups = fs.readdirSync(dir).filter(name => name.startsWith('client.js.bak-guiui-')).sort()

if (revert) {
  const latest = backups.at(-1)
  if (!latest) {
    process.stderr.write('没有可用的备份\n')
    process.exit(1)
  }
  fs.copyFileSync(path.join(dir, latest), file)
  process.stdout.write(`已还原到 ${latest}\n`)
  process.exit(0)
}

const MARK_A = 'CliList_Groups'
const MARK_B = 'modelNameLabel'
const original = fs.readFileSync(file, 'utf8')
const count = (text, needle) => text.split(needle).length - 1

/**
 * 补丁 A：GUI 项单独分组
 */
function stageA(text) {
  // 老版本补丁把 CLI 那组也叫「本地 Agent」，会和上面的大标题重名 —— 统一改成「Agent CLI」
  let upgraded = false
  if (text.includes('heading("本地 Agent")')) {
    text = text.split('heading("本地 Agent")').join('heading("Agent CLI")')
    upgraded = true
  }
  if (text.includes(MARK_A)) return { text, applied: upgraded, note: upgraded ? '' : '已有 CliList_Groups' }
  const SIG = 'function CliList({ agents, known, scanning, refresh, selected, onPick, actions }) {'
  const USE = '(0, import_react33.createElement)(CliList, {'
  const USE_ALT = '(0, import_react66.createElement)(CliList, {'
  if (count(text, SIG) !== 1) {
    return { text, applied: false, error: `锚点不对：CliList 的定义出现 ${count(text, SIG)} 次（应为 1）` }
  }

  const GROUPS = [
    'function CliList_Groups({ agents, known, scanning, refresh, selected, onPick, actions }) {',
    '  var all = Array.isArray(agents) ? agents : [];',
    '  var isGui = function (a) {',
    '    var name = String((a && a.name) || "");',
    '    var route = String((a && a.route) || "");',
    '    return /workbuddy|agent gui|trae/i.test(name) || /agent-workbuddy|agent-trae/.test(route);',
    '  };',
    '  var gui = all.filter(isGui);',
    '  var rest = all.filter(function (a) { return !isGui(a); });',
    '  var heading = function (text) {',
    '    return (0, import_react33.createElement)("div", { className: "bt-cli-group", style: { padding: "4px 2px 0", fontSize: "12px", lineHeight: "16px", fontWeight: 600, color: "var(--bt-ink-3)" } }, text);',
    '  };',
    '  if (gui.length === 0) {',
    '    return (0, import_react33.createElement)(CliList_Vanilla, { agents: all, known, scanning, refresh, selected, onPick, actions });',
    '  }',
    '  return (0, import_react33.createElement)("div", { className: "bt-cli-groups", style: { display: "flex", flexDirection: "column", gap: "8px" } },',
    '    rest.length ? heading("Agent CLI") : null,',
    '    rest.length ? (0, import_react33.createElement)(CliList_Vanilla, { agents: rest, known, scanning, refresh, selected, onPick, actions }) : null,',
    '    heading("Agent GUI"),',
    '    (0, import_react33.createElement)(CliList_Vanilla, { agents: gui, known, scanning, refresh, selected, onPick, actions })',
    '  );',
    '}',
    '',
  ].join('\n')

  let next = text.replace(SIG, 'function CliList_Vanilla({ agents, known, scanning, refresh, selected, onPick, actions }) {')
  next = next.replace('var RunModeSwitch =', `${GROUPS}var RunModeSwitch =`)
  next = next.split(USE).join('(0, import_react33.createElement)(CliList_Groups, {')
  next = next.split(USE_ALT).join('(0, import_react66.createElement)(CliList_Groups, {')
  if (!next.includes(MARK_A)) return { text, applied: false, error: '改写没生效（分组）' }
  return { text: next, applied: true }
}

/**
 * 补丁 B：倍率上色（免费 = 绿色）
 */
function stageB(text) {
  if (text.includes(MARK_B)) return { text, applied: false, note: '已有 modelNameLabel' }

  // 1) 菜单行：模型名走 modelNameLabel
  const ROW = '(0, import_react31.createElement)("span", { className: "bt-menu-label" }, nameOf(model)),'
  // 2) 触发器：当前模型名同样处理（保持价格可见）
  const TRIGGER = '(0, import_react31.createElement)("span", { className: "bt-model-name" }, shown?.name ?? emptyLabel),'
  if (count(text, ROW) !== 1) return { text, applied: false, error: `锚点不对：模型行出现 ${count(text, ROW)} 次（应为 1）` }

  const HELPER = [
    'function modelNameLabel(text) {',
    '  var s = String(text == null ? "" : text);',
    '  // 名字由插件拼成「模型名 · 0.06x」「模型名 · 免费 · Trae CN」',
    '  var m = s.match(/^(.*?)\\s·\\s(免费|[0-9.]+x)($|[\\s·].*$)/);',
    '  if (!m) return s;',
    '  var price = m[2];',
    '  return (0, import_react31.createElement)(import_react31.Fragment, null,',
    '    m[1],',
    '    (0, import_react31.createElement)("span", { className: price === "免费" ? "bt-model-price-free" : "bt-model-price" }, " · " + price),',
    '    m[3] || null',
    '  );',
    '}',
    '',
  ].join('\n')

  const CSS_ANCHOR = '.bt-model-name{font-size:13px;line-height:18px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
  const CSS = CSS_ANCHOR + '\n.bt-model-price-free{color:#16a34a;font-weight:600}\n.bt-model-price{color:var(--bt-ink-3);font-weight:450}'

  let next = text
  if (!next.includes(HELPER)) next = next.replace('var nameOf = (model) =>', `${HELPER}var nameOf = (model) =>`)
  next = next.split(ROW).join('(0, import_react31.createElement)("span", { className: "bt-menu-label" }, modelNameLabel(nameOf(model))),')
  if (count(next, TRIGGER) === 1) {
    next = next.replace(TRIGGER, '(0, import_react31.createElement)("span", { className: "bt-model-name" }, modelNameLabel(shown?.name ?? emptyLabel)),')
  }
  if (next.includes(CSS_ANCHOR)) next = next.replace(CSS_ANCHOR, CSS)

  if (!next.includes(MARK_B) || next === text) return { text, applied: false, error: '改写没生效（倍率上色）' }
  return { text: next, applied: true }
}

const steps = []
if (dryRun) {
  const a = stageA(original)
  const b = stageB(a.text)
  process.stdout.write(`补丁 A（本地 Agent 分组）：${a.error ?? (a.applied ? '会改' : a.note)}\n`)
  process.stdout.write(`补丁 B（倍率上色，免费绿字）：${b.error ?? (b.applied ? '会改' : b.note)}\n`)
  process.exit(a.error || b.error ? 1 : 0)
}

let text = original
for (const [name, fn] of [['A（本地 Agent 分组）', stageA], ['B（倍率上色）', stageB]]) {
  const res = fn(text)
  if (res.error) {
    process.stderr.write(`${name} 没打上：${res.error}。ds-bot 版本可能变了，先别改。\n`)
    process.exit(1)
  }
  if (res.applied) steps.push(name)
  else process.stdout.write(`${name}：${res.note}，跳过\n`)
  text = res.text
}

if (steps.length === 0) {
  process.stdout.write('两个补丁都已存在，不用重复。\n')
  process.exit(0)
}

const backup = path.join(dir, `client.js.bak-guiui-${Date.now()}`)
fs.copyFileSync(file, backup)
fs.writeFileSync(file, text)
process.stdout.write(`已改写 ${file}\n本次打上：${steps.join('、')}\n备份：${path.basename(backup)}\n`)
process.stdout.write('重启 DSH 后生效。\n')
