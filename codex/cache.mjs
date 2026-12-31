// 쉬는 Codex 세션의 프롬프트 캐시를 읽는 길.
// `codex exec fork <ID> --ephemeral`은 그 대화를 그대로 한 번 읽고 아무 파일도 남기지 않는다. 원래 세션의 캐시에서 읽히면서
// 보관 시간이 다시 시작된다. 인증은 Codex가 스스로 한다: 여기서는 토큰을 만지지 않는다.
import { spawn } from 'node:child_process'
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { codexHome, isId } from './runtime.mjs'

const MIN = 60_000
// 이 맥의 기록 364개로 잰 값(2026-12-31): 쉰 지 60~120분 7/8, 120~180분 5/7, 180분 넘으면 0/7이 캐시에 남았다.
// 공식 문서가 약속하는 것은 마지막으로 읽은 뒤 30분뿐이라, 이 시간은 추정이다.
export const TTL_MS = 120 * MIN
export const WARM_AFTER_MS = 85 * MIN
export const MAX_PINGS = 3
export const MAX_REST_MS = 270 * MIN
export const MIN_TOKENS = 20_000
export const PROMPT = '(prompt-cache keep-alive ping from the ide-mod plugin. Do nothing. Do not call any tool. Reply with exactly: ok)'

/** 허더가 아는 세션 값(ID 또는 기록 파일 주소) → 세션 ID */
export function idOf(value) {
  const id = typeof value === 'string' && isAbsolute(value) ? basename(value).match(/^rollout-.+-([\da-f-]{36})\.jsonl$/i)?.[1] : value
  return isId(id) ? id.toLowerCase() : undefined
}

const list = dir => { try { return readdirSync(dir) } catch { return [] } }
/** 세션 ID(UUIDv7)에 든 시각으로 날짜 폴더를 바로 찾고, 없으면 최근 폴더부터 훑는다 */
export function findRollout(id, homes = [...new Set([codexHome(), join(homedir(), '.codex'), join(homedir(), '.codex-worker')])]) {
  const born = parseInt(id.replaceAll('-', '').slice(0, 12), 16)
  const near = [0, -1, 1].map(d => {
    const t = new Date(born + d * 24 * 60 * MIN)
    return Number.isNaN(t.getTime()) ? undefined : join(String(t.getFullYear()), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0'))
  }).filter(Boolean)
  for (const home of homes) {
    const root = join(home, 'sessions')
    const inDay = day => {
      const name = list(join(root, day)).find(n => n.startsWith('rollout-') && n.endsWith('-' + id + '.jsonl'))
      return name && { home, path: join(root, day, name) }
    }
    for (const day of near) { const hit = inDay(day); if (hit) return hit }
    for (const y of list(root)) for (const m of list(join(root, y))) for (const d of list(join(root, y, m))) {
      const hit = inDay(join(y, m, d))
      if (hit) return hit
    }
  }
}

/** 기록의 끝에서부터 필요한 만큼만 읽는다. 대화 내용은 돌려주지 않는다 */
export function readRollout(path, maxBytes = 64 * 1024 * 1024) {
  const fd = openSync(path, 'r')
  try {
    const { size, mtimeMs } = fstatSync(fd)
    for (let want = 1024 * 1024; ; want *= 4) {
      const take = Math.min(size, want, maxBytes)
      const bytes = Buffer.alloc(take)
      readSync(fd, bytes, 0, take, size - take)
      const lines = bytes.toString('utf8').split('\n')
      if (take < size) lines.shift()
      const out = { size, mtimeMs, busy: undefined }
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!/"(?:token_count|turn_context|task_started|task_complete|turn_aborted)"/.test(lines[i].slice(0, 400))) continue
        let row
        try { row = JSON.parse(lines[i]) } catch { continue }
        const p = row.payload ?? {}
        if (row.type === 'turn_context') out.context ??= { model: p.model, effort: p.effort, cwd: p.cwd }
        else if (p.type === 'token_count' && p.info?.last_token_usage) out.usage ??= { at: Date.parse(row.timestamp), last: p.info.last_token_usage, total: p.info.total_token_usage ?? {} }
        else if (['task_started', 'task_complete', 'turn_aborted'].includes(p.type)) out.busy ??= p.type === 'task_started'
        if (out.context && out.usage && out.busy !== undefined) return out
      }
      if (take === size || take === maxBytes) return out
    }
  } finally { closeSync(fd) }
}

export const unchanged = (path, seen) => {
  try { const s = statSync(path); return s.size === seen.size && s.mtimeMs === seen.mtimeMs } catch { return false }
}

/** 데우기 요청의 인자. 모델·추론 수준이 원래와 다르면 캐시가 갈리므로 꼭 같이 넘긴다 */
export function warmArgs(id, { model, effort }, configText = '') {
  const servers = [...new Set([...configText.matchAll(/^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]/gm)].map(m => m[1]))]
  return ['exec', 'fork', id, PROMPT, '--ephemeral', '--json', '--skip-git-repo-check', '-m', model, ...(effort ? ['--effort', effort] : []),
    // 훅·목표 이어 가기·알림·MCP를 끄고 읽기 전용으로: 시험에서 이 설정들은 캐시를 가르지 않았다
    '--disable', 'hooks', '--disable', 'goals', '-c', 'notify=[]', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"',
    ...servers.flatMap(n => ['-c', `mcp_servers.${n}.enabled=false`])]
}

/** `--json`의 사용량은 원래 세션 몫까지 더한 누적값이다. 이번 요청 몫만 떼어 낸다 */
export function warmUsage(usage, total = {}) {
  const input = usage.input_tokens - (total.input_tokens ?? 0)
  const read = usage.cached_input_tokens - (total.cached_input_tokens ?? 0)
  return input > 0 && read >= 0 && read <= input ? { input, read } : { input: usage.input_tokens, read: Math.min(usage.cached_input_tokens, usage.input_tokens) }
}

/** 한 번 읽는다 → { ok, input, read } 또는 { ok: false, reason } */
export function warm(id, home, seen, { timeoutMs = 120_000, bin = process.env.IDE_MOD_CODEX_BIN || 'codex' } = {}) {
  let config = ''
  try { config = readFileSync(join(home, 'config.toml'), 'utf8') } catch { /* 설정이 없으면 끌 MCP도 없다 */ }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:HERDR|IDE_MOD|CLAUDE|ORCA|CODEX_(?:THREAD|SESSION)_ID)/.test(k)))
  return new Promise(resolve => {
    const child = spawn(bin, warmArgs(id, seen.context, config), { cwd: seen.context.cwd, env: { ...env, CODEX_HOME: home }, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    let buffer = ''
    let result
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch { /* 이미 끝났다 */ } }
    const stop = r => { result ??= r; kill() }
    const timer = setTimeout(() => stop({ ok: false, reason: 'timeout' }), timeoutMs)
    let grace
    child.on('error', () => stop({ ok: false, reason: 'spawn' }))
    child.stdout.on('data', chunk => {
      buffer += chunk
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        let e
        try { e = JSON.parse(line) } catch { continue }
        // 데우기는 말만 한다. 도구를 부르려 하면 바로 멈춘다
        if (/^item\./.test(e.type) && !['agent_message', 'reasoning', 'error'].includes(e.item?.type)) stop({ ok: false, reason: 'tool' })
        if (e.type === 'turn.failed') stop({ ok: false, reason: 'failed' })
        if (e.type === 'turn.completed' && e.usage) {
          result ??= { ok: true, ...warmUsage(e.usage, seen.usage.total) }
          grace = setTimeout(kill, 3000) // 뒤이어 새 턴을 시작하지 못하게
        }
      }
    })
    child.on('close', () => { clearTimeout(timer); clearTimeout(grace); resolve(result ?? { ok: false, reason: 'failed' }) })
  })
}
