/**
 * 把 GUI 界面里新出现的图片"带"回 Bot。
 *
 * ds-bot 的 ACP 出方向只取文本（host/local-agents/acp.js 的 textOf 会过滤掉
 * image 块），所以图片没法作为 content block 传过去。这里退一步：这一轮界面
 * 里新冒出来的大图，解析成本地路径附在回复正文末尾——Bot 至少看得到"有这张
 * 图、去哪儿打开"，而不是只看到一句"我生成了一张二维码"却什么都没有。
 */

/** 只认界面上"像内容"的图：太大太小都不算，头像/图标/logo 排除 */
const SCAN = `(() => {
  const bad = /avatar|logo|icon|emoji|favicon|loading|spinner|resources/i;
  return [...document.querySelectorAll('img')]
    .filter(el => {
      if (!(el.offsetWidth || el.offsetHeight)) return false;
      if (el.naturalWidth < 48 || el.naturalHeight < 48) return false;
      const mark = String(el.className || '') + ' ' + String(el.id || '') + ' '
        + String(el.parentElement?.className || '');
      if (bad.test(mark)) return false;
      const src = el.currentSrc || el.src || '';
      // GUI 自己的资源包（文件夹图标之类）不算内容
      if (/app\\.asar|resources[\\\\/]dist|\\.asar[\\\\/]/i.test(src)) return false;
      return !!src;
    })
    .map(el => ({
      src: el.currentSrc || el.src,
      alt: String(el.alt || '').trim().slice(0, 80),
      w: el.naturalWidth,
      h: el.naturalHeight,
    }))
    .slice(-12);
})()`

/** 去掉缓存参数，用来判断"是不是同一张图" */
const keyOf = src => String(src).split('?')[0]

/**
 * 界面 src → 本地绝对路径。转不出来返回空串。
 * catpaw-local://c/Enter/x.png   → C:\Enter\x.png   （妙手/猫爪系）
 * file:///C:/Users/x.png         → C:\Users\x.png
 */
export function localPathOf(src) {
  const s = String(src || '')
  if (s.startsWith('catpaw-local://')) {
    const rest = s.slice('catpaw-local://'.length).split('?')[0]
    const m = /^([a-zA-Z])\/(.*)$/.exec(rest)
    return m ? `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}` : ''
  }
  if (s.startsWith('file:///')) {
    try {
      return decodeURIComponent(s.slice('file:///'.length)).replace(/\//g, '\\')
    } catch {
      return ''
    }
  }
  return ''
}

export async function scanImages(page) {
  if (!page || typeof page.evaluate !== 'function') return []
  const raw = await page.evaluate(SCAN)
  const list = typeof raw === 'string' ? JSON.parse(raw) : raw
  return Array.isArray(list) ? list : []
}

/** after 里有、before 里没有的（按去参 src 比）。after 内部重复的只留一条——
 *  同一个二维码在一屏里出现两次（缩略图 + 大图）是很常见的。 */
export function diffImages(before, after) {
  const seen = new Set(before.map(i => keyOf(i.src)))
  const out = []
  for (const img of after) {
    const k = keyOf(img.src)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(img)
  }
  return out
}

/** 拼成回复末尾的说明。转不出路径的保留 src 前缀，至少说明"有图但取不到" */
export function formatImages(list) {
  if (!list.length) return ''
  const rows = list.map(img => {
    const name = img.alt || '图片'
    const local = localPathOf(img.src)
    if (local) return `- ${name}：${local}`
    const s = String(img.src)
    const kind = s.startsWith('blob:') ? '界面内 blob 图片' : s.startsWith('data:') ? '界面内内联图片' : s
    return `- ${name}：${kind}（无法落成文件）`
  })
  const head = list.length === 1 ? '（界面里新出现 1 张图片）' : `（界面里新出现 ${list.length} 张图片）`
  return `\n\n${head}\n${rows.join('\n')}`
}
