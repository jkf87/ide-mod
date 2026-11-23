import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const workers = fileURLToPath(new URL('../bin/workers.mjs', import.meta.url))
export const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex'))
export const isId = id => typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
export const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"

export function herdr(args) {
  const r = spawnSync(process.env.HERDR_BIN_PATH || 'herdr', args, { encoding: 'utf8', timeout: 1500 })
  if (r.error?.code === 'EACCES' || /PermissionDenied|Operation not permitted|Permission denied/i.test(r.stderr || '')) {
    throw Object.assign(new Error('허더 소켓에 접근할 권한이 없어요.'), { code: 'EACCES' })
  }
  if (r.status === 0 && r.stdout.trim()) return JSON.parse(r.stdout).result
}

export function paneSession(pane) {
  const p = herdr(['pane', 'get', pane])?.pane
  if (p?.pane_id !== pane || (p.agent && p.agent !== 'codex')) return
  const session = p.agent_session
  if (session?.agent && session.agent !== 'codex') return
  return session?.value
}

export function markerDir(session) {
  if (!isId(session)) throw new Error('올바른 세션 ID가 필요해요.')
  return join(codexHome(), 'ide-mod', 'worker-turns', session)
}

export function markerFile(session, turn) {
  if (!isId(turn)) throw new Error('올바른 턴 ID가 필요해요.')
  return join(markerDir(session), turn)
}
