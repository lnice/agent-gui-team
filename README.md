# agent-gui-team

把本机 AI 桌面客户端接成 Agent 团队的「手」。

这个插件让 DS Bot 通过 **ACP 协议** 调度本机 16 个 AI GUI（Trae、Qoder、WorkBuddy、MiniMax Code、豆包、Marvis……）：派活、等结果、收产物、审代码，全部走文件系统，不走"聊天里贴结果"。

## 解决什么问题

桌面上那些 AI 客户端能力很强，但它们是封闭的——没有 API，没有 CLI，只有一个人能看见的窗口。

本插件从外部驱动它们：用 CDP 或主进程调试口连进去，往输入框投递任务、从消息流里取回回答、把产物落进指定目录。对上层来说，它们就变成了标准 ACP Agent。

![DS Bot 群聊界面：4 个 GUI Agent 作为群成员，收到任务后各自确认并回话](assets/dsbot-team-chat.png)

上图是一个「产品部门」群：Marvis、商汤小浣熊、StepCode、ZCode 四个 GUI 作为成员挂在同一个群里，@ 全体后各自认领任务、回复进度。左侧列表里的每个 Bot 背后都是一只本机 GUI。

## 支持的 GUI

| GUI | 调试口 | 接入方式 |
|---|---|---|
| WorkBuddy | 9222 | 外部 CDP |
| WorkBuddy AI | 9223 | 外部 CDP |
| Trae CN | 9224 | 外部 CDP |
| Qoder CN | 9225 | 外部 CDP |
| Trae（国际版） | 9226 | 外部 CDP |
| ZCode | 9227 | 外部 CDP |
| 妙手 | 9228 | 外部 CDP |
| StepCode | 9229 | 外部 CDP |
| QwenWork | 9230 | 外部 CDP |
| Loomy | 9231 | 外部 CDP |
| Raccoon | 9232 | 外部 CDP |
| QianwenGo | 9233 | 外部 CDP |
| MiniMax Code | 9234 | 外部 CDP |
| OrcaTerm | 9235 | 外部 CDP（Tauri + WebView2） |
| 豆包 | 9236 | 外部 CDP（独立配置目录） |
| Marvis | 9237 | 主进程 inspector |

## 工作原理

三层，从上到下：

1. **ACP Server**（`src/acp/server.js`）— 实现 ACP 协议，把自己注册成 ds-bot 里的「本地 Agent」。负责会话复用、模型上报、权限反向请求、上下文注入。
2. **驱动**（`src/drivers/*-chat.js`）— 每个 GUI 一份。知道这个界面的输入框在哪、发送按钮是什么、回答长什么样、什么时候算答完。
3. **连接**（`src/drivers/targets.js` + `launch.js`）— 冷启动时塞调试参数，之后用 CDP 或主进程 inspector 连上去。

两种连接方式的区别：

- **外部 CDP**：`--remote-debugging-port=<port>`，驱动直连 `127.0.0.1:<port>/json/list`，拿 Page 域跑 DOM 操作、拿 Input 域投递文字。
- **主进程 inspector**：给主进程做了字节码保护、`--remote-debugging-port` 失效的客户端（目前只有 Marvis）改用 `--inspect=<port>`，借 `BrowserWindow.webContents.executeJavaScript()` 操作页面。

## 关键设计

**产物走文件系统。** `gui_run` 收绝对路径，GUI 直接写进去，调用方读同一个目录。不经过任何"把结果从聊天里抠出来"的环节。

**常驻人设随消息投递。** GUI 没有 system 通道，所以身份和约束作为正文前缀带上，每条都带。

**授权框接进 Bot 审批。** GUI 弹权限确认时，驱动探测浮层并通过 ACP 反向请求 `session/request_permission` 转成 ds-bot 的审批卡，用户点"允许"后驱动代点。

**图片回流。** GUI 回图时扫 DOM 拿本地路径，附在正文末尾传给 Bot——ACP 的 image block 在部分前端会被丢弃，路径更可靠。

## 快速开始

```bash
git clone https://github.com/lnice/agent-gui-team.git
cd agent-gui-team
```

挂进 DSH profile 的 `node_modules`：

```bash
# 开发用 link: 指向源码，改代码即时生效
npm install "file:../agent-gui-team"
```

然后在 `cordis.patch.yml` 里配置要接哪些 GUI、Bot 名单、默认人设。

单个驱动可以独立验证，不必先接 Bot：

```bash
node bin/agent-acp.mjs --gui trae
```

## 目录结构

```
agent-gui-team/
├── plugin.js              # DSH 插件入口
├── client.js              # 设置界面（Bot 管理面板）
├── llm.js                 # 模型路由
├── cordis.patch.yml       # 配置：GUI 清单、Bot 名单、人设
├── bin/
│   ├── agent-acp.mjs      # ACP CLI 入口
│   ├── agent-gui.cmd      # Windows 启动器
│   └── refresh-models.mjs # 抓取各 GUI 的模型清单
├── src/
│   ├── acp/               # ACP 协议实现、会话复用、提示词拼装
│   ├── drivers/           # 16 个 GUI 驱动 + 启动/探测/审批/遮罩
│   └── llm/               # 会话账本
└── test/                  # 15 套测试
```

## 更多文档

- [`agent-gui-team/README.md`](agent-gui-team/README.md) — 完整实现说明，每个 GUI 的接入细节和踩过的坑
- [`AgentGUI团队插件_项目交接总纲_v2.md`](AgentGUI团队插件_项目交接总纲_v2.md) — 架构总览与决策记录
- [`AgentGUI接入ds-bot_方案_v1.md`](AgentGUI接入ds-bot_方案_v1.md) — ACP 接入方案

## 已知限制

- **仅 Windows。** 驱动依赖 Windows 的窗口句柄、进程启动方式和各客户端的安装路径。
- **GUI 版本敏感。** 选择器绑定在各客户端的 DOM 结构上，客户端升级可能失效。`src/drivers/targets.js` 里的安装路径同理。
- **需要 GUI 保持登录。** 插件不处理登录态，账号要用户自己先登好。
- **仅供个人自用。** 逆向驱动商业客户端的界面，不适合作为产品分发。

## License

MIT
