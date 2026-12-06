#!/usr/bin/env node
/**
 * 给 ds-bot 的「本地 Agent」选择器分组：把 WorkBuddy GUI 单独拎到「Agent GUI」一组，
 * 其余的 CLI 仍在「本地 Agent」里。
 *
 * 改的是 ds-bot 的打包产物 client.js —— 它没有插件点能插到"创建 Bot"这张卡片里，
 * 所以只能在渲染函数上做一次文本级改写。三处改动，都按锚点定位、改前备份：
 *   1. `function CliList(` 改名成 CliList_Vanilla（保留原实现）
 *   2. 插入 CliList_Groups：按路由把 GUI 项分出来，先画标题再画列表
 *   3. 两处 `createElement(CliList,` 换成 CliList_Groups
 *
 *   node bin/patch-dsbot-ui.mjs           # 打补丁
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

const MARK = 'CliList_Groups'
const original = fs.readFileSync(file, 'utf8')

if (original.includes(MARK)) {
  process.stdout.write('已经打过这个补丁了（找到 CliList_Groups），不用重复。\n')
  process.exit(0)
}

const SIG = 'function CliList({ agents, known, scanning, refresh, selected, onPick, actions }) {'
const USE = '(0, import_react33.createElement)(CliList, {'
const USE_ALT = '(0, import_react66.createElement)(CliList, {'

const count = (text, needle) => text.split(needle).length - 1
if (count(original, SIG) !== 1) {
  process.stderr.write(`锚点不对：CliList 的定义出现 ${count(original, SIG)} 次（应为 1）。ds-bot 版本可能变了，先别改。\n`)
  process.exit(1)
}

/**
 * 分组包装：GUI 项单独一组，其余保持原样。
 * 没有 GUI 项时完全走原逻辑，保证不影响只用 CLI 的人。
 */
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
  '    rest.length ? heading("本地 Agent") : null,',
  '    rest.length ? (0, import_react33.createElement)(CliList_Vanilla, { agents: rest, known, scanning, refresh, selected, onPick, actions }) : null,',
  '    heading("Agent GUI"),',
  '    (0, import_react33.createElement)(CliList_Vanilla, { agents: gui, known, scanning, refresh, selected, onPick, actions })',
  '  );',
  '}',
  '',
].join('\n')

let next = original.replace(SIG, `function CliList_Vanilla({ agents, known, scanning, refresh, selected, onPick, actions }) {`)
next = next.replace('var RunModeSwitch =', `${GROUPS}var RunModeSwitch =`)
next = next.split(USE).join('(0, import_react33.createElement)(CliList_Groups, {')
next = next.split(USE_ALT).join('(0, import_react66.createElement)(CliList_Groups, {')

if (!next.includes(MARK) || next === original) {
  process.stderr.write('改写没生效，已放弃（未写盘）。\n')
  process.exit(1)
}

if (dryRun) {
  process.stdout.write('会做三件事：\n')
  process.stdout.write('1. CliList 改名为 CliList_Vanilla\n')
  process.stdout.write('2. 插入 CliList_Groups（GUI 项单独分组，标题 Agent GUI）\n')
  process.stdout.write('3. 两处调用点改用 CliList_Groups\n')
  process.exit(0)
}

const backup = path.join(dir, `client.js.bak-guiui-${Date.now()}`)
fs.copyFileSync(file, backup)
fs.writeFileSync(file, next)
process.stdout.write(`已改写 ${file}\n备份：${path.basename(backup)}\n`)
process.stdout.write('重启 DSH 后生效：创建 Bot › 运行方式 › 本地 Agent 里会出现「本地 Agent」和「Agent GUI」两组。\n')
