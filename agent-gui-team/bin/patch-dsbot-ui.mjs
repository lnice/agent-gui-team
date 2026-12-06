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
const MARK_C = 'useAgentGuiStatus'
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
    '    return /workbuddy|agent gui|trae|qoder/i.test(name) || /agent-workbuddy|agent-trae|agent-qoder/.test(route);',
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

/**
 * 补丁 C：Agent GUI 那一行不显示命令行路径，改成当前 GUI 的登录情况
 * （数据来自插件起的 127.0.0.1:45231/status）
 */
function stageC(text) {
  if (text.includes(MARK_C)) return { text, applied: false, note: '已有 useAgentGuiStatus' }

  const CARD = 'function CliCard({ agent, selected, onPick }) {'
  const META = '      cliMeta(agent)'
  const ALL = '  var all = Array.isArray(agents) ? agents : [];'
  if (count(text, CARD) !== 1) return { text, applied: false, error: `锚点不对：CliCard 出现 ${count(text, CARD)} 次` }
  if (count(text, META) !== 1) return { text, applied: false, error: `锚点不对：cliMeta(agent) 出现 ${count(text, META)} 次` }
  if (count(text, ALL) !== 1) return { text, applied: false, error: `锚点不对：CliList_Groups 的 all 行出现 ${count(text, ALL)} 次（先打补丁 A）` }

  const HELPERS = [
    'var __agentGuiStatus = null;',
    'function isAgentGui(agent) {',
    '  var name = String((agent && agent.name) || "");',
    '  var route = String((agent && agent.route) || "");',
    '  return /workbuddy|agent gui|trae|qoder/i.test(name) || /agent-workbuddy|agent-trae|agent-qoder/.test(route);',
    '}',
    'function guiStatusOf(agent) {',
    '  var map = __agentGuiStatus || {};',
    '  var name = String((agent && agent.name) || "");',
    '  for (var key in map) { if (map[key] && String(map[key].gui || "") === name) return map[key]; }',
    '  var probe = String((agent && agent.route) || "").replace("local-acp:", "");',
    '  var guess = probe.indexOf("workbuddy-ai") >= 0 ? "workbuddy-ai" : probe.indexOf("workbuddy") >= 0 ? "workbuddy" : probe.indexOf("trae") >= 0 ? "trae" : probe.indexOf("qoder") >= 0 ? "qoder" : "";',
    '  return guess ? (map[guess] || null) : null;',
    '}',
    'function guiStatusMeta(agent) {',
    '  var st = guiStatusOf(agent);',
    '  var text = st === null ? "状态未知" : !st.ok ? "未连接" : st.signedIn ? ((st.account || "已登录") + (st.plan ? " · " + st.plan : "")) : "未登录";',
    '  return (0, import_react33.createElement)("span", { className: "bt-cli-meta", "data-state": st && st.ok ? "true" : "false", title: "当前 GUI 的登录情况" },',
    '    (0, import_react33.createElement)("i", { className: "bt-cli-dot", "aria-hidden": true }),',
    '    text',
    '  );',
    '}',
    'function useAgentGuiStatus() {',
    '  var bump = (0, import_react33.useState)(0)[1];',
    '  (0, import_react33.useEffect)(function () {',
    '    var alive = true;',
    '    var load = function () {',
    '      fetch("http://127.0.0.1:45231/status").then(function (r) { return r.json() }).then(function (j) {',
    '        if (!alive) return;',
    '        __agentGuiStatus = (j && j.targets) || {};',
    '        bump(function (n) { return n + 1 });',
    '      }).catch(function () {',
    '        if (!alive) return;',
    '        __agentGuiStatus = __agentGuiStatus || {};',
    '        bump(function (n) { return n + 1 });',
    '      });',
    '    };',
    '    load();',
    '    var timer = setInterval(load, 30000);',
    '    return function () { alive = false; clearInterval(timer) };',
    '  }, []);',
    '}',
    '',
  ].join('\n')

  let next = text.replace(CARD, `${HELPERS}${CARD}`)
  next = next.replace(META, '      isAgentGui(agent) ? guiStatusMeta(agent) : cliMeta(agent)')
  next = next.replace(ALL, `  useAgentGuiStatus();\n${ALL}`)

  if (!next.includes(MARK_C) || next === text) return { text, applied: false, error: '改写没生效（登录状态）' }
  return { text: next, applied: true }
}

/**
 * 补丁 D：把新接入的 GUI（Qoder CN）也归进「Agent GUI」那两组
 * 补丁 A/B/C 是"一次性插入"，已经打过的机器不会重插，所以再加一道
 * "把已有正则放宽"的改写，保证老机器也能认出新 GUI。
 */
function stageD(text) {
  const before = text
  let next = text
    .split('/workbuddy|agent gui|trae/i').join('/workbuddy|agent gui|trae|qoder/i')
    .split('/agent-workbuddy|agent-trae/').join('/agent-workbuddy|agent-trae|agent-qoder/')
  const GUESS_OLD = 'probe.indexOf("trae") >= 0 ? "trae" : ""'
  if (next.includes(GUESS_OLD)) {
    next = next.split(GUESS_OLD).join('probe.indexOf("trae") >= 0 ? "trae" : probe.indexOf("qoder") >= 0 ? "qoder" : ""')
  }
  if (next === before) return { text, applied: false, note: '已含 Qoder' }
  return { text: next, applied: true }
}

/**
 * 补丁 F：把 TRAE 国际版 / ZCode / 妙手 / StepCode 也归进「Agent GUI」两组
 * 做法与 D 一致：只放宽已有正则 + 补 route 猜 GUI 的分支，已打过就跳过。
 */
function stageF(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder/'
  const NEW_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl/'
  const OLD_GUESS = 'probe.indexOf("trae") >= 0 ? "trae" : probe.indexOf("qoder") >= 0 ? "qoder" : ""'
  const NEW_GUESS = 'probe.indexOf("trae-intl") >= 0 ? "trae-intl" : probe.indexOf("trae") >= 0 ? "trae" : probe.indexOf("qoder") >= 0 ? "qoder" : probe.indexOf("zcode") >= 0 ? "zcode" : probe.indexOf("miaoshou") >= 0 ? "miaoshou" : probe.indexOf("stepcode") >= 0 ? "stepcode" : ""'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(OLD_GUESS)) next = next.split(OLD_GUESS).join(NEW_GUESS)
  if (next === before) return { text, applied: false, note: '已含新四份 GUI' }
  return { text: next, applied: true }
}

/**
 * 补丁 G：千问办公（qwenwork）也归进「Agent GUI」两组
 * 在 F 的基础再放宽一层，已打过就跳过。
 */
function stageG(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl/'
  const NEW_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork/'
  const GUESS_HEAD = 'probe.indexOf("trae-intl") >= 0 ? "trae-intl"'
  const NEW_GUESS_HEAD = 'probe.indexOf("qwenwork") >= 0 ? "qwenwork" : probe.indexOf("trae-intl") >= 0 ? "trae-intl"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("qwenwork")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含千问办公' }
  return { text: next, applied: true }
}

/**
 * 补丁 I：讯飞 Loomy（loomy）也归进「Agent GUI」两组
 * 在 G 的基础上再放宽一层，已打过就跳过。
 */
function stageI(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork/'
  const NEW_ROUTE = `${OLD_ROUTE.slice(0, -1)}|agent-loomy/`
  const GUESS_HEAD = 'probe.indexOf("qwenwork") >= 0 ? "qwenwork"'
  const NEW_GUESS_HEAD = 'probe.indexOf("loomy") >= 0 ? "loomy" : probe.indexOf("qwenwork") >= 0 ? "qwenwork"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("loomy")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含 Loomy' }
  return { text: next, applied: true }
}

/**
 * 补丁 J：商汤小浣熊（raccoon）也归进「Agent GUI」两组
 * 在 I 的基础再放宽一层，已打过就跳过。
 */
function stageJ(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork|agent-loomy/'
  const NEW_ROUTE = OLD_ROUTE.slice(0, -1) + '|agent-raccoon/'
  const GUESS_HEAD = 'probe.indexOf("loomy") >= 0 ? "loomy"'
  const NEW_GUESS_HEAD = 'probe.indexOf("raccoon") >= 0 ? "raccoon" : probe.indexOf("loomy") >= 0 ? "loomy"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("raccoon")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含小浣熊' }
  return { text: next, applied: true }
}

/**
 * 补丁 K：千问 GO（qianwengo）也归进「Agent GUI」两组
 * 在 J 的基础再放宽一层，已打过就跳过。
 */
function stageK(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork|agent-loomy|agent-raccoon/'
  const NEW_ROUTE = OLD_ROUTE.slice(0, -1) + '|agent-qianwengo/'
  const GUESS_HEAD = 'probe.indexOf("raccoon") >= 0 ? "raccoon"'
  const NEW_GUESS_HEAD = 'probe.indexOf("qianwengo") >= 0 ? "qianwengo" : probe.indexOf("raccoon") >= 0 ? "raccoon"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("qianwengo")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含千问 GO' }
  return { text: next, applied: true }
}

/**
 * 补丁 L：MiniMax Code（minimax）也归进「Agent GUI」两组
 * 在 K 的基础再放宽一层，已打过就跳过。
 */
function stageL(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo|minimax/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork|agent-loomy|agent-raccoon|agent-qianwengo/'
  const NEW_ROUTE = OLD_ROUTE.slice(0, -1) + '|agent-minimax/'
  const GUESS_HEAD = 'probe.indexOf("qianwengo") >= 0 ? "qianwengo"'
  const NEW_GUESS_HEAD = 'probe.indexOf("minimax") >= 0 ? "minimax" : probe.indexOf("qianwengo") >= 0 ? "qianwengo"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("minimax")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含 MiniMax Code' }
  return { text: next, applied: true }
}

/**
 * 补丁 M：OrcaTerm（orca）也归进「Agent GUI」两组
 * 在 L 的基础再放宽一层，已打过就跳过。
 */
function stageM(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo|minimax/i'
  const NEW_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo|minimax|orca/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork|agent-loomy|agent-raccoon|agent-qianwengo|agent-minimax/'
  const NEW_ROUTE = OLD_ROUTE.slice(0, -1) + '|agent-orca/'
  const GUESS_HEAD = 'probe.indexOf("minimax") >= 0 ? "minimax"'
  const NEW_GUESS_HEAD = 'probe.indexOf("orca") >= 0 ? "orca" : probe.indexOf("minimax") >= 0 ? "minimax"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("orca")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含 OrcaTerm' }
  return { text: next, applied: true }
}

/**
 * 补丁 N：豆包工作（doubao）也归进「Agent GUI」两组
 * 在 M 的基础上再放宽一层，已打过就跳过。
 */
function stageN(text) {
  const OLD_NAME = '/workbuddy|agent gui|trae|qoder|zcode|妙手|stepcode|qwenwork|千问|loomy|raccoon|小浣熊|qianwengo|minimax|orca/i'
  const NEW_NAME = OLD_NAME.slice(0, -2) + '|doubao/i'
  const OLD_ROUTE = '/agent-workbuddy|agent-trae|agent-qoder|agent-zcode|agent-miaoshou|agent-stepcode|agent-trae-intl|agent-qwenwork|agent-loomy|agent-raccoon|agent-qianwengo|agent-minimax|agent-orca/'
  const NEW_ROUTE = OLD_ROUTE.slice(0, -1) + '|agent-doubao/'
  const GUESS_HEAD = 'probe.indexOf("orca") >= 0 ? "orca"'
  const NEW_GUESS_HEAD = 'probe.indexOf("doubao") >= 0 ? "doubao" : probe.indexOf("orca") >= 0 ? "orca"'
  const before = text
  let next = text.split(OLD_NAME).join(NEW_NAME).split(OLD_ROUTE).join(NEW_ROUTE)
  if (next.includes(GUESS_HEAD) && !next.includes('probe.indexOf("doubao")')) next = next.split(GUESS_HEAD).join(NEW_GUESS_HEAD)
  if (next === before) return { text, applied: false, note: '已含豆包工作' }
  return { text: next, applied: true }
}

/**
 * 补丁 H：本地 Agent 列表里，「Agent GUI」那几行用各份 GUI 自己的图标
 * 图标由 bin/build-icons.ps1 从各自安装目录抠出来，插件状态口开 /icon/<id>.png 提供。
 * 读不到就退回原来的首字母方块，不影响别的行为。
 */
function stageH(text) {
  const NEW_HELPER = [
    'var GUI_ICON_IDS = [["workbuddy-ai","workbuddy-ai"],["workbuddy","workbuddy"],["qwenwork","qwenwork"],["loomy","loomy"],["raccoon","raccoon"],["qianwengo","qianwengo"],["minimax","minimax"],["orca","orca"],["doubao","doubao"],["trae-intl","trae-intl"],["trae","trae"],["qoder","qoder"],["zcode","zcode"],["miaoshou","miaoshou"],["stepcode","stepcode"]];',
    'var __guiIconSrc = {};',
    'function __guiIconId(route) {',
    '  var probe = String(route || "").replace("local-acp:", "");',
    '  for (var i = 0; i < GUI_ICON_IDS.length; i++) { if (probe.indexOf(GUI_ICON_IDS[i][0]) >= 0) return GUI_ICON_IDS[i][1]; }',
    '  return "";',
    '}',
    '',
  ].join('\n')

  // 图标走 data: URL：dsh-app:// 页面里直接 <img src="http://127.0.0.1:..."> 加载不出来（fetch 能，img 不行），
  // 所以先 fetch 成 blob 再转 data URL，只取一次，后面都用缓存。
  const NEW_LOGO = [
    '  var guiId = __guiIconId(route);',
    '  var iconState = (0, import_react33.useState)((guiId && __guiIconSrc[guiId]) || "");',
    '  var iconUrl = iconState[0], setIconUrl = iconState[1];',
    '  (0, import_react33.useEffect)(function () {',
    '    if (!guiId) return;',
    '    if (__guiIconSrc[guiId]) { if (iconUrl !== __guiIconSrc[guiId]) setIconUrl(__guiIconSrc[guiId]); return; }',
    '    var alive = true;',
    '    fetch("http://127.0.0.1:45231/icon/" + guiId + ".png").then(function (r) { return r.ok ? r.blob() : null; }).then(function (b) {',
    '      if (!b || !alive) return;',
    '      var fr = new FileReader();',
    '      fr.onload = function () { __guiIconSrc[guiId] = fr.result; if (alive) setIconUrl(fr.result); };',
    '      fr.readAsDataURL(b);',
    '    }).catch(function () {});',
    '    return function () { alive = false; };',
    '  }, [guiId]);',
    '  if (guiId && iconUrl) {',
    '    return (0, import_react33.createElement)("img", { className: className, src: iconUrl, width: size, height: size, alt: "" });',
    '  }',
  ].join('\n')

  // 老版本（直接挂 http 地址）要升级成 data URL 版本
  const OLD_LOGO = [
    '  var guiId = __guiIconId(route);',
    '  var iconState = (0, import_react33.useState)(true);',
    '  var iconOk = iconState[0], setIconOk = iconState[1];',
    '  if (guiId && iconOk) {',
    '    return (0, import_react33.createElement)("img", { className: className, src: "http://127.0.0.1:45231/icon/" + guiId + ".png", width: size, height: size, alt: "", loading: "lazy", onError: function () { setIconOk(false); } });',
    '  }',
  ].join('\n')
  // 早先版本漏了缓存声明（__guiIconSrc），补上，否则 AgentLogo 一渲染就 ReferenceError
  const repairCache = (t) =>
    t.includes('__guiIconId') && !t.includes('var __guiIconSrc')
      ? t.replace(/(var GUI_ICON_IDS = \[[^\n]*\n)/, '$1var __guiIconSrc = {};\n')
      : t

  if (text.includes(OLD_LOGO)) return { text: repairCache(text.split(OLD_LOGO).join(NEW_LOGO)), applied: true, note: '升级为 data URL' }

  if (text.includes('__guiIconId')) {
    let fixed = repairCache(text)
    // 后来新增的 GUI（如 loomy）要补进 id 表，否则它那行拿不到图标
    if (!fixed.includes('"loomy","loomy"')) fixed = fixed.replace(/(\["qwenwork","qwenwork"\],)/, '$1["loomy","loomy"],')
    if (!fixed.includes('"raccoon","raccoon"')) fixed = fixed.replace(/(\["loomy","loomy"\],)/, '$1["raccoon","raccoon"],')
    if (!fixed.includes('"qianwengo","qianwengo"')) fixed = fixed.replace(/(\["raccoon","raccoon"\],)/, '$1["qianwengo","qianwengo"],')
    if (!fixed.includes('"minimax","minimax"')) fixed = fixed.replace(/(\["qianwengo","qianwengo"\],)/, '$1["minimax","minimax"],')
    if (!fixed.includes('"orca","orca"')) fixed = fixed.replace(/(\["minimax","minimax"\],)/, '$1["orca","orca"],')
    if (!fixed.includes('"doubao","doubao"')) fixed = fixed.replace(/(\["orca","orca"\],)/, '$1["doubao","doubao"],')
    const changed = fixed !== text
    return { text: fixed, applied: changed, note: changed ? '补上缓存声明 / 新 GUI 图标 id' : '已有 __guiIconId' }
  }
  const SIG = 'function AgentLogo({ route, name = "", size = 28, className = "bt-cli-logo" }) {'
  const LOGO = '  const logo = agentAvatar(route)?.image;'
  if (count(text, SIG) !== 1) return { text, applied: false, error: `锚点不对：AgentLogo 出现 ${count(text, SIG)} 次` }
  if (count(text, LOGO) !== 1) return { text, applied: false, error: `锚点不对：agentAvatar 那行出现 ${count(text, LOGO)} 次` }

  let next = text.replace(SIG, `${NEW_HELPER}${SIG}\n${NEW_LOGO}`)
  if (!next.includes('__guiIconId') || next === text) return { text, applied: false, error: '改写没生效（GUI 图标）' }
  return { text: next, applied: true }
}

/**
 * 补丁 P：新建 Bot 默认用「各自 GUI 自带的图标」
 * 原来预览里本地 Agent 只会拿到字母徽章（AC），而且初始形象是随机的。
 * 现在：选了本地 Agent → 该 GUI 的图标（插件状态口的 /icon/<id>.png）当头像；
 * 只有用户点了形象 / 随机 / 上传照片，才换成他挑的那个。
 */
function stageP(text) {
  const MARK = 'var __agentGuiCreateMark = 1;'
  const SIG = '  const chosen = local ? agentModel : model;'
  const RANDOM = '  const [look, setLook] = (0, import_react66.useState)(() => randomLook());'
  const FIXED = '  const [look, setLook] = (0, import_react66.useState)(() => ({ shape: FALLBACK_SHAPE, color: "black" }));'
  const WORN = '  const worn = local && chosen !== "" && !ownLook ? agentAvatar(routeOf(chosen))?.image : void 0;'
  const WORN2 = '  const worn = local && chosen !== "" && !ownLook ? guiIcon || agentAvatar(routeOf(chosen))?.image : void 0;'
  const HASPIC = '        hasPhoto: Boolean(image),'
  const PAYLOAD = 'createPayload({ name: finalName, look, image, model: chosen'
  // 用着自带头像时，颜色圆点也不该亮着（否则看着像已经挑了颜色）
  const COLOR = '      "aria-pressed": look.color === color,'
  const COLOR2 = '      "aria-pressed": !hasPhoto && look.color === color,'
  if (text.includes(MARK)) {
    if (text.includes(COLOR2) || count(text, COLOR) !== 1) return { text, applied: false, note: '已有自带头像逻辑' }
    return { text: text.replace(COLOR, COLOR2), applied: true }
  }
  for (const [name, anchor] of [['CreateBot 的 chosen 行', SIG], ['随机形象那行', RANDOM], ['worn 那行', WORN], ['形象网格 hasPhoto', HASPIC], ['createPayload 调用', PAYLOAD]]) {
    if (count(text, anchor) !== 1) return { text, applied: false, error: `锚点不对：${name} 出现 ${count(text, anchor)} 次` }
  }

  const ICON = [
    '',
    '  // 这份 GUI 自带的图标（AgentLogo 里缓存过就直接用，没缓存就去状态口取）',
    '  const iconState = (0, import_react66.useState)("");',
    '  const guiIcon = iconState[0];',
    '  const setGuiIcon = iconState[1];',
    '  (0, import_react66.useEffect)(() => {',
    '    const route = local && chosen !== "" ? routeOf(chosen) : "";',
    '    const id = route ? __guiIconId(route) : "";',
    '    if (!id) { setGuiIcon(""); return void 0; }',
    '    if (__guiIconSrc[id]) { setGuiIcon(__guiIconSrc[id]); return void 0; }',
    '    let alive = true;',
    '    fetch("http://127.0.0.1:45231/icon/" + id + ".png").then((r) => (r.ok ? r.blob() : null)).then((blob) => {',
    '      if (!blob || !alive) return;',
    '      const reader = new FileReader();',
    '      reader.onload = () => { __guiIconSrc[id] = reader.result; if (alive) setGuiIcon(reader.result); };',
    '      reader.readAsDataURL(blob);',
    '    }).catch(() => {});',
    '    return () => { alive = false; };',
    '  }, [local, chosen]);',
    '',
  ].join('\n')

  let next = text.replace(RANDOM, FIXED)
  next = next.replace(SIG, `${SIG}${ICON}`)
  next = next.replace(WORN, WORN2)
  next = next.replace(HASPIC, '        hasPhoto: Boolean(image || worn),')
  // 建 Bot 时把「自带头像」当成用户上传的图交上去，host 那边才会存成 image
  next = next.replace(PAYLOAD, 'createPayload({ name: finalName, look, image: image || worn, model: chosen')
  next = next.replace(FIXED, `${FIXED}\n  ${MARK}`)
  if (count(next, COLOR) === 1) next = next.replace(COLOR, COLOR2)

  if (!next.includes(MARK) || next === text) return { text, applied: false, error: '改写没生效（自带头像）' }
  return { text: next, applied: true }
}

/**
 * 补丁 Q：本地 Agent 建的 Bot 也吃「Agent 预设」
 * ds-bot 把预设选择器只在「内置引擎」下画出来，建 Bot 时也不把预设传下去，
 * 结果 GUI 建的 Bot 永远是默认预设。这里放开三处：新建弹窗的那一栏、传参、Bot 详情卡片。
 */
function stageQ(text) {
  const MARK = '补丁 Q'
  const FIELD = '    !local ? (0, import_react66.createElement)(\n      "div",\n      { className: "bt-field" },\n      (0, import_react66.createElement)("span", { className: "bt-field-label" }, t("Agent preset")),'
  const FIELD2 = '    true ? /* 补丁 Q：本地 Agent 也能选预设 */ (0, import_react66.createElement)(\n      "div",\n      { className: "bt-field" },\n      (0, import_react66.createElement)("span", { className: "bt-field-label" }, t("Agent preset")),'
  const CARD = '    !bot.engine ? (0, import_react42.createElement)(\n      SettingCard,\n      { title: t("Agent preset") },'
  const CARD2 = '    true ? /* 补丁 Q：本地 Agent 也看得到预设 */ (0, import_react42.createElement)(\n      SettingCard,\n      { title: t("Agent preset") },'
  const PAY = 'agentPreset: local ? void 0 : pickedPreset'
  const PAY2 = 'agentPreset: pickedPreset'
  if (text.includes(MARK)) return { text, applied: false, note: '本地 Agent 已能吃预设' }
  for (const [name, anchor] of [['新建弹窗的预设栏', FIELD], ['详情里的预设卡片', CARD], ['建 Bot 的预设传参', PAY]]) {
    if (count(text, anchor) !== 1) return { text, applied: false, error: `锚点不对：${name} 出现 ${count(text, anchor)} 次` }
  }
  let next = text.replace(FIELD, FIELD2).replace(CARD, CARD2).replace(PAY, PAY2)
  if (!next.includes(MARK) || next === text) return { text, applied: false, error: '改写没生效（Agent 预设）' }
  return { text: next, applied: true }
}

/**
 * 补丁 R：Agent GUI 列表默认只露 5 行，后面跟一个「展开更多」
 * 15 份 GUI 一次全铺开，新建 Bot 时列表太长，要滚很久才能看到预设/创建。
 * 展开状态只放组件里（useState），不影响已有选择。
 */
function stageR(text) {
  const MARK = '补丁 R'
  const SIG = 'function CliList_Groups({ agents, known, scanning, refresh, selected, onPick, actions }) {\n  useAgentGuiStatus();\n'
  const SIG2 = 'function CliList_Groups({ agents, known, scanning, refresh, selected, onPick, actions }) {\n  useAgentGuiStatus();\n  /* 补丁 R：Agent GUI 默认只露 5 行 */\n  var __guiMore = (0, import_react33.useState)(false);\n  var __guiShowAll = __guiMore[0], __guiSetShowAll = __guiMore[1];\n'
  const RET = '  return (0, import_react33.createElement)("div", { className: "bt-cli-groups", style: { display: "flex", flexDirection: "column", gap: "8px" } },'
  const RET2 = [
    '  var __guiShown = __guiShowAll ? gui : gui.slice(0, 5);',
    '  var __guiRest = gui.length - __guiShown.length;',
    '  /* 补丁 R：Agent GUI 默认只露 5 行 */',
    RET,
  ].join('\n')
  const LIST = '    (0, import_react33.createElement)(CliList_Vanilla, { agents: gui, known, scanning, refresh, selected, onPick, actions })\n  );\n}'
  const LIST2 = [
    '    (0, import_react33.createElement)(CliList_Vanilla, { agents: __guiShown, known, scanning, refresh, selected, onPick, actions }),',
    '    gui.length > 5 ? (0, import_react33.createElement)("button", {',
    '      type: "button",',
    '      className: "bt-soft bt-soft-sm",',
    '      style: { width: "100%", justifyContent: "center" },',
    '      "aria-expanded": __guiShowAll ? "true" : "false",',
    '      onClick: function () { __guiSetShowAll(!__guiShowAll); }',
    '    }, __guiShowAll ? t("Show fewer agents") : t("Show all agents") + " (" + __guiRest + ")") : null',
    '  );',
    '}',
  ].join('\n')
  // 字典：中文本地化（用独立键，免得被 ds-bot 自己已有的 "Show all" 译文盖掉）
  const DICT = '      "Change and start a new part": "更换并开新的一段",'
  const DICT2 = [
    DICT,
    '      "Show all agents": "展开更多",',
    '      "Show fewer agents": "收起",',
  ].join('\n')

  if (text.includes(MARK)) return { text, applied: false, note: 'GUI 列表已折叠' }
  for (const [name, anchor] of [['CliList_Groups 头部', SIG], ['分组 return', RET], ['GUI 列表调用', LIST], ['中文词典', DICT]]) {
    if (count(text, anchor) !== 1) return { text, applied: false, error: `锚点不对：${name} 出现 ${count(text, anchor)} 次` }
  }
  let next = text.replace(SIG, SIG2).replace(RET, RET2).replace(LIST, LIST2).replace(DICT, DICT2)
  if (!next.includes(MARK) || next === text) return { text, applied: false, error: '改写没生效（GUI 折叠）' }
  return { text: next, applied: true }
}

/**
 * 补丁 S：Agent GUI 那一行尾上加一个「额度」小胶囊，点一下读这份 GUI 的积分余额。
 *
 * 为什么是按需点：读数要"点开它的账户菜单看一眼再收起来"，这两下会闪一下界面，
 * 不适合定时去读；用户想看的时候点一下，数字就贴在那行上。
 * 数据来自插件的 127.0.0.1:45231/quota?id=<guiId>（status.js）。
 */
const MARK_S = 'bt-cli-quota'

function stageS(text) {
  if (text.includes(MARK_S)) return { text, applied: false, note: '已有额度胶囊' }

  const HOOK = '      isAgentGui(agent) ? guiStatusMeta(agent) : cliMeta(agent)'
  const CSS_AT = '.bt-model-price{color:var(--bt-ink-3);font-weight:450}'
  if (count(text, HOOK) !== 1) return { text, applied: false, error: `锚点不对：Agent GUI 的那行出现 ${count(text, HOOK)} 次（先打补丁 C）` }
  if (count(text, CSS_AT) !== 1) return { text, applied: false, error: `锚点不对：样式锚点出现 ${count(text, CSS_AT)} 次（先打补丁 B）` }

  const HELPERS = [
    'function guiQuotaKeyOf(agent) {',
    '  var map = __agentGuiStatus || {};',
    '  var name = String((agent && agent.name) || "");',
    '  for (var key in map) { if (map[key] && String(map[key].gui || "") === name) return key; }',
    '  var probe = String((agent && agent.route) || "").replace("local-acp:", "");',
    '  if (probe.indexOf("workbuddy-ai") >= 0) return "workbuddy-ai";',
    '  if (probe.indexOf("workbuddy") >= 0) return "workbuddy";',
    '  if (probe.indexOf("trae") >= 0) return "trae";',
    '  if (probe.indexOf("qoder") >= 0) return "qoder";',
    '  return "";',
    '}',
    'function GuiQuotaChip(props) {',
    '  var st = guiStatusOf(props.agent);',
    '  var s = (0, import_react33.useState)(null), text = s[0], setText = s[1];',
    '  var b = (0, import_react33.useState)(false), busy = b[0], setBusy = b[1];',
    '  var id = guiQuotaKeyOf(props.agent);',
    '  if (!st || !st.quota || !id) return null;',
    '  return (0, import_react33.createElement)("button", {',
    '    type: "button",',
    '    className: "bt-cli-quota",',
    '    title: "点一下读这份 GUI 当前的积分余额（会短暂点开它的账户菜单）",',
    '    disabled: busy || !id,',
    '    onClick: function (e) {',
    '      e.preventDefault(); e.stopPropagation();',
    '      if (busy || !id) return;',
    '      setBusy(true);',
    '      fetch("http://127.0.0.1:45231/quota?id=" + encodeURIComponent(id))',
    '        .then(function (r) { return r.ok ? r.json() : null })',
    '        .then(function (j) { setText(j && j.ok ? "额度 " + j.text : "额度 ?") })',
    '        .catch(function () { setText("额度 ?") })',
    '        .then(function () { setBusy(false) });',
    '    },',
    '  }, busy ? "读取中…" : (text || "额度"));',
    '}',
    '',
  ].join('\n')

  const CSS = CSS_AT + '\n.bt-cli-quota{margin-left:6px;padding:0 6px;height:17px;line-height:17px;border:1px solid var(--bt-line-1,#d9d9d9);border-radius:9px;background:transparent;color:var(--bt-ink-3);font-size:11px;cursor:pointer}'
  const NEW = '      isAgentGui(agent) ? (0, import_react33.createElement)("span", { className: "bt-cli-gui" }, guiStatusMeta(agent), (0, import_react33.createElement)(GuiQuotaChip, { agent: agent })) : cliMeta(agent)'

  let next = text.replace(/\bfunction CliCard\(/, `${HELPERS}function CliCard(`)
  next = next.replace(HOOK, NEW)
  next = next.replace(CSS_AT, CSS)
  if (!next.includes(MARK_S) || next === text) return { text, applied: false, error: '改写没生效（额度胶囊）' }
  return { text: next, applied: true }
}

/**
 * 补丁 E：登录状态文案按 signedIn 判定
 * 补丁 C 只看了 ok（连得上 GUI），Qoder 未登录但连得上，会误显示「已登录」。
 */
function stageE(text) {
  const OLD = '  var text = st === null ? "状态未知" : st.ok ? ((st.account || "已登录") + (st.plan ? " · " + st.plan : "")) : "未登录 / 未连接";'
  const NEW = '  var text = st === null ? "状态未知" : !st.ok ? "未连接" : st.signedIn ? ((st.account || "已登录") + (st.plan ? " · " + st.plan : "")) : "未登录";'
  if (!text.includes(OLD)) return { text, applied: false, note: '登录状态文案已是最新' }
  return { text: text.split(OLD).join(NEW), applied: true }
}

const steps = []
if (dryRun) {
  const a = stageA(original)
  const b = stageB(a.text)
  const c = stageC(b.text)
  const d = stageD(c.text)
  const e = stageE(d.text)
  const f = stageF(e.text)
  const g = stageG(f.text)
  const i = stageI(g.text)
  const j = stageJ(i.text)
  const k = stageK(j.text)
  const l = stageL(k.text)
  const m = stageM(l.text)
  const n = stageN(m.text)
  const p = stageP(n.text)
  const q = stageQ(p.text)
  const r = stageR(q.text)
  const h = stageH(r.text)
  const s = stageS(h.text)
  process.stdout.write(`补丁 A（本地 Agent 分组）：${a.error ?? (a.applied ? '会改' : a.note)}\n`)
  process.stdout.write(`补丁 B（倍率上色，免费绿字）：${b.error ?? (b.applied ? '会改' : b.note)}\n`)
  process.stdout.write(`补丁 C（登录状态代替命令行路径）：${c.error ?? (c.applied ? '会改' : c.note)}\n`)
  process.stdout.write(`补丁 D（把 Qoder 也归进 Agent GUI）：${d.error ?? (d.applied ? '会改' : d.note)}\n`)
  process.stdout.write(`补丁 E（未登录显示「未登录」）：${e.error ?? (e.applied ? '会改' : e.note)}\n`)
  process.stdout.write(`补丁 F（新四份 GUI 归组）：${f.error ?? (f.applied ? '会改' : f.note)}\n`)
  process.stdout.write(`补丁 G（千问办公归组）：${g.error ?? (g.applied ? '会改' : g.note)}\n`)
  process.stdout.write(`补丁 I（Loomy 归组）：${i.error ?? (i.applied ? '会改' : i.note)}\n`)
  process.stdout.write(`补丁 J（小浣熊归组）：${j.error ?? (j.applied ? '会改' : j.note)}\n`)
  process.stdout.write(`补丁 K（千问 GO 归组）：${k.error ?? (k.applied ? '会改' : k.note)}\n`)
  process.stdout.write(`补丁 L（MiniMax Code 归组）：${l.error ?? (l.applied ? '会改' : l.note)}\n`)
  process.stdout.write(`补丁 M（OrcaTerm 归组）：${m.error ?? (m.applied ? '会改' : m.note)}\n`)
  process.stdout.write(`补丁 N（豆包工作归组）：${n.error ?? (n.applied ? '会改' : n.note)}\n`)
  process.stdout.write(`补丁 P（新建 Bot 用自带头像）：${p.error ?? (p.applied ? '会改' : p.note)}\n`)
  process.stdout.write(`补丁 Q（本地 Agent 也能选预设）：${q.error ?? (q.applied ? '会改' : q.note)}\n`)
  process.stdout.write(`补丁 R（Agent GUI 折叠 5 行）：${r.error ?? (r.applied ? '会改' : r.note)}\n`)
  process.stdout.write(`补丁 H（GUI 图标）：${h.error ?? (h.applied ? '会改' : h.note)}\n`)
  process.stdout.write(`补丁 S（Agent GUI 额度胶囊）：${s.error ?? (s.applied ? '会改' : s.note)}\n`)
  process.exit(a.error || b.error || c.error ? 1 : 0)
}

let text = original
for (const [name, fn] of [['A（本地 Agent 分组）', stageA], ['B（倍率上色）', stageB], ['C（登录状态）', stageC], ['D（Qoder 归组）', stageD], ['E（登录文案）', stageE], ['F（新四份 GUI 归组）', stageF], ['G（千问办公归组）', stageG], ['I（Loomy 归组）', stageI], ['J（小浣熊归组）', stageJ], ['K（千问 GO 归组）', stageK], ['L（MiniMax Code 归组）', stageL], ['M（OrcaTerm 归组）', stageM], ['N（豆包工作归组）', stageN], ['P（新建 Bot 用自带头像）', stageP], ['Q（本地 Agent 也能选预设）', stageQ], ['R（Agent GUI 折叠 5 行）', stageR], ['H（GUI 图标）', stageH], ['S（Agent GUI 额度胶囊）', stageS]]) {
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

