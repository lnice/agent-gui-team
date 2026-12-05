// UI 侧入口（Desktop App 的 dsBot.ui 机制）。
//
// 可用槽位（来自 docs/plugin-development.md 4.5，且这是当前版本的上限）：
//   tool.call.toolview / conversation.chat.node / sidebar.right.pane.tab
//   settings.section / settings.general.item / shell.overlay
//
// 注意：其中**没有**「左侧会话列表 / 主导航」槽位。
// 所以「群」不能做成左侧原生会话项，只能落成右侧面板 tab、全屏浮层、或嵌进现有会话流。

export function apply(ctx) {
  // TODO(M1)：注册「团队」右侧面板
  // ctx.slot(spec, Component)
  //   - 面板内容：群列表 / Bot 列表 / 任务看板
  //   - 点进某个群 → 展示该群消息与任务状态
  //
  // TODO(M2)：注册设置页（Bot 与能力声明表、通道绑定、GUI 选择）
  // ctx.slot({ slot: 'settings.section' }, SettingsPanel)
}
