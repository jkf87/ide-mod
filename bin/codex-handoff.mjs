#!/usr/bin/env node
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { codexHome, isId, markerDir, paneSession, quote } from '../codex/runtime.mjs'

function findRollout(dir, id, matches) {
  let entries
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch (e) {
    if (e.code === 'ENOENT') return
    throw e
  }
  for (const e of entries) {
    const path = join(dir, e.name)
    if (e.isDirectory()) findRollout(path, id, matches)
    else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('-' + id + '.jsonl')) matches.push(path)
  }
}

function handoff() {
  const pane = process.env.HERDR_PANE_ID
  const thread = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID
  let value = thread
  if (pane) {
    try { value = paneSession(pane) } catch (e) {
      if (e.code !== 'EACCES' || !isId(thread)) throw e
      let saved
      try { saved = JSON.parse(readFileSync(join(markerDir(thread), 'pane.json'), 'utf8')) } catch { throw e }
      if (saved.pane !== pane || saved.session_id !== thread) throw e
      value = saved.session_id
    }
  }
  const home = codexHome()
  const direct = typeof value === 'string' && isAbsolute(value)
  const id = direct ? basename(value).match(/^rollout-.+-([\da-f-]{36})\.jsonl$/i)?.[1] : value
  if (!isId(id)) throw new Error(pane ? '이 허더 패인에서 Codex 세션 ID를 찾지 못했어요.' : '현재 Codex 세션 ID를 찾지 못했어요.')
  // A shared app-server daemon can inherit the pane of another TUI.
  if (pane && thread && id !== thread) throw new Error('패인의 세션 ID와 Codex의 현재 세션 ID가 달라요.')
  const paths = []
  if (direct && statSync(value, { throwIfNoEntry: false })?.isFile()) paths.push(value)
  else findRollout(join(home, 'sessions'), id, paths)
  if (paths.length !== 1) throw new Error(paths.length ? '같은 ID의 기록 파일이 여러 개예요.' : '이 ID의 rollout 기록 파일을 찾지 못했어요.')
  const prefix = home === join(homedir(), '.codex') ? '' : 'CODEX_HOME=' + quote(home) + ' '
  return { session_id: id, path: realpathSync(paths[0]), resume: prefix + 'codex resume ' + id + (pane ? ' --no-daemon' : '') }
}

const json = process.argv.includes('--json')
try {
  if (process.argv.slice(2).some(a => a !== '--json')) throw new Error('사용법: codex-handoff.mjs [--json]')
  const result = handoff()
  console.log(json ? JSON.stringify(result) : result.path + '\n' + result.resume)
} catch (e) {
  if (json) console.log(JSON.stringify({ error: e.message }))
  else console.error(e.message)
  process.exitCode = 1
}
