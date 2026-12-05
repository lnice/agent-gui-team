# Agent GUI 团队插件 —— 项目交接总纲 v1.0

> 2026-12-06　这是给「换机器继续做」用的唯一入口文档。前面 v1–v7 那几份是推导过程，这一份是结论 + 现状 + 下一步。
> 配套代码：`agent-gui-team/`（与 `ds-bot` 同级），以及 `agent-gui-team_可执行包.zip`。

---

## 0. 三句话看懂

1. **要做的是 DSH 插件**（不是改 ds-bot），实现：多 Bot、聊天群、每个 Bot 绑一个 Agent GUI、各有身份和固定提示词。
2. **主 Bot 只调度不干活**：分析需求 → 派给执行 Bot → 执行 Bot 唤醒 GUI 干活 → 交审查 Bot → 审查通过 → 回主 Bot 汇报。
3. **代码已经能跑**：核心四跳流水线 + 通道租约 + 重试预算已实现，`node test/run.mjs` 6/6 通过；只差 WorkBuddy 真驱动和 DSH 接口对接。

---

## 1. 系统形态

```
用户
 │  ① 在群里 @ 主 Bot 提需求
 ▼
主 Bot（不绑 GUI，不接任务）
 │  ② 拆解 + 按能力选人 + 写任务目录
 ▼
执行 Bot（绑 GUI-A，一次只干一个任务）
 │  ③ 唤醒 GUI，投递指令，等完成
 ▼  output/ 落盘
审查 Bot（也是普通 Bot，只是任务内容是审查）
 │  ④ 打开同一目录审查，给结构化结论
 ▼  通过 / 打回（打回重做 1 次）
主 Bot ⑤ 汇总汇报（路径 + 摘要 + 审查结论 + diff）
```

**关键：产物走文件系统，不走 GUI 对话。** GUI 只负责「干活」，产物落在 `tasks/<id>/output/`，审查直接读同一个目录，主 Bot 汇报时也能直接读。

---

## 2. 已锁决策（共 16 条）

| 编号 | 决策 | 来源 |
|---|---|---|
| **D-05** | 多应用 GUI 抽象先只做 WorkBuddy，跑通再扩 | 用户 |
| **D-08** | 群里 @ 才回答，且由主 Bot 分配任务 | 用户 |
| **D-09** | 群历史不进各 Bot 上下文；看板记结构化事实；另设记忆 Bot 做叙事压缩 | 用户 + 建议 |
| **D-14** | Bot 之间不许互 @，所有协作经主 Bot；只允许沿主 Bot 指定的边交接 | 用户 |
| **D-16** | 一个 Bot 同时只接一个任务（`concurrency` 固定 1） | 用户 |
| **D-18** | 主 Bot 不绑 GUI、不接任务，只调度 | 用户 |
| **D-19'** | 整任务只有 1 次「再来一遍」，执行失败重派与审查打回**共用** | 建议合并 |
| **Q-R1'** | 审查占通道，但与执行**分队列**，执行优先 | 修订后 |
| **Q-R3'** | 审查 Bot 是普通子 Bot，绑什么 GUI 由用户定；审什么决定要不要走 GUI | 用户 |
| **Q-R4** | 执行并行、审查排队 | 用户 |
| **Q-S1** | 审查 Bot 无特殊类型，就是普通 Bot + 审查型任务 | 用户 |
| **Q-S2** | 群共用一个文件夹，审查 GUI 直接审该文件夹 | 用户 |
| **Q-S4** | 保留文本审查降级开关（GUI 排队过久时启用） | 建议 |
| **CAP-01** | 能力粒度按**格式**，不引入动作词表 | 用户 |
| **UI-A** | 群聊界面放右侧面板 `sidebar.right.pane.tab`，不做左侧原生会话项 | 用户 |
| **CWD** | WorkBuddy 工作目录可固定，产物直落任务目录 | 用户确认 |

---

## 3. 数据模型

### 3.1 Bot

```js
{
  botId, name,
  kind: 'main' | 'worker' | 'reviewer' | 'memory',
  gui: 'workbuddy' | null,        // main 必须为 null
  channelId: 'ch-01' | null,      // main 必须为 null
  identity: 'PPT 排版执行员',
  promptId: 'p-xxx',              // 固定提示词，稳定可缓存
  cap: { ... },                   // 见第 6 节
  stats: { runs, successes, successRate, avgMinutes, lastFailReason, demoted: [] }
}
```

### 3.2 通道（= 一个可用的 GUI 实例）

```js
{ channelId, gui, label, status: 'idle' | 'busy', taskId }
```

**通道数就是并发上限**。WorkBuddy 单实例时，通道数 = 1，所以「每个 Bot 绑不同 GUI」早期只能是不同会话，不是不同进程。

### 3.3 群

```js
{ groupId, name, members: [botId], createdAt }   // 主 Bot 不进群
```

### 3.4 任务

```js
{
  taskId: 'T-20261206-0001', title, expects: [{ format, brief }],
  status: 'created|planning|running|reviewing|done|failed|blocked',
  attempts, retries, maxAttempts: 2,
  execBotId, reviewerBotId, channelId,
  subtasks: [{ index, format, brief, render, status }],
  review: { pass, items: [{check, pass, detail}], fixHint },
  error: { code, detail },
  history: [{ t, stage, note }]
}
```

---

## 4. 目录布局

```
<与 ds-bot 同级>/agent-gui-team/       ← 插件包（纯净，可重装）
├─ package.json         # main=plugin.js, dsBot.ui → ./ui/index.js
├─ plugin.js            # 懒加载入口：name / inject / apply
├─ src/core/            # paths / store / capability / taskboard / pipeline
├─ src/drivers/         # mock.js（可用）/ workbuddy.js（待实现）
├─ ui/index.js          # 右侧面板（待实现）
├─ test/run.mjs         # 6 场景端到端测试
└─ README.md

<workspace>/agent-team/                ← 运行时数据（插件包外）
├─ state.json           # bots / channels / groups / tasks 索引
├─ shared/              # 团队公用只读素材
└─ tasks/<taskId>/
   ├─ brief.md  input/  output/  review/  meta.json  report.md
   └─ .git/            # 每任务一个仓库：exec 一次提交、review 一次提交
```

---

## 5. 流水线 · 状态机 · 错误码

### 5.1 四跳与状态

| 跳 | 谁做 | 状态 |
|---|---|---|
| ① 分析拆解 | 主 Bot | `planning` |
| ② 执行 | 驱动 Bot 唤醒 GUI | `running` |
| ③ 审查 | 审查 Bot（按需走 GUI） | `reviewing` |
| ④ 汇报 | 主 Bot | `done` / `failed` / `blocked` |

### 5.2 三条硬规则（已写进代码）

1. **无候选不硬派**：`selectBot` 返回 `ok:false` 时，执行次数必须仍为 0，直接上报缺什么能力。
2. **预算合并**：`MAX_RETRIES = 1`，执行失败与审查打回共用这一次；用完就上报用户。
3. **通道租约**：执行与审查都 `lease → try/finally → release`，异常也释放，绝不允许任务结束还占着通道。

### 5.3 错误码

| 码 | 含义 | 用户看到什么 |
|---|---|---|
| `NO_CAPABLE_BOT` | 团队里没人能做这个格式 / 没人在线 | 「没人会做 xlsx」，不重试 |
| `NO_DRIVER` | 该 gui 没有驱动实现 | 配置错误 |
| `EXEC_FAILED` | GUI 执行失败且预算用完 | 「试了两次都不行」 |
| `REVIEW_REJECTED` | 两次未通过审查 | 附审查意见 |
| `GUI_TIMEOUT` | 单任务超时（超 `maxTaskMinutes`） | 驱动层 |
| `APPROVAL_STUCK` | GUI 卡在授权弹窗 | 驱动层，需人处理 |
| `PARSE_SUSPECT` | 完成判定可疑（有「已完成」但无产物） | 不自动重试，转人工 |
| `INTERNAL` | 插件内部异常 | 记日志 |

---

## 6. 能力声明与筛选

**粒度固定为格式（CAP-01）**，字段见 `AgentGUI团队插件_能力声明表_v1.md`。

```
① 硬过滤：kind / 通道空闲 / 读写权限 / formatsOut ⊇ 需要 / canRender ⊇ 需要（呈现审查）/ 超时线
② 排序：successRate 降序 → costLevel 升序 → 当前负载升序
③ 兜底：候选为空 → 报 NO_CAPABLE_BOT，不硬派
```

`canRender` 是**能否当呈现审查员的唯一凭据**；只做内容审查不需要它。

---

## 7. 代码现状

| 文件 | 行数级 | 状态 |
|---|---|---|
| `src/core/paths.js` | ~25 | ✅ 运行时目录解析（支持 `AGENT_TEAM_WORKSPACE` 覆盖） |
| `src/core/store.js` | ~140 | ✅ 状态与注册，含 D-16/D-18 校验，原子写 |
| `src/core/capability.js` | ~85 | ✅ 三步筛选 |
| `src/core/taskboard.js` | ~75 | ✅ 任务目录 + 每任务 git 提交 |
| `src/core/pipeline.js` | ~215 | ✅ 四跳 + 租约 + 预算 |
| `src/drivers/mock.js` | ~70 | ✅ 假 GUI，落文件、可注入失败/打回 |
| `src/drivers/workbuddy.js` | ~30 | ⬜ 仅接口 + 实测要点注释 |
| `src/host.js` | ~25 | ⬜ TODO（等 DSH 签名核对） |
| `ui/index.js` | ~20 | ⬜ TODO（右侧面板） |
| `test/run.mjs` | ~110 | ✅ 6 场景 |

**测试结果（本机实跑）**

```
S1 一次通过        done      1 次 / 重做 0
S2 执行失败重派     done      2 次 / 重做 1
S3 审查打回重做     done      2 次 / 重做 1
S4 无人能做        blocked   NO_CAPABLE_BOT（执行 0 次）
S5 两次失败        failed    EXEC_FAILED
S6 通道释放        ok        两条通道均 idle
```

---

## 8. 剩余任务表

| 编号 | 任务 | 产出 | 验收 | 预估 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| **M0** | 核心数据层 + 四跳 + mock 驱动 | `src/core/*`、`test/run.mjs` | 6/6 通过 | — | — | ✅ 已完成 |
| **M1** | DSH 接入：注册团队工具 | `src/host.js` 填实 | 主 Bot 能调 `team_submit` / `team_status` | 4h | DSH 0.2.2-rc.5 服务签名 | ⬜ |
| **M1b** | 设置页：Bot 与能力表 | `settings.section` 面板 | 能增删 Bot、绑通道、填能力 | 6h | M1 | ⬜ |
| **M2** | WorkBuddy 驱动（真） | `src/drivers/workbuddy.js` | 一句话投进去，10 秒内拿到产物文件 | 8h | 9222 端口可用 | ⬜ |
| **M2b** | 完成判定与产物校验 | 驱动内 | 「已完成」计数基线 + output/ 出现预期文件 | 3h | M2 | ⬜ |
| **M3** | 群聊 UI（右侧面板） | `ui/index.js` | 群列表 / 成员 / 任务看板 / 消息 | 10h | M1b | ⬜ |
| **M3b** | 记忆 Bot + 看板 | 压缩群记录、供主 Bot 查询 | 主 Bot 派单前能问「各 Bot 在忙什么」 | 6h | M3 | ⬜ |
| **M4** | 多应用 GUI 抽象 | `manifest` 机制 | 接第二个 GUI 只需写一个 manifest | 8h | M2 | ⬜ |
| **M4b** | 通道池化 / 审查队列优先级 | 调度层 | 执行优先、审查排队、真实并行 | 6h | M4 | ⬜ |

---

## 9. 在本机继续执行（按顺序做）

### 步骤 1：还原并自检

```bash
unzip agent-gui-team_可执行包.zip
cd agent-gui-team
node -v            # 需要 22+
node test/run.mjs  # 期望 6/6 通过
```

### 步骤 2：手动验证 WorkBuddy 的 CDP 通路（先别写代码）

1. **杀干净进程**：`WorkBuddy-app`、`workbuddy-cu` 全部结束。Electron 单实例会把启动参数转交给老进程后自己退出，不杀干净永远拿不到调试端口。
2. **冷启动带端口**：`WorkBuddy.exe --remote-debugging-port=9222`
3. **验证**：浏览器打开 `http://127.0.0.1:9222/json/version`，能出 JSON 就通了；`/json/list` 里能看到页面 target。
4. **验证工作目录**：新建一个会话，把工作区指到某个测试目录，让它写一个文件，确认文件真的落在那里。**这一步不过，整条链路都要改设计。**

### 步骤 3：填 WorkBuddy 驱动

接口就四个方法（`exec` / `review`），要点已在 `src/drivers/workbuddy.js` 注释里：

- 输入必须 `Input.insertText`（Slate 编辑器，合成 input 事件无效）
- 发送按钮 `button[aria-label="发送"]`
- 消息流是虚拟列表 `.cr-document`，完成判定靠「已完成」计数基线，不靠节点数
- 正文截到「共消耗」为止

### 步骤 4：装进 profile

```bash
dsh plugin --profile <profile> add ./agent-gui-team
npx ds-bot doctor     # 校验依赖与版本
```

**注意**：`@deepseek-ai/*` 只写 `peerDependencies: "*"`，写死版本会破坏 `ds-bot doctor` 和 Desktop 的 profile 更新。

### 步骤 5：接 UI 与设置页

右侧面板用 `sidebar.right.pane.tab`，设置页用 `settings.section`。Desktop 不加载 DSH Web 前端 bundle，UI 必须走 `package.json` 的 `dsBot.ui` 入口。

---

## 10. 未决问题与风险

| 编号 | 问题 / 风险 | 影响 |
|---|---|---|
| **V-1** | WorkBuddy 单实例 → 通道数 = 1 | 「多 Bot 并行」在 M4 之前只是排队 |
| **V-2** | 审查也占通道 | 一次任务两段 GUI，吞吐减半；靠 Q-S4 文本降级兜底 |
| **V-3** | GUI 版本升级换选择器 | 驱动必须把选择器集中在 config，别散在代码里 |
| **V-4** | 授权弹窗卡死 | 需 `APPROVAL_STUCK` 检测 + 通知人，不能只靠超时 |
| **V-5** | 「已完成」但产物没落盘 | 判定要双条件：GUI 空闲 **且** `output/` 有变化 |
| **V-6** | 重派前旧通道是否真停 | 租约释放后要确认 GUI 真的空闲，否则会串任务 |
| **V-7** | 记忆 Bot 读什么 | 建议只读看板结构化事实，不读原始聊天，避免长上下文 |
| **V-8** | 单人还是多人使用 | 多人时共享目录与权限要重设计 |

---

## 11. 一句话交接

**代码已经能跑通逻辑，缺的是两只手**：一只是 DSH 的手（把流程包成工具与界面），一只是 WorkBuddy 的手（CDP 真驱动）。先验证 CDP 与工作目录，再填驱动，最后接 UI——顺序不要颠倒。

> （注：部分内容由豆包 AI 生成）