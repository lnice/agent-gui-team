/**
 * 正文提取：拿真机上抓到的界面文本当样本，验证"取哪一段"这件事。
 *
 * 背景（用户报的 bug）：新会话里还挂着上一段对话的节点，用"发送前后做差"
 * 会把上一段的话算进来，Bot 里显示的就是错的。改成按结构取：
 * 最后一个「已完成」之后、「共消耗」之前。
 *
 *   node test/reply-extract-test.mjs
 */
import assert from 'node:assert/strict'
import { cleanReply, countDone, extractReply } from '../src/drivers/workbuddy-chat.js'

const lines = (...parts) => parts.join('\n')

// 1. 真机原文：一问一答 + 状态行 + 消耗统计
{
  const doc = lines(
    '请把下面这句话写进一个文件，文件名「诊断.md」，放在当前工作目录：WorkBuddy 通道诊断通过。写完只回一句"写好了"。',
    '',
    '02:35',
    'WorkBuddy',
    '已完成 11s',
    '',
    '写好了',
    '',
    '共消耗',
    '0',
    '0.62',
    'Hy4 flash',
    '02:35',
  )
  assert.equal(extractReply(doc), '写好了')
}

// 2. 关键回归：上一段对话的残留还在文档里（就是那个 bug）
{
  const doc = lines(
    '上一轮：帮我看看日志',
    '',
    '02:30',
    'WorkBuddy',
    '已完成 3s',
    '',
    '日志里有三条报错，都是连接超时。',
    '',
    '02:35',
    'WorkBuddy',
    '已完成 11s',
    '',
    '新的回答只有这一句。',
    '',
    '共消耗',
    '0',
    '0.62',
  )
  assert.equal(extractReply(doc), '新的回答只有这一句。', '必须取最后一轮，而不是上一轮')
}

// 3. 一轮里有中间步骤（写入 xx 文件 / 思考中），回答只要最后那段
{
  const doc = lines(
    '把结论写进 a.md，只回一句"写好了"',
    '',
    '02:40',
    'WorkBuddy',
    '已处理 10s',
    '写入 诊断.md',
    '',
    '写好了',
    '',
    '思考中',
    '已消耗',
    '0',
    '',
    '02:41',
    'WorkBuddy',
    '已完成 12s',
    '',
    '写好了',
    '',
    '共消耗',
    '0',
    '0.7',
    'Hy4 flash',
  )
  assert.equal(extractReply(doc), '写好了')
}

// 4. 多行回答要完整保留，只剥 UI 行
{
  const doc = lines(
    '总结一下',
    '',
    '02:41',
    'WorkBuddy',
    '已完成 20s',
    '',
    '第一点：通道正常。',
    '',
    '第二点：产物落在 a.md。',
    '',
    '共消耗',
    '0',
    '1.2',
  )
  assert.equal(extractReply(doc), '第一点：通道正常。\n\n第二点：产物落在 a.md。')
}

// 5. 还没出现「已完成」：退回回显定位法，不能返回整段
{
  const doc = lines('写个 md', '', '02:41', 'WorkBuddy', '已处理 2s', '等待模型响应')
  const got = extractReply(doc, '写个 md')
  assert.equal(got, '', '没说完就不该编出正文')
}

// 6. 已完成之后只有 UI 痕迹（回答为空）：不能把"已完成 11s"当回答
{
  const doc = lines('x', '', '02:41', 'WorkBuddy', '已完成 1s', '', '共消耗', '0', '0.1')
  assert.equal(extractReply(doc), '')
}

// 7. 计数：用来判断"这一轮说完了没有"
assert.equal(countDone('已完成 1s 已完成 2s'), 2)
assert.equal(countDone('还没有'), 0)
assert.equal(countDone(''), 0)

// 8. 旧接口仍然成立
assert.equal(cleanReply('把方案写成 md\n\n好的，已写到 D:\\work\\a.md\n共消耗 12 1.2', '把方案写成 md'), '好的，已写到 D:\\work\\a.md')
assert.equal(cleanReply('', 'x'), '')

// 9. 回归：回答本身就是一个数字（用户实测："直接回复我一个1" → GUI 回了 1）
{
  const doc = lines(
    '你好，我是你的新 Bot，已经就位。',
    '',
    '2:26',
    '直接回复我一个1',
    '2:32',
    'WorkBuddy',
    '已完成 2s',
    '',
    '1',
    '',
    '共消耗',
    '0',
    '0.12',
    'Hy4 flash',
    '2:32',
  )
  assert.equal(extractReply(doc), '1', '回答是"1"不能被当成消耗数字剔掉')
}

// 10. 带单位的短答案
{
  const doc = lines('几条报错？', '', '02:33', 'WorkBuddy', '已完成 3s', '', '3 条', '', '共消耗', '0', '0.2')
  assert.equal(extractReply(doc), '3 条')
}

// 11. 回答后面直接跟着统计数字（界面上有时没有「共消耗」二字）
{
  const doc = lines('随便说个数', '', '02:33', 'WorkBuddy', '已完成 4s', '', '7', '', '0', '0.15', 'Hy4 flash')
  assert.equal(extractReply(doc), '7')
}

// 12. 多行回答的末尾粘着统计数字
{
  const doc = lines('总结', '', '02:33', 'WorkBuddy', '已完成 9s', '', '第一行', '第二行', '', '0', '0.42')
  assert.equal(extractReply(doc), '第一行\n第二行')
}

console.log('正文提取：真机骨架、上一轮残留、中间步骤、多行回答、未完成、空回答、计数、旧接口、短数字答案——全通过。')
