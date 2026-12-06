/**
 * GUI 模型条目文案 → 结构化字段。
 *
 * 三份 GUI 的模型下拉都是"名字 + 备注 + 折扣价"挤在一行里：
 *   WorkBuddy  "Hy4 flash 限时免费 0.00x" / "DeepSeek-V4.1-Flash 夜间折扣 0.11x"
 *   Trae CN    "Kuka-T 限时免费 0.00x"    / "DeepSeek-V4.1-Flash 闲时折扣 0.06x"
 *   Qoder CN   "MiniMax-M4 上新 0.16×"    / "Auto 0.3×"（倍率符号是 ×，不是 x）
 * 所以拆解逻辑共用一份：价格统一归一成 `0.16x` 这种写法，下游只认 `x`。
 */
const PRICE_RE = /^\d+(\.\d+)?\s*[x×]$/i

/** "0.16×" → "0.16x"；不合格式返回 '' */
export function normalizePrice(token) {
  const t = String(token ?? '').replace(/\s+/g, '')
  if (!PRICE_RE.test(t)) return ''
  return t.replace(/[×X]$/, 'x').toLowerCase()
}

export function parseModelLabel(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return { name: '', note: '', price: '', raw }
  const tokens = raw.split(' ')
  let price = ''
  for (const t of tokens) {
    const p = normalizePrice(t)
    if (p) { price = p; break }
  }
  const name = tokens[0] ?? ''
  const note = tokens.slice(1).filter(t => !normalizePrice(t)).join(' ')
  return { name, note, price, raw }
}
