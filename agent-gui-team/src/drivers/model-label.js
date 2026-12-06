/**
 * GUI 模型条目文案 → 结构化字段。
 *
 * 两份 GUI 的模型下拉都是"名字 + 备注 + 折扣价"挤在一行里：
 *   WorkBuddy  "Hy4 flash 限时免费 0.00x" / "DeepSeek-V4.1-Flash 夜间折扣 0.11x"
 *   Trae CN    "Kuka-T 限时免费 0.00x"    / "DeepSeek-V4.1-Flash 闲时折扣 0.06x"
 * 所以拆解逻辑共用一份。
 */
export function parseModelLabel(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return { name: '', note: '', price: '', raw }
  const tokens = raw.split(' ')
  const price = tokens.find(t => /^\d+(\.\d+)?x$/i.test(t)) ?? ''
  const name = tokens[0] ?? ''
  const note = tokens.slice(1).filter(t => t !== price).join(' ')
  return { name, note, price, raw }
}
