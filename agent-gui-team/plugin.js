// Lazy entry: 按 DSH 插件约定只做两件事——声明身份与依赖、把重代码推迟到 apply 里加载。
// 这样依赖出错时是「激活失败」，不会连带把 Settings 恢复流程一起拖垮。
import z from '@deepseek-ai/schemastery'

export const name = 'agent-gui-team'

// 只声明本插件真正用到的服务；没有的不要写，避免 ctx.inject 校验失败。
export const inject = ['tools']

/**
 * 配置 schema。四个 volatile 字段是「设置页里能直接改、改完立即生效」的人设：
 * 它们不重启插件，apply 每次操作时用 .get() 现读。
 * 其余字段（通道、超时）属于结构配置，改完要重启。
 */
export const Config = z.object({
  // 留空 = $DSH_HOME/agent-team
  workspace: z.string().default(''),
  maxTaskMinutes: z.number().default(30),
  queueMinutes: z.number().default(30),

  // ── 人设：设置页 › Agent GUI 团队 就是改这四个 ────────────────────
  identity: z.string().default('').volatile().description('执行时的角色身份，例如「文档执行员」'),
  prompt: z.string().default('').volatile().description('前置提示词：每次投递原样带上的行为准则'),
  reviewIdentity: z.string().default('').volatile().description('审查时的角色身份'),
  reviewPrompt: z.string().default('').volatile().description('审查时的常驻要求'),

  team: z.object({
    channels: z.array(z.object({
      channelId: z.string(),
      gui: z.string(),
      label: z.string().default(''),
      // 空数组 = 什么格式都接
      formats: z.array(z.string()).default([]),
      maxTaskMinutes: z.number(),
      // 通道级人设：留空则用上面的全局四个字段
      identity: z.string().default(''),
      prompt: z.string().default(''),
      reviewIdentity: z.string().default(''),
      reviewPrompt: z.string().default(''),
    })).default([]),
  }).default({ channels: [] }),

  /**
   * Bot 名单：一个 Bot = 一套人设 + 绑定的那只手（通道）。
   * 整块 volatile，设置页和聊天界面里的面板都能直接增删改，改完立即生效。
   */
  bots: z.array(z.object({
    id: z.string().description('机器用的短标识，如 ppt'),
    name: z.string().description('显示名，也是派活时点的名字'),
    identity: z.string().default('').description('执行身份'),
    prompt: z.string().default('').description('执行前置提示词'),
    reviewIdentity: z.string().default('').description('审查身份'),
    reviewPrompt: z.string().default('').description('审查提示词'),
    formats: z.array(z.string()).default([]).description('能产出哪些格式，留空 = 不限'),
    channelId: z.string().default('').description('绑定哪条通道（= 哪个 GUI），留空 = 任意空闲通道'),
  })).default([]).volatile(),

  /** 聊天界面里当前选中的 Bot；派活没点名时用它 */
  activeBot: z.string().default('').volatile().description('当前 Bot 的 id'),
})

export async function apply(ctx, config) {
  const impl = await import('./src/host.js')
  return impl.apply(ctx, config)
}
