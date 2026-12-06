/**
 * 模型目录：把「某份 GUI 里能选的那几款模型」铺成 DSH 能选的模型。
 *
 * 为什么需要缓存：GUI 的模型清单只能靠"点开下拉、边滚边收"读（WorkBuddy 79 条、Trae 23 条），
 * 而且要求 GUI 正开着。DSH 启动时不能去点三个窗口，所以：
 *   平时只用 `$DSH_HOME/agent-team/gui-models.json`（bin/refresh-models.mjs 生成）；
 *   缓存没有/过期/某份 GUI 没读到，就退回下面这份内置兜底。
 *
 * 模型 id 规则：`<guiId>/<slug(模型名)>`，例如 `trae/deepseek-v4.1-flash`。
 * 裸 id（`trae`）仍然保留，含义是"用这份 GUI 界面里当前那款"。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 名字 → id 片段：DeepSeek-V4.1-Flash → deepseek-v4.1-flash，快速 → 快速 */
export function slugify(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    // 中文模型名（WorkBuddy 的"快速/均衡/极致"）要留着，只清掉真正不安全的符号
    .replace(/[^\p{L}\p{N}.\-_]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
}
/** 免费判定：价格 0x/0.00x，或备注里写了"免费 / Free" */
export function isFreeModel({ price, note } = {}) {
  const p = String(price ?? '').trim().toLowerCase()
  if (p === '') return /免费|free/i.test(String(note ?? ''))
  return /^0(\.0+)?x?$/.test(p) || /免费|free/i.test(p)
}

/** 倍率文案：免费统一写「免费」，其余照抄（0.06x） */
export function priceLabelOf(model = {}) {
  if (isFreeModel(model)) return '免费'
  return String(model.price ?? '').trim()
}

/** 界面上显示的名字：模型名 · 0.06x / 模型名 · 免费（没倍率就只留名字） */
export function displayNameOf(model = {}) {
  const price = priceLabelOf(model)
  return price ? `${model.name} · ${price}` : String(model.name ?? '')
}

/** 内置兜底：缓存没读到时的最小可用集（真机上都是这几款） */export const FALLBACK_MODELS = {
  workbuddy: [
    { name: '快速', note: '', price: '0.15x' },
    { name: '均衡', note: '', price: '0.50x' },
    { name: '极致', note: '', price: '1.00x' },
    { name: 'Hy4 flash', note: '限时免费', price: '0.00x' },
    { name: 'DeepSeek-V4.1-Flash', note: '夜间折扣', price: '0.11x' },
    { name: 'MiniMax-M4', note: '', price: '0.35x' },
  ],
  'workbuddy-ai': [
    { name: '快速', note: '', price: '0.15x' },
    { name: '均衡', note: '', price: '0.50x' },
    { name: '极致', note: '', price: '1.00x' },
    { name: 'Hy4 flash', note: '限时免费', price: '0.00x' },
    { name: 'DeepSeek-V4.1-Flash', note: '夜间折扣', price: '0.11x' },
  ],
  trae: [
    { name: 'DeepSeek-V4.1-Flash', note: '闲时折扣', price: '0.06x' },
    { name: 'Kuka-T', note: '限时免费', price: '0.00x' },
    { name: 'Seed-Code', note: '专属补贴', price: '0.06x' },
    { name: 'GLM-5.3-Flash', note: '', price: '0.08x' },
  ],
  // Qoder 的倍率符号在界面上是 ×，这里统一写成 x
  qoder: [    { name: 'Auto', note: '', price: '0.3x' },
    { name: '快速', note: '', price: '0.6x' },
    { name: 'Qwen4-Max', note: '', price: '0.4x' },
    { name: 'Qwen3.8-Flash', note: '', price: '0.1x' },
    { name: 'MiniMax-M4', note: '上新', price: '0.16x' },
    { name: 'DeepSeek-V4-Pro', note: '', price: '0.5x' },
    { name: 'Kimi-K3.1-Pro', note: '', price: '1.0x' },
  ],
  // TRAE 国际版：Solo 页的模型清单（Auto Mode 之外的内置模型）
  'trae-intl': [
    { name: 'Seed-2.1-Turbo', note: '', price: '' },
    { name: 'GPT-6.2-As', note: '', price: '' },
  ],
  // ZCode：本机账号还没有可用模型，清单先留空（有套餐后 refresh-models 会补上）
  zcode: [],
  // 妙手：LongCat 系
  miaoshou: [
    { name: 'LongCat-2.5', note: '', price: '' },
  ],
  // StepCode：界面上是 step-5（带思考强度档位）
  stepcode: [
    { name: 'step-5', note: '思考强度 中', price: '' },
  ],
  // 千问办公：模型菜单只标速度档位（极低/较低/适中/较高），没有倍率
  qwenwork: [
    { name: '标准', note: '会员限免 免费', price: '' },
    { name: 'Qwen4-Max', note: '较高', price: '' },
    { name: 'Qwen3.8-Flash', note: '极低', price: '' },
    { name: 'MiniMax-M4', note: '首发上线 较低', price: '' },
    { name: 'GLM-5.4', note: '适中', price: '' },
    { name: 'DeepSeek-V4.1-Flash', note: '极低', price: '' },
    { name: 'Kimi-K3.1-Pro', note: '较高', price: '' },
  ],
  // Loomy（讯飞）：菜单里每行都带倍率（1.00x / 2.00x / 0.50x…）
  loomy: [
    { name: 'Spark X2.6', note: '', price: '1.00x' },
    { name: 'DeepSeek V4.1 Flash', note: '', price: '2.00x' },
    { name: 'DeepSeek V4.1 Flash 1017', note: '推荐模型', price: '2.00x' },
    { name: 'Hy4 Flash', note: '', price: '0.50x' },
    { name: 'GLM 5.3 Flash', note: '', price: '0.80x' },
    { name: 'Qwen 3.8 Flash', note: '', price: '1.00x' },
  ],
  // 小浣熊（商汤）：模型列表只有名字，没有倍率
  raccoon: [
    { name: 'Raccoon-Work', note: '默认 · 推荐模型集', price: '' },
    { name: 'DeepSeek-V4.1-Flash-1017', note: '', price: '' },
    { name: 'GLM-5.3-Flash', note: '', price: '' },
    { name: 'GLM-5.3', note: '', price: '' },
    { name: 'Kimi-K3.1-Pro', note: '', price: '' },
    { name: 'Qwen4-Max', note: '', price: '' },
    { name: 'SenseNova-6.8-Flash-Lite', note: '', price: '' },
    { name: 'SenseNova-6.8-Flash', note: '', price: '' },
  ],
  // 千问 GO（网页版工作台）：速度档位带倍率，具体模型不带
  qianwengo: [
    { name: '高级', note: '', price: '0.5x' },
    { name: '标准', note: '', price: '0.3x' },
    { name: '极速', note: '', price: '0.1x' },
    { name: 'Qwen4-Max', note: '新', price: '' },
    { name: 'Qwen3.8-Max', note: '', price: '' },
    { name: 'Qwen3.8-Flash', note: '', price: '' },
    { name: 'DeepSeek-V4.1-Flash', note: '', price: '' },
  ],
  // MiniMax Code：界面上就三款，没有倍率
  minimax: [
    { name: 'M4', note: '升级', price: '' },
    { name: 'M3.1-Flash', note: '', price: '' },
    { name: 'M3', note: '', price: '' },
  ],
  // OrcaTerm Agent：9 款全部挂「限时免费」（因此都按免费算）
  orca: [    { name: 'Hy4', note: '限时免费 新', price: '0.00x' },
    { name: 'Hy4-flash', note: '限时免费 新', price: '0.00x' },
    { name: 'Kimi-K3', note: '限时免费', price: '0.00x' },
    { name: 'GLM-5.3-Flash', note: '限时免费', price: '0.00x' },
    { name: 'GLM-5.3', note: '限时免费', price: '0.00x' },
    { name: 'GLM-5.2', note: '限时免费 即将下线', price: '0.00x' },
    { name: 'DeepSeek-V4.1-Flash', note: '限时免费 新', price: '0.00x' },
    { name: 'DeepSeek-V4-Flash', note: '限时免费 即将下线', price: '0.00x' },
    { name: 'Deepseek-V4-Pro', note: '限时免费', price: '0.00x' },
  ],
  // 豆包工作：界面上 18 档（含「自动」）。倍率就是菜单里写的那个；
  // 「自动」挂「小额免费」，其余按标价，免费体验账号用不了 0.65x 的 豆包 2.1 Pro
  doubao: [
    { name: '自动', note: '小额免费', price: '0.00x' },
    { name: '豆包 2.1 Lite', note: '限时优惠', price: '0.01x' },
    { name: '豆包 2.1 Pro', note: '', price: '0.65x' },
    { name: 'DeepSeek V4.1 Flash', note: '限时优惠', price: '0.01x' },
    { name: 'GLM 5.4', note: '新上线', price: '0.80x' },
    { name: 'Qwen 4 Max', note: '新上线', price: '0.47x' },
    { name: 'Kimi K3.1 Pro', note: '', price: '0.95x' },
    { name: 'Kimi K3.1 Pro 高速', note: '', price: '1.44x' },
    { name: 'Kimi K3', note: '', price: '1.48x' },
    { name: 'GLM 5.3', note: '', price: '0.80x' },
    { name: 'GLM 5.3 Flash', note: '', price: '0.08x' },
    { name: 'DeepSeek V4 Pro', note: '', price: '0.46x' },
    { name: 'Qwen 3.8 Max', note: '', price: '0.74x' },
    { name: 'Qwen 3.8 Flash', note: '', price: '0.05x' },
    { name: 'MiniMax M4', note: '', price: '0.38x' },
    { name: 'Step 5', note: '', price: '0.38x' },
    { name: 'MiMo V2.6 Pro', note: '', price: '0.07x' },
    { name: 'MiMo V2.6 Flash', note: '', price: '0.03x' },
  ],
  // Marvis：用户侧只有「省心组合」一档（后台自己挑 Hy4 / DeepSeek V4.1 flash），
  // 没有可枚举的模型清单，也没有倍率文案
  marvis: [
    { name: '省心组合', note: 'Hy4 / DeepSeek V4.1 flash', price: '' },
  ],
}

export const cachePathOf = root => path.join(root, 'gui-models.json')

/** 读缓存；坏了就当没有 */
export function readModelCache(root, log = () => {}) {
  try {
    const raw = fs.readFileSync(cachePathOf(root), 'utf8')
    const json = JSON.parse(raw)
    if (!json || typeof json !== 'object' || !json.targets) return null
    return json
  } catch (err) {
    if (err?.code !== 'ENOENT') log(`模型缓存读不了：${err.message}`)
    return null
  }
}

export function writeModelCache(root, data) {
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(cachePathOf(root), `${JSON.stringify(data, null, 2)}\n`, 'utf8')
  return cachePathOf(root)
}

/** 缓存多久算旧：默认 7 天，DSH 每次启动不会因为旧缓存直接不认 */
export const CACHE_TTL_MS = 7 * 24 * 60 * 60_000

export const cacheFresh = (cache, now = Date.now()) =>
  !!(cache?.updatedAt && now - Date.parse(cache.updatedAt) < CACHE_TTL_MS)

/**
 * 展开成适配器要的模型条目。
 * @param {string[]} targetIds  要铺哪几份 GUI
 * @param {object|null} cache   readModelCache 的结果
 * @returns {{id:string, target:string, model:string, name:string, description:string}[]}
 */
export function expandModels(targetIds, cache, { log = () => {} } = {}) {
  const out = []
  for (const targetId of targetIds) {
    const fromCache = cache?.targets?.[targetId]?.models
    const list = Array.isArray(fromCache) && fromCache.length ? fromCache : FALLBACK_MODELS[targetId] ?? []
    if (!Array.isArray(fromCache) || !fromCache.length) log(`${targetId} 没有模型缓存，用内置兜底清单`)
    const used = new Set()
    for (const m of list) {
      const base = slugify(m.name)
      if (!base) continue
      let id = `${targetId}/${base}`
      let n = 2
      while (used.has(id)) { id = `${targetId}/${base}-${n}`; n += 1 }
      used.add(id)
      out.push({
        id,
        target: targetId,
        model: m.name,
        name: m.name,
        label: displayNameOf(m),
        price: m.price || '',
        free: isFreeModel(m),
        note: m.note || '',
        description: [m.note, priceLabelOf(m) && `倍率 ${priceLabelOf(m)}`].filter(Boolean).join(' · '),
      })
    }
  }
  return out
}
