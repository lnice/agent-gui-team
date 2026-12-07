# agent-gui-team 整体缺陷审查报告

- 审查对象：`C:\Enter\dsh-plugins\agent-gui-team`（DSH 插件，16 份 GUI 接入 + 3 个工具 + LLM 路由 + ACP 入口）
- 审查方式：open-code-review delegation 模式（`ocr delegate preview` 圈定范围与规则，宿主模型逐文件读代码）
- 范围：`51cada7..HEAD` 的可审文件 69 个，另补审 range 起点之前就存在、仍在生产路径上的 `src/core/*`、`src/host.js`、`client.js`、`plugin.js`
- 规则组：js/mjs（死码、重复、硬编码、禁 `var`/`==`、嵌套三元、async 规范、XSS、敏感信息）、ps1（注入、参数校验、错误处理、幂等）、yml（key 拼写）
- 结论：静态规范面很干净（`src/**` 无 `==`/`!=`、无 `var`、仅 1 处空 catch）。缺陷集中在**时序/错误处理/契约一致性**，且有一组高度重复的驱动模板问题。

---

## 一、High

### H1. 13 份驱动的等待循环超时后"静默返回"，上层当成正常回答

- path: `src/drivers/doubao-chat.js`（同型见 loomy / miaoshou / minimax / orcaterm / qianwengo / qoder / qwenwork / raccoon / stepcode / trae / zcode）
- start_line: 406，end_line: 435
- category: bug，severity: high

每份驱动的 `ask()` 都是：

```js
const deadline = Date.now() + cfg.replyTimeoutMs   // doubao:406
while (Date.now() < deadline) { ... break ... }    // doubao:407
const end = await read()
return { text: cleanXxxReply(end.answer || answer) || '（豆包工作没有返回文字…）' }  // doubao:431
```

循环因超时退出时**不抛错**，直接把半截或空文本当结果返回。回退文案逐个确认：

| 驱动 | deadline 行 | 回退文案行 |
|---|---|---|
| doubao-chat.js | 406 | 431 |
| loomy-chat.js | 354 | 374 |
| miaoshou-chat.js | 330 | 352 |
| minimax-chat.js | 384 | 404 |
| orcaterm-chat.js | 381 | 400 |
| qianwengo-chat.js | 341 | 361 |
| qoder-chat.js | 331 | 361 |
| qwenwork-chat.js | 304 | 324 |
| raccoon-chat.js | 310 | 330 |
| stepcode-chat.js | 226 | 248 |
| trae-chat.js | 434 | 472 |
| zcode-chat.js | 226 | 240 |
| workbuddy-chat.js | 521 | **547 抛 `GUI_TIMEOUT`**（唯一正确做法） |

调用方 `src/acp/server.js:152-169` 拿到 `res.text` 后按正常回答流式下发并回 `stopReason: 'end_turn'`；`text` 为空时一个字都不发，于是 ds-bot 里那一轮显示成"（XX 没有返回文字）"的模型回答，**任务被判完成**。

- 影响：GUI 卡住、长任务超时（10~25 分钟）时，用户在 Bot 里看到的是"模型说没返回文字"，而不是"超时失败"；自动流水线会继续往下游传。
- 复现：把某份 GUI 打开但让它停在一个已发送未返回的状态，或用 `cfg.replyTimeoutMs` 调小后投递一条长任务。
- 建议：统一改成循环结束 `if (!finished) throw { code: 'GUI_TIMEOUT' }`，与 `workbuddy-chat.js:547` 对齐；`GUI_TIMEOUT` 在 `server.js` 里映射成 `stopReason: 'refusal'` 或明确的失败原因。

### H2（遗留，上轮已报，未修）`bin/gui-launch.mjs` 的 `spawn` 没有 error 处理

- path: `bin/gui-launch.mjs`
- start_line: 106，end_line: 110
- category: bug，severity: high

```js
spawn(target.exe, [...debugArgs(target), ...(target.args ?? [])], { detached: true, stdio: 'ignore', env: {...} }).unref()
```

没有 `.on('error')`。实测 Marvis 需要提权启动，`spawn` 立刻抛 `EACCES`，因为是 unhandled `error` 事件，整个脚本带栈退出（`gui-launch.mjs` 是为 16 份 GUI 服务的统一入口，任何一份 exe 路径不对、被 UAC 拦、被杀软挡都会走到这里）。

- 建议：`const child = spawn(...); child.on('error', e => { console.error(...); process.exit(1) })`，并在 60 秒等待循环里提前感知失败。

### H3（复查新增）连接被永久缓存且没有失效检测，GUI 重启一次长驻进程就永久坏掉

- path: `src/drivers/doubao-chat.js`（14 份驱动同型）、`src/drivers/cdp.js`
- start_line: 165，end_line: 173（cdp.js:68-121）
- category: bug，severity: high

每份驱动的 `ensure()` 都是这个形状（以 doubao 为例）：

```js
let page = null
const ensure = async () => {
  if (page) return page                       // :168  只要缓存过就直接用
  await waitForPort(cfg.port, 15_000).catch(() => null)
  page = await connectPage({ port: cfg.port, match: cfg.match })
  if (!page) throw ...('找不到豆包工作的页面 target')
  return page
}
```

`page` 只在 `close()` 里清空（doubao:465、loomy:401、miaoshou:386、minimax:431、orcaterm:431、qianwengo:390、qoder:418、qwenwork:356、raccoon:355、stepcode:279、trae:507、workbuddy-chat:598、zcode:270），**没有任何"这条连接还活着吗"的判断**。

而 `cdp.js` 只处理 `ws.onmessage`（78）与连接阶段的超时（97-99），没有 `ws.onclose` / `ws.onerror`：`pending` 不会被拒绝、不会被清理。

两者叠加的后果：`llm.js` 与 `agent-acp.mjs` 都是长驻进程。用户关掉某份 GUI 再打开（日常动作，尤其 16 份同时接），驱动手里的 ws 已经死了但 `page` 仍非空 —— 之后每一轮、每一次 `evaluate` 都走"发出去 → 等 30 秒超时 → 抛 CDP 命令超时"，一个 `ask` 里有 5~10 次 DOM 读，单轮白等几分钟，且**永远不会自愈**，只能重启 DSH。

- 复现：接一个 GUI → 建一个 Bot 对话正常 → 关掉那个 GUI 窗口 → 再开 → 同一 Bot 继续问，全程超时。
- 修复见「复查后的修改方案」第 4 条。

---

## 二、Medium

### M1. `ask()` 的 `timeoutMs` 参数在 13 / 14 份驱动里被丢弃

- path: `src/llm/adapter.js`（同型见 `src/acp/server.js`）
- start_line: 142，end_line: 142（server.js:152）
- category: bug，severity: medium

上层都有明确意图把超时传下去：

- `src/llm/adapter.js:142` → `g.ask(prompt, { signal: options?.signal, timeoutMs: replyTimeoutMs })`
- `src/acp/server.js:152` → `chat.ask(outText, { signal, timeoutMs: 10 * 60_000 })`

但驱动的签名是 `async function ask(prompt, { signal } = {})`（doubao:347、loomy:291、miaoshou:294、minimax:325、orcaterm:324、qianwengo:281、qoder:281、qwenwork:260、raccoon:266、stepcode:184、trae:387、workbuddy-chat:467、zcode:191），`timeoutMs` 从未被解构；只有 `marvis-chat.js:224` 用了它。

实际超时于是由各驱动内部常量决定：`cfg.replyTimeoutMs` 为 10 分钟（marvis/qoder/trae/workbuddy/zcode）、20 分钟（doubao/miaoshou/minimax/orcaterm/qianwengo/qwenwork/raccoon/stepcode）、25 分钟（loomy）。ACP 层"每轮最多 10 分钟"的承诺是假的；想按任务调整超时的调用方也调不动。

- 建议：`ask(prompt, { signal, timeoutMs = cfg.replyTimeoutMs } = {})` 统一 14 份，循环里用 `timeoutMs`。

### M2. 压缩 / handoff 摘要把助手发言全丢了

- path: `src/llm/adapter.js`
- start_line: 39，end_line: 44
- category: bug，severity: medium

```js
const lines = list.slice(-12).map(m => `${m.role === 'user' ? '用户' : '助手'}：${userTextOf([m]) || ''}`).filter(l => l.length > 4)
```

`userTextOf`（`src/llm/gui-sessions.js:70-82`）只返回 `role === 'user'` 的文本，对助手消息返回 `''`。于是每一行助手发言都变成 `"助手："`（长度 3），被 `filter(l => l.length > 4)` 全部滤掉 —— 摘要里只剩用户台词，助手已经做过的结论、给出的路径、拒绝理由全丢。

- 影响：长会话上下文压缩后，新窗口只看到"用户要求过什么"，看不到"助手已经做到哪"，容易重复劳动或推翻既有结论。
- 复现：构造 6 轮对话调 `digest(messages)`，输出只有"用户："行。
- 建议：加一个通用的 `textOf(m)`（不区分 role，兼容 string / 块数组），`digest` 用它。

### M3. `gui_run` 的 `timeoutMinutes` 参数从未生效

- path: `src/host.js`
- start_line: 169，end_line: 194
- category: bug，severity: medium

参数在 schema 里对外声明（`timeoutMinutes: { type: 'integer', description: '可选，覆盖通道默认超时' }`），但 `execute` 里只把它塞进返回值：`.then(res => ({ ...res, channelId: ch.channelId, timeoutMinutes: args.timeoutMinutes }))`，既没传给 `driver.exec`，也没传给 `withChannel`。真实超时来自通道配置 `maxTaskMinutes`。

- 影响：调用方以为能按任务延长/缩短超时，实际不生效，且没有任何提示。
- 建议：要么把它透传给 `driver.exec`（并在驱动里真正使用），要么从 schema 去掉这个参数。

### M4. `state.json` 损坏会让插件直接起不来

- path: `src/core/store.js`
- start_line: 23，end_line: 23
- category: bug，severity: medium

```js
if (fs.existsSync(L.statePath)) state = JSON.parse(fs.readFileSync(L.statePath, 'utf8'))
```

没有 try。`state.json` 半截写入、手工改坏、磁盘写满后截断，都会让 `openStore` 抛异常 → 插件激活失败，且没有任何恢复路径（同项目的 `gui-sessions.readMap`、`status.readStatus`、`model-catalog.readModelCache` 都是 `try/catch` 返回空表，唯独这里是硬失败）。

- 建议：`try { state = JSON.parse(...) } catch { 备份成 state.json.broken-<ts> 再用 emptyState() 重建 }`。

### M5. ACP 排队中的请求取消不到，也没有排队上限

- path: `src/acp/server.js`
- start_line: 260，end_line: 269
- category: bug，severity: medium

```js
return serial(async () => {
  const controller = new AbortController()   // 261
  live.get(acpId).controller = controller    // 262
  ...
})
```

`controller` 是在**排到自己之后**才建、才挂到 `live` 上的。`onNotification('session/cancel')`（314-317）只 abort 当前 `controller`：

- 请求还在 `serial` 队列里排队时，`live.get(acpId).controller` 是 `null` → 用户点"停止"无效，排队请求照样会执行。
- `serial` 本身只有一条 promise 链，没有队列超时；前一轮若卡在 25 分钟的超时里，后面所有轮次全部堆积，且 ds-bot 侧早就不等了。

- 建议：进入 `serial` 之前就建 controller 并挂上（排队中被 abort 则直接 `return { stopReason: 'cancelled' }`）；给排队加一个 deadline（例如 30 分钟）返回明确错误。

### M6. 会话映射写盘失败会把已经拿到的回答打挂

- path: `src/llm/gui-sessions.js`
- start_line: 36，end_line: 41
- category: bug，severity: medium

`writeMap` 里 `mkdirSync / writeFileSync / renameSync` 全裸。调用点 `src/acp/server.js:160` 在 `chat.ask` 成功之后、流式下发之前：

```js
if (res.conversationLabel) sessions.set(acpId, res.conversationLabel, ...)
```

磁盘满、目录只读、杀软锁文件，任何一个失败都会让这一轮 prompt 以异常结束——用户看到的是"报错"，而 GUI 其实已经答完了，且下一次还会切不回这张会话卡。

- 建议：`writeMap` 内部 try/catch + 打日志；映射是辅助信息，不该阻断回答。

### M7. host 工具对任何 GUI 都套 WorkBuddy 的界面选择器

- path: `src/drivers/index.js`
- start_line: 13，end_line: 21
- category: bug，severity: medium

```js
if (name === workbuddyId || GUI_TARGETS[name]) {
  const t = resolveTarget(name)
  out[name] = createWorkBuddyGui({ port: ..., match: t.match, ... })
}
```

`createDrivers` 是 host 侧 `gui_run` / `gui_review` 的驱动来源。它把 16 份 GUI **全部**建成 WorkBuddy 驱动（`workbuddy.js` 里 `sendButton = 'button[aria-label="发送"]'`、产物读 `.cr-document`），与 ACP 侧的 `chat-factory.js` 是两套入口。

- 触发条件：`config.team.channels` 里出现 `gui: trae` / `marvis` 等非 WorkBuddy 通道（默认 yml 只有 workbuddy / workbuddy-ai，所以默认配置不受影响）。
- 影响：这些通道上 `gui_run` 会找不到输入框、投递失败，报错却指向"GUI 没起来"，排查方向被带偏。
- 建议：`createDrivers` 里按 `t.driver` 分派；或在 `gui_channels` / 文档里显式声明"host 工具目前只支持 WorkBuddy 系通道"，并在注册通道时对不支持的 gui 直接拒绝。

### M8 → 复查后升级为 H3（见下）

---

## 三、Low

| # | 位置 | 问题 | 建议 |
|---|---|---|---|
| L1 | `src/llm/gui-sessions.js:93-100` | system 被硬截断到 4000 字（`MAX_SYSTEM`）。ds-bot 每轮注入的团队指令实测约 2 万字，**约 80% 被丢**，末尾还补一句"以上为背景摘要，已截断"，GUI 会按残缺规则执行 | 提到 12000~16000 字；或按段落切分、只保留"必须遵守"的片段；至少把截断情况打到日志 |
| L2 | `src/acp/server.js:249` | `session/load` 把 `modelId` 重置成 `''`，恢复会话后回到默认模型，用户此前选的"某 GUI 的某模型"丢失 | `modelId: known.modelId ?? ''`（映射里存一下） |
| L3 | `src/core/channel-pool.js:37` | `lease()` 只写 `status`，`taskId` 永远是 `null`；`gui_channels` 于是永远显示"忙（?）" | `withChannel` 接收 `taskId` 并写入 |
| L4 | `bin/gui-status.mjs:20-22` | 不带 `--gui` 也不带 `--all` 时，`TARGET_IDS.filter(... || TARGET_IDS.length <= 3)` 返回空数组，脚本静默什么都不查、什么都不打 | 默认查全部；或打印"用 --all 查全部" |
| L5 | `client.js:203-224` | 新增 Bot 时立刻 `form.set('activeBot', bot.id)`、删 Bot 时立刻清空，但 Bot 本身只在**草稿**里。此时派活会 `NO_BOT`（`personaFor` 找不到），直到用户点保存 | 保存成功后再切 `activeBot`，或 `activeBot` 允许指向草稿 id |
| L6 | `bin/patch-dsbot-ui.mjs:24` | 只认 `--print`；传 `--dry-run` 之类的未知参数会被静默忽略并**直接改写 ds-bot 源码**（680-681 落盘） | 未知参数直接报错退出 |
| L7 | `src/drivers/targets.js:274-280` | marvis 条目的注释缩进错位（`// Marvis` 与 `marvis:` 不同级）；另有 12 份 target 的 `args` 数组完全相同（4 个 disable-* 开关），逐份复制 | 提取 `const NO_THROTTLE_ARGS = [...]` 复用 |
| L8 | `src/drivers/status.js:91` | 状态口对 `*` 放开 CORS，且没有来源校验 → 本机任意网页都能 `fetch('http://127.0.0.1:45231/status')` 读到各 GUI 的账号昵称与套餐 | 仅允许 `app://` / `file://` / 同源，或加一次性 token |
| L9 | `src/drivers/model-label.js:28` | `name = tokens[0]`，多词模型名被拆开（"豆包 2.1 Lite" → name "豆包"、note "2.1 Lite"）；`stepcode-chat.js:176` 同样只取首 token，把"思考强度"档位丢掉 | 已有一份"整串当名字"的实现在 loomy，抽成公共函数 |
| ~~L10~~ | `plugin.js:34` | **复查撤回**：实跑 `test/config-schema-test.mjs`（其中 52-54 行正好只写 `channelId/gui/identity/prompt`）通过，schemastery 对无 default 的 number 不强制，不是缺陷 | — |
| L11 | `README.md:138` | 文档写 `store.js # 只有 channels（Route B 之后不再有 Bot/群）`，实际 `store.js` 仍有 `bots`、`botsOf`、`recordRun`（132-136），且 `pipeline.js` 仍在用；`pipeline.js` 已被标为 legacy（README:140），但 `src/core` 下整套 legacy 与生产代码混放 | 文档改为"channels + 兼容字段"，legacy 三件套移到 `src/legacy/` |
| L12 | `src/drivers/status.js:29-45` | `loginStatus` 外的 `timed()` 只拒绝外层 race，内层 `chat.loginStatus()` 继续跑（GUI 没开时每 500ms 打一次 HTTP，最长 15s），每 60 秒对 16 份重来一轮 | 给 `waitForPort` 传更短超时，或在 `ensure()` 里感知 Abort |

---

## 四、行为变化（v1 → 当前）

| 方面 | 之前 | 现在 | 影响 |
|---|---|---|---|
| 团队模型 | `store.json` 里维护 bots / groups / tasks，`pipeline.js` 四跳派活 | 交给 DSH 原生 `agent-team`（Route B），本插件只保留 channels；`pipeline/capability/taskboard` 作为 legacy 仅被 mock 测试使用 | 老 `state.json` 里的 bots 不再参与派活；依赖旧工具名的脚本会失效 |
| 模型 id | `workbuddy` | `<guiId>/<slug>`（如 `trae/deepseek-v4.1-flash`），裸 `workbuddy` 仍保留 | 手写过模型 id 的配置需要核对 |
| 投递入口 | 只有 WorkBuddy | ACP 侧 16 份 GUI（`chat-factory`），host 侧仍只有 WorkBuddy 系（`index.js`） | 两份入口能力不对等，见 M7 |
| 超时语义 | 驱动内 10~25 分钟，超时静默 | 同上（未变）；ACP 宣称 10 分钟但被忽略 | 见 H1 / M1 |

---

## 五、建议修复顺序

1. **H1 + M1**：驱动 `ask` 统一 `timeoutMs`，超时抛 `GUI_TIMEOUT`（一次改 14 份，模板一致，改完跑 `test/live-acp-*.mjs` 抽两份）
2. **H2**：`gui-launch.mjs` spawn 错误处理（3 行）
3. **M2**：`digest` 的通用文本提取（压缩摘要质量直接受影响）
4. **M4**：`state.json` 损坏恢复（防止插件起不来）
5. **M6 + M5**：写映射降级、排队取消
6. 其余 Low 按手工时机处理

---

## 六、覆盖清单

`ocr delegate preview` 给出 **69** 个可审文件（range `51cada7..HEAD`，排除 `test/probe-*`、`_db.mjs`、`snapshot.mjs`、`pnpm-lock.yaml`、`package.json`）。

- **reviewed：35**
  - bin（7）：`agent-acp.mjs`、`build-icons.ps1`、`gui-launch.mjs`、`gui-status.mjs`、`patch-dsbot-host.mjs`、`patch-dsbot-ui.mjs`、`refresh-models.mjs`
  - 根（2）：`cordis.patch.yml`、`llm.js`
  - `src/acp`（2）：`bot-folders.js`、`server.js`
  - `src/drivers`（22）：`cdp.js`、`chat-factory.js`、`doubao-chat.js`、`index.js`、`loomy-chat.js`、`marvis-chat.js`、`miaoshou-chat.js`、`minimax-chat.js`、`model-catalog.js`、`model-label.js`、`orcaterm-chat.js`、`qianwengo-chat.js`、`qoder-chat.js`、`qwenwork-chat.js`、`raccoon-chat.js`、`status.js`、`stepcode-chat.js`、`targets.js`、`trae-chat.js`、`win-focus.js`、`workbuddy-chat.js`、`zcode-chat.js`
  - `src/llm`（2）：`adapter.js`、`gui-sessions.js`
- **skipped：34**
  - `test/*.mjs`（31）：测试脚手架与真机探针（`live-*.mjs` 会真的向 GUI 发消息）。本轮以生产路径为主，未逐行复核断言；其中 `live-dsbot-parse.mjs`、`llm-adapter-test.mjs`、`models-test.mjs`、`status-test.mjs` 属可离线运行的正式测试，建议后续单独跑一遍。
  - `bin/gui-models.mjs`：只读缓存并打印，逻辑与 `refresh-models.mjs` 重合，本轮未逐行读。
  - `bin/install-dsbot-agent.mjs`：安装登记脚手架，改动为 ENTRIES 增一行；本轮未复核（上轮读过）。
  - `.gitignore`：忽略规则，无逻辑。
- **补审（不在 preview 内，range 起点之前已存在）**：`src/core/store.js`、`channel-pool.js`、`pipeline.js`、`capability.js`、`paths.js`、`src/host.js`、`client.js`、`plugin.js`。
- 覆盖率：35 / 69 = **50.7%**；按"生产代码"口径 35 / 38 = **92.1%**（未复核的 3 个生产文件均已在上面列明理由）。

---

## 七、确定性与未验证项

- **已复现/可确定**：H1（代码路径完整，`workbuddy-chat.js:547` 是对照）、M1（签名与调用点均已核对）、M2（`userTextOf` 只看 `role==='user'`）、M3、M4、M5、M6、M7（`index.js:13-21` 无条件走 WorkBuddy）、M8。
- **未做实机复现**：H1 的超时触发（要等 10~25 分钟或改常量）、M5 的排队取消（需要 ACP 双会话并发）、L5 的 `NO_BOT`（需要 UI 操作）。均按代码路径判定，不是猜测。
- **未验证**：`bin/patch-dsbot-ui.mjs` 的 627 行补丁内容只做了针对性检查（落盘、dry-run、catch），未逐行读注入的 JS 字符串；`build-icons.ps1` 只核对了参数与错误处理（`param([switch]$Force)`、无 `Invoke-Expression`），未逐行读图标处理逻辑。
