# agent-gui-team 代码审查报告（第二轮，2026-12-07）

- 审查对象：`C:\Enter\dsh-plugins\agent-gui-team`（DSH 插件：16 份 GUI 接入、ACP 桥、LLM 适配器、3 个宿主工具、UI/主机端补丁）
- 审查模式：**delegation**（本机未配置 OCR 的 LLM provider，`ocr review` 无法直跑；用 `ocr delegate preview/rule` 圈定范围与规则，宿主模型逐文件读代码 + 实跑离线测试）
- 范围：`51cada7..HEAD`（69 个可审文件），并补审该 range 之前已在生产路径上的 `src/core/*`、`src/host.js`、`client.js`、`plugin.js`、`llm.js`
- 规则组：js/mjs/mjs（死码、重复、硬编码、禁 `var`/`==`、嵌套三元、null 检查、async 规范、`eval`/`Function`、XSS、敏感信息）、ps1/yml
- 实跑结果：`test/run.mjs` 6/6 通过；23 个离线测试中 **19 通过、4 失败**（见 M8）
- 静态规范面：`src/**` 无 `==`/`!=`、无 `var`、无 `console.log`、无 `eval`/字符串 `setTimeout`；问题集中在**语义/时序/契约一致性**

---

## 一、High

### H1. WorkBuddy 回复正文里出现「已完成」→ 提前判完成 + 正文被整段截掉（已复现）

- path: `src/drivers/workbuddy-chat.js`
- start_line: 241，end_line: 258（`extractReply` / `countDone`），使用点 `509`、`534`、`550`
- category: bug，severity: high

`ask()` 用两个都锚在「已完成」上的信号判断收尾：

```js
const done = countDone(cur.text)          // 534：数界面文本里「已完成」的个数
if (done > baseDone) { finished = true; break }
...
const text = extractReply(end.text, prompt) // 550：从最后一个「已完成」往后截正文
```

`countDone` 是全文正则计数，`extractReply` 是 `lastIndexOf('已完成')`。助手自己说“已完成”时，两处都会命中：

- 流式过程中正文出现“已完成” → `done > baseDone` 立刻成立 → **停止等待，返回半截回答**；
- 即便正常收尾，`extractReply` 也会切在正文里的“已完成”上，并用 `^已完成[^\n]*` 把该行整行删掉。

复现（实际跑 `extractReply`）：

| 界面文本 | 返回值 |
|---|---|
| `…已完成 7s\n已完成整理，文件写到 output.md 了\n共消耗…` | `""`（`ask` 随后回落成「GUI 没有返回文字」） |
| `…已完成 7s\n任务已完成，产物：a.md\n更多细节见 b.md\n共消耗…` | `"更多细节见 b.md"`（第一行被吞） |

- 影响：中文助手极常用的“已完成/任务已完成”句式，会让 Bot 里显示空回答或残句；用户以为模型没干活。流式早停还会让后续追加内容全部丢失。
- 建议：完成判定与正文提取都不要用裸词。优先用界面结构（状态行的 `已完成\s*\d+(\.\d+)?\s*[s秒]` + 紧随其后的时间戳/模型徽标），或给 UI 状态行加“行首 + 行尾锚定 + 前后行上下文”的匹配；`extractReply` 取**最后一个匹配状态行格式**的位置，而不是最后一次出现“已完成”。补一条回归用例：回答正文含“已完成”。
- 验证：静态复现（Node 直接调用 `extractReply`），非真机。

### H2. 12 个驱动的超时循环“静默返回”，半截/占位文本被当成正常回答

- path: `src/drivers/*-chat.js`
- category: bug，severity: high

`ask()` 的统一形状是「`while (Date.now() < deadline)` 轮询 → 循环自然结束后直接拼结果返回」，**超时不抛错**：

| 驱动 | deadline 行 | 返回/占位行 |
|---|---|---|
| doubao-chat.js | 406 | 431「豆包工作没有返回文字…」 |
| loomy-chat.js | 354 | 374「Loomy 没有返回文字…」 |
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

`workbuddy-chat.js:547` 与 `marvis-chat.js:216-218`（无文本时）是正确对照：超时抛 `GUI_TIMEOUT`。
但 `marvis-chat.js:216-217` 在有半截文本时也 `return { text: last }`，属于同一类静默。

调用方 `src/acp/server.js:150-169` 拿到 `res.text` 后按正常回答流式下发并返回 `stopReason: 'end_turn'`；`adapter.js:218` 同理。于是 GUI 卡住（10–25 分钟）或只答了一半时，ds-bot 里显示的是“模型说没返回文字”，任务被判完成，自动流水线继续往下传。

- 影响：失败被伪装成成功；长任务最容易踩；下游会基于空产物继续。
- 建议：循环结束统一 `if (!finished) throw Object.assign(new Error('…超时未答完'), { code: 'GUI_TIMEOUT' })`；`server.js` 把 `GUI_TIMEOUT` 映射成失败（`stopReason: 'refusal'` 或 JSON-RPC error），不要发 `end_turn`。半截文本可放 `detail` 里，不要放正文。
- 验证：静态路径完整（循环无 `finished` 标志、无 throw）；未实机等 20 分钟。

### H3. `bin/gui-launch.mjs`：`spawn` 没有 `error` 监听，可执行文件缺失即未捕获异常退出

- path: `bin/gui-launch.mjs`
- start_line: 106，end_line: 110
- category: bug，severity: high（脚本级崩溃，不静默）

```js
spawn(target.exe, [...debugArgs(target), ...(target.args ?? [])], { detached: true, stdio: 'ignore', env }).unref()
```

`target.exe` 不存在（换机器、升级改了安装目录、`build-icons.ps1` 里那种带版本号的路径）时，子进程发 `error` 事件；没有监听 → 进程直接抛 `ENOENT` 堆栈退出，`--check` 之后的那段等待逻辑完全走不到，用户只看到崩溃。

- 建议：`const child = spawn(...); child.on('error', e => { console.error(...); process.exit(1) }); child.unref()`；或先 `fs.existsSync(target.exe)` 给出可读报错。
- 验证：静态；未删 exe 实测。

### H4. 非 `killBy` 目标会用 `taskkill /F /IM` 杀掉用户正在用的整个应用（有未保存内容风险）

- path: `bin/gui-launch.mjs`
- start_line: 78，end_line: 88
- category: bug/other，severity: high（数据丢失风险）

```js
if (!target.killBy) { execFileSync('taskkill', ['/F', '/IM', `${target.process}.exe`], ...) }
```

只有豆包配了 `killBy`（按命令行片段只杀旁路实例）；Trae / Qoder / ZCode / 妙手等 IDE 类 GUI 在“端口没开但进程在”时，会被 `/F` 强杀**全部同名进程**，包括用户开着未保存文件的窗口。注释里承认这是“Electron 单实例”的绕法，但执行前没有任何确认或窗口/会话检查。

- 建议：至少在执行前打印“将强制关闭 N 个 <name> 进程（含你正在用的窗口）”并要求 `--yes`；对 IDE 类目标优先按 `CommandLine` 识别“由本脚本拉起过的实例”，找不到就放弃并提示手动退出；或把 `taskkill` 换成先尝试 `CloseMainWindow` 再降级。
- 验证：静态（`pidsOf`/`quit` 分支）。

---

## 二、Medium

### M1. 压缩/交接摘要丢掉全部助手消息（已复现）

- path: `src/llm/adapter.js:41`（`digest`），根因 `src/llm/gui-sessions.js:70-82`
- category: bug，severity: medium

```js
list.slice(-12).map(m => `${m.role === 'user' ? '用户' : '助手'}：${userTextOf([m]) || ''}`)
```

`userTextOf` 只返回 `role === 'user'` 的内容，对 `assistant` 永远返回 `''`，`助手：` 这行又被 `length > 4` 过滤掉。

实测输入 `[user 问题一, assistant 助手回答一（重要结论）, user 问题二]`，输出：

```
前情摘要（本地生成，未经过 GUI）：
用户：用户问题一
用户：用户问题二
```

- 影响：上下文压缩和 handoff 后，助手给过的结论、文件路径、审查意见全部丢失，Bot 会“失忆”。
- 建议：加 `textOf(m)`（字符串 / 块数组都取文本），或复用 `systemTextOf` 的取值方式按角色分发；补一条 digest 单测。

### M2. `timeoutMs` 契约只有 Marvis 遵守，`maxTaskMinutes`/ACP 的 10 分钟实际不生效

- path: `src/llm/adapter.js:142`、`src/acp/server.js:152`、各 `ask()` 签名
- category: bug，severity: medium

调用方统一 `chat.ask(prompt, { signal, timeoutMs: 10*60_000 })`，但除 `marvis-chat.js:224` 外，所有 `ask` 只解构 `{ signal }`（如 `doubao-chat.js:347`），实际用写死的 `cfg.replyTimeoutMs`：10 / 20 / 25 分钟不等（`loomy` 25 分钟、`doubao` 20 分钟、`trae` 10 分钟）。

- 影响：用户/配置以为“单轮 10 分钟兜底”，实际可能等 25 分钟；超时行为也不一致。
- 建议：所有 `ask` 接受 `timeoutMs` 并 `Math.min(timeoutMs, cfg.replyTimeoutMs)`（或直接以传入值为准），把 `maxTaskMinutes` 真正接进去。

### M3. `gui_run` / `gui_review` 对所有 GUI 都用 WorkBuddy 的驱动与选择器（已复现）

- path: `src/drivers/index.js:9-26`，调用方 `src/host.js:117-127`
- category: bug，severity: medium

`createDrivers` 对任何 `GUI_TARGETS[name]` 都 `createWorkBuddyGui({ port, match })`，用的是 `workbuddy.js` 里写死的 `.cr-document`、`aria-label="发送"`、`已完成` 等 WorkBuddy 选择器。实测 `createDrivers(['doubao','marvis','trae'])` 三个通道拿到的都是同一套 `id/state/sendPrompt/exec/review`。

- 影响：`gui_channels` 会把 doubao/trae/marvis 通道列出来，用户按 README 用 `gui_run` 指定这些通道时，脚本会连上去、读不到 `.cr-document`，然后干等 `maxTaskMinutes`（默认 10 分钟）才报“PARSE_SUSPECT/GUI_TIMEOUT”。Marvis 的 9237 是 Node inspector，协议都不是 CDP，报错更晦涩。
- 建议：`createDrivers` 按 `target.driver` 映射到对应会话驱动的 exec/review（或明确只支持 `workbuddy` 系，其它直接 `NO_DRIVER` 并说明原因），`gui_channels` 同步标注“可执行/仅对话”。

### M4. `gui_run.timeoutMinutes` 与通道级 `maxTaskMinutes` 都是摆设

- path: `src/host.js:169`（参数）、`194`（只回显）、`121`（只透传全局值）
- category: bug，severity: medium

工具参数写了“可选，覆盖通道默认超时”，但 `driver.exec` 收不到；`createPool` 只拿全局 `cfg.maxTaskMinutes`；`gui_channels` 展示的 `c.maxTaskMinutes` 也不参与执行。

- 建议：`exec({ ..., timeoutMs })` 显式下传，通道值优先、参数覆盖、全局兜底；`gui_channels` 与实际生效值保持一致。

### M5. 取消只停“读”，不停 GUI；排队中的取消被忽略；取消后下一条可能被堵 20 分钟

- path: `src/acp/server.js:255-276`、`src/drivers/doubao-chat.js:356-359`
- category: bug，severity: medium

- `session/cancel` 只 `controller.abort()`，驱动在轮询里抛 `ABORTED` 就不再读，但**从不点 GUI 的停止按钮**（各驱动的 READ_SELECTORS 里都有 stop，却只用于判断 running）。GUI 继续跑、继续烧额度、继续写产物。
- 取消后 GUI 仍 running；下一次 `ask` 开头 `if (s.running) until(..., timeoutMs: cfg.replyTimeoutMs)`，doubao 要等 20 分钟才抛 `CHANNEL_NOT_IDLE`，这段时间 ACP 全局串行闸门被占着。
- `controller` 是在 `serial()` 回调里才赋值的；排在队列里、还没开始的一轮，`cancel` 时 `live.get(acpId).controller` 为 `null`，取消无效，之后照样执行。
- 建议：每个驱动实现 `stop()`（点 stop 按钮/发 Esc），`session/cancel` 时调用；给排队项加 `cancelled` 标记，出队即返回 `cancelled`；idle 等待也吃 signal。

### M6. Marvis 驱动三个独立问题：`send` 无超时、无 busy 守卫、输入校验会误判

- path: `src/drivers/marvis-chat.js:66-70`、`224-232`、`126-137`
- category: bug，severity: medium（其中第一条是 liveness 风险）

1. `send(method)` 没有 `cdp.js:96-100` 那样的 30 秒兜底；inspector/WS 假死时 Promise 永不 settle，而 ACP 是全局串行 → **整条链路永久挂住**（`close()` 也只是关 ws，pending 不 reject）。
2. `ask` 不检查 `busy`（其它驱动都会先等 `running` 结束）——用户正在 Marvis 里聊别的，投递会插进去，`waitReply` 可能读到上一个回答，属于 V-6 式串话。
3. `typeInto` 用 `document.execCommand('insertText')` 后只判断 `innerText.length > 0`；输入框里本来就有旧草稿时，插入失败也会返回 `true`，于是发送的是旧内容。

- 建议：`send` 加超时 + pending reject；`ask` 先等 `busy` 变 false（带超时）；`typeInto` 前后比对 `innerText` 是否等于期望文本，或用 range/`beforeinput` 校验。

### M7. 前端“新增 Bot”的 id 生成会在删除后重复，保存后可能两个人共用一套人设

- path: `client.js:86-89`、`203-214`
- category: bug，severity: medium（静态推理，未在界面复现）

```js
const emptyBot = n => ({ id: `bot-${n}`, ... })
const n = view.bots.length + 1
```

已有 `bot-1, bot-2, bot-3`，删掉 `bot-2` 后 `length=2`，新增得到 `bot-3`——与现存 id 重复。`normalizeBots`/schema 都没有唯一性校验；`readBots` + `personaFor` 用 `find(b => b.id === ref)` 取第一个命中，于是选中第二个 `bot-3` 时，实际用的是第一个的人设。

- 建议：`emptyBot` 生成前做 `while (ids.has(id)) n += 1`，或直接 `crypto.randomUUID()` 短 id；保存前查重并给明确提示。

### M8. 离线测试基线是红的：4 个测试与当前实现不一致（已复现）

| 测试 | 失败原因 |
|---|---|
| `test/acp-test.mjs:169` | 断言 `modes: []`，服务端 `session/new` 已返回 `{ currentModeId, availableModes }` |
| `test/trae-test.mjs` | 断言硬编码的 target 列表（3 项），实际 16 项 |
| `test/llm-entry-test.mjs` | 同上（断言“三份 GUI 都要挂上”） |
| `test/ui-group-test.mjs:34` | 假 React 只给了 `{ createElement }`，补丁 R 在 `CliList_Groups` 里用了 `useState` → `TypeError` |

- 影响：谁也说不清“改完跑一下测试”到底绿不绿；补丁 R 的回归从此没人守。
- 建议：断言改成从 `TARGET_IDS` 派生；`acp-test` 按 ACP 的 `SessionModeState` 形状断言；`ui-group-test` 给 stub 补 `useState`（`[v, fn]` 返回数组即可）。

### M9. 两套架构并存：`pipeline/capability/taskboard` 与 `store.addBot/addGroup` 在生产路径上已死

- path: `src/core/pipeline.js`、`src/core/capability.js`、`src/core/taskboard.js`、`src/core/store.js:71-130`
- category: maintainability，severity: medium

全仓检索：`runTask`/`selectBot`/`createTask`/`addBot`/`addGroup` 只被 `test/run.mjs` 使用；`host.js` 只用到 `channels`。约 600 行 v1 任务机代码仍在文档、测试、review 半径里，但线上永远不跑。

- 影响：读者会以为有两个执行入口；`pipeline` 的崩溃后通道不复位（`openStore` 不重置 lease）这类缺陷也永远不会被别人发现，却要一直维护。
- 建议：要么删掉（测试改成保留在 `test/legacy/` 并标注），要么明确注释“仅测试保留，生产走 ACP”；顺手清掉未使用的 `cacheFresh`/`CACHE_TTL_MS`/`modelIdOf`/`targetOfModel`。

### M10. `bot-folders` 只认 `~/.dsh`，忽略 `DSH_HOME`

- path: `src/acp/bot-folders.js:15-19`
- category: bug，severity: medium

```js
return path.join(os.homedir(), '.dsh', 'bot', 'state.json')
```

`install-dsbot-agent.mjs`、`paths.resolveRoot()` 都尊重 `DSH_HOME`，ACP 的会话映射也走 `DSH_HOME`；唯独 Bot 工作文件夹固定读 `~/.dsh`。设了 `DSH_HOME` 的机器上，每轮都读不到 Bot 目录，cwd 校正静默失效（不报错）。

- 建议：`const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')`，并保留 `AGENT_GUI_BOT_STATE` 覆盖。

### M11. `engines` 写 `node >= 20`，但 CDP 依赖全局 `WebSocket`（Node 22 才有稳定实现）

- path: `package.json`（`engines.node: ">=20"`）、`src/drivers/cdp.js:68`、`marvis-chat.js:63`
- category: bug，severity: medium

`cdp.js` 注释自己写着“只依赖 Node 22 内置的全局 WebSocket”，但 `engines` 允许 20。Node 20 上 `new WebSocket` 直接 `ReferenceError`，所有驱动不可用。

- 建议：`engines.node: ">=22"`（或引 `ws` 并去掉零依赖约束）。

### M12. `bin/gui-status.mjs` 不带参数时什么都不做

- path: `bin/gui-status.mjs:20-22`
- category: bug，severity: medium（文档承诺与行为不符，且静默）

```js
: TARGET_IDS.filter(id => argv.includes('--all') || TARGET_IDS.length <= 3)
```

`TARGET_IDS.length` 现在是 16，所以无参 → `ids=[]` → 不连任何 GUI、不打印、不落盘，退出码 0。脚本头注释和 README 都写“无参数 = 现读一次打印”。

- 建议：默认 `TARGET_IDS`；想限制时用 `--gui`/`--all` 显式表达。已实跑确认：无任何输出。

---

## 三、Low

1. **Marvis 图标在全新安装时缺一行**：`bin/patch-dsbot-ui.mjs:407` 的 `NEW_HELPER` 里 `GUI_ICON_IDS` 没有 `["marvis","marvis"]`，只有“已有补丁的升级路径”（455-468 行）会补。今天是靠升级分支补上的（本机已含），但新机器首次打补丁时 Marvis 那行会退回字母头像，补丁与 commit message“图标表加 marvis”不符。
2. **`connectPage` 兜底到 `pages[0]`**（`cdp.js:57`）：`match` 写错或页面还没注册时，会静默连到任意第一个 page（例如登录页/悬浮球），后续表现为“读不到输入框”，而不是“没找到目标页”。
3. **状态口 CORS 全开**：`src/drivers/status.js:91` `Access-Control-Allow-Origin: *`，任何本地网页都能读 `127.0.0.1:45231/status` 拿到账号昵称/套餐。低风险，建议限制为 `dsh-app://` 或加随机 token。
4. **硬编码机器相关路径与版本目录**：`targets.js` 大量 `C:\Users\99342\...`；`build-icons.ps1` 的 `QwenWorkCN\2.4.4-26120201`、`Marvis\1.60.3700.78`；`doubao.profileDir` 写死 `C:\Users\99342\.dsh\...`，与 `DSH_HOME` 不一致。升级即失效，且换用户/换盘直接断。
5. **`patch-dsbot-ui.mjs --print` 退出码只看 A/B/C**（659 行），D–H 的锚点错误只打印不返回非 0，CI 里会假绿。
6. **`client.js` 保存提示可能误判**（`client.js:194-196`）：`form.mutate` 成功时若返回 `undefined`，界面会显示“保存被拒绝（看下 id 是否重复）”。需要按 `configForms` 实际契约确认；未验证。
7. **文档漂移**：`install-dsbot-agent.mjs:10-12` 仍写“支持两份”；`cordis.patch.yml:97` 的 targets 注释漏 marvis；`model-catalog.js:197-201` 声称缓存 7 天过期，但 `expandModels` 从不调用 `cacheFresh`，旧清单永不过期。

---

## 四、已确认的行为影响（非缺陷，但会改变调用方预期）

- **ACP `session/new`/`session/load` 的 `modes` 从数组变成 `SessionModeState` 对象**（`acp/server.js:205,238,252`）。对 ds-bot 是预期改动（权限档映射），但任何还在断言 `modes: []` 的调用方/测试会挂（见 M8）。
- **`gui_run` 的超时实际取决于通道 GUI 的驱动实现**：WorkBuddy 走产物指纹判定，非 WorkBuddy 通道会一直等到 `maxTaskMinutes` 才报可疑（见 M3）。

---

## 五、修复顺序建议

1. H1、H2（正确性 + 失败可见性，改动集中在 `workbuddy-chat.js` 与 12 个 `ask` 的收尾）
2. H3、H4（启动脚本的安全兜底：error 监听 + 强杀确认）
3. M1、M2、M5（摘要丢内容、超时契约、取消语义——都影响长会话体验）
4. M3、M4（把工具能力边界说清或补齐）
5. M6、M7、M10、M11、M12（单点修复）
6. M8、M9（测试与死代码；M8 建议与上面任一修复同批提交，避免继续红着）

---

## 六、覆盖与未验证

- **已逐行读过**：`src/host.js`、`src/acp/{server,bot-folders}.js`、`src/core/*`（5）、`src/llm/*`（2）、`src/drivers/*`（22/24；`mock.js`、`model-label.js` 未逐行）、`bin/*`（9）、`plugin.js`、`llm.js`、`client.js`、`cordis.patch.yml`、`package.json`
- **测试**：跑了 23 个离线测试（4 失败，见 M8）；未跑 `live-*`（会真的向 GUI 发消息）与 100+ 个 `probe-*` 一次性脚本
- **未实机复现**：H2 的 20 分钟超时、H3 的 exe 缺失、H4 的强杀、M5 的取消、M6 的 WS 假死、M7 的界面重复 id；均按代码路径判定
- **不确定**：`client.js` 保存提示（依赖 `configForms.mutate` 返回契约）、`process.mainModule` 在新版 Electron 主进程的可用性（`marvis-chat.js:91`）
