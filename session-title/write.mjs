import { spawnSync } from 'node:child_process'
import { titleArgs } from './title.mjs'

export function recordTitle(agent, session, text) {
  try {
    const pane = process.env.HERDR_PANE_ID
    if (!pane || process.env.HERDR_MAP_TITLES === '0') return
    const args = titleArgs(agent, pane, session, text)
    if (args) spawnSync(process.env.HERDR_BIN_PATH || 'herdr', args, { stdio: 'ignore', timeout: 1500 })
  } catch { /* This optional label must not affect the user's prompt or worker state. */ }
}
