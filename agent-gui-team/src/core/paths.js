import path from 'node:path'
import os from 'node:os'

export const STATE_DIR = 'agent-team'

/**
 * 运行时数据根目录。插件包本身保持纯净，所有状态落在 workspace 下。
 * DSH 场景用 $DSH_HOME/agent-team；单独跑测试时用 AGENT_TEAM_WORKSPACE 覆盖。
 */
export function resolveRoot(env = process.env) {
  if (env.AGENT_TEAM_WORKSPACE) return env.AGENT_TEAM_WORKSPACE
  const home = env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, STATE_DIR)
}

export function layout(root) {
  const tasksDir = path.join(root, 'tasks')
  return {
    root,
    statePath: path.join(root, 'state.json'),
    tasksDir,
    sharedDir: path.join(root, 'shared'),
    taskDir: id => path.join(tasksDir, id),
    inputDir: id => path.join(tasksDir, id, 'input'),
    outputDir: id => path.join(tasksDir, id, 'output'),
    reviewDir: id => path.join(tasksDir, id, 'review'),
    briefPath: id => path.join(tasksDir, id, 'brief.md'),
    reportPath: id => path.join(tasksDir, id, 'report.md'),
    metaPath: id => path.join(tasksDir, id, 'meta.json'),
  }
}
