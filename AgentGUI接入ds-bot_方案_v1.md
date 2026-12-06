# Agent GUI 接入 ds-bot —— 方案 v1

> 目标：在 ds-bot 里让一个 Bot 的"大脑"换成 WorkBuddy（Agent GUI）——每个 Bot 有自己的会话、身份、提示词，回复由 GUI 产出，产物落文件系统。
>
> 本机现状：`ds-bot@0.4.7`（profile 已装，`~/.dsh/profiles/desktop/node_modules/ds-bot`），`agent-gui-team`（本插件）已能驱动 WorkBuddy。

---

## 0. 先说结论

| 方案 | 做法 | 改 ds-bot 源码 | 升级 0.4.8 后 | 推荐 |
|---|---|---|---|---|
| **A 旁挂 adapter** | 新写一个 DSH 插件，注册 `LlmAdapter` 到 llm 服务，路由名 `agent-gui` | 不改 | 不受影响 | ✅ 主推 |
| **B 改 ds-bot** | 在 `ds-bot/src/host/local-agents/` 里加一个 engine + adapter，混进"本地智能体"列表 | 改 5 处 | **被覆盖**，要重打补丁 | 只在必须"出现在本地智能体页"时用 |
| **C 工具层** | 不动 adapter，只在 Bot 里加 `gui_run` 工具，Bot 仍是模型，靠工具叫 GUI 干活 | 不改 | 不受影响 | 已实现（就是现在的插件） |

**A 之所以成立**：ds-bot 的本地智能体不是特例，它就是把 CLI 包装成一个 **LLM 适配器**挂进 DSH 的 `llm` 服务：

```js
// ds-bot/src/host/local-agents/index.js:429-446（原文）
const llm = () => serviceOf(ctx, 'llm')
registration = llm().registerAdapter(routes, adapter)
```

`routes` 是普通字符串（`claude-code` / `codex-cli` / `custom:xxx`），Bot 的 `model` 字段存 `route/model` 形式的 ref。**只要 llm 服务里多一个 provider，ds-bot 的模型选择器就能选到它**，Bot 的整套东西（长会话、身份、提示词、群聊、记忆）原样复用。

B 的唯一额外收益是出现在"设置 → 模型 → 本地智能体"那张带图标、带版本号、带登录状态的列表里。为这点收益去改 node_modules，不划算。

---

## 1. 适配器契约（从 ds-bot 里读出来的，不是猜的）

`src/host/local-agents/adapter.js` 是一个完整实现，它只对 llm 服务暴露三类东西：

```js
class Adapter {
  async listModels(route)      // → [{ provider, id, name, inputModalities }]
  async resolveModel(route, model)  // → 模型元信息（上下文窗口等）
  async *stream(options)       // 异步生成器，吐 chunk
}
```

`stream` 的 chunk 协议（同一文件里 1909-1987 行可见）：

```js
yield { type: 'block-start', index: 0, blockType: 'text' }
yield { type: 'text-delta', index: 0, text: '增量文本' }
yield { type: 'block-end', index: 0, block: { type: 'text', text: '整段' } }
yield { type: 'finish', reason: { kind: 'stop' } }
// 失败：{ type: 'finish', reason: { kind: 'aborted', failure: { code, message } } }
```

`options` 里我们要用的字段：`sessionId`、`messages`（含 role/content）、`purpose`（`session-title` / `compaction` / `handoff` / `steward` / `auto-review` / 普通对话）、`signal`。

注意 ds-bot 自己的 adapter 对 `purpose` 有明确分工：
- `session-title` → 用第一条 user 消息本地截标题，不打 GUI
- `compaction` / `handoff` → 本地生成摘要，不打 GUI
- `steward` / `aside` / `auto-review` → 直接 `throw LlmError`，明确说"实时会话不能被这些请求插队"

**我们的 adapter 必须照抄这套 purpose 策略**，否则后台的标题生成、压缩摘要都会跑到 GUI 里，把真人对话冲掉。

---

## 2. 方案 A：旁挂 adapter（推荐）

### 2.1 包结构

并入现有 `agent-gui-team`（复用驱动、配置、测试），新增一个导出：

```
agent-gui-team/
  package.json          # 加 "agent-gui-llm" 子导出 + 一行 bundle patch
  cordis.patch.yml      # 新增一行：id: agent-gui-llm, name: agent-gui-team/llm
  llm.js                # ← 新增：adapter + 注册（约 150 行）
  src/drivers/workbuddy.js   # 复用：connectPage / sendPrompt / extractReply
  src/core/persona.js        # 复用：bots 名单、身份与提示词拼装
```

为什么不新开一个包：adapter 需要"身份 / 提示词 / 绑哪只手"这套东西，我们已经有了；新开包等于把配置模型复制一遍。

### 2.2 注册（`llm.js` 骨架）

```js
export const name = 'agent-gui-llm'
export const inject = ['llm']

const ROUTE = 'agent-gui'
const MODEL = 'workbuddy'

export function apply(ctx, config) {
  const adapter = {
    async listModels(route) {
      if (route !== ROUTE) return []
      return [{ provider: ROUTE, id: MODEL, name: 'WorkBuddy（Agent GUI）', inputModalities: ['text'] }]
    },
    async resolveModel(route, model) {
      // GUI 不报窗口，给一个保守值；否则 context 视图会乱
      return { id: model, provider: route, contextWindow: 32_000, inputModalities: ['text'] }
    },
    async *stream(options) {
      // 1) 非对话用途一律本地兜底，绝不打扰 GUI
      if (options.purpose === 'session-title') return yield* title(options)
      if (options.purpose === 'compaction' || options.purpose === 'handoff') return yield* digest(options)
      if (options.purpose === 'steward' || options.purpose === 'aside' || options.purpose === 'auto-review')
        throw new LlmError('agent-gui 只服务实时对话', 'INVALID_REQUEST')

      // 2) 拼提示词：Bot 人设（bots 名单里的 prompt）+ 本轮 user 文本
      const prompt = buildGuiPrompt(options)   // 复用 buildExecPromptText 的结构

      // 3) 串行过通道（单 GUI 实例，全局一把锁）
      yield* runOnGui({ prompt, signal: options.signal, dir: workspaceOf(options) })
    },
  }
  ctx.effect(() => ctx.llm.registerAdapter([ROUTE], adapter))
}
```

### 2.3 `runOnGui` 怎么把 GUI 变成一条"流"

我们现在的驱动是"发一条、等落盘、拿整段回复"，而 adapter 要求流式。做法是先跑通再优化：

**P0（非流式，先能用）**
1. `sendPrompt(prompt)`
2. `waitFinish()` 等到 `<<DONE>>` 或空闲
3. `extractReply()` 拿整段文本
4. 一次性吐 `block-start` → 一个 `text-delta`（整段）→ `block-end` → `finish`

用户感知：回车后转圈 N 秒，然后整段蹦出来。能接受。

**P1（真流式）**
把 `waitFinish` 里的轮询改成"每 200ms 抓一次最新 assistant 节点文本，和上次比多出来的部分当 delta 吐出去"。我们的 `fingerprint` 已经在轮询 DOM 了，加一个 `textOfLastReply` 即可。注意 Slate/虚拟列表会卸载老节点——只盯"最后一个 assistant 节点"的文本长度增长，不要全量重读。

### 2.4 会话与上下文映射

ds-bot 的每个 Bot 有自己的长会话；GUI 只有一个聊天窗口。映射策略：

| 维度 | 做法 |
|---|---|
| Bot ↔ GUI 会话 | **不做一对一**。所有 Bot 共用一个 GUI 聊天，靠提示词头的「你是『X』」区分角色 |
| 上下文 | 每次只发"当前这一轮"，不重放历史（GUI 自己的聊天记录是它唯一记忆） |
| 窗口 | 声明 `contextWindow: 32000` 的保守值，让 DSH 的压缩逻辑正常工作（压缩请求由我们本地摘要处理，不打扰 GUI） |
| 产物 | 让 GUI 写进 Bot 的工作目录（`bot.cwd`），回复里只回一句"已写到 X"，产物走文件系统——和我们现有设计一致 |

**这条必须提前认**：Bot 在 ds-bot 里显示的"历史消息"是 DSH 的会话日志，GUI 看不到；GUI 的上下文是它自己那个聊天窗口，多个 Bot 会互相污染。缓解：给每个 Bot 开工前发一段「接下来只讨论 X 项目，忽略之前的话题」。

### 2.5 能力降级（重要）

adapter 模式下 **Bot 没有工具调用能力**：GUI 不会发 `tool_use`，我们也不伪造。影响：

- 文件读写：靠 GUI 自己写文件（它有文件能力），不靠 DSH 的 `write`
- 联网/搜索：GUI 自己的能力，DSH 的 `web_search` 用不了
- 子任务、任务板、定时任务：**全部失效**
- 群聊里 `delegate_work`、`@` 派活：GUI 不认识，等于只能单打

结论：**这个模式适合"单 Bot 单线程干活"，不适合放进群聊当成员**。要在 ds-bot 里保留团队玩法，走方案 C（工具层）。

### 2.6 风险与对策

| 风险 | 表现 | 对策 |
|---|---|---|
| 并发 | 两个 Bot 同时说话 → 指令串台 | adapter 内全局互斥锁 + 队列；第二个请求返回"排队中"占位文本，或直接 `LlmError('GUI_BUSY')` 让 UI 显示可重试 |
| 审批弹窗 | GUI 弹"允许访问文件夹" | 检测 `[role=dialog]` 含授权关键词 → 抛 `LlmError('APPROVAL_STUCK')`，UI 显示"去 WorkBuddy 点一下允许" |
| 超时 | GUI 卡住 | 默认 10 分钟，超时 `LlmError('GUI_TIMEOUT')`；`AbortSignal` 触发时发停止按钮点击 |
| GUI 没开 | CDP 连不上 | `listModels` 仍返回模型（否则组合启动就报错），`stream` 时才报 `GUI_OFFLINE` |
| 图片/附件 | Bot 收到图片 | `inputModalities: ['text']` 声明只收文本，UI 会禁用图片输入 |

---

## 3. 方案 B：改 ds-bot 源码（若坚持要出现在"本地智能体"页）

### 3.1 改动清单（5 处）

| 文件 | 改什么 |
|---|---|
| `src/host/local-agents/engines.js` | `ENGINES` 加一项：`'agent-gui': { name: 'Agent GUI (WorkBuddy)', kind: 'gui', command: 'workbuddy' }`；`engineOf()` 已按表返回，无需改 |
| `src/host/local-agents/discover.js` | 探测逻辑按 `kind` 分支；`gui` 类改成"探测 CDP 9222 是否在线"而不是找可执行文件 |
| `src/host/local-agents/index.js` | `spawnEngine()` 加 `kind === 'gui'` 分支，返回我们的 GUI engine；`servedRoutes()` 把固定路由 `agent-gui` 并进去 |
| `src/host/local-agents/gui.js`（新增） | 实现 `Engine` 契约：`start() / send() / on(event) / kill()`，内部用 CDP 驱动 WorkBuddy，把 GUI 输出折成 `text` 事件 |
| `src/client/...`（设置页） | 本地智能体卡片：`gui` 类型不显示"版本/登录"两栏，改显示"调试端口 9222 在线/离线" |

### 3.2 为什么这条更贵

`Engine` 契约是给"真正会吐 JSON-RPC 的子进程"设计的：`acp.js` 130KB、`claude.js` 33KB、`codex.js` 25KB，都在处理握手、会话恢复、权限请求、工具回执。我们的 GUI 一个都不支持，等于要实现一个"伪 Engine"，把它的生命周期事件全糊成 no-op，代码量和 adapter 差不多，但**依赖了大量 ds-bot 私有结构**（`liveFor`、`queue`、`replay`、`handoff`），版本一升就断。

### 3.3 补丁怎么活过升级

如果真走 B，别手改 node_modules。做法：

```
C:\Enter\dsh-plugins\dsbot-gui-patch\
  apply.mjs      # 复制 ds-bot → 打补丁 → 覆盖 node_modules/ds-bot
  gui.js         # 新增文件
  engines.patch  # 对 engines.js 的定位替换
```

`ds-bot` 升级后（`dsh plugin --profile desktop add ds-bot@latest`）重新跑 `node apply.mjs`。补丁里每处替换都带"锚点文本 + 找不到就报错退出"，不要用行号。

---

## 4. 建议的落地顺序

| 阶段 | 内容 | 验收 | 估时 |
|---|---|---|---|
| P0 | 方案 A：`llm.js` 注册路由，`stream` 非流式整段返回，全局串行，purpose 兜底 | ds-bot 模型选择器里出现「WorkBuddy（Agent GUI）」；给一个 Bot 选它；发"写个 md 到 D:\work\a" → 回复出现、文件落盘 | 4-6h |
| P1 | DOM 增量 → 真流式；abort 接停止按钮；`APPROVAL_STUCK` / `GUI_OFFLINE` 错误码 | 逐字输出；中途停止能停下 | 3-4h |
| P2 | 人设接线：Bot 名称/instructions 注入提示词头；`bots` 名单复用 | 两个 Bot 身份不串（同窗口靠前缀） | 2-3h |
| P3 | 多 GUI 实例支持（第二只 WorkBuddy / 另一个 GUI），按 Bot 绑定 | 两个 Bot 真并行 | 4h+ |
| （可选）B | 补丁脚本，让它出现在"本地智能体"页 | 页面上有卡片、状态灯 | 4h + 长期维护 |

---

## 5. 需要你拍的两个决定

1. **走 A 还是 B**：A 不改 ds-bot、升级无痛、要多点一次"添加模型"；B 出现在本地智能体页但每次升级要重打补丁。我建议 A。
2. **GUI 上下文要不要隔离**：一个 WorkBuddy 窗口被多个 Bot 共用，历史会混。两个选项——
   - 保持共用（简单，靠提示词前缀压住串味）
   - 每次新建会话（干净，但会丢 GUI 侧的连续上下文，且要驱动"新建对话"按钮）

---

## 附：事实清单（写方案时核对过的）

- `ds-bot@0.4.7`，`main: plugin.js`，bundle patch 插三行：`bot` / `web-search-auto` / `web-fetch-auto`，并 `disabled: true` 关掉 `ui-settings-general`（它自己接管设置 shell）
- 本地智能体注册点：`src/host/local-agents/index.js:429-446`，`llm().registerAdapter(routes, adapter)` + `registration.replace(routes)`
- 路由即 provider id，Bot 的 `model` 存 `route/model`
- adapter 三方法：`listModels` / `resolveModel` / `stream`
- `stream` 的 chunk：`block-start` / `text-delta` / `block-end` / `finish{reason}`；失败是 `finish{reason:{kind:'aborted',failure}}`
- ds-bot 对非对话 `purpose` 的处理：`session-title` 本地截标题，`compaction`/`handoff` 本地摘要，`steward`/`aside`/`auto-review` 直接抛错
- ds-bot 自带 `playwright-core` / `ws`，我们的 CDP 实现不需要它们

---

## 7. P0 已落地（2026-12-06）

按「1. A　2. GUI 上下文各自管理各自的」做完，并且是**真机验证过**的，不只是写完代码。

### 7.1 交付了什么

| 文件 | 作用 |
| --- | --- |
| `agent-gui-team/llm.js` | 新入口 `agent-gui-team/llm`，`inject: ['llm']`，注册路由 `agent-gui` |
| `agent-gui-team/src/llm/adapter.js` | 适配器本体：`providerInfo` / `providerRetryPolicy` / `listModels` / `resolveModel` / `stream` |
| `agent-gui-team/src/llm/gui-sessions.js` | `sessionId → GUI 会话标题` 映射（`$DSH_HOME/agent-team/gui-sessions.json`）+ 提示词拼装 |
| `agent-gui-team/src/drivers/workbuddy-chat.js` | 会话级驱动：列卡片、切卡、新建、投递、等答完、抽正文 |
| `agent-gui-team/cordis.patch.yml` | 新增第二行 `agent-gui-llm`（port / maxTaskMinutes / workspace） |
| `agent-gui-team/package.json` | 新增 `exports['./llm']`，`llm.js` 进 files |

### 7.2 关键实现决定（都是被真机逼出来的）

- **注册必须实现 `providerInfo` / `providerRetryPolicy`**：`llm.registerAdapter()` 注册期就会读这两个，纯对象少一个就抛 `INVALID_ADAPTER`。我原本以为只要 `stream` 就够，读 `dsh-llm/src/index.ts:452-474` 才发现。
- **`resolveModel` 的字段是 `context: { contextWindow }`**，不是平铺的 `contextWindow`；`defaultMaxTokens` 可选。给了保守的 32k，让压缩策略有据可依。
- **重试策略返回 `{ mode:'normal', maxRetries:0 }`**：GUI 不是 HTTP，重试等于让同一个人把话再说一遍，必须关掉。
- **「新建任务」有两个入口**：左侧会话栏顶部的 tab（`conversation-list-tab-button`，真正开新会话）和侧栏几个同名小图标（`workspace-new-task-button`，点了没反应）。必须优先取 tab，否则永远建不出新会话。
- **点完 tab 后 `.cr-document` 整个消失**（chars = -1），卡片数不增加。所以"新建成功"的判据是**文档没了/页面变了**，不是卡片变多。
- **会话标题会变**：先是你那句话，几秒后变成模型生成的短标题（"只回一句话：…" → "记住暗号青柠并确认收到"）。所以查找要 精确 → 前缀 → 双向包含 三级退化，且每轮结束后回写最新标题。
- **正文要靠"切收尾语"才能干净**：读屏拿到的原文混着用户回显、`02:07`、`WorkBuddy`、`已完成 7s`、`共消耗 0 0.61 Hy4 flash`。最稳的切点是投递正文我们自己加的最后一行（"只说结论和下一步，不要复述我的要求。"）——切到它之后就是回答，再逐行丢 UI 痕迹。
- **切完会话输入框会漂**：几何取早了会点到空处，`sendEnabled` 永远为 false。改成"取几何 → 点 → 插入 → 4 秒内等按钮可点，失败重来"，最多 3 次，顺带清残留草稿。

### 7.3 真机结果

```
① Bot A：记住暗号"青柠"        → 收到青柠
② Bot B：只回一句"我是B"        → 我是B
③ 回到 A：暗号是什么             → 青柠
④ 回到 B：你知道暗号吗           → 不知道
```

两条 Bot 各自一张卡，映射落盘：

```json
{ "botA": { "label": "记住暗号青柠并确认收到" },
  "botB": { "label": "测试只回复“我是B”" } }
```

**上下文确实各管各的**：A 记得自己的暗号，B 完全不知道。

### 7.4 测试

| 测试 | 覆盖 | 结果 |
| --- | --- | --- |
| `test/llm-adapter-test.mjs` | 模型目录、chunk 顺序、两会话隔离、掉卡自愈、用途分流、错误折叠、并发串行、提示词拼装、正文清洗、卡片模糊匹配 | 通过 |
| `test/llm-entry-test.mjs` | 导出、注入、注册期元数据校验、卸载释放、patch 两行配置 | 通过 |
| `test/live-two-bots.mjs` | 真机两会话隔离（上面那段） | 通过 |
| 原有五套（run / entry-check / config-schema / bots / gui-tools-smoke） | 未回归 | 通过 |

### 7.5 还剩什么

1. **重启 DSH 才生效**（新加了一行 patch）。重启会中断当前会话，得你来点。
2. 重启后在 ds-bot 里给 Bot 选模型，确认「WorkBuddy（Agent GUI）」出现在列表里 —— 这是唯一还没在真实 DSH 里目视确认的一步。
3. `GUI_BUSY` 目前用"排队"实现，没做排队上限与进度提示；多 Bot 高频并发时体验一般。
4. 长会话、虚拟列表滚动导致老节点卸载时，正文可能只拿到后半段（已知限制，先这样）。
---

## 8. 进「本地 Agent」列表：补一层 ACP（2026-12-06）

### 8.1 为什么上一版不够

上一版的 `agent-gui` 路由只出现在 **模型选择器** 里。ds-bot 的「创建 Bot › 运行方式 › 本地 Agent」
是另一套东西：它枚举的是自己的引擎目录（Claude Code / Codex / Gemini …），
用户能加的只有 **自定义 ACP 兼容 CLI**（`local-agent-add` → `local-acp:<id>`，`kind` 写死 `'acp'`）。
模型路由再漂亮，也不会出现在那个列表里。

所以要让 WorkBuddy 和 Claude Code 并列，只有一条路：**自己说 ACP**。

### 8.2 做法

```
bin/agent-gui.cmd          ds-bot 要的"命令"（纯 ASCII，避免 cmd.exe 在中文代码页读坏注释）
 └ bin/agent-acp.mjs       入口：确认窗口在 → 接 stdio
    └ src/acp/server.js        ACP 服务端
       └ WorkBuddy 窗口里的对话
```

协议按 ds-bot 的 `src/host/local-agents/acp.js`（客户端）逐条对齐：

| 它发 | 我们回 |
| --- | --- |
| `initialize` | `protocolVersion: 1` + `agentCapabilities`（不吃图、不接 MCP、支持 `session/close`）+ `agentInfo { name: 'WorkBuddy GUI' }` |
| `session/new` | `{ sessionId, modes: [], models: [] }` |
| `session/load` | 认识的会话给回 `{ modes: [], models: [] }`；不认识回 `-32002` |
| `session/prompt` | 先流 `session/update(agent_message_chunk)`，再回 `{ stopReason: 'end_turn', usage: { calls: 1 } }` |
| `session/cancel`（通知） | 中断当前这轮，回 `stopReason: 'cancelled'` |
| `session/set_model` / `set_mode` / `set_config_option` | 空操作（我们不上报 models/modes，免得它反复退避） |

**上下文仍然各管各的**：一个 ACP 会话 = 一张 WorkBuddy 会话卡，映射落
`$DSH_HOME/agent-team/gui-sessions.json`（键是 ACP sessionId）。`session/load` 恢复的也是这张卡。

**身份和提示词从哪来**：ACP 没有独立 system 通道，ds-bot 会把团队指令、Bot 的身份和本轮消息
拼进第一次 prompt 里（它自己的 `LOCAL_BRIDGE_RULES` 注释写得很清楚）。所以这层**原样转发**，
不再套我们自己的抬头，免得把它的格式搅乱。

### 8.3 真机

```
握手： {"name":"WorkBuddy GUI","version":"0.1.0"}
会话： gui-5a9c30a6-…
回复： "ACP 通道已通。"
结束： end_turn  用时 11s
```

另外单独验过：**干净环境**（PATH 里没有 node）下用 `cmd /d /s /c "…agent-gui.cmd"` 也能起来
—— .cmd 里写死了 `C:\Program Files\nodejs\node.exe`，因为 ds-bot 起 CLI 用的是清过的环境变量。

### 8.4 登记

- 手动：设置 › 本地 Agent › 自定义 Agent › 添加 Agent，名称 `WorkBuddy GUI`，命令给 .cmd 的绝对路径。
- 脚本：`node bin/install-dsbot-agent.mjs`（要求 DSH 已退出，写 `~/.dsh/bot/state.json` 的
  `localAgents.custom[]`，改前备份）。加 `--rename-group` 会把这一组标题从「自定义 Agent」
  改成「已接入 Agent GUI」——这是直接改 `ds-bot/client.js` 的一个文案，升级会被覆盖，需要重跑。

### 8.5 这一层的代价（说清楚）

- 会话是"每个 ACP 会话一张卡"，ACP sessionId 丢了（ds-bot 清状态）就只剩一张孤儿卡。
- 不支持图片输入、不支持 MCP 工具桥（GUI 用自己的手），所以在 ds-bot 里给它挂 MCP 没用。
- ds-bot 起 CLI 有探测流程（版本/登录），我们没有 `--version` 这类开关，探不过就当"未登录"，
  不影响使用，但 UI 上那颗灯不会绿。

---

## 9. 界面：本地 Agent 列表里单独分出「Agent GUI」组（2026-12-06）

### 9.1 为什么要改 ds-bot 的 bundle

「创建 Bot › 运行方式 › 本地 Agent」这张卡片没有插件槽位，DSH 的 `conversation.composer.dock`
一类的注入点插不进去。唯一能改的就是 ds-bot 的打包产物 `client.js` 里的渲染函数。

### 9.2 改了什么（三处，锚点定位）

| 位置 | 改动 |
| --- | --- |
| `function CliList({ agents, known, … })` | 改名 `CliList_Vanilla`，实现一字不改 |
| 紧接其后 | 插入 `CliList_Groups`：按名字/路由把 GUI 项挑出来，先画标题再画列表 |
| 两处 `createElement(CliList, …)` | 换成 `CliList_Groups`（创建 Bot 卡片 + 设置里的引擎切换） |

判定"是不是 GUI"：名称匹配 `workbuddy|agent gui`，**或**路由里带 `agent-workbuddy`
（用户在 ds-bot 里改过名字也不会掉组）。

### 9.3 效果

```
运行方式 › 本地 Agent
  本地 Agent        Claude Code / Codex CLI / …
  Agent GUI         WorkBuddy GUI
```

- 没有 GUI 项 → 直接走原逻辑，界面零变化；
- 只有 GUI 项 → 不会出现"没有找到 Agent CLI"的空态；
- 选中态、点击回调、扫描中的 loading 全部原样透传。

### 9.4 风险与退路

- 这是**文本级补丁**，锚点对不上（`CliList` 签名出现次数 ≠ 1）脚本会直接拒绝，不会写坏文件。
- 改前备份 `client.js.bak-guiui-<时间戳>`，`--revert` 一键还原。
- ds-bot 升级会覆盖 `client.js`，升级后重跑 `node bin/patch-dsbot-ui.mjs`。
- 该补丁同时作用于设置里的引擎切换列表（同一组件），行为一致，不是副作用漏网。

### 9.5 测试

`test/ui-group-test.mjs`：从**已打补丁的真实 client.js** 里抠出 `CliList_Groups`，
用假 `createElement` 跑五种情形（两组/无 GUI/只有 GUI/选中回调透传/改名后按路由兜底），全通过。

---

## 10. 修正：重启后第一条消息的回复内容是错的（2026-12-06）

### 10.1 现象

DSH 重启后，用户在 Bot 里发的第一句，聊天框显示的回答不是这句话的答案
（有时是上一段对话的残渣，有时干脆是"已完成 11s"这种状态行）；而 GUI 那边其实**已经做完了**。

### 10.2 根因：靠"文本差"取回答

`ask()` 原来的取法是「发送前 `.cr-document` 文本 → 发送后文本，取公共前缀之后的增量」。
WorkBuddy 是虚拟列表，新会话页面里**仍挂着上一段对话的节点**（实测：发送前 chars=221、
已含 2 个「已完成」）。差值从很靠前的位置就分叉，截出来的既不是这一轮的问句回显，
也不是这一轮的回答。

同时完成判据是"文本连续两拍不变"，而运行中界面会长时间停在"等待模型响应"（实测 4–10 秒一字不动），
于是**提前收尾**，拿到的文本更没谱。

### 10.3 改法：按结构定位，不按差值

一条回复在界面上的骨架是固定的：

```
<用户消息回显>
02:35
WorkBuddy
已完成 11s
<助手的回答>
共消耗
0
0.62
Hy4 flash
02:35
```

所以 `extractReply(docText)` 直接取 **最后一个「已完成」之后、"共消耗"之前**，
再逐行剔掉 UI 痕迹（时间戳、`WorkBuddy`、纯数字、模型名、`思考中`/`等待模型响应`/`准备中`/
`已处理 Ns`/`已消耗`/`写入 xxx`/`不再显示`）。

- 结构在、这段为空 → 老实返回空（那是真没说话），**不回退**去把回显当回答；
- 结构没出现（还在跑、或界面改版）→ 才退回原来的回显切法 `cleanReply`。
- 空白行不再当垃圾，回答里的分段得以保留。

完成判据也一起改：

1. 主判据：`「已完成」出现次数 > 投递前的基线`，且此刻 `running === false`；
2. 兜底：文字确实动过 + 连续静止若干拍（界面改版没有「已完成」标记时不至于卡死）；
3. 取消/超时/授权弹窗照旧报错，不静默成功。

顺带修掉一个连带 bug：**新会话的会话名记错**。新会话的卡片是发出去之后才出现的，
界面此时还高亮着上一个会话，`selected` 会指到别人的卡上；一旦记错，
这个 Bot 下一轮就跑到别人的会话里说话（实测两个 Bot 的暗号串了）。
现在"新建会话"的那一轮不吃 `selected`，改用「发送前没有、现在还多出来」的卡片当会话名。

会话查找也收紧了：模糊命中多张卡（实测出现过「记住暗号 青柠 并回复确认」与
「记住暗号青柠并确认收到」两张近似标题）时，按前缀重合长度挑最像的；仍然并列就返回 -1，
宁可为这个 Bot 新开一张卡，也不把话说到别人的上下文里。

### 10.4 验证

| 测试 | 覆盖 |
| --- | --- |
| `test/reply-extract-test.mjs` | 真机骨架、上一轮残留、中间步骤（`写入 xx`/`思考中`）、多行回答、未完成、空回答、计数、旧接口 |
| `test/match-card-test.mjs` | 精确、改名、包含、近似标题去重、无关、空值、同名 |
| `test/live-acp-long.mjs` | 真机：带整段团队指令 + 身份的长提示词，回到 Bot 的正文只有那句回答；同会话第二轮取的是最后一轮 |
| `test/live-two-bots.mjs` | 真机：A 记青柠、B 不知道，两张卡各自的标题写进映射 |

### 10.5 追加修正：回答就是一个数字时被吃成空（2026-12-06，用户实测）

现象：问"直接回复我一个1"，GUI 确实回了 `1`，但 Bot 里显示
「（GUI 没有返回文字，可能只改了文件，去产物目录看）」。

原因：剥 UI 痕迹时有一条"纯数字行 = 消耗数字"的规则，把回答本身也当成耗材数字删了，
于是正文被吃成空，`ask()` 走了空回答兜底文案。

改法：

- 纯数字不再无条件剔除；回答区就在 `已完成` 之后、`共消耗` 之前，中间的数字都是人说的话。
- 只有**没有**统计块时，才在末尾剥"连续 ≥2 行的数字串"（0 / 0.62 这种），
  单行数字（"1""7"）一律保留。
- 顺带保留回答里的空行分段。

验证：`test/reply-extract-test.mjs` 新增 4 个短答案用例；真机 `test/live-acp-short.mjs`：
`"1"` / `"收到"` / `"2"` 三问全中。

---

## 11. 接入第二份 GUI：WorkBuddy AI（2026-12-06）

### 11.1 事实

`C:\Program Files\WorkBuddyAI` 是同一产品的另一份安装（同版本 5.12.3、同 Electron 37、
同 `renderer/index.html`、页面 title 同样是 `WorkBuddy`），只是单独的用户数据目录
`~/.workbuddy-ai/app`、独立的应用标识 `WorkBuddy.WorkBuddyAI`。

所以**不需要第二套驱动**：同一套选择器（`.cb-agent-card` / `.cr-document` /
`conversation-list-tab-button` / `contenteditable` / `button[aria-label="发送"]`）在它身上全部命中，
差别只在调试端口。

### 11.2 冷启动才认调试开关

Electron 单实例：应用已经在跑时再双击，新参数被丢掉，只是把老窗口提到前面，端口永远不开
（实测第一次带 `--remote-debugging-port=9223` 启动，端口没开；杀掉所有 `WorkBuddyAI-app`
再冷启动，`/json/version` 立刻返回，页面 title `WorkBuddy`）。

→ `bin/gui-launch.mjs`：`--gui <id>`，端口没开就先 `taskkill` 掉同名进程再冷启动，轮询到端口就绪；
`--check` 只检查不启动。

### 11.3 改了什么

| 文件 | 改动 |
| --- | --- |
| `src/drivers/targets.js` | 新增：GUI 清单（id / 显示名 / 端口 / 页面匹配 / exe / 进程名） |
| `bin/gui-launch.mjs` | 新增：带调试端口冷启动某一份 GUI |
| `src/llm/adapter.js` | 支持多 GUI：一份 GUI 一个模型 id、一个串行闸门；会话键 `guiId::sessionId` |
| `llm.js` | 按 config `targets` 建多个 `createChatGui`，模型选择器各一条 |
| `src/drivers/index.js` | 通道 `gui` 名可以是任意 target id（ch-02 → workbuddy-ai） |
| `bin/agent-acp.mjs` | 新增 `--gui`，两份各自一条「本地 Agent」登记 |
| `bin/install-dsbot-agent.mjs` | 默认登记两条，`--only` 可只装一份 |
| `cordis.patch.yml` | `targets: [workbuddy, workbuddy-ai]`；team.channels 增加 `ch-02` |

### 11.4 语义

- **模型 id = GUI id**：给 Bot 选「WorkBuddy AI（Agent GUI）」，它就只跟 9223 那个窗口打交道。
- **上下文按 GUI 分开**：同一个 Bot 在 A 里说过的话，B 里不知道（键带 GUI 前缀）；
  老映射没带前缀的，只有默认那份 GUI 会沿用，不会让两个 Bot 抢同一张卡。
- **并发**：写锁按 GUI 分；两个窗口可以同时干活，同一个窗口仍然串行。

### 11.5 验证（真机）

- `node bin/gui-launch.mjs --gui workbuddy-ai` → 9223 就绪；`--check --gui workbuddy` → 明确报"没开"。
- `ACP_ARGS='--gui workbuddy-ai' node test/live-acp.mjs` → 握手、新建会话、一问一答
  `"ACP 通道已通。"`、`end_turn`。
- `CHAT_PORT=9223 node test/live-two-bots.mjs` → A 记青柠、B 回答"不知道"，两张卡标题各自落盘。
- 离线：`llm-adapter-test`（多 GUI 模型目录/会话分家/并行）、`llm-entry-test`（配置行 + 两条通道）、
  `config-schema-test` 全通过。

## 12. 接入第三份 GUI：Trae CN（2026-12-06）

### 12.1 为什么不能复用 WorkBuddy 的驱动

`C:\Users\99342\AppData\Local\Programs\Trae CN\Trae CN.exe`（TraeCN 1.107.1 / Electron 39 /
Chrome 142）是 VS Code 系的 AI IDE，页面 title 是 `TRAE CN - Agent`，界面是"任务 + 计划条目"，
和 WorkBuddy 的聊天气泡毫无相似之处。选择器、回答结构、会话模型全不一样，只能另写一驱动
（`src/drivers/trae-chat.js`），对外接口保持 `read / ask / newConversation / openConversation` 不变。

### 12.2 摸出来的桩

| 用途 | 选择器 |
| --- | --- |
| 输入框 | `[contenteditable="true"].chat-input-v2-input-box-editable`（必须 `Input.insertText`） |
| 发送 | `button.chat-input-v2-send-button` |
| 新建任务 | `button[aria-label="新建任务"]` |
| 任务行 | `.taskItem`（标题 `.taskText`，选中态含 `taskItemSelected`） |
| 一轮消息 | `.turn` |
| 运行中 | `[data-item-type="task:tail"]`（界面上是"思考中"） |
| 回答 | `[data-item-type="plan-item:toolcall"][data-toolcall-type="finish"]` 里的 `.markdown-renderer` |
| 排队提醒 | `[data-item-type="agent:notification"]` |
| 模型 | `.core-model-select-trigger` → `.core-model-select-model-item`（虚拟滚动） |

回答只认 `finish` 那条完成卡：中间还有一排 `plan-item` 是工具调用，不能当成正文。

### 12.3 模型：为什么不用免费的

免费模型 `Kuka-T` 常年排队，实测直接弹"当前模型请求量较高，你目前排在 4280 位"。
改用 `DeepSeek-V4.1-Flash`（0.06x 折扣），一次问答 3–5 秒，稳定不排队；
代价是每轮消耗账户积分（界面上显示剩余 1,38x 免费额度）。驱动只在当前模型不是它时才去点下拉，
不会每轮都动。

模型下拉是虚拟滚动：只按坐标点会点到窗口外，必须先 `scrollIntoView({block:'center'})` 再重新取
`getBoundingClientRect` 点一次 —— 这是实测唯一可靠的点法。

### 12.4 最大的坑：窗口不可见时列表不渲染（不是发送失败）

现象：首轮问答正常，之后每次 `ask()` 都"插入成功、点发送成功"，但 Trae 不产生新的 `.turn`，
任务列表里冒出一个空标题任务，界面停在旧任务上空白一片，最后只能返回兜底文案。

排查过程（都是真机做的）：

1. CLI 单独跑 `initialize` 正常，`agentInfo.name = "Trae CN"`，说明 ACP 层没问题；
2. 手工用 CDP 点输入框、`insertText`、点发送 —— 同样"没反应"；
3. 换 `Emulation.setDeviceMetricsOverride` 强制视口尺寸 —— 依旧 0 条；
4. 把 Trae 窗口 `SetForegroundWindow` 提到前台再看 —— 内容全在，连之前"失败"那几轮的回答都在，
   账户积分也确实扣了。

结论：**Trae 的会话列表是虚拟列表，`document.visibilityState === 'hidden'`（窗口最小化/被遮挡）时
高度算成 0，一条都不挂载**。消息早已发出、模型早已答完，只是读不到。

改法（`src/drivers/win-focus.js` + `trae-chat.js` 的 `ensureVisible()`）：

- `ask()` 一进来先看 `visibilityState`，不是 `visible` 就调 Windows API 把窗口恢复出来，
  等到 `visible` 再投递；
- 投递后 8 秒还没出现新 `.turn` 且窗口又不可见了，再恢复一次。

**不抢焦点**：第一版用的是 `ShowWindow(SW_RESTORE) + SetForegroundWindow`，能用但每轮都
把用户的窗口切走，很烦。改成 `SW_SHOWNOACTIVATE`（常量 4，只恢复尺寸、不激活）后，
实测"Trae 最小化 → 跑完整一轮 ACP → 前台始终停在用户原来的 Chrome 上"，回答照常拿到。
`SetForegroundWindow` 只在恢复后仍读不到（极少见，例如被全屏窗口压着）时才作为兜底。

**启动参数**（`targets.js` 的 `args`，`gui-launch` 会带上）：
`--disable-backgrounding-occluded-windows`、`--disable-renderer-backgrounding`、
`--disable-background-timer-throttling`、`--disable-features=CalculateNativeWinOcclusion`。
作用是被其它窗口盖住时不再被判成 `hidden`，省掉一次"恢复"；最小化仍然会是 `hidden`
（这是 Chromium 的 Page Visibility 规定，改不掉），所以 `ensureVisible()` 还是必须留着。

**顺带修的**：Trae 的页面标题会变成当前任务名，按 `TRAE` 匹配 target 会连不上；
`connectPage` 改成"标题或 URL 包含"匹配、支持数组/正则，且启动瞬间 target 未注册时会重试。

### 12.5 改了什么

| 文件 | 改动 |
| --- | --- |
| `src/drivers/targets.js` | 新增 `trae` 目标（9224 / `TRAE` / 进程 `Trae CN` / `driver: trae-chat`） |
| `src/drivers/trae-chat.js` | 新增：Trae 驱动（含 `ensureModel` / `ensureVisible`） |
| `src/drivers/chat-factory.js` | 按 target 的 `driver` 字段选 `workbuddy-chat` / `trae-chat` |
| `src/drivers/win-focus.js` | 新增：把指定进程的主窗口恢复并提到前台 |
| `bin/gui-launch.mjs` | `--check` 不带 `--gui` 时三份一起体检 |
| `bin/install-dsbot-agent.mjs` | `ENTRIES` 三条 |
| `cordis.patch.yml` | `targets: [workbuddy, workbuddy-ai, trae]` |
| `ds-bot/client.js` 补丁 | 分组判定扩到 `/workbuddy|agent gui|trae/i` + `/agent-workbuddy|agent-trae/` |

### 12.6 验证（真机）

- `node bin/gui-launch.mjs --check` → WorkBuddy ● / WorkBuddy AI ● / Trae CN ●（三个端口都在）
- `node test/probe-trae-ask.mjs` → `{"text":"Trae 驱动自检通过。"}`，5.8 秒
- `ACP_ARGS='--gui trae' node test/live-acp.mjs` → 握手 `Trae CN`、新会话、`"ACP 通道已通。"`、`end_turn`
- 同会话两轮 → 第二轮答"你上一句说：「只回一句话：第一轮。不要写文件。」"，上下文没串
- `bin/agent-gui.cmd --gui trae`（也就是 ds-bot 登记的那条命令）→ `initialize` 正常返回
- 离线：`trae-test` / `llm-adapter-test` / `reply-extract-test` / `match-card-test` /
  `config-schema-test` / `llm-entry-test` / `host-smoke` 全绿

### 12.7 登记与重启

`state.json` 的 `localAgents.custom` 现在是三条（WorkBuddy GUI / WorkBuddy AI GUI / Trae CN），
DSH 未退出时拒绝写入，所以顺序是：退出 DSH → `node bin/install-dsbot-agent.mjs` → 启动 DSH。
`targets` 里新增的 `trae` 也要重启 DSH 才会出现在模型选择器里。

## 13. 全机盘点与本轮新增四份 GUI（2026-12-06）

### 13.1 本机哪些 GUI 能接（逐份冷启动带 `--remote-debugging-port` 实测）

**已接入并真机跑通（8 份）**

| GUI | 端口 | 模型 id | 真机 |
| --- | --- | --- | --- |
| WorkBuddy | 9222 | `workbuddy` | 跑通 |
| WorkBuddy AI | 9223 | `workbuddy-ai` | 跑通 |
| Trae CN | 9224 | `trae` | 跑通 |
| Qoder CN | 9225 | `qoder` | 跑通 |
| TRAE 国际版 | 9226 | `trae-intl` | 已接入，账号受限（回复「该设备绑定的账户数量已达上限」） |
| ZCode | 9227 | `zcode` | 已接入，账号无可用模型，且会掉到登录页 |
| 妙手 | 9228 | `miaoshou` | 跑通（ACP 端到端回「团队已就绪」） |
| StepCode | 9229 | `stepcode` | 跑通（ACP 端到端回「团队已就绪」） |

**还能接、本轮没接**：CodeBuddy CN / CodeBuddy 国际（VS Code 内核）、Antigravity（主页面 `https://127.0.0.1:61081/`）、
Croli（停在 `croli-app://app/login` 登录页）、quickwork（AWS Quick）。

**接不了**：TeleAgent —— 打包版启动代码主动删掉 `--remote-debugging-port`/`inspect` 开关，
还有每 5 秒查 `node:inspector` 的反调试（触发即 exit），UIA 只可读不可写；Grok Build（Cursor 内核）14 秒内端口起不来。

**不建议接**：Copilot（WebView2 套壳，无独立 CDP）、千问、豆包、商汤小浣熊、OKZ、Ollama、Magpie。

### 13.2 新增四份的驱动要点

- **TRAE 国际版**：复用 `trae-chat.js`，只换选择器（`TRAE_SOLO_SELECTORS.answer = '.turn__agent-message'`），
  `match` 收紧到 `['solo/solo','workbench.html']`（同端口有 `floatingButton.html` 悬浮球页）。
- **ZCode**：`zcode-chat.js`。发送 `button[aria-label="发送"]`、新建 `button[aria-label="新建任务"]`、
  账号读左下角按钮 aria；检测到「当前没有可用模型」直接抛 `NO_MODEL`，检测到登录页文案判未登录。
- **妙手**：`miaoshou-chat.js`。两个同名 `.catpaw-editor__content` 取视口内那个；发送键按 aria 切换
  「发送 → 请输入内容后再发送 → 停止」；账号取左下角最长叶子文本。
- **StepCode**：`stepcode-chat.js`。`.prompt-editor` 输入、`button.send-button` 发送、
  `.conversation-turn` 计数、`article.message.assistant .message-body` 取答、`button.au-trigger` 读「账号：已登录」。

### 13.3 接线与验证

- `cordis.patch.yml` targets 八条；`model-catalog.js` 兜底清单补四份；`chat-factory.js` 注册 `zcode-chat`/`stepcode-chat`
  并支持 `driverOptions.sel`；`install-dsbot-agent.mjs` ENTRIES 八条；`patch-dsbot-ui.mjs` 新增补丁 F 放宽归组正则。
- 单测：`node test/four-gui-test.mjs` → 10 组断言全通过。
- ACP 握手：四份都能 `initialize` + `session/new`（TRAE 26 个模型 / 妙手 15 个 / StepCode 1 个 / ZCode 0 个）。
- ACP 端到端：妙手、StepCode 各回一句「团队已就绪」。
- 状态口 `45231/status` 八条都在，ZCode 掉登录页时正确显示「未登录」。

## 14. 千问办公（QwenWorkCN）也能接（2026-12-06 实测修正）

早先盘点把「千问」判成"不建议"是错的：那只是看到名字没实测。这次带 `--remote-debugging-port=9230` 冷启动，
调试口正常打开（Electron 38.8.6 / Chrome 140），CDP 可控，界面也能正常答题。

- exe：`C:\Program Files\QwenWorkCN\2.4.4-26120201\QwenWorkCN.exe`（**在版本号子目录里**，根目录的 Launcher.exe 只是引导器）
- 页面：`file:///C:/Program%20Files/QwenWorkCN/2.4.4-26120201/resources/app.asar/out/renderer/index.html`
- 驱动：`src/drivers/qwenwork-chat.js`，模型 id `qwenwork`，端口 9230
- 关键选择器：输入 `[contenteditable="true"]`（按最宽挑）、发送 `button[aria-label="发送消息"]`、
  运行中 `button[aria-label="停止生成"]`、回答 `[class*="session-turn-reply"]`、任务行 `aria-label` 即标题
- 模型菜单：底部 aria-label 即模型名的按钮 → `z-[54]` 浮层；条目是「名字 + 备注 + 速度档位」，**没有倍率**
- 真机：直投「千问通道已通」→ 原样回；走 ACP 投「千问已接入」→ 回「千问已接入」，上报 15 个模型
- 接线：targets 九条、兜底模型清单、ENTRIES 九条、界面补丁 G（`qwenwork|千问` 归组）
- 单测：`node test/qwenwork-test.mjs` 6 组断言全通过

## 15. 图标（2026-12-06）

- `bin/build-icons.ps1` 从各 GUI 安装目录抠图标（png → ico → exe 内嵌 256px），输出 `$DSH_HOME/agent-team/icons/<id>.png`
- 状态口新增 `GET /icon/<id>.png`
- 界面补丁 H：`AgentLogo` 按 route 认 GUI → fetch 成 data URL 再渲染（`dsh-app://` 里直接挂 http 图片会被拒）
- 换机器/升级 GUI 后重跑：`pwsh -File bin/build-icons.ps1 -Force`

## 16. Loomy（讯飞）接入（2026-12-06）

- 端口 9231，驱动 `src/drivers/loomy-chat.js`，选择器与坑见总纲 §3.16
- 模型带倍率（0.50x–2.00x），名字含空格，单独解析（`parseLoomyModel`）
- 界面补丁 I 把 `loomy` 归进「Agent GUI」；图标取 `resources\app\resources\icons\loomy-macos.png`（512px）
- 验证：`node test/loomy-test.mjs`、`node test/live-acp-loomy.mjs`

## 17. 商汤小浣熊接入（2026-12-06）

- 端口 9232，驱动 `src/drivers/raccoon-chat.js`，选择器与坑见总纲 §3.17
- 模型菜单两级：底部模型键 → 浮层里那行模型名 → 才出列表；列表无倍率
- 界面补丁 J 把 `raccoon` / `小浣熊` 归进「Agent GUI」；图标取 `resources\assets\icon.ico`
- 验证：`node test/raccoon-test.mjs`、`node test/live-acp-raccoon.mjs`

## 18. 千问 GO（QianwenApp）接入（2026-12-06）

- 安装：`C:\Program Files\QianwenApp`，主程序 `qianwen.exe`（阿里自家 Chromium 壳，Browser Chrome/144.0.7559.86，产品版本 5.4.0.318）；目录里有 `SecurityGuardSDK64.dll`、`anti_piracy_sdk.dll` 等安全件，但**没有**删调试开关
- 端口 9233，`match` 只认 `qianwen.com/chat`（同端口还有 launcher 页、`chrome://ai-desktop-plugin/*`、`uccd://qwen.voice-agent/*`）
- 页面是网页版工作台 `https://www.qianwen.com/chat/workbench`，驱动 `src/drivers/qianwengo-chat.js`
- 选择器全用 `data-*`：输入 `div[data-slate-editor="true"]`（Slate，不是 textarea）、发送 `button[data-workbench-primary-action="true"]`（空闲 aria-label=「发送消息」，空内容 disabled）、回答 `div[data-role="assistant"][data-message-id]`、任务行 `div[data-task-id]`、新建任务 `button[aria-label="新建任务"]`
- 模型列表：底部工具条上 aria-label 就是模型名的按钮 → `[role="dialog"]`（判据 innerText 含「添加自定义模型」）；实测 7 个：高级 0.5x / 标准 0.3x / 极速 0.1x / Qwen4-Max（新）/ Qwen3.8-Max / Qwen3.8-Flash / DeepSeek-V4.1-Flash。复用共用 `parseModelLabel`，不需要专用解析器
- 两个坑：① 模型浮层上一轮没收干净时再点反而关掉 → `openModelMenu` 开头先 `menuOpen()` 早退，`listModels` 从 0 个变 7 个；② 窗口 `visibilityState=hidden` 时点发送会被吞（输入框留字、没发出去）→ `ask()` 发送后核对（输入框清空 / turnCount+userCount 增加 / running），没生效就补点一次、再不行按回车兜底
- 接线：`GUI_TARGETS` 第 12 条、`chat-factory` 注册 `qianwengo-chat`、兜底模型清单 7 条、`cordis.patch.yml` targets 加 `qianwengo`、`ENTRIES` 12 条、界面补丁 K（`qianwengo|千问GO` 归组）、图标取 `5.4.0.318\qianwen.ico`
- 验证：`node test/qianwengo-test.mjs`（7 组断言）、`node test/live-acp-qianwengo.mjs`（ACP 端到端回「千问已接入」，上报 7 个模型）；DSH 列表里该行显示绿点 + 账号 `Qwen4217`

## 19. ACP 入口改用通用名（2026-12-06）

- `bin/workbuddy-gui.cmd` → **`bin/agent-gui.cmd`**：它是全部 GUI 的 ACP 壳，真正参数是 `--gui <id>`，旧名只提 WorkBuddy 容易误解
- `bin/workbuddy-acp.mjs` → **`bin/agent-acp.mjs`**：ACP 服务端入口。全仓 9 处 `spawn` 路径 + 文档同步改；该文件没有被任何地方 `import`，所以没有 export 名要改
- 环境变量改为优先 `AGENT_GUI_GUI / AGENT_GUI_PORT / AGENT_GUI_MATCH`，旧 `WORKBUDDY_*` 保留回退
- installer 的幂等判断原来是「命令全路径完全相等」，改名后会把 11 份当成没登记、重复插成 22 条（已实际踩到）。现改为按 `--gui` 参数认条目、命令只校验「是不是本 bin 目录下的 `*.cmd`」，命中时连 `command` 字段一起刷新
- 注意：没有留旧名转发桩，外部机器上手工登记的老条目要跟着改

## 20. TeleAgent 结论：暂不接入（2026-12-06 实测）

- 安装 `C:\Program Files\TeleAgent`，版本 3.1.1，`resources\app.asar` 约 1 GB
- 在 asar 里扫到打包版主动删调试开关：`if (app.isPackaged) for (const t of [...]) app.commandLine.removeSwitch(t)`，白名单头四条就是 `remote-debugging-port` / `inspect` / `inspect-brk` / `inspect-port`（全文 `removeSwitch` 98 处）→ 安装版一定删掉，冷启动也救不回来；实测带 `--remote-debugging-port=9233` 启动 24 秒内**零监听口**
- 旁路也不通：随包的 Go 运行时 `TeleAgent.exe`（49MB，`runtimes\super-agent-code\bin`）无参数进 TUI，`--help`/`run`/`exec`/`mcp`/`serve`/`acp` 全是 `unknown command`；本地 hertz 服务 `/health` 200，其余全 401 `local_auth_missing`，token 由 `local-auth-session` / `ipc-auth` 在进程内下发
- 要接等于逆向私有鉴权协议 + 专用 ACP 桥，工作量比前面任何一份都高一个量级，建议先不接

## 21. MiniMax Code 接入（2026-12-06）

- 安装：`C:\Users\99342\AppData\Local\Programs\MiniMax Code`，`MiniMax Code.exe` 是 Electron（Chromium 148）；asar 里**没有**删调试开关的代码（`remote-debugging-port` 零命中），冷启动带 `--remote-debugging-port=9234` 2 秒内就能连
- 端口 9234，页面就一条 target：`app://./archon`（本地 SPA，不是网页版）
- 选择器全用 `data-testid`：输入 `div[data-testid="message-textarea"]`（tiptap / ProseMirror）、发送 `button[data-testid="send-button"]`（空闲 aria-label「发送消息」）、消息 `div[data-testid="message-item"]`、用户 `[data-testid="user-message-text"]`、助手正文 `.matrix-markdown.message-content`、任务行 `button.mavis-sidebar-item`、新任务 `button[aria-label="新建任务"]`、账号 `[data-testid="sidebar-user-menu-trigger"]`
- 运行中：发送键直接卸载（aria-label 读不到），最后一条回答挂「思考中… / 处理中… / 统筹中… / 完善中…」；完成：最后一条恢复时间戳（22:51）且这些词消失
- 模型菜单两层：输入框上 `[data-testid="model-selector-trigger"]` 打开卡片，再点 `[data-testid="model-menu-card-header"]` 展开 `[data-testid="model-menu-card-models"]` 里的 `.mavis-menu-item`。实测 3 款：M4（升级）/ M3.1-Flash / M3，都不带倍率；item 的 innerText 会把 sr-only 的逐字朗读带出来（「M4 M 4 升级」），只取第一个词
- 两个坑：① 模型卡片开着时再点触发器是「关掉」，所以先用 `aria-expanded` 判断状态；② `M3` 是 `M3.1-Flash` 的前缀，`ensureModel` 不能 `includes`，要精确比
- 接线：`GUI_TARGETS` 第 13 条、`chat-factory` 注册 `minimax-chat`、兜底模型 3 条、`cordis.patch.yml` targets 加 `minimax`、`ENTRIES` 13 条、界面补丁 L（`minimax` 归组）、图标取 `uninstallerIcon.ico`
- 验证：`node test/minimax-test.mjs`（6 组断言）、`node test/live-acp-minimax.mjs`（ACP 端到端回「MiniMax已接入」，上报 3 个模型）；直投 5.8 秒回「MiniMax已通」

## 22. OrcaTerm 接入（2026-12-06）

- 安装：`C:\Users\99342\AppData\Local\OrcaTerm`，只有 `OrcaTerm.exe`（39MB）、`uninstall.exe` 和 `_up_\assets\powershell\powershell-integration.ps1`，**没有 app.asar**；版本 1.6.13，产品名 `orcaterm-desktop`
- 技术栈不是 Electron：exe 里命中 `tauri` 283 处、`WebView2` 15 处、`wry` 24 处、`remote-debugging` **0 处** → 命令行传 `--remote-debugging-port` 无效
- 唯一开法：进程环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9235`。已开的实例改不了，必须先 `taskkill OrcaTerm.exe` 再冷启动；实测 t+2s `/json/version` 就返回 `Edg/158.0.4370.61`，通信协议与 Chrome 一样
- `/json/list` 里有两条 page：主窗口「腾讯云 OrcaTerm」`http://tauri.localhost/`，还有 `dynamic-island.html`（灵动岛悬浮窗）。后者的 URL 也含 `tauri.localhost/`，`match` 必须写成正则 `/tauri\.localhost\/$/`，否则会连到悬浮窗页上（`read` 全空）
- 要驱动的是右侧「OrcaTerm Agent」面板（点右上角「OrcaTerm AI」或起始页 `li.orcaterm-start-page__item` 打开）：输入 `.chat-ui-sender [data-slate-editor="true"]`（Slate）、发送 `button.chat-ui-sender-btn-send`（空内容挂 `is-disabled`）、用户 `.orcaterm-user-prompt__text`、助手 `.agent-msg--assistant`（正文 `.agent-msg__bubble .chat-streaming-markdown`）、状态 `.orcaterm-task-execution-status__label`（「深度思考中…」→「任务已完成」）
- 会话：行 `.orcaterm-conversation-item`、标题 `.orcaterm-conversation-item__title`、选中类 `agent-menu-item--active`、新会话 `.orcaterm-left-pane__new-chat`
- 模型：标签 `.orcaterm-model-selector__trigger-label`，触发器 `.orcaterm-model-selector__trigger`，下拉项 `.orcaterm-model-switcher__item`（免费徽标 `.orcaterm-model-switcher__tag.is-free` 文案「限时免费」）。实测 9 款：Hy4 / Hy4-flash / Kimi-K3 / GLM-5.3-Flash / GLM-5.3 / GLM-5.2 / DeepSeek-V4.1-Flash / DeepSeek-V4-Flash / Deepseek-V4-Pro，**全部挂「限时免费」**，部分带「新」「即将下线」；另有「添加模型」
- 三个坑：
  1. **Escape 会关掉整个 Agent 面板**（不是收下拉）→ `closeModelMenu` 只能再点一次触发器
  2. 左侧连接管理/会话栏被起始页遮罩盖着，`Input.dispatchMouseEvent` 按坐标点会打在遮罩上（`elementFromPoint` 返回 `orcaterm-start-page`）→ 新会话、切会话一律走 `el.click()`
  3. 会话正文加载比选中态慢一拍 → `openConversation` 确认选中后再等 1 秒
- 接线：`GUI_TARGETS` 第 14 条（带 `env` 字段，`bin/gui-launch.mjs` 透传）、`chat-factory` 注册 `orcaterm-chat`、兜底模型 9 条（全按免费算）、`cordis.patch.yml` targets 加 `orca`、`ENTRIES` 14 条、界面补丁 M（`orca` 归组）、图标从 `OrcaTerm.exe` 抽（安装目录里没有 png/ico）
- 验证：`node test/orcaterm-test.mjs`（6 组断言，含「match 不能命中 dynamic-island 页」）、`node test/live-acp-orcaterm.mjs`（ACP 端到端回「Orca已接入」，上报 9 个模型全带「· 免费」）；直投 5.4 秒回「接入好」，DSH 列表该行显示图标 + 绿点「已登录」
- 安全：它和别的 GUI 不同，是**运维执行型** Agent，会真的在终端里执行命令，默认权限模式「请求批准」。驱动只投递、只读答案，不代点批准；投递的指令写成不需要批准的任务（例：只回复几个字）


## 23. 豆包工作 接入（2026-12-07）

- 安装：`C:\Users\99342\AppData\Local\Doubao\Application`，Doubao 2.38.20，Electron（Chromium 147.0.7727.149）；app 目录下没有 app.asar，主程序与业务逻辑在 `app\Doubao.dll`（336MB）
- **不能动主窗口**：豆包是用户日常在用、办公模式也跑在里面的主应用（这个 agent 本身就住在豆包里）。按进程名 taskkill 会连主窗口一起关掉，所以：
  - 驱动用单独一份配置目录另起实例：`--remote-debugging-port=9236 --user-data-dir=C:\Users\99342\.dsh\agent-team\doubao-profile`
  - 换 user-data-dir 就不吃单实例锁，多开实测可行；主窗口 18 个进程完全不受影响
  - 实测两份实例同名共存，主窗口命令行里没有 `doubao-profile` 片段，`targets.killBy = 'doubao-profile'` 让 `gui-launch` 只挑着杀
- 调试口：`remote-debugging-port` 在 exe/dll 里都在 Chromium 开关表里，无 `removeSwitch`，实测冷启动 6 秒内 `/json/version` 返回 `Chrome/147.0.7727.149`
- 页面三条：`doubao-background/`、`doubao-launcher/chat?viewId=101`、`doubao-chat/chat`，`match` 只认 `doubao-chat/chat`
- 必须带 `--disable-features=CalculateNativeWinOcclusion`（外加三条 `--disable-*background*`）：被别的窗口盖住时页面被判 hidden，Radix 的模型下拉不挂载内容，`el.click()` 也点不开；带了参数后页面恒为 visible
- 界面：Tailwind + tiptap/ProseMirror。选择器：
  - 输入 `.guidance-input-editor-wrapper .tiptap.ProseMirror`；发送 `button[aria-label="发送"]`（空内容禁用）
  - 消息 `[data-testid="union_message"]`，角色 `[data-message-role]` = user / assistant；用户正文 `[data-testid="message_content"]`，助手正文 `[data-testid="message_text_content"]`（带 `data-streaming="true|false"`）
  - 会话行 `a[class*="conversation-item"]`，选中态 `e2e-test-active`；新对话 `[class*="sidebar_nav_item"]` 里文案以「新对话」开头那个
  - 模型 `[data-testid="chat_input_action_model"]`，菜单 `[role="menu"]` 里的 `[role="menuitem"]`
  - 账号：左下角「Mine / 免费体验」
- 三个坑：
  1. 新配置首启弹「手机控制电脑」引导层（`fixed inset-0 bg-dbx-bg-mask` + dialog），遮罩盖住整页，所有坐标点击落空 → 点 dialog 右上角关掉（Esc 关不掉）
  2. 侧栏类名是 `group/sidebar_nav_item`（带斜杠），`.sidebar_nav_item` 选不中，只能 `[class*="sidebar_nav_item"]`
  3. Radix 每次打开会留一个 0 尺寸的空壳 `[role="menu"]`，取菜单项要挑有尺寸且有 menuitem 的那个
- 模型 18 档（含「自动」）：自动 / 豆包 2.1 Lite 0.01x / 豆包 2.1 Pro 0.65x / DeepSeek V4.1 Flash 0.01x / GLM 5.4 0.80x / Qwen 4 Max 0.47x / Kimi K3.1 Pro 0.95x / Kimi K3.1 Pro 高速 1.44x / Kimi K3 1.48x / GLM 5.3 0.80x / GLM 5.3 Flash 0.08x / DeepSeek V4 Pro 0.46x / Qwen 3.8 Max 0.74x / Qwen 3.8 Flash 0.05x / MiniMax M4 0.38x / Step 5 0.38x / MiMo V2.6 Pro 0.07x / MiMo V2.6 Flash 0.03x
  - 「自动」挂「小额免费」，按免费算；其余照抄倍率
  - 「豆包 2.1 Pro」在免费体验账号上点了会弹套餐弹层、模型不切换，驱动关掉弹层并返回 false
- 验证：`node test/doubao-test.mjs`（8 组断言，含「killBy 不能误杀主窗口」「match 不认 background 页」）、`node test/live-acp-doubao.mjs`（ACP 端到端回「豆包已接入」，上报 18 个模型带倍率）；直投 6.5 秒回「豆包工通」；DSH 列表该行显示豆包头像 + 绿点「Mine · 免费体验」
- 登录：独立配置首次启动按设备自动登录，实测直接带上了账号；万一落到登录页，在那个独立窗口扫码一次，配置目录会记住
