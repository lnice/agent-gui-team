/**
 * 验证 UI 补丁的分组逻辑：从打完补丁的 ds-bot/client.js 里抠出 CliList_Groups，
 * 用假的 createElement 跑一遍，看它到底画出了什么。
 *
 * 注意：React 里 CliList_Vanilla 是"元素类型"，不是直接调用，所以这里看的是
 * createElement 收到的 type 和 props。
 *
 *   node test/ui-group-test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const file = process.env.DSBOT_CLIENT ?? path.join(os.homedir(), '.dsh', 'profiles', 'desktop', 'node_modules', 'ds-bot', 'client.js')
if (!fs.existsSync(file)) {
  console.log(`跳过：没找到 ${file}`)
  process.exit(0)
}
const bundle = fs.readFileSync(file, 'utf8')
if (!bundle.includes('CliList_Groups')) {
  console.log('跳过：client.js 还没打分组补丁')
  process.exit(0)
}

const start = bundle.indexOf('function CliList_Groups')
const end = bundle.indexOf('var RunModeSwitch', start)
assert.ok(start > 0 && end > start, '没找到 CliList_Groups 的定义段')
const source = bundle.slice(start, end)

const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() })
const Vanilla = function CliList_Vanilla() {}

const Groups = new Function('import_react33', 'CliList_Vanilla', 'useAgentGuiStatus', `${source}; return CliList_Groups`)(
  { createElement },
  Vanilla,
  // 补丁 C 会在 CliList_Groups 里调用它（读登录状态），测试里不需要真的去 fetch
  () => {},
)

const agents = [
  { route: 'local-claude-code', name: 'Claude Code' },
  { route: 'local-acp:agent-workbuddy-abc', name: 'WorkBuddy' },
  { route: 'local-codex-cli', name: 'Codex CLI' },
]
const headingsOf = tree => (tree.children ?? [])
  .filter(child => child && child.type === 'div' && typeof child.children?.[0] === 'string')
  .map(child => child.children[0])
const listsOf = tree => (tree.children ?? []).filter(child => child && child.type === Vanilla)

// 1. 有 GUI 项：两组，标题「本地 Agent」「Agent GUI」
{
  const tree = Groups({ agents, known: true, scanning: false, refresh() {}, selected: '', onPick() {}, actions: {} })
  assert.equal(tree.type, 'div')
  assert.deepEqual(headingsOf(tree), ['Agent CLI', 'Agent GUI'])
  const lists = listsOf(tree)
  assert.equal(lists.length, 2)
  assert.deepEqual(lists[0].props.agents.map(a => a.name), ['Claude Code', 'Codex CLI'])
  assert.deepEqual(lists[1].props.agents.map(a => a.name), ['WorkBuddy'])
}

// 2. 没有 GUI 项：原样交给原实现（界面不变）
{
  const plain = agents.filter(a => !/workbuddy/i.test(a.name))
  const tree = Groups({ agents: plain, known: true, scanning: false, refresh() {}, selected: '', onPick() {}, actions: {} })
  assert.equal(tree.type, Vanilla)
  assert.deepEqual(tree.props.agents.map(a => a.name), ['Claude Code', 'Codex CLI'])
}

// 3. 只有 GUI 项：只一组，不显示"没找到 CLI"的空态
{
  const tree = Groups({ agents: [agents[1]], known: true, scanning: false, refresh() {}, selected: '', onPick() {}, actions: {} })
  assert.deepEqual(headingsOf(tree), ['Agent GUI'])
  assert.equal(listsOf(tree).length, 1)
}

// 4. 选中态与回调透传（否则点了没反应）
{
  const picked = []
  const onPick = entry => picked.push(entry.name)
  const tree = Groups({ agents, known: true, scanning: false, refresh() {}, selected: 'local-acp:agent-workbuddy-abc', onPick, actions: {} })
  const lists = listsOf(tree)
  assert.ok(lists.every(list => list.props.selected === 'local-acp:agent-workbuddy-abc'))
  lists[0].props.onPick(agents[0])
  assert.deepEqual(picked, ['Claude Code'])
}

// 5. 认不出 GUI 名字时也能靠路由兜住
{
  const renamed = [{ route: 'local-acp:agent-workbuddy-xyz', name: '某个改过名的家伙' }]
  const tree = Groups({ agents: renamed, known: true, scanning: false, refresh() {}, selected: '', onPick() {}, actions: {} })
  assert.deepEqual(headingsOf(tree), ['Agent GUI'])
}

// 5b. 四份 GUI（含 Qoder CN）都归到 Agent GUI 组
{
  const four = [
    { route: 'local-claude-code', name: 'Claude Code' },
    { route: 'local-acp:agent-workbuddy-abc', name: 'WorkBuddy' },
    { route: 'local-acp:agent-workbuddy-ai-abc', name: 'WorkBuddy AI' },
    { route: 'local-acp:agent-trae-abc', name: 'Trae CN' },
    { route: 'local-acp:agent-qoder-abc', name: 'Qoder CN' },
  ]
  const tree = Groups({ agents: four, known: true, scanning: false, refresh() {}, selected: '', onPick() {}, actions: {} })
  const lists = listsOf(tree)
  assert.deepEqual(lists[0].props.agents.map(a => a.name), ['Claude Code'])
  assert.deepEqual(lists[1].props.agents.map(a => a.name), ['WorkBuddy', 'WorkBuddy AI', 'Trae CN', 'Qoder CN'])
}

console.log('UI 分组：CLI 与 GUI 分两组、无 GUI 时退回原样、只剩 GUI 时无空态、选中与回调透传、按路由兜底、Qoder 归组——全通过。')


