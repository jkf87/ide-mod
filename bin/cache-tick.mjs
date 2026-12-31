#!/usr/bin/env node
// 허더 패인에 떠 있는 Codex·agy 세션의 캐시 상태를 적고, 켜 둔 Codex 세션만 캐시가 사라지기 전에 한 번 읽는다.
// 늘 떠 있지 않는다. 부를 때마다 한 번 보고 끝난다 (ide-mod의 시계나 캔버스 서버가 1분마다 부른다).
//   node bin/cache-tick.mjs             한 번 본다 (45초 안에 다른 곳에서 봤으면 그냥 끝난다)
//   node bin/cache-tick.mjs --detach    뒤에서 한 번 보게 하고 바로 돌아온다
//   node bin/cache-tick.mjs --dry-run   파일도 요청도 없이, 적을 상태를 보여 준다
// 조종 파일 <폴더>/control.json은 읽기만 한다. 상태는 <폴더>/state/<세션 ID>.json, 마지막으로 돈 시각은 <폴더>/tick.json.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as codex from '../codex/cache.mjs'
import * as agy from '../agy/cache.mjs'

const self = fileURLToPath(import.meta.url)
const GAP_MS = 45_000
const LOCK_STALE_MS = 10 * 60_000
const LIMIT_PCT = 95
/** 한 번에 데우는 수: 잠금이 풀리는 10분 안에 끝나게 */
const MAX_PER_TICK = 3
export const cacheDir = () => process.env.IDE_MOD_CACHE_DIR || join(homedir(), '.claude', 'ide-mod', 'cache')

const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined } }
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 })
  renameSync(tmp, file)
}

/** 그 세션 값 → 전부 끄기 → 꺼짐. Codex 캐시는 원래 2시간쯤 가므로 「전부 켜기」로는 켜지지 않는다 */
export function settingOf(control, id) {
  const c = control?.v === 1 ? control : {}
  const own = c.sessions && typeof c.sessions === 'object' && Object.hasOwn(c.sessions, id) ? c.sessions[id] : undefined
  if (own === 'on' || own === 'off') return { on: own === 'on', source: 'session' }
  return { on: false, source: c.all === 'off' ? 'all' : 'default' }
}
const setting = (dir, id) => settingOf(readJson(join(dir, 'control.json')), id)

function panes() {
  const r = spawnSync(process.env.HERDR_BIN_PATH || 'herdr', ['pane', 'list'], { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024 })
  try { return r.status === 0 ? JSON.parse(r.stdout).result.panes ?? [] : undefined } catch { return undefined }
}
const isIdle = p => p?.agent_status === 'idle' || p?.agent_status === 'done'

/** 지금 데울 때인가 */
export function isDue(s, now) {
  const since = now - Math.max(s.restAt, s.warmedAt ?? 0)
  return s.on && s.canWarm && !s.stopped && s.tokens >= codex.MIN_TOKENS && s.tries < codex.MAX_PINGS &&
    now - s.restAt <= codex.MAX_REST_MS && since >= codex.WARM_AFTER_MS && since < codex.TTL_MS
}

/** 기록에서 읽은 값과 앞 상태로 새 상태를 만든다 */
export function codexState(id, pane, seen, set, prev) {
  const base = { v: 1, agent: 'codex', sessionId: id, pane, canWarm: true, on: set.on, source: set.source, manualOnly: true,
    keepMinutes: set.on ? codex.MAX_REST_MS / 60_000 : 0, ttlMs: codex.TTL_MS, estimated: true, warmAfterMs: codex.WARM_AFTER_MS, maxPings: codex.MAX_PINGS }
  if (!seen?.usage || !seen.context?.model) return { ...base, expiresAt: null, tokens: null, pings: 0, tries: 0, on: false, canWarm: false, why: '이 세션의 사용 기록을 아직 읽지 못했어요' }
  const same = prev?.restAt === seen.usage.at
  // 데우기가 캐시에 닿지 않으면 그 요청이 대화 전체를 새로 쓴 것이다. 껐다가 다시 켤 때까지 되풀이하지 않는다
  const stopped = set.on ? prev?.stopped : undefined
  const warmedAt = same ? prev.warmedAt : undefined
  const s = { ...base, restAt: seen.usage.at, warmedAt, expiresAt: Math.max(seen.usage.at, warmedAt ?? 0) + codex.TTL_MS,
    tokens: seen.usage.last.input_tokens ?? null, pings: same ? prev.pings ?? 0 : 0, tries: same ? prev.tries ?? 0 : 0, lastRead: same ? prev.lastRead : undefined, stopped }
  return stopped ? { ...s, on: false, canWarm: false, why: stopped } : s
}

function agyState(id, pane, set) {
  const c = agy.readConversation(id)
  const ttlMs = agy.ttlOf(c?.model)
  return { v: 1, agent: 'agy', sessionId: id, pane, canWarm: false, why: agy.WHY, on: false, source: set.source, keepMinutes: 0,
    ttlMs, expiresAt: ttlMs ? c.at + ttlMs : null, estimated: true, model: c?.model ?? null, tokens: c?.tokens ?? null, pings: 0 }
}

/** 사용 한도에 여유가 있는가. 알 수 없으면 보내지 않는다 */
function hasRoom(home) {
  const r = spawnSync(process.execPath, [process.env.IDE_MOD_CODEX_LIMITS || fileURLToPath(new URL('./codex-limits.mjs', import.meta.url))], { encoding: 'utf8', timeout: 15_000, env: { ...process.env, CODEX_HOME: home } })
  try {
    const l = JSON.parse(r.stdout)
    const used = [l.primary, l.secondary].filter(Boolean).map(w => w.usedPercent)
    return used.length > 0 && used.every(p => typeof p === 'number' && p < LIMIT_PCT)
  } catch { return false }
}

export async function tick({ dir = cacheDir(), dryRun = false, now = Date.now } = {}) {
  const all = panes()
  if (all === undefined) return []
  const save = (state, prev) => {
    if (dryRun) return
    const { at: _, ...before } = prev ?? {}
    const text = JSON.stringify(state)
    if (text !== JSON.stringify(before)) writeJson(join(dir, 'state', state.sessionId + '.json'), { ...JSON.parse(text), at: now() })
  }
  const states = []
  const due = []
  for (const p of all) {
    if (p.agent !== 'codex' && p.agent !== 'agy') continue
    const id = codex.idOf(p.agent_session?.value)
    if (!id || states.some(s => s.sessionId === id)) continue
    const prev = readJson(join(dir, 'state', id + '.json'))
    const set = setting(dir, id)
    let state
    if (p.agent === 'agy') state = agyState(id, p.pane_id, set)
    else {
      const found = codex.findRollout(id)
      let seen
      try { seen = found && codex.readRollout(found.path) } catch { /* 쓰는 중이거나 지워졌다 */ }
      state = codexState(id, p.pane_id, seen, set, prev)
      if (isIdle(p) && seen?.busy === false && isDue(state, now())) due.push({ state, found, seen })
    }
    states.push(state)
    save(state, prev)
  }
  if (dryRun) return states
  for (const { state, found, seen } of due.slice(0, MAX_PER_TICK)) {
    if (!hasRoom(found.home)) continue
    // 그사이 껐거나 일을 시작했을 수 있다: 보내기 직전에 다시 본다
    const pane = panes()?.find(p => p.pane_id === state.pane)
    if (!isIdle(pane) || codex.idOf(pane.agent_session?.value) !== state.sessionId) continue
    if (!setting(dir, state.sessionId).on || !codex.unchanged(found.path, seen) || !isDue(state, now())) continue
    const before = readJson(join(dir, 'state', state.sessionId + '.json'))
    const sentAt = now()
    // 도중에 죽어도 횟수 상한이 지켜지게 먼저 센다
    state.tries += 1
    save(state, before)
    const r = await codex.warm(state.sessionId, found.home, seen)
    if (r.ok) Object.assign(state, { pings: state.pings + 1, warmedAt: sentAt, lastRead: r.read, expiresAt: sentAt + codex.TTL_MS })
    if (r.ok ? r.read < r.input / 2 : r.reason === 'tool') {
      state.stopped = r.ok ? '데우기가 이 세션의 캐시에 닿지 않아 멈췄어요. 껐다가 다시 켜면 한 번 더 해 봐요' : '데우기 요청이 도구를 부르려 해서 멈췄어요. 껐다가 다시 켜면 한 번 더 해 봐요'
      Object.assign(state, { on: false, canWarm: false, why: state.stopped })
    }
    save(state, undefined)
  }
  return states
}

async function main() {
  const dir = cacheDir()
  if (process.argv.includes('--dry-run')) return console.log(JSON.stringify(await tick({ dir, dryRun: true }), null, 2))
  if (process.argv.includes('--detach')) return void spawn(process.execPath, [self], { detached: true, stdio: 'ignore' }).unref()
  mkdirSync(join(dir, 'state'), { recursive: true, mode: 0o700 })
  const beat = join(dir, 'tick.json')
  if (Math.abs(Date.now() - (readJson(beat)?.at ?? 0)) < GAP_MS) return
  const lock = join(dir, 'tick.lock')
  try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { recursive: true, force: true }) } catch { /* 잠금 없음 */ }
  try { mkdirSync(lock) } catch { return }
  try {
    writeJson(beat, { v: 1, at: Date.now() })
    await tick({ dir })
  } finally { rmSync(lock, { recursive: true, force: true }) }
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) await main()
