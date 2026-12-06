# agent-gui-team

DSH 插件（bundle 形态）。给 Agent 团队装上 **GUI 的手**：让 WorkBuddy 这类桌面 Agent 在指定目录里真干活、真落文件。

**Route B**：任务板、成员、依赖、看板全部交给 DSH 原生 `agent-team`；本插件只提供「通道 + 驱动 + 三个工具」。

## 三个工具

| 工具 | 作用 |
|---|---|
| `gui_channels` | 有几条 GUI 通道、谁在忙、能产出哪些格式 |
| `gui_run` | 让 GUI 在指定目录干活 → 等完成 → 校验产物 → 回文件清单 |
| `gui_review` | 让 GUI 审一个目录 → 回 `pass` / `fixHint`，同时落一份 md |

设计上只有一条规矩：**产物走文件系统，不走对话**。`gui_run` 收绝对路径，GUI 直接写进去，调用方读同一目录——不经手任何"聊天里贴结果"的环节。

## 给这只手设定身份

有界面了：**设置 › Agent GUI 团队**。四个输入框，保存即写进 profile 配置，字段是 volatile，**不用重启插件，下一单就用新的人设**。

| 字段 | 投递位置 | 用于 |
|---|---|---|
| `identity` | 正文第一行「你是「X」」 | `gui_run` |
| `prompt` | 「【常驻要求】」段 | `gui_run` |
| `reviewIdentity` | 正文第一行 | `gui_review` |
| `reviewPrompt` | 「【常驻要求】」段 | `gui_review` |

执行和审查两套分开写：混成一套的后果是「不要质疑需求」这类执行偏好会让审查员闭眼放行。

不改界面也能改 `cordis.patch.yml` 顶层的同名四个字段（配置是唯一源头，界面写的也是它）：

```yaml
config:
  identity: 文档执行员
  prompt: |
    你负责把需求落成可交付的文档，不是陪聊。
    - 先确认目标目录存在，再动手写
    - 不编数据，缺信息写"待补"并点名
    - 不回显指令，不长篇解释过程
```

拼出来的投递正文（`buildExecPromptText`）：

```
【任务 G-1】你是「文档执行员」，只做下面这一件事。

【常驻要求】
你负责把需求落成可交付的文档，不是陪聊。
- ...

产物要求：md 格式，全部写进这个目录（绝对路径）：
D:\work\demo

【具体工作】
<brief>

完成后，最后单独一行输出 <<DONE>>。
```

**为什么不是系统提示词**：GUI 只吃对话，没有 system 通道，所以常驻要求只能随每条消息一路带上。效果是每轮都在最前面；代价是每条消息长一点（几百字无影响）。`gui_run` 的 `identity` 参数可以按次覆盖角色名，`prompt` 始终用配置里的。

优先级：`gui_run.identity` 参数 > 顶层 `identity` > 通道 `identity` > 通道 `label`。空字符串一律当"没设"，往下兜底。

界面实现见 `client.js`（`settings.section` 槽位 + `ctx.configForms`）；设置页只在 Host 暴露该名字空间时出现。

## Bot 名单（聊天里直接管，设置里没有入口）

管理全部收在**聊天输入框上方那一条**，对齐 ds-bot「打开就是聊天、Bot 在聊天里配」的习惯：

- 收起时：`Bot [下拉] [管理]`。下拉选中即生效——之后派活不点名就用它。
- 展开时：直接改当前 Bot 的名字 / id / 绑定的手 / 身份 / 提示词 / 审查人设 / 格式；能新增、能删除；选「默认人设」时改的是全局那套。

设置侧边栏里**不再有**「Agent GUI 团队」这一项（`settings.section` 已摘掉）。

配置长这样：

```yaml
bots:
  - id: ppt                # 派活时用它
    name: PPT 专家          # 也认名字
    identity: PPT 排版执行员
    prompt: |
      你只做版式，不改文案内容。
      - 每页不超过 6 行字，字号不小于 18pt
    reviewIdentity: 版式验收员
    reviewPrompt: 只挑版式问题：溢出、错位、字号过小。
    formats: [pptx, pdf]
    channelId: ch-01       # 绑哪只手，留空 = 任意空闲通道
activeBot: ''              # 聊天里选中的 Bot；留空 = 默认人设
```

派活：

> 用 `gui_run`，`bot: ppt`，在 `D:\work\提案` 出一份 8 页的产品介绍。

规则：

- `bot` 参数写 id 或名字都认；不写就用 `activeBot`（聊天里选中的那个）；都为空走默认人设
- 点名不存在的 Bot 直接报 `NO_BOT` 并列出可选项——`activeBot` 指向已删除的 Bot 也一样报错，不会偷偷降级
- 人设优先级：调用参数里的 `identity` > Bot 的 > 全局默认 > 通道的 > 通道名
- 通道优先级：调用参数 `channelId` > Bot 的 `channelId` > 任意空闲通道
- 审查各取 `reviewIdentity` / `reviewPrompt`，没配就回落到默认审查人设

**和 ds-bot 的差别（不糊弄）**：ds-bot 是 DSH 的完整复刻发行版，能改侧边栏、能建独立会话，所以 bot 是左侧一条条长对话、还能组队群聊。本插件是第三方插件，DSH 只给 `conversation.composer.dock`、`settings.section`、右侧面板这几个槽位，**既不能改侧边栏，也不能给每个 Bot 建独立会话**。所以这里能对齐的是「加 Bot、在聊天里配它、派活时点它」这层；做不到的是「每个 bot 一条持续对话、左侧列表」。要实现后者只能装 ds-bot 本体，或用 DSH 原生「使用智能体团队」把每个 Bot 映射成一个 subagent。

## 已实测（2026-12-06，WorkBuddy 5.12.3）

```
[gui_run]    15s  产物 why-filesystem-artifacts.md
[gui_review] 18s  通过，结论落 .review/R-20261206-012028.review.md
```

## 跑测试

```bash
node test/run.mjs             # 6/6：四跳流水线（legacy 参考实现）+ 租约 + 重试预算
node test/gui-tools-smoke.mjs # 三工具注册、绝对路径校验、能力筛选、并行排队不串产物
node test/prompt-test.mjs     # 身份与前置提示词：拼接顺序、原样保留、落盘、清空
node test/config-schema-test.mjs # 配置 schema、volatile 字段、客户端注册结构
node test/entry-check.mjs     # 按 loader 方式调入口 + 真实 patch 配置
node test/probe-workbuddy.mjs # 只读探针：CDP 通不通、选择器还在不在
node test/live-b.mjs          # 真机：gui_run + gui_review（会真的发消息）
```

前置：WorkBuddy 冷启动带 `--remote-debugging-port=9222`，`http://127.0.0.1:9222/json/version` 能出 JSON。

## 目录

```
agent-gui-team/
├─ package.json          # dsh.bundle.patch → ./cordis.patch.yml
├─ cordis.patch.yml      # 插入一行：插件本体 + 通道声明
├─ plugin.js             # 懒加载入口：name / inject / apply
├─ src/
│  ├─ host.js            # 三个工具 + 通道池接线
│  ├─ core/
│  │  ├─ channel-pool.js # 租约、排队、残留租约清理
│  │  ├─ store.js        # 只有 channels（Route B 之后不再有 Bot/群）
│  │  ├─ paths.js        # $DSH_HOME/agent-team
│  │  └─ pipeline.js     # legacy 四跳，保留作参考实现与 mock 测试
│  └─ drivers/           # cdp（内置 WebSocket）、workbuddy（真驱动）、mock
├─ test/
└─ ui/                   # 右侧面板：未做（要 client 打包链）
```

## 四条踩过的坑（别再踩）

1. **别固定会话工作区。** 给绝对路径就能写（实测 15–20s 落盘）。会话工作区是"项目分组"，按任务切不现实。
2. **别用「已完成」计数判完成。** `.cr-document` 是虚拟列表，老节点会卸载，计数会停住甚至倒退。
   可靠信号：目标目录指纹变了 + 「停止」按钮不在。
3. **「发送」按钮空输入时是 disabled**，不能当空闲信号。空闲 = 「停止」不存在。
4. **DSH 的 UI 清单字段是 `dsh.client`**，不是 `dsBot.ui`（后者在 0.2.2-rc.5 里根本不存在）。

## 硬约束

1. 不 patch `@deepseek-ai/dsh*`。
2. 不写 `<bot-home>/state.json`（ds-bot 的 `state.lock` 单写者领地）。
3. 不 import 任何 `@deepseek-ai/*`：外部插件装在 profile 里，peer 包解析不到；`ctx.tools.register` 收纯对象即可。
4. 运行时数据只落 `$DSH_HOME/agent-team/`。

## 安装 / 卸载

```bash
# 开发用 link:（指向源码，改代码即时生效；已装在 desktop profile 上）
dsh plugin --profile desktop add link:C:\Enter\dsh-plugins\agent-gui-team

# 发布用 file:（会把整目录拷贝进 node_modules，改源码不生效，必须重装）
dsh plugin --profile desktop add file:C:\Enter\dsh-plugins\agent-gui-team

# 卸
dsh plugin --profile desktop remove agent-gui-team
```

**踩过的坑**：`file:` 是**拷贝**不是链接——装完之后新增的文件不会进去，报 `Cannot find module .../channel-pool.js`。
开发阶段一律用 `link:`；只有打包发版才用 `file:`。

装完由 `cordis.patch.yml` 插入插件行；通道配置在同一个文件的 `config.team.channels` 里改。

## 把 WorkBuddy 接成模型路由（`agent-gui`）

除了三个工具，这个包还导出第二个入口 `agent-gui-team/llm`，它把 WorkBuddy 注册成
DSH 的一个 **LLM provider**（路由 `agent-gui`，模型 `workbuddy`）。注册之后：

- DSH / ds-bot 的模型选择器里多一项「WorkBuddy（Agent GUI）」；
- 给 ds-bot 里某个 Bot 选上它，那个 Bot 就由 GUI 来答；
- **Bot 的名字、身份提示词、长会话、群聊、记忆仍然是 ds-bot 的**，一行 ds-bot 代码都不用改。

### 用起来

1. 带调试口启动 WorkBuddy，窗口留着别关：

   ```powershell
   & "C:\Program Files\WorkBuddy\WorkBuddy.exe" --remote-debugging-port=9222
   ```

2. 重启 DSH（`cordis.patch.yml` 有两行：`agent-gui-team` 和 `agent-gui-llm`）。

3. 在 ds-bot 里新加一个 Bot，把它的模型选成「WorkBuddy（Agent GUI）」。
   身份、提示词照旧填在 Bot 自己身上——它们会作为「常驻要求」随每轮投递进去。

### 上下文怎么分

**一个 Bot 一张 GUI 会话。** 映射键是 ds-bot 的 `sessionId`，值是 WorkBuddy 左侧会话卡的标题，
落在 `$DSH_HOME/agent-team/gui-sessions.json`：

```json
{ "sessionId-abc": { "label": "记住暗号青柠并确认收到", "at": 1796494211447 } }
```

每轮对话前先切回自己那张卡；卡片被删了会自动新建一张并把映射更新。
所以 A 的上下文不会跑到 B 那儿，也不会共用同一个窗口里的"当前会话"。

### 你该知道的取舍

- **GUI 只有一个窗口**：所有请求全局排队，第二个请求等第一个说完。等太久就是 `GUI_BUSY/GUI_TIMEOUT`。
- **不服务插队类用途**：`steward` / `aside` / `auto-review` 直接返回失败，避免后台请求冲掉真人对话；
  `session-title` / `compaction` / `handoff` 在本地用文本兜底，不打扰 GUI。
- **没有工具调用**：GUI 自己动手（写文件、开终端），不会回传 tool-call。回到 ds-bot 的只有一段文字。
- **正文是"读屏"来的**：靠发送前后对比 + 剥掉回显/时间戳/消耗统计。长会话里虚拟列表会卸载老节点，
  极端情况下只拿到后半段。
- **报错码**：`GUI_OFFLINE`（WorkBuddy 没开或没开调试口）、`GUI_TIMEOUT`、`CHANNEL_NOT_IDLE`、
  `APPROVAL_STUCK`（GUI 弹了授权框，需要人点一下）、`INVALID_REQUEST`（插队类用途）。

### 自检

```bash
node test/llm-adapter-test.mjs   # 契约/隔离/用途分流/并发（不碰真窗口）
node test/llm-entry-test.mjs     # 入口导出、注册期元数据、patch 配置行
node test/live-two-bots.mjs      # 真机：两个 Bot 各说各话，验证上下文隔离
```

## 出现在「创建 Bot › 本地 Agent」里（ACP CLI）

上面那条路由只让 WorkBuddy 出现在 **模型选择器**。ds-bot 的「本地 Agent」列表不认模型路由：
它的自定义项只有一条路——**一个会说 ACP 的 CLI**（`local-agent-add` → `local-acp:<id>`）。
所以这个包另外提供了一个 ACP 服务端，把自己伪装成一个本地 Agent CLI：

```
bin/agent-gui.cmd        ← ds-bot 要的"命令"
  └─ bin/agent-acp.mjs   ← stdio 上跑 ACP
       └─ src/acp/server.js  ← initialize / session/new / session/load / session/prompt / cancel
            └─ WorkBuddy 窗口里的对话
```

- 每个 ACP 会话 = 一张 WorkBuddy 会话卡，所以**每个 Bot 的上下文还是分开的**；
- ds-bot 会把 Bot 的身份、团队指令和本轮消息拼进第一次 prompt，原样转给 GUI；
- 回复以 `session/update` 流式吐回去，结束回 `stopReason: end_turn`；
- GUI 弹授权框时回 `error`，ds-bot 会把原因显示在聊天里。

### 登记（二选一）

**A. 手动加（立刻生效）**：DSH › 设置 › 本地 Agent › 自定义 Agent › 添加 Agent

| 字段 | 值 |
| --- | --- |
| 名称 | `WorkBuddy`（就是 GUI 的名字，不带 "GUI" 后缀） |
| 命令 | `C:\Enter\dsh-plugins\agent-gui-team\bin\agent-gui.cmd` |
| 参数 | `--gui <id>`（如 `--gui trae`） |

**B. 脚本加（可顺带改分组标题）**：先完全退出 DSH，再

```powershell
node C:\Enter\dsh-plugins\agent-gui-team\bin\install-dsbot-agent.mjs --rename-group
```

`--rename-group` 会把这一组的标题从「自定义 Agent」改成「已接入 Agent GUI」
（直接改 `ds-bot/client.js` 里的一个文案，改前 `.bak-gui-*` 备份；ds-bot 升级后要重跑）。
不加这个参数就只是登记，不改任何 ds-bot 文件。

然后：`--print` 只预览、`--remove` 撤销。

### 为什么不用 ACP 也能用，为什么还做 ACP

- 只想让 Bot 用 GUI 当大脑：选模型那套（`agent-gui`）更省事，不碰 ds-bot。
- 想让它出现在「本地 Agent」列表、和 Claude Code / Codex 并列：只有 ACP 这条路。


### 界面分组：单独一个「Agent GUI」

ds-bot 没有插件点能插进"创建 Bot"那张卡片，所以这一处只能改它的打包产物
`client.js`（改前自动备份，脚本幂等）：

```powershell
node bin/patch-dsbot-ui.mjs            # 打补丁
node bin/patch-dsbot-ui.mjs --revert   # 用最近的备份还原
node bin/patch-dsbot-ui.mjs --print    # 只看会改什么
```

改动只有三处：`CliList` 改名为 `CliList_Vanilla`、插入 `CliList_Groups`、两处调用点换名字。
效果：运行方式选「本地 Agent」后，列表分成两块——

```
Agent CLI         ← Claude Code / Codex CLI …
Agent GUI         ← WorkBuddy / WorkBuddy AI / Trae CN / Qoder CN
```

没有 GUI 项时完全走原逻辑，界面一个字都不变；只有 GUI 项时也不会出现"没有找到 Agent CLI"的空态。
ds-bot 升级会覆盖 `client.js`，升级后重跑一次。

## 回答是怎么从界面里取出来的（2026-12-06 修正）

界面文本长这样（真机）：

```
<你的话回显>
02:35
WorkBuddy
已完成 11s
<它的回答>
共消耗
0
0.62
Hy4 flash
02:35
```

取法：**最后一个「已完成」之后、"共消耗"之前**，再逐行剔掉时间戳/`WorkBuddy`/纯数字/模型名/
`思考中`/`等待模型响应`/`准备中`/`已处理 Ns`/`已消耗` 这类 UI 痕迹。

以前是拿"发送前后的文本差"，但新会话里会残留上一段对话的节点，差值会截错位置——
表现就是"重启后第一条消息，聊天框里的答案不对，而 GUI 其实做完了"。别再改回去。

说完的判据：`「已完成」计数比投递前多` 且 `没有停止按钮`。只看"文字不动"会提前收尾，
运行中界面能连续好几秒停在"等待模型响应"。

新增测试：`test/reply-extract-test.mjs`（取文本）、`test/match-card-test.mjs`（找会话卡）、
`test/live-acp-long.mjs`（真机长提示词一轮）。

## 两份 GUI：WorkBuddy + WorkBuddy AI（2026-12-06）

本机装了两份同源产品，界面一模一样（选择器通用），区别只在安装目录和调试端口：

| GUI | 安装目录 | 用户数据 | 调试口 | 模型 id / 通道 |
| --- | --- | --- | --- | --- |
| WorkBuddy | `C:\Program Files\WorkBuddy` | `~/.workbuddy` | 9222 | `workbuddy` / `ch-01` |
| WorkBuddy AI | `C:\Program Files\WorkBuddyAI` | `~/.workbuddy-ai` | 9223 | `workbuddy-ai` / `ch-02` |

清单写在 `src/drivers/targets.js`，加第三份只要在那张表里加一行。

**启动**（Electron 只有冷启动才认调试开关，已经在跑的话要先退出再起，脚本会代劳）：

```powershell
node bin/gui-launch.mjs --gui workbuddy       # 9222
node bin/gui-launch.mjs --gui workbuddy-ai    # 9223
node bin/gui-launch.mjs --check --gui workbuddy-ai   # 只看有没有开
```

**在 ds-bot 里**：`node bin/install-dsbot-agent.mjs` 会把两份都登记进「本地 Agent › Agent GUI」
（`--only workbuddy-ai` 只登记一份）。模型选择器里也会各出现一条：
「WorkBuddy（Agent GUI）」和「WorkBuddy AI（Agent GUI）」。

**上下文隔离**：同一个 Bot 在两份 GUI 里各有一张会话卡，映射键是 `guiId::sessionId`
（`gui-sessions.json`），互不抢卡；写锁也按 GUI 分开，两个窗口可以同时干活。

## 第四份 GUI：Qoder CN（2026-12-06）

| GUI | 安装目录 | 调试口 | 模型 id / 通道 | 驱动 |
| --- | --- | --- | --- | --- |
| Qoder CN | `C:\Users\99342\AppData\Local\Programs\Qoder CN`（启动器在 `...\Local\Qoder CN\Qoder CN Launcher`） | 9225 | `qoder` | `src/drivers/qoder-chat.js` |

Qoder CN（0.6.2 / Electron 43）也是 VS Code 系的 AI IDE，但工作台是它自己的一套，Trae 的选择器一个都不能用。

```powershell
node bin/gui-launch.mjs --gui qoder           # 冷启动带 9225
node bin/gui-launch.mjs --check               # 四份一起体检
node bin/install-dsbot-agent.mjs --only qoder # 登记进「本地 Agent › Agent GUI」
```

**连页面时必须收紧 match**：同一个 9225 端口下还有一个 `externalDock.html` 的 Dock 页（只有 36x268），
按 scheme `qoder-cn-app` 匹配会连到它，然后"找不到输入框"。所以要 `workbenchScope=primary`（主窗口 URL 里带这个）。

**发送与判据**：输入框是 `DIV.loop-rich-editor[contenteditable="true"]`（必须 `Input.insertText`）；
`button[aria-label="发送消息"]` 打字后才出现，运行中变成 `aria-label="停止生成"`。
所以"说完了" = 停止生成消失 + 发送消息回来 + `.markdown-presentation` 块数超过基线。

**倍率的符号是 `×`**（`MiniMax-M4 上新 0.16×`），WorkBuddy/Trae 都是 `x`。`parseModelLabel` 统一归一成 `0.16x`，
条目里的「上新 / 错峰 N 折」进 `note`。Qoder 目前没有免费模型，最便宜 0.1×。

**登录状态**：直接问 Qoder 自己的桌面接口，最准也最省事 ——
`window.qoderDesktop.getAuthState()` 回 `{ status: 'signed-in', user: { name, phone } }`，
`getAccountPlan()` 回 `{ planTierName: 'Pro Trial' }`。所以这一行显示「凌凌凌宝强 · Pro Trial」。
接口不可用（版本变了）才退回 DOM：出现 `aria-label="登录"` 记为未登录。
别去点左下那个按钮读昵称 —— 未登录时点了会进登录等待页并把主窗口锁在 690x446，只能重启进程。

**必须在调试口下运行**：Qoder 正常双击启动不带 `--remote-debugging-port`，9225 不存在，
列表里就会显示「未连接」——那时它其实登录着，只是我们连不上。要让 DSH 读得到，
用 `node bin/gui-launch.mjs --gui qoder` 冷启动一次。

**踩过的坑**：

- `connectPage` 抢到 Dock 页 → 必须用 `workbenchScope=primary`
- 点「打开用户菜单」触发登录流程，窗口锁死在登录页，只能 taskkill 后重来
- 模型下拉的行是 `[role="menuitem"][data-model-value]`，收起用 Esc

新增测试：`test/qoder-test.mjs`（清洗 / 标题匹配 / 目标表 / 驱动工厂 / 选择器 / 倍率 ×）。

## 第三份 GUI：Trae CN（2026-12-06）

| GUI | 安装目录 | 调试口 | 模型 id / 通道 | 驱动 |
| --- | --- | --- | --- | --- |
| Trae CN | `C:\Users\99342\AppData\Local\Programs\Trae CN` | 9224 | `trae` | `src/drivers/trae-chat.js` |

Trae CN（1.107.1 / Electron 39）是 VS Code 系的 AI IDE，界面和 WorkBuddy 完全不同，
所以单独写了驱动；对上层（LLM 适配器 / ACP）接口和 `workbuddy-chat` 一模一样。

```powershell
node bin/gui-launch.mjs --gui trae            # 冷启动带 9224
node bin/gui-launch.mjs --check               # 四份一起体检（不带 --gui 就全查）
node bin/install-dsbot-agent.mjs              # 四条一起登记进「本地 Agent › Agent GUI」
```

**模型**：默认切到 `DeepSeek-V4.1-Flash`（0.06x，便宜、不排队）。免费模型 `Kuka-T` 常年在排队
（实测"排在 4280 位"），别用。每轮会消耗账户积分，驱动只在当前不是这款时才去点下拉框。

**回答取法**：Trae 的回答不是聊天气泡，是任务计划里的完成卡 ——
只认 `[data-item-type="plan-item:toolcall"][data-toolcall-type="finish"]` 里的 `.markdown-renderer`，
运行中看 `[data-item-type="task:tail"]`（界面上就是"思考中"）。

### 最大的坑：窗口最小化时列表不渲染

Trae 的会话列表是虚拟列表，窗口最小化/被挡住时 `document.visibilityState === 'hidden'`，
**消息其实已经发出去了、模型也已经答了、积分也扣了，但 DOM 里一条 `.turn` 都不渲染**。
表现：`ask()` 成功插入、成功点了发送，然后一直读不到回答，最后返回"（Trae 没有返回文字…）"，
界面上那个任务还是空白的。这不是发送失败，是"看不见"。

改法：投递前先 `ensureVisible()` —— 不是 `visible` 就用 `src/drivers/win-focus.js` 把窗口
**恢复出来但不抢焦点**（`SW_SHOWNOACTIVATE`），等到 `visibilityState === 'visible'` 再发；
投递后 8 秒还没动静也会再恢复一次。只有恢复之后仍然读不到（极少见）才退一步提到前台。

另外 `gui-launch` 给 Trae 冷启动时带了这几条，让"被别的窗口盖住"不算隐藏：

```
--disable-backgrounding-occluded-windows
--disable-renderer-backgrounding
--disable-background-timer-throttling
--disable-features=CalculateNativeWinOcclusion
```

实测：Trae 最小化时跑一整轮 ACP（新会话 + 一问一答），前台窗口始终停在用户原来的 Chrome 上，
不会被切走 —— 只是 Trae 从任务栏弹回来一个非活动窗口。

还有一个连带修的坑：Trae 的页面 title 会变成当前任务名（不一定是 `TRAE CN - Agent`），
按标题匹配 target 会连不上；`connectPage` 现在按"标题或 URL 包含"匹配、可传数组/正则，
并且启动瞬间 target 还没注册时会等一会儿再连。

### 其它踩过的坑

- 模型下拉是虚拟滚动，不先 `scrollIntoView({block:'center'})` 直接按坐标点会点到窗口外面
- `Emulation.setDeviceMetricsOverride` 改了视口尺寸也没用，隐藏就是隐藏，只能把窗口亮出来
- 新建任务后编辑框的几何是新的，点之前要重新取一次坐标

新增测试：`test/trae-test.mjs`（清洗 / 标题匹配 / 目标表 / 驱动工厂）、
`test/live-acp.mjs`（真机，`ACP_ARGS='--gui trae'`）。

### 读模型（只读，不改选择）

驱动和 CLI 都能读当前用的是哪款、还能选哪些：

```powershell
node bin/gui-models.mjs --gui trae        # Trae CN：当前 + 23 个可选（带折扣价/备注）
node bin/gui-models.mjs --gui workbuddy   # WorkBuddy：当前 + 79 个可选（含 DSH 已注册的路由）
```

代码里：

```js
const chat = createChatFor('trae')
await chat.currentModel()   // 'DeepSeek-V4.1-Flash'（读触发按钮上的字，不用点开面板）
await chat.listModels()     // [{ name, note, price, raw, selected? }, …]
```

实现要点：两个下拉都是虚拟滚动（WorkBuddy 79 条、可视区只有 9 条；Trae 列表 276px 高），
所以是"点开 → 边滚边收 → 再关掉"，不是一次性读 DOM。WorkBuddy 对 Esc 不敏感，收起要靠
再点一次触发器；Trae 用 Esc 就关。两份的条目结构也不一样：WorkBuddy 名字/徽标/消耗是三个
独立 span（`__item-name` / `__item-badge` / `__item-credits`，选中态是 `--selected` 类），
Trae 是整行 innerText 拼在一起，得按"最后一个 `\d.x` 是价格"拆（`src/drivers/model-label.js`）。

## 模型怎么铺：GUI 内部模型也能在插件里选（2026-12-06）

模型选择器现在是两层：

| 层 | 例子 | 含义 |
| --- | --- | --- |
| 一份 GUI 一个 | `Trae CN（Agent GUI）` / `WorkBuddy（Agent GUI）` | 用这份 GUI **界面里当前那款**模型 |
| GUI 内部模型 | `DeepSeek-V4.1-Flash · Trae CN`、`Hy4 flash · WorkBuddy` | 指名道姓用这款；每轮投递前核对，不一致就先切 |

清单来源：`$DSH_HOME/agent-team/gui-models.json`，由
```powershell
node bin/refresh-models.mjs            # 四份都刷（会点开各 GUI 的模型下拉，只读不选）
node bin/refresh-models.mjs --gui trae
```

生成；没缓存时退回 `src/drivers/model-catalog.js` 里的兜底清单。刷完重启 DSH 生效。

**名字里带倍率**：`displayNameOf()` 统一拼成 `模型名 · 0.06x`，免费（价格 0x / 0.00x，或备注写着
「免费 / Free」）一律写 `模型名 · 免费`。所以模型选择器里看到的是
`DeepSeek-V4.1-Flash · 0.06x · Trae CN`、`Kuka-T · 免费 · Trae CN` 这种形式。

绿色字体靠一次 UI 补丁（ds-bot 的模型列表是纯文本渲染，没有插件点）：

```powershell
node bin/patch-dsbot-ui.mjs --print   # 看会改什么
node bin/patch-dsbot-ui.mjs           # 打补丁（分组 + 倍率上色，幂等）
```

补丁 B 在模型行里把 `· 倍率` 那一段拆出来单独上色：**「免费」= 绿色（#16a34a、加粗）**，其它倍率用浅灰。
ds-bot 升级会覆盖 `client.js`，升级后重跑一次就好；`--revert` 用最近的备份还原。

**每轮投递前都会核对一次**（用户选的）：`adapter.run()` 里先 `chat.ensureModel(要的模型)`，
已经是它就直接过（`currentModel()` 只读触发按钮上的字，不点面板），不是才点下拉切。
切不动（GUI 没开、下拉里找不到）只记一条日志，按当前模型继续，不会把这一轮打挂。

**约束（必须知道）**：Trae / WorkBuddy 的模型是**应用级**的，不是会话级。同一个 GUI 上
两个 Bot 选了不同模型，就是每轮互相切一次——串行闸门能保证不出错，但每次切会多几秒界面操作，
而且会改掉那个窗口里的全局选择。真要让两个 Bot 长期各用各的模型，绑不同 GUI（9222 / 9223 / 9224 / 9225）。

**切模型的两个坑**（真机踩的）：

- Trae 的下拉盒子只有 276px 高，23 行全挂载但超出盒子的那些行，按坐标点会点到盒子外面的
  输入框/发送键。必须先滚进盒子、重新量坐标再点。
- 名字不能 `includes` 乱配：`Kimi-K3` 会先撞上 `Kimi-K3.1-Pro-Highspeed`。按"整行等于名字"
  或"名字 + 空格开头"匹配。

## 「本地 Agent」里也要能选到 GUI 的模型（2026-12-06）

现象：Bot 详情里选了「Agent GUI」，模型下拉只有一个「CLI 默认」。

原因在 ACP 协议层，不在 UI：ds-bot 只从 `session/new` 回复的
`models.availableModels`（或 `configOptions` 里 category=model 的选项）读清单，我们以前回的是
`models: []`，它就当这个 CLI 只有默认模型。

现在 `src/acp/server.js`：

- `session/new` / `session/load` 回 `models: { currentModelId, availableModels }`；
  `currentModelId` 优先读 GUI 实况（`chat.currentModel()`，3 秒超时），读不到退回缓存里的 `current`。
- `session/set_model` 记下"这个 ACP 会话要哪款"，非法 modelId 回 `-32602` 而不是静默吞掉。
- `runPrompt()` 投递前先 `chat.ensureModel(那款的名字)`，已经在它上面就跳过。

`bin/agent-acp.mjs` 从 `gui-models.json` 展开本 GUI 的清单当 `availableModels`：
`modelId` 用 slug（`deepseek-v4.1-flash`），`name` 就是界面上的名字（`DeepSeek-V4.1-Flash`）。
清单是进程启动时读缓存，所以**刷完模型缓存要重开 Bot 会话**（或重启 DSH）；窗口没开也不影响列表。

验证（不需要点界面）：

```powershell
node test\acp-test.mjs                     # 含模型协商用例
node test\live-acp-models.mjs             # 真 CLI：session/new 报几条、set_model 收不收
node test\live-dsbot-parse.mjs workbuddy  # 用 ds-bot 自己的 modelsFromProbe 解析，确认条目形状
```





## 目前接进来的 15 份 GUI（2026-12-07）

| id | 名称 | 端口 | 启动 |
| --- | --- | --- | --- |
| `workbuddy` | WorkBuddy | 9222 | `node bin/gui-launch.mjs --gui workbuddy` |
| `workbuddy-ai` | WorkBuddy AI | 9223 | `--gui workbuddy-ai` |
| `trae` | Trae CN | 9224 | `--gui trae` |
| `qoder` | Qoder CN | 9225 | `--gui qoder` |
| `trae-intl` | TRAE 国际版 | 9226 | `--gui trae-intl` |
| `zcode` | ZCode | 9227 | `--gui zcode` |
| `miaoshou` | 妙手 | 9228 | `--gui miaoshou` |
| `stepcode` | StepCode | 9229 | `--gui stepcode` |
| `qwenwork` | 千问办公 | 9230 | `--gui qwenwork` |
| `loomy` | Loomy（讯飞） | 9231 | `--gui loomy` |
| `raccoon` | 商汤小浣熊 | 9232 | `--gui raccoon` |
| `qianwengo` | 千问 GO | 9233 | `--gui qianwengo` |
| `minimax` | MiniMax Code | 9234 | `--gui minimax` |
| `orca` | OrcaTerm（腾讯云终端） | 9235 | `--gui orca`（调试口靠 `env`，见下） |
| `doubao` | 豆包工作 | 9236 | `--gui doubao`（独立配置目录，见下） |

加第 16 份要同时改五处，漏一处就会出问题：

1. `src/drivers/targets.js` 加 target（端口、match、进程名、exe、驱动名、启动参数）；
2. `src/drivers/chat-factory.js` 注册驱动；
3. `src/drivers/model-catalog.js` 加兜底模型；
4. **`cordis.patch.yml` 的 `targets` 加 id** —— 漏了状态口只报旧数量（实测踩过：12 份只报 11 个）；
5. `bin/install-dsbot-agent.mjs` 的 `ENTRIES` 加条目，再跑一遍登记。

图标：在 `bin/build-icons.ps1` 加一行来源，然后 `pwsh -File bin/build-icons.ps1 -Force`。

ACP 两个入口已经改成通用名：`bin/agent-gui.cmd`（壳，参数 `--gui <id>`）和 `bin/agent-acp.mjs`（服务端）。
改名后 `state.json` 里的老条目要跟 installer 重跑一次刷新 `command` 字段。

### OrcaTerm 这种 Tauri + WebView2 的 GUI

它不是 Electron，命令行给 `--remote-debugging-port` 完全无效（扫 exe 里 0 处 `remote-debugging`），
调试口只能靠进程环境变量开，所以 `targets.js` 的这条多了个 `env` 字段，由 `bin/gui-launch.mjs` 透传：

```js
env: { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9235' }
```

手工启动等价于：设好这个环境变量再双击 `OrcaTerm.exe`。已经开着的实例改不了端口，必须先 `taskkill OrcaTerm.exe` 再冷启动。

同一个 9235 口下还挂着一个 `dynamic-island.html` 悬浮窗页面，它的 URL 也含 `tauri.localhost/`，
所以 `match` 写成了正则 `/tauri\.localhost\/$/`，只认根页，`test/orcaterm-test.mjs` 里有这条断言。

OrcaTerm Agent 是**运维执行型** Agent（会真的敲终端命令，默认权限「请求批准」），
驱动只负责投递和读答案，不会替它点批准；投递指令最好写成不需要批准的任务。

### 豆包工作：它和别的不一样，不能碰主窗口

豆包是用户日常在用、办公模式也跑在里面的主应用（本轮的真实情况：这个 agent 自己就住在豆包里）。
所以**绝不按进程名杀豆包**。做法是给驱动单独一份配置目录，另起一个实例：

```
--remote-debugging-port=9236 --user-data-dir=C:\Users\99342\.dsh\agent-team\doubao-profile
```

- 多开是允许的（换了 user-data-dir 就不吃单实例锁），实测主窗口 18 个进程一个都不受牵连
- `targets.js` 里这条因此多了 `killBy: 'doubao-profile'`，`gui-launch` 只在命令行含这个片段的进程里挑着杀
- 首次会给一份空配置：豆包按设备自动登录，实测直接带上了账号，不需要扫码（万一落到登录页，在那个独立窗口里扫一次即可，配置目录会记住）
- 同一个实例里有 `doubao-background` / `doubao-launcher` / `doubao-chat` 三个 page，`match` 只认 `doubao-chat/chat`
- 必须带 `--disable-features=CalculateNativeWinOcclusion`：被别的窗口盖住时 Chromium 会把页面判成 hidden，Radix 的模型下拉直接不挂载内容，点不开
- 选择器走 data-testid：`[data-testid="union_message"]`（角色看内部 `[data-message-role]`）、
  `[data-testid="message_text_content"]`（带 `data-streaming="true|false"`，判运行中最可靠）、
  `button[aria-label="发送"]`、`[data-testid="chat_input_action_model"]`
- 两个坑：① 新配置首启会弹「手机控制电脑」引导层，整页被遮罩盖住，所有点击落空，得点弹层右上角关掉；
  ② 侧栏类名是 `group/sidebar_nav_item`（带斜杠），只能用 `[class*="sidebar_nav_item"]`
- 模型 18 档（含「自动」），倍率就是菜单里写的（0.03x–1.48x）；「豆包 2.1 Pro」在免费体验账号上点了会弹套餐弹层、切不过去，驱动会把它关掉并返回 false
