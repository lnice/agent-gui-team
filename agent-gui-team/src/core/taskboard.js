import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const GIT_ID = ['-c', 'user.name=agent-team', '-c', 'user.email=team@local']

function git(cwd, args) {
  return execFileSync('git', [...GIT_ID, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function readMeta(L, taskId) {
  return JSON.parse(fs.readFileSync(L.metaPath(taskId), 'utf8'))
}

export function saveMeta(L, meta) {
  const p = L.metaPath(meta.taskId)
  const tmp = p + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(meta, null, 2))
  fs.renameSync(tmp, p)
}

export function commit(L, taskId, message) {
  const cwd = L.taskDir(taskId)
  if (!fs.existsSync(path.join(cwd, '.git'))) git(cwd, ['init', '-q'])
  git(cwd, ['add', '-A'])
  try {
    git(cwd, ['commit', '-q', '-m', message])
    return true
  } catch {
    return false // 没有变化
  }
}

/**
 * 每个任务一个目录 + 一个 git 仓库：执行一次提交、审查一次提交，
 * 这样「谁改了什么」可 diff、可回滚、可随汇报一起给。
 */
export function createTask(L, { taskId, title, brief, expects, submittedBy = 'user', groupId = null }) {
  const dir = L.taskDir(taskId)
  fs.mkdirSync(L.inputDir(taskId), { recursive: true })
  fs.mkdirSync(L.outputDir(taskId), { recursive: true })
  fs.mkdirSync(L.reviewDir(taskId), { recursive: true })

  fs.writeFileSync(L.briefPath(taskId), `# ${title}\n\n${brief}\n`)

  const meta = {
    taskId,
    title,
    groupId,
    submittedBy,
    brief,
    expects,
    status: 'created',
    attempts: 0,
    maxAttempts: 2, // 预算：执行失败重派 + 审查打回共用 1 次「再来一遍」
    execBotId: null,
    reviewerBotId: null,
    channelId: null,
    subtasks: [],
    review: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    history: [],
  }
  saveMeta(L, meta)
  commit(L, taskId, 'init: brief')
  return { dir, meta }
}

export function touch(L, meta, stage, note, extra = {}) {
  meta.status = stage
  meta.updatedAt = new Date().toISOString()
  meta.history.push({ t: meta.updatedAt, stage, note, ...extra })
  saveMeta(L, meta)
  return `${stage} ${note}`
}
