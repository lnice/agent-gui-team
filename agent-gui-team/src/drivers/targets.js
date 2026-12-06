/**
 * 可接入的 GUI 清单。
 *
 * 本机装了两份同源产品（WorkBuddy 5.12.3 / Electron 37）：
 *   - WorkBuddy      装在 C:\Program Files\WorkBuddy，用户数据 ~/.workbuddy
 *   - WorkBuddy AI   装在 C:\Program Files\WorkBuddyAI，用户数据 ~/.workbuddy-ai
 * 两者界面一模一样（选择器通用），所以接入它们只差"连哪个调试端口"。
 *
 * 一份 GUI 只能带一个调试端口，所以两份各自开一个端口，互不干扰；
 * 一个 Bot 绑哪份 GUI，就看它用的是哪个 target。
 */
export const GUI_TARGETS = {
  workbuddy: {
    id: 'workbuddy',
    name: 'WorkBuddy',
    port: 9222,
    match: 'WorkBuddy',
    exe: 'C:\\Program Files\\WorkBuddy\\WorkBuddy.exe',
    process: 'WorkBuddy-app',
    driver: 'workbuddy-chat',
  },
  'workbuddy-ai': {
    id: 'workbuddy-ai',
    name: 'WorkBuddy AI',
    port: 9223,
    match: 'WorkBuddy',
    exe: 'C:\\Program Files\\WorkBuddyAI\\WorkBuddyAI.exe',
    process: 'WorkBuddyAI-app',
    driver: 'workbuddy-chat',
  },
  // Trae CN：VS Code 系的 AI IDE，界面和 WorkBuddy 完全不同，走自己的驱动。
  // 免费模型 Kuka-T 常年在排队（实测 4000+ 位），默认切到便宜的 DeepSeek-V4.1-Flash。
  trae: {
    id: 'trae',
    name: 'Trae CN',
    port: 9224,
    match: 'TRAE',
    exe: 'C:\\Users\\99342\\AppData\\Local\\Programs\\Trae CN\\Trae CN.exe',
    process: 'Trae CN',
    driver: 'trae-chat',
    model: 'DeepSeek-V4.1-Flash',
    // 这三条是为了"窗口没在前台也能把新消息渲染出来"：
    // 不关掉后台节流 / 遮挡检测，被盖住的窗口会被判定 hidden，虚拟列表一条都不挂载。
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // Qoder CN：VS Code 系（Electron 43）的 AI IDE，跟 Trae 同源但面板是它自己的一套。
  qoder: {
    id: 'qoder',
    name: 'Qoder CN',
    port: 9225,
    // 主窗口 URL 里带 workbenchScope=primary；同一个端口还有个 36x268 的 Dock 页，别连错
    match: ['workbenchScope=primary', 'renderer/index.html'],
    exe: 'C:\\Users\\99342\\AppData\\Local\\Programs\\Qoder CN\\Qoder CN.exe',
    process: 'Qoder CN',
    driver: 'qoder-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
}

export const TARGET_IDS = Object.keys(GUI_TARGETS)

/** 按 id 取配置；传对象就原样当配置用（测试/临时换端口） */
export function resolveTarget(target) {
  if (!target) return GUI_TARGETS.workbuddy
  if (typeof target === 'string') {
    const hit = GUI_TARGETS[target]
    if (!hit) {
      throw Object.assign(new Error(`没有名为 ${target} 的 GUI（可选：${TARGET_IDS.join(', ')}）`), { code: 'NO_DRIVER' })
    }
    return hit
  }
  return { name: '自定义 GUI', match: 'WorkBuddy', ...target }
}

/** 启动参数：Electron 只有冷启动时才认这个开关 */
export const debugArgs = target => [`--remote-debugging-port=${resolveTarget(target).port}`]

/** 适配器对外暴露的模型 id（= target id），一个 GUI 一个模型 */
export const modelIdOf = target => resolveTarget(target).id
export const targetOfModel = modelId => resolveTarget(modelId)
