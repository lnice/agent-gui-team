# Agent GUI 团队插件 —— 交接总纲 v2.1

> 2026-12-06　v1 之后的进展、实测结论与路线修正。**v1 里三条关键假设被真机推翻，以本文件为准。**
> **v2.1：路线选 B（寄生原生 agent-team）并已实现；插件已装进 `desktop` profile 并生效。**
> 代码：`C:\Enter\dsh-plugins\agent-gui-team`（v1 压缩包已解压落地）。

---

## 0. 一句话

**插件已经装在你的 DSH 里，三个工具到位**：`gui_channels` 看通道、`gui_run` 让 GUI 干活、`gui_review` 让 GUI 验收。真机实测：执行 15s、审查 18s。

---

## 1. 本机环境核对（v1 未确认项，现已确认）

| 项 | 实测 | 对项目的影响 |
|---|---|---|
| DSH | 0.2.2-rc.5，装在 `%LOCALAPPDATA%\Programs\DeepSeek Harness`，profile = `~/.dsh/profiles/desktop` | M1 可以直接对着真实签名写 |
| Node | 22.23.2（系统）+ 24.21.0（DSH 内置） | 全局 `WebSocket` 可用，**驱动零依赖**，不用装 puppeteer |
| WorkBuddy | 5.12.3 / Electron 37 / Chrome 138 | — |
| CDP 9222 | **本来就开着**，`/json/version` 正常，`/json/list` 有一个 `page` target | v1 的"杀进程冷启动"这一步**不用做** |
| pnpm / dsh CLI | 均不在 PATH（DSH 内置 pnpm 11.28.5） | 装机走插件页安装，别指望命令行 |

---

## 2. 这一轮做了什么

| 文件 | 状态 | 说明 |
|---|---|---|
| `src/drivers/cdp.js` | ✅ 新增 | 手写 CDP 客户端，只用 Node 内置 `WebSocket`：列 target、发命令、求值、轮询 |
| `src/drivers/workbuddy.js` | ✅ 从 30 行注释变真驱动 | exec / review，含投递前等空闲、超时、授权弹窗检测 |
| `src/drivers/index.js` | ✅ 新增 | 驱动登记表，按 gui 名建实例 |
| `src/core/channel-pool.js` | ✅ 新增（Route B） | 租约、排队、残留租约清理、能力筛选 |
| `src/host.js` | ✅ Route B 重写 | 只注册 `gui_channels` / `gui_run` / `gui_review` |
| `src/core/store.js` | ✅ 瘦身 | 只留 channels；通道带 `formats` / `identity` / `maxTaskMinutes` |
| `cordis.patch.yml` | ✅ 改写 | bundle 插入行 + 通道声明（不含 Bot/群） |
| `package.json` | ✅ 改写 | `dsh.bundle.patch`；**删掉伪造的 `dsBot.ui`**，peer 只留 `cordis` |
| `test/probe-workbuddy*.mjs` | ✅ 新增 | 只读探针：确认选择器、判断有没有目录弹窗 |
| `test/live-exec.mjs` / `live-run.mjs` / `live-b.mjs` | ✅ 新增 | 真机往返 / 真机四跳（legacy） / 真机 Route B |
| `test/gui-tools-smoke.mjs` | ✅ 新增 | 三工具注册、绝对路径校验、能力筛选、并行排队 |
| `test/entry-check.mjs` | ✅ 新增 | 按 loader 方式调入口 + 真实 patch 配置 |
| `test/host-smoke.mjs` | ⚠️ 旧版冒烟 | 针对 legacy `team_submit/team_status`，Route B 后不再适用，留档 |
| `test/run.mjs` | ✅ 6/6 仍通过 | legacy 四跳的回归保护 |

Route B 重写后顺手修掉的问题：

1. **`defaultAnalyze` 丢任务正文**：只用了 `expects[].brief`，执行 Bot 只看到"输出一份 md"，内容全靠猜。现在把 `brief.md` 那份正文带上。
2. **任务号用 UTC 日期**：`toISOString()` 在 UTC+8 的凌晨会把单派到前一天。改成按本地日期。
3. **`meta.brief` 没落盘**：`createTask` 现在把 brief 写进 meta。
4. **残留租约堵死通道**：进程崩溃后 `status: busy` 会永久占着通道。现在池子启动时统一清成 idle。

---

## 3. 实测证据（可复现）

### 3.1 最小往返：GUI 能不能按绝对路径落盘

`node test/live-exec.mjs` → 20 秒后文件出现，内容正确（标题 + 时间 + "驱动可用"）。

### 3.2 完整四跳

`node test/live-run.mjs`，日志原文：

```
planning 主 Bot 分析：agent-gui-team 插件自述
dispatch 主 Bot → 执行员-阿杰：md
  [workbuddy/执行员-阿杰] 投递 md，基线 已完成×3
  [workbuddy] 完成 plugin-self-description.md（18s）
exec-done 执行员-阿杰 完成，产出 1 个文件
review 审查员-小柯 审查通过
report 主 Bot 汇总，回给用户
report done
```

产物：`.scratch/team-live/tasks/T-20261206-0001/`
- `output/plugin-self-description.md`（1324 B）
- `review/T-20261206-0001.review.md`（658 B，逐项核查 + 结论"通过"）
- `report.md`、`meta.json`（完整 history）、每步一个 git commit

### 3.3 Route B 三工具真机

`node test/live-b.mjs`，日志原文：

```
[workbuddy/?] 投递 md，基线 已完成×3
[workbuddy] 完成 why-filesystem-artifacts.md（15s）
通道 ch-01 归还（15s）
[gui_run] 15s
完成（ch-01，15s）  产物：why-filesystem-artifacts.md

通道 ch-01 归还（18s）
[gui_review] 通过
结论文件：...\.review\R-20261206-012028.review.md
```

同一套驱动，换成"两个无状态工具"，不再有 Bot/群/任务状态机——这就是 B 的收益。

### 3.4 身份与前置提示词（2026-12-06 追加）

B 之后没有 Bot 对象，但"人设"需求落到通道上。通道新增四个字段，全部进投递正文，每次原样带上：

| 字段 | 投递位置 | 用于 |
|---|---|---|
| `identity` | 第一行「你是「X」」 | `gui_run` |
| `prompt` | 「【常驻要求】」段 | `gui_run` |
| `reviewIdentity` | 第一行 | `gui_review` |
| `reviewPrompt` | 「【常驻要求】」段 | `gui_review` |

执行与审查分两套，是为了不让"怎么干活"的偏好污染"怎么验收"的标准。

实现：`src/drivers/workbuddy.js` 导出 `buildExecPromptText` / `buildReviewPromptText`（纯函数，可单测）；`store.js` 的 `addChannel` / `syncChannel` 支持四字段，`syncChannel` 接受空字符串表示清空；`host.js` 组装 `bot: {identity, prompt}` 传驱动。`gui_review` 也新增 `identity` 参数可单次覆盖审查员名字。

验证：`node test/prompt-test.mjs`（顺序、原样保留、缺省不留空段、落盘、清空）+ `node test/entry-check.mjs`（真实 patch 配置解析后 ch-01 带上四个字段）。

**边界**：GUI 只有对话，没有 system 通道，所以"常驻要求"只能随每条消息投递——语义等价，代价是每条消息多几百字。WorkBuddy 自己的「个性化设置」也会叠加，两处冲突时以更具体、更靠后的那段为准，写的时候别来回改口径。

### 3.5 设置页（界面里改人设）

用户要求「在 DSH 界面里设置」，于是把人设做成原生设置页。

**机制**（读官方文档 + 源码确认，非猜测）：
- `docs/cookbook/adding-a-settings-card.md`：字段要 `.volatile()` 才会被 settings 投影成表单；`@deepseek-ai/schemastery` 的 `.volatile()` 是唯一入口。
- `docs/subsystems/settings.md`：表单 namespace = profile entry id（我们就是 `agent-gui-team`）；写走 ConfigEditor，落 profile 的 cordis 补丁。
- 槽位契约：`settings.section` 是 `kind:list, scope:root`，注册参数 `{name,id,order,label,locale}`（照 `ui-settings-general` 的 `general` 分区抄的）。
- 客户端读写在 `ctx.configForms.get(entryId)`：`getSnapshot/subscribe/set/unset/mutate`（`dsh-client-ui-settings/src/client/config-form-types.ts`）。

**改动**：
1. `plugin.js` 导出 `Config`（schemastery），四个顶层 volatile 字段：`identity/prompt/reviewIdentity/reviewPrompt`；通道保留同名同义字段做兜底。
2. `src/host.js` 加 `live()`：兼容 volatile 引用（有 `.get()`）和普通值，空串一律当没设；三个工具与 `gui_channels` 都按「参数 > 顶层 > 通道 > label」取人设。
3. `client.js`：`__ModuleLoader__.load({id:'agent-gui-team', factory})`，手写（不引打包器），`inject:['slots','configForms']`，注册 `settings.section` id `agent-gui-team`，四个输入框 + 保存。
4. `package.json`：`exports['./client']`、`dsh.client = {platform:'web', inject:['@deepseek-ai/dsh-client-ui-settings']}`；依赖 `@deepseek-ai/schemastery@3.19.0`（npm 上公开，与 DSH 自带同版本，装进插件自己的 node_modules 解决 link 安装的 realpath 解析）。
5. `cordis.patch.yml`：人设字段上移到 config 顶层，通道只留结构。

**验证**：`node test/config-schema-test.mjs`（真实 patch 过 schema / volatile 元信息在 / 默认值补齐 / 类型错误被拒 / 老配置兼容 / 客户端 factory 注册正确）。四套旧测试仍绿。

**未验证**：页面实际渲染要重启 DSH 才能看，本轮未做（重启会掐断当前会话）。

**一个坑**：`.volatile()` 必须留着，写完文件后要复查 schema 的 `meta.volatile`——工具链/格式化有可能把它抹掉，抹掉后表单就静默消失（`Config.dict.identity.meta` 里看不到 `volatile:true`）。

### 3.6 Bot 名单（一个 Bot 一套人设）

用户要「像 ds-bot 那样的 bot 列表，每个 bot 可以单独设身份和提示词」。

**关键约束（读源码确认）**：`dsh-settings/src/schema.ts` 的 `volatileForm()` 只递归 `type === 'object'`，**不会进数组**。所以 `bots: z.array(...)` 里逐字段 volatile 是没用的——表单根本看不到数组。解法是把**整块数组**标 volatile（`z.array(...).volatile()`）：`volatileForm` 会在 `schema.meta.volatile` 处直接 `plainSchema(schema)` 收下整个数组，`projectForm` 也原样返回数组值。客户端就能读到整个名单，保存用 `{op:'set', path:['bots'], value:[...]}` 一次写回（`isVolatilePath(['bots'])` 为真，Host 不拒）。

**改动**：
1. `plugin.js`：`bots` 数组（id/name/identity/prompt/reviewIdentity/reviewPrompt/formats），整块 volatile。
2. `src/host.js`：`readBots(cfg)` 摊平引用；`personaFor(cfg,{bot,identity,scope})` 统一算人设，优先级「参数 identity > Bot > 全局默认 > 通道 > 通道名」，点名不到抛 `NO_BOT` 并列出可选项；`gui_run` / `gui_review` 新增 `bot` 参数；`gui_channels` 列出 Bot 名单。
3. `client.js`：设置页改为「默认人设 + Bot 名单」两段，Bot 卡片可改名/改 id/增删，格式用逗号分隔，保存走 `form.mutate(ops)`。
4. `cordis.patch.yml`：给两个示例 Bot（ppt / doc）。

**验证**：`node test/bots-test.mjs`（解析、id 与名字命中、参数覆盖、审查视角、NO_BOT、空配置、数组 volatile 元信息）+ 原有五套。

**槽位事实（对"聊天列表"的答复边界）**：DSH 没有「左侧会话列表 / 主导航」槽位，可用的是 `sidebar.right.pane.tab`、`settings.section`、`shell.overlay`。所以 Bot 列表只能落成设置分区，不是左侧会话条目；要每个 Bot 独立上下文，走原生 agent-team 的 subagent（`team_task_create` / `subagent`），本插件只提供人设与那只手。

### 3.7 对齐 ds-bot：Bot 绑手 + 聊天界面的 Bot 条

用户贴了 `https://github.com/Fei-Craft/DS-Bot`，要「加 bot → 在聊天界面里设它的 agent（我们是 GUI）、名字、提示词」。

**读了 ds-bot 的 README**：它是 DSH 的完整复刻发行版（可改侧边栏、每个 bot 一条长会话、群聊、local agent CLI 绑成 bot）。我们作为第三方插件**无法**做到左侧会话列表——DSH 只暴露 `conversation.composer.dock` / `settings.section` / `sidebar.right.pane.tab` 这些槽位。所以取了等价物：**聊天输入框上方的 Bot 条**。

**改动**：
1. `plugin.js`：`bots[]` 增 `channelId`（绑哪只手）；新增顶层 volatile `activeBot`。
2. `src/host.js`：`personaFor` 在未点名时回落到 `activeBot`（指向已删的 Bot 会报 `NO_BOT`，不悄悄降级）；`gui_run`/`gui_review` 的通道优先级变为「参数 > Bot 绑定的 > 任意空闲」；`gui_channels` 标出当前 Bot（`▸`）和每人的「手」。
3. `client.js` 重写：一份 `useDoc(form)` 驱动两处界面——
   - `conversation.composer.dock`：`Bot [下拉] [设置]`，下拉写 `activeBot`（`form.set`），「设置」展开就地改该 Bot 的身份/提示词；无选中时改默认人设。
   - `settings.section`：全屏版名单，含名字/id/绑手/四个提示词/格式/增删。
4. `cordis.patch.yml`：两个示例 Bot 带上 `channelId: ch-01` + `activeBot: ''`。

**验证**：`bots-test.mjs` 补了 activeBot 回落、`channelId` 读取、ghost activeBot 报错；`config-schema-test.mjs` 改为断言**两个**槽位都注册（`settings.section` + `conversation.composer.dock`）。六套测试全绿。

**仍未验证**：两处界面的真实渲染（要重启 DSH）。

### 3.8 收口：删掉设置分区，管理全在聊天里

用户要求「设置里删掉 Agent GUI 团队，界面像 ds-bot 一样，打开就是聊天输入」。

**做了的**：`client.js` 只保留一个槽位 `conversation.composer.dock`，`settings.section` 注册整段删除。Bot 条的「管理」展开后是完整的 CRUD：名字 / id / 绑定的手 / 身份 / 提示词 / 审查人设 / 格式 / 新增 / 删除；未选 Bot 时改默认人设。新增 Bot 会自动切过去（`activeBot`），删除会清空选中。

**做不到的（事实，不是偷懒）**：应用外壳改不了。侧边栏、会话列表、首屏布局属于 DSH 本体；插件只能往既有槽位里塞内容。ds-bot 之所以"打开就是 chat + 左侧 bot 列表"，是因为它是 DSH 的整包发行版，直接改了 `packages/client/ui-sidebar` 与 Session 选择逻辑。第三方插件没有这条路径，除非改 DSH 安装目录（会被升级覆盖，且属于改宿主）。

**测试影响**：`config-schema-test.mjs` 改为断言「只注册一个槽位，且不是 settings.section」。

---

## 4. 被推翻的假设（v1 请以本节为准）

| v1 的说法 | 实测结果 | 后果 |
|---|---|---|
| **CWD 决策**「WorkBuddy 工作目录可固定，产物直落任务目录」 | 不必固定。**给绝对路径就能写**；会话工作区是"项目分组"，按任务切不现实 | 少一整套机制：不用每任务建工作区，不用同步搬运。一个通道复用一个会话即可 |
| 「完成判定靠『已完成』计数基线」 | **不成立**。`.cr-document` 是虚拟列表，老节点卸载，计数会停住/倒退 | 改成「目标目录指纹变了 + 停止按钮消失」，多确认一拍防误判 |
| 「UI 用 `package.json` 的 `dsBot.ui`」 | **DSH 里没有这个字段**（全盘 grep 无 `dsBot`）。真实字段是 `dsh.client`，且 client 入口必须打成 `window.__ModuleLoader__.load({id,factory})` 形态 | M3 需要专门的 client 打包，不能手写 ESM |
| 「发送按钮可用 = 空闲」 | 空输入时按钮**本来就是 disabled** | 空闲只认「停止」按钮不存在 |
| v1 步骤 2「杀进程冷启动带 9222」 | 端口本来就开着 | 探针直接连，别动用户正在用的 WorkBuddy |

---

## 5. 一个必须知道的重叠：DSH 自带 `agent-team`

DSH 0.2.2-rc.5 已内置 `@deepseek-ai/dsh-agent-team` + `dsh-tool-agent-team` + `dsh-client-ui-agent-team`：

- subagent 树就是"团队"，`subagent` / `subagent_fork` / `send_message` / `list_agents` 创建与通信；
- 持久化共享任务板，工具 `team_task_create/list/get/update`，CAS 修订号、依赖、write scopes；
- 自带看板 UI（`conversation.session.header.actions.subagent.footer`）。

**结论：不要重做任务板。** 本插件的不可替代价值只有一条——**给团队装上 GUI 的手**（WorkBuddy 通过 CDP 真干活、落文件）。

### 已选：路线 B（2026-12-06 用户拍板）

- 原生 `agent-team` 管「谁做什么」：subagent、共享任务板、依赖、看板 UI、成员记忆。
- 本插件只管「谁真的动手」：通道、投递、等完成、验产物。
- 已删掉本插件自带的 Bot / 群 / 任务状态机 / 四跳调度（`pipeline.js` 保留作 mock 测试与参考实现，不再接线）。
- 对外只有三个工具：`gui_channels` / `gui_run` / `gui_review`。
- 因此 **M3 看板、M3b 记忆 Bot 都不需要再做**，原生看板已经在会话头部。

---

## 6. 剩余任务表（更新）

| 编号 | 任务 | 验收 | 状态 |
|---|---|---|---|
| M0 | 核心数据层 + 四跳 + mock | 6/6 通过 | ✅ 保留为参考实现 |
| M1 | DSH 接入 | 工具能注册、能调 | ✅ `gui_channels` / `gui_run` / `gui_review` |
| **M1a** | **装进 desktop profile** | 重启后插件生效 | ✅ 已装（`dsh plugin add file:` 自动加入 bundles）；内核已验证，剩「开会话看到工具」一步 |
| M2 | WorkBuddy 真驱动 | 一句话投进去拿到产物 | ✅ 15s 实测 |
| M2b | 完成判定与产物校验 | 目录指纹 + 停止按钮 | ✅ 已并入驱动 |
| M1b | 设置页（通道与能力表） | 能改通道/格式 | ⬜ 现在改 `cordis.patch.yml` 即可，非刚需 |
| M3 | 群聊/看板 UI | 右侧面板 | ❌ 路线 B 下取消（复用原生看板） |
| M3b | 记忆 Bot | — | ❌ 路线 B 下取消 |
| M4 | 多应用 GUI 抽象（manifest） | 接第二个 GUI 只写一个 manifest | ⬜ 驱动表已集中，接新 GUI ≈ 加一个 driver |
| M4b | 通道池化 / 优先级 | 真并行 | ⬜ 池已支持多通道与排队，缺的是第二个 GUI 实例 |

---

## 7. 下一步（按顺序）

1. **开个会话确认工具在**：新会话里说「用 gui_channels 看有几条通道」。看到 `ch-01 / workbuddy / 空闲` 就算装机彻底完成。
2. **试一次真实用法**：让 agent 用原生 team 建任务 → 用 `gui_run` 把活交给 WorkBuddy → `gui_review` 验收。这一步能验证 Route B 和原生任务板配合顺不顺。
3. **改配置不用改代码**：通道能力在 `cordis.patch.yml` 的 `config.team.channels` 里（`formats`、`identity`、`maxTaskMinutes`），改完重启。
4. **接第二个 GUI**（M4）：照 `workbuddy.js` 的 exec/review 接口写一个 driver，在 `drivers/index.js` 登记，通道配置里换 `gui` 名即可。
5. **稳定性**：连续跑 5 单看通道是否串（V-6）、授权弹窗（V-4）会不会真的被判成 `APPROVAL_STUCK`。

---

## 7.1 装机记录（可回滚）

- 装：`dsh plugin --profile desktop add file:C:\Enter\dsh-plugins\agent-gui-team`
- 结果：`profile/package.json` 增加依赖，`dsh.profile.bundles` 末尾追加 `agent-gui-team`
- 备份：`~/.dsh/profiles/desktop/.bak-agent-gui-team-20261206011728/`（package.json + pnpm-lock.yaml）
- 卸载：`dsh plugin --profile desktop remove agent-gui-team`

---

## 8. 风险现状

| 编号 | 风险 | 现状 |
|---|---|---|
| V-1 | 单实例 → 并发 1 | 仍在。host 已按串行队列设计，不假装能并行 |
| V-2 | 审查也占通道 | 仍在。一次任务两段 GUI，吞吐减半 |
| V-3 | 版本升级换选择器 | 已收敛到 `SELECTORS` 常量，一处改 |
| V-4 | 授权弹窗卡死 | 驱动每拍检查 `[role=dialog]` 关键词 → `APPROVAL_STUCK`，未真机验证 |
| V-5 | 报完成但没产物 | 已按"目录指纹"判定，报完成没产物 → `PARSE_SUSPECT` 交人工 |
| V-6 | 重派前旧通道没真停 | 投递前等「停止」消失（最多 60s），否则 `CHANNEL_NOT_IDLE` |
| V-7 | 记忆 Bot 读什么 | 未动 |
| V-8 | 单人/多人 | 未动；运行时目录按 DSH home 单实例假设 |

> （注：部分内容由豆包 AI 生成）

---

## §3.9 接成 DSH 模型路由（2026-12-06，已真机验证）

**做什么**：把 WorkBuddy 注册成 DSH 的 LLM provider（路由 `agent-gui`，模型 `workbuddy`），
ds-bot 给它某个 Bot 选上这个模型，那个 Bot 的回复就由 GUI 产出。ds-bot 一行没改，升级无痛。

**新增文件**
- `agent-gui-team/llm.js`：入口，`inject: ['llm']`，`ctx.effect(() => ctx.llm.registerAdapter(['agent-gui'], adapter))`
- `agent-gui-team/src/llm/adapter.js`：适配器（`providerInfo` / `providerRetryPolicy` / `listModels` / `resolveModel` / `stream`）
- `agent-gui-team/src/llm/gui-sessions.js`：`sessionId → GUI 会话标题` 映射，落 `$DSH_HOME/agent-team/gui-sessions.json`
- `agent-gui-team/src/drivers/workbuddy-chat.js`：会话级驱动（列卡/切卡/新建/投递/等答完/抽正文）
- `cordis.patch.yml` 第二行 `agent-gui-llm`；`package.json` 加 `exports['./llm']`

**契约要点（读 `dsh-llm/src/index.ts` 得到的，不是猜的）**
- 注册期会调 `adapter.providerInfo(provider)`（id 必须等于路由、name 非空）与 `adapter.providerRetryPolicy(provider)`
- `resolveModel` 返回 `context: { contextWindow }`（不是平铺字段）+ 可选 `defaultMaxTokens`
- 重试策略给 `{ mode:'normal', maxRetries:0 }`
- chunk 顺序：`block-start` → `text-delta` → `block-end` → `finish`；失败走 `finish{kind:'aborted',failure:{code,message}}`
- `purpose`：`session-title`/`compaction`/`handoff` 本地兜底；`steward`/`aside`/`auto-review` 直接失败

**GUI 侧的四个新坑（都已修）**
1. 「新建任务」有两个入口，必须点左侧 tab（`conversation-list-tab-button`），侧栏小图标点了没反应
2. 点 tab 后 `.cr-document` 消失（chars=-1），"新建成功"要按页面变化判，不看卡片数
3. 会话标题会从"用户原话"变成"模型短标题"，查找要三级退化 + 每轮回写
4. 切完会话输入框几何会漂，插入要重试（最多 3 次），并清残留草稿

**验证**：`llm-adapter-test`（不碰窗口）、`llm-entry-test`（入口+patch）、`live-two-bots`（真机：A 记得暗号、B 不知道）。

**下一步**：重启 DSH → 在 ds-bot 的 Bot 设置里选「WorkBuddy（Agent GUI）」→ 目视确认出现在选择器里。

---

## §3.10 进「本地 Agent」列表（2026-12-06）

上一版只解决"模型选择器里能选到 WorkBuddy"。ds-bot 的「创建 Bot › 本地 Agent」是另一套：
只认自己的引擎 + 用户加的 **ACP 兼容 CLI**。所以补了一层 ACP 服务端。

- `bin/agent-gui.cmd`（纯 ASCII；写死 `C:\Program Files\nodejs\node.exe`，因为 ds-bot 用干净环境起 CLI）
- `bin/agent-acp.mjs`（确认窗口在 → 接 stdio）
- `src/acp/server.js`（`initialize` / `session/new` / `session/load` / `session/prompt` / `session/cancel`）
- `bin/install-dsbot-agent.mjs`（写 `~/.dsh/bot/state.json` 的 `localAgents.custom[]`；要求 DSH 已退出；
  `--rename-group` 把分组标题改成「已接入 Agent GUI」，改 `ds-bot/client.js`，升级后要重跑）

一个 ACP 会话 = 一张 WorkBuddy 会话卡（映射同 `gui-sessions.json`），所以每 Bot 上下文仍隔离。
ds-bot 把团队指令 + Bot 身份 + 本轮消息拼进第一次 prompt，这层原样转发。

验证：`test/acp-test.mjs`（协议全流程）、`test/live-acp.mjs`（真机 11s 回话）、
干净环境 cmd 启动测试。

### 3.11 回复提取修正（2026-12-06）

用户重启 DSH 后发的第一条消息，Bot 聊天框里显示的回答是错的（GUI 实际已完成）。
根因是 `ask()` 用"发送前文本 → 发送后文本"的公共前缀差值取回答，而 WorkBuddy 的虚拟列表
在新会话里仍挂着上一段对话的节点（实测发送前 chars=221、已含 2 个「已完成」），差值截错位置；
完成判据又只看"文字连续静止"，运行中界面会长时间停在"等待模型响应"，于是提前收尾。

改法（`src/drivers/workbuddy-chat.js`）：

- `extractReply()`：取**最后一个「已完成」之后、"共消耗"之前**，逐行剔 UI 痕迹；
  结构在但这段为空就返回空，不回退把回显当回答；结构不在才退回 `cleanReply`。
- 完成判据：`「已完成」计数 > 投递前基线` 且 `!running`；辅以"文字动过 + 连续静止"兜底。
- 连带修掉会话名记错：新建会话那一轮不吃 `selected`（此时界面还高亮着上一个会话），
  改用"发送前没有、现在还多出来"的卡。这个 bug 会让 Bot 下一轮跑到别人的会话里说话。
- `matchCardIndex()`：模糊命中多张近似标题时按前缀重合挑最像，并列则返回 -1，宁可新开。

验证：`reply-extract-test.mjs`、`match-card-test.mjs`（离线）、`live-acp-long.mjs`、
`live-two-bots.mjs`（真机）。`test/host-smoke.mjs` 里过时的工具名断言同步修好。

### 3.12 第四份 GUI：Qoder CN（2026-12-06）

| GUI | 主 exe | 调试口 | 模型 id | 驱动 |
| --- | --- | --- | --- | --- |
| Qoder CN 0.6.2 | `C:\Users\99342\AppData\Local\Programs\Qoder CN\Qoder CN.exe` | 9225 | `qoder` | `src/drivers/qoder-chat.js` |

启动器在 `C:\Users\99342\AppData\Local\Qoder CN\Qoder CN Launcher`（里面只有 state.ini / install.ini），
真正安装目录是 `...\Local\Programs\Qoder CN`；用户数据 `~\AppData\Roaming\com.qodercn.app.stable`；scheme `qoder-cn-app`。

- 连页面：必须 `match: ['workbenchScope=primary','renderer/index.html']`。同端口还有一个 `externalDock.html`
  的 Dock 页（36x268），按 scheme 匹配会连错，然后"找不到输入框"。
- 输入/发送：`DIV.loop-rich-editor[contenteditable="true"]` + `Input.insertText`；
  `button[aria-label="发送消息"]` 打字后才出现，运行中变 `aria-label="停止生成"`。
- 判据：停止生成消失 + 发送消息回来 + `.markdown-presentation` 块数 > 基线。
- 模型：`[role="menuitem"][data-model-value]`，共 15 款（Auto / 快速 + 13 个真模型），
  **倍率符号是 `×`**，`parseModelLabel` 已兼容并归一成 `x`；「上新 / 错峰 N 折」进 note。
  Qoder 没有免费模型（最低 0.1×）。
- 登录：**直接读桌面接口**——`window.qoderDesktop.getAuthState()` 回
  `{ status:'signed-in', user:{ name:'凌凌凌宝强' } }`，`getAccountPlan()` 回 `{ planTierName:'Pro Trial' }`，
  所以「Agent GUI」那一行显示「凌凌凌宝强 · Pro Trial」。不要点左下按钮探昵称：未登录时点了会进登录等待页、
  主窗口被锁在 690x446，只能 taskkill 重启。
- 之前误报「未连接 / 未登录」的两条原因：①Qoder 是正常双击启动的，没有 `--remote-debugging-port`，
  9225 压根不存在 → 只能 `node bin/gui-launch.mjs --gui qoder` 冷启动；②驱动用 DOM 判登录，
  而登录后左下既没有「登录」按钮也没有「打开用户菜单」，被当成未登录 → 改成读桌面接口。
- 状态口 `45231/status` 现在回 `qoder: {ok:true, signedIn:true, account:'凌凌凌宝强', plan:'Pro Trial'}`。
  界面补丁 E 按 `signedIn` 判文案，未登录才显示「未登录」，连不上显示「未连接」。

### 3.13 第五～八份 GUI：TRAE 国际版 / ZCode / 妙手 / StepCode（2026-12-06）

| GUI | 主 exe | 调试口 | 模型 id | 驱动 | 真机状态 |
| --- | --- | --- | --- | --- | --- |
| TRAE（国际版） | `%LOCALAPPDATA%\Programs\Trae\Trae.exe` | 9226 | `trae-intl` | `trae-chat.js` + `TRAE_SOLO_SELECTORS` | 已接、**账号受限** |
| ZCode | `C:\Program Files\ZCode\ZCode.exe` | 9227 | `zcode` | `zcode-chat.js` | 已接、**无可用模型** |
| 妙手 | `%LOCALAPPDATA%\妙手\妙手.exe` | 9228 | `miaoshou` | `miaoshou-chat.js` | **跑通** |
| StepCode | `C:\Program Files\StepCode\StepCode.exe` | 9229 | `stepcode` | `stepcode-chat.js` | **跑通** |

**TRAE 国际版（9226）**：和 Trae CN 同源（VS Code 内核），但主界面是 **Solo 页**，
同端口还有个 `floatingButton.html` 的悬浮球页 —— `match` 必须收紧到
`['solo/solo','workbench.html']`，否则连到悬浮球，全部读空。
Solo 页 `.taskItem/.taskText/.turn/.chat-input-v2-input-box-editable/.chat-input-v2-send-button`
与 CN 版一致，**只有回答位置不同**：不在 `[data-toolcall-type="finish"]` 卡里，而在
`.turn__agent-message`（`.turn__agent-row--response`）。所以驱动没另写，只加了
`TRAE_SOLO_SELECTORS = { ...TRAE_SELECTORS, answer: '.turn__agent-message' }`，
由 `targets.js` 的 `driverOptions: { sel: 'solo' }` 交给 factory 换选择器。
运行态判据加了 `button[aria-label*="停止"|"中断"]`。
**死卡**：这个账号一发就问什么都回「该设备绑定的账户数量已达上限。」，底部显示 `anil ling · Free`，
换模型无效（Seed-2.1-Turbo / 内置模型都一样）。要能真答，得去官网解绑设备。

**ZCode（9227）**：`@zcode/desktop`，页面 `file:///C:/Program%20Files/ZCode/resources/app.asar/out/renderer/index.html`，
启动约 12 秒后才出 UI（早探是白底 Z 字 splash）。
输入区是 contenteditable（纯 Tailwind 类名，没有稳定 class，按"视口里最宽最靠下"取），
发送 `button[aria-label="发送"]`（空了 disabled），新建 `button[aria-label="新建任务"]`，
模型入口只有 `管理模型`（没有快速切换），账号是左下角 `aria-label=wybemets` 的按钮。
**死卡**：界面常驻提示「当前没有可用模型。请开通编程套餐或配置自定义模型。」，
`ask()` 检测到该提示直接抛 `NO_MODEL`，不干等。要能答，得开通套餐或配自定义模型。

**妙手（9228）**：`catpaw-moon`，页面 `file:///C:/Users/99342/AppData/Local/妙手/resources/app.asar/dist/index.html`，
启动约 10–20 秒出 UI。
- 输入 `DIV.catpaw-editor__content.mc-input`（Lexical）——**页面里有两个同名节点，必须取"在视口里"那个**
  （另一个 y≈-2272，是离屏缓存）。
- 发送 `button[aria-label="发送"]`，空时变 `aria-label="请输入内容后再发送"` 且 disabled；运行中变 `button[aria-label="停止"]`。
- 消息 `.catpaw-chatview-message`，正文 `.catpaw-ui-markdown`；任务行 `.session-list-row`；
  新任务 = 文本严格等于「新任务」的 `button`。
- 模型按钮没有 aria-label，文案就是模型名，位于底部输入区右侧（`y > innerHeight-120`）。
- 登录：左下角（`x<280, y>innerHeight-120`）那一片叶子文本，取最长的那个（会混进头像首字母，如 `l`）。
- 真机：投「只回复四个字：妙手通道已通」→ 轮询到 `msgCount` 增加、`停止` 消失，末条正文为「妙手通道已通」。

**StepCode（9229）**：Electron 壳 + 内嵌 web host，页面是 `data:text/html` 的 SPA，标题「Step Code」。
- 输入 `DIV.prompt-editor`（contenteditable）；发送 `button.send-button[aria-label="发送"]`；运行中 `button[aria-label="停止"]`。
- 每轮一个 `.conversation-turn`，里面 `article.message.user` / `article.message.assistant`，正文 `.message-body`。
- 会话行 `.project-sessions .session-title-wrap`（标题 `.session-title`）；新任务 `button[aria-label="新建任务"]`。
- 模型 `button.model-control[aria-label="模型与思考强度"]`，文案形如「step-5 中」（后面那半是思考强度）。
- 登录 `button.au-trigger[aria-label="账号：已登录"]` —— 直接读 aria-label 就行。
- 真机：投「只回复四个字：驱动已接」→ 回「驱动已接」。

**统一接线（本轮一起改的）**：
- `cordis.patch.yml` 的 `targets` 补成八条；`model-catalog.js` 的 `FALLBACK_MODELS` 补 `trae-intl / zcode / miaoshou / stepcode`。
- `chat-factory.js` 注册 `zcode-chat`、`stepcode-chat`，并把 `driverOptions.sel` 翻成选择器覆盖。
- `install-dsbot-agent.mjs` 的 `ENTRIES` 补四条（名字不带 GUI 后缀：TRAE / ZCode / 妙手 / StepCode）。
- `patch-dsbot-ui.mjs` 新增**补丁 F**：把「Agent GUI」归组正则从 `/workbuddy|agent gui|trae|qoder/i`
  放宽到含 `zcode|妙手|stepcode`，route 侧含 `agent-*` 六种，并给登录状态补上对应的猜 GUI 分支。

### 3.14 第九份 GUI：千问办公 QwenWorkCN（2026-12-06）

| GUI | 主 exe | 调试口 | 模型 id | 驱动 | 真机 |
| --- | --- | --- | --- | --- | --- |
| 千问办公 2.4.4 | `C:\Program Files\QwenWorkCN\2.4.4-26120201\QwenWorkCN.exe` | 9230 | `qwenwork` | `qwenwork-chat.js` | **跑通** |

之前盘点把「千问」判成「不建议」，是因为只看了 `QwenWorkCN` 这个名字，没实测。这次实测：
Electron 38.8.6 / Chrome 140，`--remote-debugging-port=9230` **冷启动就能开**，页面
`file:///C:/Program%20Files/QwenWorkCN/2.4.4-26120201/resources/app.asar/out/renderer/index.html`。
启动日志里能看到 `SecurityGuard native addon loaded`，但它只做安全校验，没有删调试开关、也没有反调试退出。

- 输入：中间输入区的 `[contenteditable="true"]`（Tailwind 类名，按"视口里最宽"挑，≈780×52）。
- 发送 `button[aria-label="发送消息"]`（空了 disabled），运行中变 `button[aria-label="停止生成"]`。
- 助手回答 `[class*="session-turn-reply"]`（纯文本节点）；用户消息 `[class*="session-user"]`。
- 任务行：左侧「任务」区里 class 含 `h-qw-space-height-item-label` 的按钮，`aria-label` 就是标题。
- 新任务 `button[aria-label="新任务"]`。
- 模型：底部那个 `aria-label` 恰好是模型名的按钮（如 `MiniMax-M4`），点开是 `z-[54]` 的浮层，
  条目文字是「名字 + 备注 + 速度档位」，例如 `MiniMax-M4 首发上线 较低`、`Ling-3.1-Flash 限时1折 极低`、
  `标准 会员限免 免费`。**没有倍率**，只有速度档位，所以 note 取档位。
- 登录：首页问候语「晚上好，4217」里的昵称；进了任务详情页就读不到，退回看 `账号菜单` 按钮在不在。
- 真机：直接投「只回复四个字：千问通道已通」→ 回「千问通道已通」，任务行自动建好；走 ACP 再投
  「只回复四个字：千问已接入」→ 回「千问已接入」，上报 15 个模型。
- 接线：targets 九条、`FALLBACK_MODELS.qwenwork`、`install-dsbot-agent` ENTRIES 九条、
  界面**补丁 G**（归组正则再加 `qwenwork|千问`，猜 GUI 分支插在最前）。
- 注意：它的主 exe 在版本号子目录里（`2.4.4-26120201\`），升级后路径会变，`targets.js` 要跟着改；
  根目录的 `Launcher.exe` 只是引导器，直接带调试参数启它没用。



### 3.15 图标：从各自安装目录里抠（2026-12-06）

ds-bot 的「本地 Agent」列表本来给每一行画首字母方块（`AgentLogo` 只认内置 CLI 的 logo，我们这种套壳 Agent 没有）。
现在改成用各份 GUI 自己的图标：

- `bin/build-icons.ps1`：按 id 依次找 **安装目录里自带的高分 png** → **.ico** → **exe 内嵌图标（PrivateExtractIcons 取 256px）**，
  统一缩到 128×128 PNG，写到 `$DSH_HOME/agent-team/icons/<id>.png`。实测来源：

  | GUI | 图标来源 |
  | --- | --- |
  | WorkBuddy / WorkBuddy AI | `Assets\Square150x150Logo.scale-150.png` |
  | Trae CN / TRAE 国际版 | exe 内嵌（256px，32px 那张太糊） |
  | Qoder CN | `.qoder-versions\*\resources\application-icons\qoder-light-windows.png`（自带 CN 角标） |
  | ZCode | `resources\icon.png` |
  | 妙手 | `resources\icon.png` |
  | StepCode | `resources\tray.ico` |
  | 千问办公 | `resources\tray-icon.png` |

- 插件状态口加路由 `GET /icon/<id>.png`（和 `/status` 同一个 45231 端口）。
- 界面**补丁 H**：`AgentLogo` 先按 route 猜 GUI id，再取图标；**必须 fetch → blob → data URL**，
  因为 `dsh-app://` 页面里直接 `<img src="http://127.0.0.1:45231/...">` 加载不出来（实测 onerror，
  同一地址 `fetch` 是 200；`data:` 图片正常）。取到后按 id 缓存在内存里，只拉一次。
- 读不到图标（没跑过 build-icons）自动退回原来的首字母方块。

## §3.16 后接的三份：Loomy / 商汤小浣熊 / 千问 GO（2026-12-06 补记）

这三份此前只落在「方案」文档里，这里补上交接要点。

### Loomy（讯飞，9231）
- 驱动 `src/drivers/loomy-chat.js`；模型名带空格和倍率（0.50x–2.00x），用专用 `parseLoomyModel` 拆
- 发送键偶发点不上 → 补点 + 回车兜底（与千问 GO 同一套思路）
- 图标取 `resources\app\resources\icons\loomy-macos.png`（512px）

### 商汤小浣熊（9232）
- 驱动 `src/drivers/raccoon-chat.js`；用户消息和助手消息同 class，靠 `.markdown-body` 判哪条是回答
- 模型菜单两级：底部模型键 → 浮层里那行模型名 → 才出列表，列表上不带倍率
- 发送后截图容易超时，读 DOM 不要读图

### 千问 GO（9233）
- 安装 `C:\Program Files\QianwenApp`，`qianwen.exe` 是阿里自家 Chromium 壳（Chrome/144），**没删**调试开关，冷启动带 `--remote-debugging-port=9233` 就能连
- `match` 只认 `qianwen.com/chat`；同端口还有 launcher 页和 `chrome://ai-desktop-plugin/*`
- 页面是网页工作台，输入是 Slate 编辑器 `div[data-slate-editor="true"]`，发送键 `button[data-workbench-primary-action="true"]`（空闲时 aria-label「发送消息」）
- 模型 7 个：高级 0.5x / 标准 0.3x / 极速 0.1x / Qwen4-Max（新）/ Qwen3.8-Max / Qwen3.8-Flash / DeepSeek-V4.1-Flash
- 两个坑：模型浮层残留会导致再点即关（`openModelMenu` 先 `menuOpen()` 早退）；窗口 hidden 时点发送被吞（发送后核对 + 补点 + 回车）
- 图标取 `5.4.0.318\qianwen.ico`

## §3.17 进入第 12 份之后的接线清单

- `src/drivers/targets.js`：现 **15 条** `GUI_TARGETS`（端口 9222–9236；`orca` 带 `env`，`doubao` 带 `killBy` + 独立配置目录）
- `cordis.patch.yml` 的 `targets` 必须同步加 id，**漏了状态口就只有少一份**（本轮实际踩到：DSH 起来后 `/status` 只报 11 个）
- `src/drivers/model-catalog.js` `FALLBACK_MODELS`：15 组兜底
- `bin/install-dsbot-agent.mjs`：`ENTRIES` 15 条（按 `--gui` 认条目，幂等）
- `bin/patch-dsbot-ui.mjs`：stage A–N；N 段管 `doubao` 归组，H 段管图标 id
- `bin/build-icons.ps1`：跑一遍才出 `icons/<id>.png`
- 顺序：杀 DSH → 打补丁 → `install-dsbot-agent.mjs` → 起 DSH，状态口应报 15 个 target

### MiniMax Code（第 13 份，9234）
- 安装 `C:\Users\99342\AppData\Local\Programs\MiniMax Code`，Electron + Chromium 148，asar 没删调试开关，冷启动带调试口就能连
- 页面是本地 `app://./archon`，选择器全走 `data-testid`（`message-textarea` / `send-button` / `message-item` / `user-message-text` / `sidebar-user-menu-trigger`）
- 助手正文只认 `.matrix-markdown.message-content`，同一个 item 里还混着「共执行 3 秒 / 134 token/s」和思考过程折叠块
- 运行中发送键会被卸载，最后一条回答挂「思考中 / 处理中 / 统筹中 / 完善中」；完成后恢复时间戳
- 模型菜单两级：模型键 → 卡片 → 卡片头部展开模型组；三款 M4 / M3.1-Flash / M3，无倍率
- 坑：卡片开着再点模型键会关掉（看 `aria-expanded`）；`M3` 是 `M3.1-Flash` 前缀，切换模型要精确比
- 图标取安装目录的 `uninstallerIcon.ico`

### OrcaTerm（第 14 份，9235）
- 安装 `C:\Users\99342\AppData\Local\OrcaTerm`，Tauri（Rust）+ WebView2，**不是 Electron**，没有 app.asar；版本 1.6.13
- 命令行 `--remote-debugging-port` 对它无效（exe 里 `remote-debugging` 零命中），只能靠进程环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9235`；`targets.js` 的 `orca` 因此多了 `env` 字段，`bin/gui-launch.mjs` 已支持透传
- 页面两条：主窗口 `http://tauri.localhost/` 和 `dynamic-island.html` 悬浮窗；后者 URL 也含 `tauri.localhost/`，`match` 写成正则 `/tauri\.localhost\/$/` 只认根页
- 驱动面板是右侧「OrcaTerm Agent」：Slate 输入框、`button.chat-ui-sender-btn-send`、`.agent-msg--assistant`、状态 `.orcaterm-task-execution-status__label`；模型 9 款全挂「限时免费」
- 坑：① Escape 会关掉整个 Agent 面板；② 左栏被起始页遮罩盖住，坐标点击无效，必须 `el.click()`；③ 正文加载比选中态慢一拍
- 它是运维执行型 Agent（会真敲命令，默认「请求批准」），驱动只投递与读答案、不代点批准
- 图标只能从 `OrcaTerm.exe` 里抽

### 豆包工作（第 15 份，9236）
- 安装 `C:\Users\99342\AppData\Local\Doubao\Application`，Doubao 2.38.20，Electron（Chromium 147）；没有 app.asar，逻辑在 `app\Doubao.dll`
- **主应用不能碰**：这是用户日常在用、办公模式跑在里面的主应用（本 agent 自己就住在里面）。按进程名 taskkill 会连主窗口一起关
  - 用独立配置目录另起一份：`--user-data-dir=C:\Users\99342\.dsh\agent-team\doubao-profile`
  - `targets.doubao.killBy = 'doubao-profile'`，`gui-launch` 只杀命令行含这片段的进程（实测主窗口 18 个进程零影响）
  - 独立配置按设备自动登录，实测直接带上账号
- 必须带 `--disable-features=CalculateNativeWinOcclusion`，否则被遮挡时页面判 hidden，模型下拉不挂载也点不开
- 三条 page：background / launcher / chat，只认 `doubao-chat/chat`
- 选择器全走 data-testid：`union_message`、`message_text_content`（`data-streaming`）、`button[aria-label="发送"]`、`chat_input_action_model`
- 坑：首启「手机控制电脑」引导层遮罩全页；侧栏类名带斜杠要 `[class*=]`；Radix 留空壳菜单
- 模型 18 档带倍率；「豆包 2.1 Pro」在免费体验账号上切不过去（弹套餐）
