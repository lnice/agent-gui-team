import { localPathOf, scanImages, diffImages, formatImages } from '../src/drivers/images.js'
import { chunkText } from '../src/acp/server.js'
import { createChatFor } from '../src/drivers/chat-factory.js'

let pass = 0, fail = 0
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name} ${extra}`) }
}

console.log('=== localPathOf ===')
ok('catpaw-local 转盘符', localPathOf('catpaw-local://c/Enter/dsh-work/qr.png') === 'C:\\Enter\\dsh-work\\qr.png',
  localPathOf('catpaw-local://c/Enter/dsh-work/qr.png'))
ok('catpaw-local 带缓存参数', localPathOf('catpaw-local://c/Enter/x.png?v=_content') === 'C:\\Enter\\x.png')
ok('file:/// 转换', localPathOf('file:///C:/Users/a/b.png') === 'C:\\Users\\a\\b.png')
ok('file:/// 带转义', localPathOf('file:///C:/Users/99342/AppData/Local/%E5%A6%99%E6%89%8B/x.png') === 'C:\\Users\\99342\\AppData\\Local\\妙手\\x.png')
ok('http 转不出', localPathOf('https://x/y.png') === '')
ok('data 转不出', localPathOf('data:image/png;base64,AAA') === '')

console.log('=== diffImages ===')
const before = [{ src: 'catpaw-local://c/a.png', alt: 'a' }]
const after = [{ src: 'catpaw-local://c/a.png?v=1', alt: 'a' }, { src: 'catpaw-local://c/b.png', alt: 'b' }]
const added = diffImages(before, after)
ok('缓存参数不重报', added.length === 1 && added[0].alt === 'b', JSON.stringify(added))
ok('全是旧的 → 空', diffImages(after, after).length === 0)
const dup = diffImages([], [{ src: 'catpaw-local://c/q.png', alt: 'q' }, { src: 'catpaw-local://c/q.png', alt: 'q' }])
ok('同一张出现两次只报一条', dup.length === 1, JSON.stringify(dup))

console.log('=== formatImages ===')
const one = formatImages([{ src: 'catpaw-local://c/Enter/dsh-work/douyin-login-qr.png', alt: '抖音扫码登录二维码' }])
ok('单张头部', one.includes('新出现 1 张图片'), one)
ok('单张带路径', one.includes('C:\\Enter\\dsh-work\\douyin-login-qr.png'), one)
ok('空列表不输出', formatImages([]) === '')
const blob = formatImages([{ src: 'blob:http://localhost/abc', alt: '图表' }])
ok('blob 说明清楚', blob.includes('无法落成文件') && blob.includes('blob'), blob)
const two = formatImages([{ src: 'file:///C:/a.png', alt: 'x' }, { src: 'file:///C:/b.png', alt: 'y' }])
ok('多张计数', two.includes('新出现 2 张图片'), two)

console.log('=== 分块不劈路径 ===')
const body = '你好。\n\n（界面里新出现 1 张图片）\n- 抖音扫码登录二维码：C:\\Enter\\dsh-work\\douyin-login-qr.png'
const chunks = chunkText(body, 80)
ok('路径完整落在一条里', chunks.some(c => c.includes('C:\\Enter\\dsh-work\\douyin-login-qr.png')), JSON.stringify(chunks))
ok('拼接还原', chunks.join('') === body)
ok('纯长文本仍切', chunkText('a'.repeat(200), 80).map(c => c.length).join(',') === '80,80,40')

console.log('=== 真机：妙手页面扫描 ===')
try {
  const chat = createChatFor('miaoshou')
  const page = await chat.raw()
  const imgs = await scanImages(page)
  console.log('  扫到', imgs.length, '张：', JSON.stringify(imgs.map(i => ({ alt: i.alt, w: i.w, local: localPathOf(i.src) }))))
  const qr = imgs.find(i => i.alt.includes('二维码') && localPathOf(i.src))
  // 妙手界面是活的：二维码过期会被清掉，那时就没有大图可扫。没图不算失败，
  // 协议转换本身由上面的单元断言兜着。
  if (imgs.length === 0) {
    console.log('  skip 当前界面没有大图（二维码已过期/被清掉），跳过真机断言')
  } else {
    ok('扫到可定位的图', !!qr, '扫到了图但都不是可定位的')
  }
  if (qr) {
    const fs = await import('node:fs')
    ok('路径文件真实存在', fs.existsSync(localPathOf(qr.src)), localPathOf(qr.src))
    ok('渲染进正文', formatImages([qr]).includes(localPathOf(qr.src)))
  }
  chat.close?.()
} catch (e) {
  fail++
  console.log('  FAIL 真机扫描', e.message)
}

console.log(`\n通过 ${pass} / ${pass + fail}`)
process.exit(fail ? 1 : 0)
