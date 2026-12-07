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
    // 自动拉起时窗口会在后台：不关掉遮挡检测，被别的窗口盖住就判定 hidden，
    // 页面不接收点击和输入（症状：能连上、能读 DOM，但发不出去）
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  'workbuddy-ai': {
    id: 'workbuddy-ai',
    name: 'WorkBuddy AI',
    port: 9223,
    match: 'WorkBuddy',
    exe: 'C:\\Program Files\\WorkBuddyAI\\WorkBuddyAI.exe',
    process: 'WorkBuddyAI-app',
    driver: 'workbuddy-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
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
  // TRAE 国际版：和 Trae CN 同源（VS Code 内核），选择器通用，只是账号/模型清单不同。
  'trae-intl': {
    id: 'trae-intl',
    name: 'TRAE',
    port: 9226,
    // 国际版主界面是 solo（自治任务页），同端口还有个 floatingButton.html 的悬浮球页，别连错
    match: ['solo/solo', 'workbench.html'],
    exe: 'C:\\Users\\99342\\AppData\\Local\\Programs\\Trae\\Trae.exe',
    process: 'Trae',
    driver: 'trae-chat',
    // Solo 页的回答在 .turn__agent-message 里，不在 CN 版的 toolcall=finish 卡里
    driverOptions: { sel: 'solo' },
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // ZCode：Z.ai 的桌面编程 agent，Electron + React，页面是 file:// 下的 renderer/index.html
  zcode: {
    id: 'zcode',
    name: 'ZCode',
    port: 9227,
    match: ['renderer/index.html'],
    exe: 'C:\\Program Files\\ZCode\\ZCode.exe',
    process: 'ZCode',
    driver: 'zcode-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // 妙手（catpaw-moon）：Electron 版「AI Agent 桌面端」，页面是 file:// 下的 dist/index.html
  miaoshou: {
    id: 'miaoshou',
    name: '妙手',
    port: 9228,
    match: ['app.asar/dist/index.html', 'dist/index.html'],
    exe: 'C:\\Users\\99342\\AppData\\Local\\妙手\\妙手.exe',
    process: '妙手',
    driver: 'miaoshou-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // StepCode：Electron 壳 + 内嵌 web host（页面是 data:text/html 的 SPA）
  stepcode: {
    id: 'stepcode',
    name: 'StepCode',
    port: 9229,
    match: ['Step Code', 'data:text/html'],
    exe: 'C:\\Program Files\\StepCode\\StepCode.exe',
    process: 'StepCode',
    driver: 'stepcode-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // 千问办公（QwenWorkCN）：Electron 38，页面是 file:// 下的 out/renderer/index.html
  qwenwork: {
    id: 'qwenwork',
    name: '千问办公',
    port: 9230,
    match: ['renderer/index.html'],
    exe: 'C:\\Program Files\\QwenWorkCN\\2.4.4-26120201\\QwenWorkCN.exe',
    process: 'QwenWorkCN',
    driver: 'qwenwork-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // 讯飞 Loomy：Electron，页面是 file:// 下的 app/dist/index.html，登录后直接能用
  loomy: {
    id: 'loomy',
    name: 'Loomy',
    port: 9231,
    // 只认主界面。同端口还有 electron/analytics/collector.html（埋点页，路径里带 Loomy），
    // 用裸 "Loomy" 会先命中它：连上去能求值，但页面是空的、还会在窗口关闭后挂住
    match: [/\/app\/dist\/index\.html/i],
    exe: 'C:\\Program Files\\Loomy\\Loomy.exe',
    process: 'Loomy',
    driver: 'loomy-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },
  // 商汤小浣熊（RaccoonWork）：Electron，页面是自定义协议 raccoon-desktop://shell/local-agent/
  raccoon: {
    id: 'raccoon',
    name: '商汤小浣熊',
    port: 9232,
    match: ['raccoon-desktop://'],
    exe: 'C:\\Program Files\\@raccoonoffice-desktop\\商汤小浣熊.exe',
    process: '商汤小浣熊',
    driver: 'raccoon-chat',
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
  // 千问 GO：阿里自家 Chromium 壳（144.0.7559.86），页面是网页版工作台
  // https://www.qianwen.com/chat/workbench —— 和「千问办公」(QwenWorkCN) 不是一份东西。
  qianwengo: {
    id: 'qianwengo',
    name: '千问 GO',
    port: 9233,
    // 同端口还有个 launcher 页（desktop-pages/launcher），只认 /chat 那条
    match: ['qianwen.com/chat'],
    exe: 'C:\\Program Files\\QianwenApp\\qianwen.exe',
    process: 'qianwen',
    driver: 'qianwengo-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },

  // MiniMax Code：Electron（Chromium 148），页面是本地 app://./archon
  minimax: {
    id: 'minimax',
    name: 'MiniMax Code',
    port: 9234,
    match: ['app://./archon'],
    exe: 'C:\\Users\\99342\\AppData\\Local\\Programs\\MiniMax Code\\MiniMax Code.exe',
    process: 'MiniMax Code',
    driver: 'minimax-chat',
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  },

  // OrcaTerm（腾讯云终端）：Tauri + WebView2（Edge 158），不是 Electron。
  // 它的调试口只能靠环境变量开：WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9235，
  // 所以这里带 env，gui-launch 会把它塞进子进程环境；命令行参数对它没用。
  // AI 面板是「OrcaTerm Agent」（运维执行型，默认「请求批准」）。
  orca: {
    id: 'orca',
    name: 'OrcaTerm',
    port: 9235,
    // 同一调试口下还有 dynamic-island.html 那个悬浮窗页面，必须只认根页（url 以 / 结尾）
    match: [/tauri\.localhost\/$/i],
    exe: 'C:\\Users\\99342\\AppData\\Local\\OrcaTerm\\OrcaTerm.exe',
    process: 'OrcaTerm',
    driver: 'orcaterm-chat',
    env: { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9235' },
    args: [],
  },

  // 豆包工作（Doubao 2.38.20，Chromium 147，Electron）。
  // 它和别的不一样：这是用户日常在用、而且办公模式就跑在里面的主应用，
  // 所以不共用主窗口 —— 单独给一份配置目录另起一个实例（多开是允许的），
  // 驱动只连这个实例。killBy 用来只杀这份实例，绝不按进程名全杀（会连主窗口一起关掉）。
  doubao: {
    id: 'doubao',
    name: '豆包工作',
    port: 9236,
    // 同一个实例里有 background / launcher / login 三个页，只认聊天页
    match: ['doubao-chat/chat'],
    exe: 'C:\\Users\\99342\\AppData\\Local\\Doubao\\Application\\Doubao.exe',
    process: 'Doubao',
    driver: 'doubao-chat',
    profileDir: 'C:\\Users\\99342\\.dsh\\agent-team\\doubao-profile',
    args: [
      '--user-data-dir=C:\\Users\\99342\\.dsh\\agent-team\\doubao-profile',
      // 被别的窗口盖住时 Chromium 会把页面判成 hidden，Radix 的模型下拉就不挂载内容
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
    // 杀进程时只认命令行里带这个片段的
    killBy: 'doubao-profile',
  },

  // Marvis（腾讯「马维斯」AI 管家）：Electron 但主进程是 V8 字节码，`--remote-debugging-port`
    // 传进去不生效（进程根本没监听那个口），只有 `--inspect=<port>` 能打开主进程调试口。
    // 驱动因此走 Node inspector → 借主进程的 executeJavaScript 操作页面（见 marvis-chat.js）。
    marvis: {
    id: 'marvis',
    name: 'Marvis',
    port: 9237,
    match: 'marvis-client',
    exe: 'C:\\Program Files\\Tencent\\Marvis\\Application\\1.60.3700.78\\Marvis.exe',
    process: 'Marvis',
    driver: 'marvis-chat',
    devtools: 'inspect',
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

/**
 * 启动参数。
 * 一般 Electron 认 `--remote-debugging-port`；Marvis 那种主进程做了保护的，
 * 用 `devtools: 'inspect'` 改走主进程的 inspector 口。
 */
export const debugArgs = target => {
  const t = resolveTarget(target)
  return t.devtools === 'inspect' ? [`--inspect=${t.port}`] : [`--remote-debugging-port=${t.port}`]
}

/** 适配器对外暴露的模型 id（= target id），一个 GUI 一个模型 */
export const modelIdOf = target => resolveTarget(target).id
export const targetOfModel = modelId => resolveTarget(modelId)
