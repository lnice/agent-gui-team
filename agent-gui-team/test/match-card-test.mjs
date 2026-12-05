/**
 * 会话查找：标题会改名、会出现"很像"的重复卡，不能随手挑第一张。
 * 样本取自真机卡片列表。
 *
 *   node test/match-card-test.mjs
 */
import assert from 'node:assert/strict'
import { matchCardIndex } from '../src/drivers/workbuddy-chat.js'

const card = label => ({ label, selected: false })
const cards = [
  card('记住暗号 青柠 并回复确认'),
  card('只回复一句我是b'),
  card('确认 ACP 通道已通'),
  card('确认长提示词识别正常'),
  card('测试只回复“我是B”'),
  card('用户偏好与任务记录'),
  card('记住暗号青柠并确认收到'),
]

// 精确命中
assert.equal(matchCardIndex(cards, '只回复一句我是b'), 1)
// 改名后仍能前缀命中
assert.equal(matchCardIndex(cards, '用户偏好'), 5)
// 只剩"包含"关系也能命中
assert.equal(matchCardIndex(cards, '长提示词识别'), 3)
// 近似标题（只差空格）必须挑到最像的那张，而不是列表第一张
assert.equal(matchCardIndex(cards, '记住暗号 青柠 并回复确认'), 0)
assert.equal(matchCardIndex(cards, '记住暗号青柠并确认收到'), 6)
// 完全无关：不硬凑
assert.equal(matchCardIndex(cards, '量子纠缠实验'), -1)
// 空标题
assert.equal(matchCardIndex(cards, ''), -1)
assert.equal(matchCardIndex(null, 'x'), -1)

// 两张卡同名时不能随便选
const twin = [card('同名会话'), card('同名会话')]
assert.equal(matchCardIndex(twin, '同名会话'), 0, '精确同名取第一张即可')

// 前缀相同、长度一样的两个候选 → 判不了，宁可不切
const ambiguous = [card('总结报告 甲'), card('总结报告 乙')]
assert.equal(matchCardIndex(ambiguous, '总结报告 丙'), -1)

console.log('会话查找：精确、改名、包含、近似去重、无关、空值、同名——全通过。')
