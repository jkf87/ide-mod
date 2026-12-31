import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { field, readConversation, ttlOf } from '../agy/cache.mjs'
import { idOf, readRollout, warmArgs, warmUsage } from '../codex/cache.mjs'
import { settingOf } from '../bin/cache-tick.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const id = '019b7000-1111-7111-8111-000000000001'
const agyId = '01999999-1111-4111-8111-000000000009'
const MIN = 60_000

/** 임시 HOME + 가짜 herdr·codex·한도. 실제 세션이나 요청은 건드리지 않는다 */
function fixture(t, { tokens = 100_000, idleMin = 90, status = 'idle', busy = false, fake = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ide-mod-cache-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const home = path.join(dir, '.codex')
  const day = path.join(home, 'sessions', '2025', '01', '01')
  fs.mkdirSync(day, { recursive: true })
  const rollout = path.join(day, 'rollout-2025-01-01T00-00-00-' + id + '.jsonl')
  const at = Date.now() - idleMin * MIN
  const stamp = new Date(at).toISOString()
  const usage = { input_tokens: tokens, cached_input_tokens: 0, output_tokens: 5 }
  const row = (type, payload) => JSON.stringify({ timestamp: stamp, type, payload })
  fs.writeFileSync(rollout, [row('turn_context', { model: 'm1', effort: 'low', cwd: dir }), row('event_msg', { type: 'task_started' }),
    row('response_item', { text: '비밀 대화' }), row('event_msg', { type: 'token_count', info: { last_token_usage: usage, total_token_usage: { ...usage, input_tokens: 500_000, cached_input_tokens: 300_000 } } }),
    ...(busy ? [] : [row('event_msg', { type: 'task_complete' })])].join('\n') + '\n')
  fs.writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.one]\ncommand="x"\n[mcp_servers.one.env]\n')
  const script = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, '#!/usr/bin/env node\n' + body, { mode: 0o700 }); return f }
  const paneList = [{ pane_id: 'w1:p1', agent: 'codex', agent_status: status, agent_session: { value: id } }, { pane_id: 'w1:p2', agent: 'agy', agent_status: 'idle', agent_session: { value: agyId } }, { pane_id: 'w1:p3', agent: 'claude', agent_status: 'idle', agent_session: { value: agyId } }]
  const herdr = script('herdr', `console.log(${JSON.stringify(JSON.stringify({ result: { panes: paneList } }))})`)
  const calls = path.join(dir, 'calls')
  const codexBin = script('codex', `const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ args: process.argv.slice(2), herdr: process.env.HERDR_PANE_ID ?? null, home: process.env.CODEX_HOME }) + '\\n')
${fake.tool ? "console.log(JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } })); setTimeout(() => {}, 60000)" : `console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: ${500_000 + tokens}, cached_input_tokens: ${300_000 + (fake.read ?? tokens - 100)}, output_tokens: 1 } }))`}`)
  const limits = script('limits.mjs', fake.limits ?? `console.log(JSON.stringify({ primary: { usedPercent: 31 }, secondary: null }))\n${fake.onLimits ?? ''}`)
  const cache = path.join(dir, 'cache')
  fs.mkdirSync(cache)
  const env = { ...process.env, HOME: dir, CODEX_HOME: home, HERDR_BIN_PATH: herdr, HERDR_PANE_ID: 'w1:p9', IDE_MOD_CACHE_DIR: cache, IDE_MOD_CODEX_BIN: codexBin, IDE_MOD_CODEX_LIMITS: limits, ANTIGRAVITY_APP_DATA_DIR: path.join(dir, 'agy') }
  return {
    dir, cache, rollout, env,
    control: c => fs.writeFileSync(path.join(cache, 'control.json'), typeof c === 'string' ? c : JSON.stringify(c)),
    tick: (...args) => {
      fs.rmSync(path.join(cache, 'tick.json'), { force: true })
      const r = spawnSync(process.execPath, [path.join(root, 'bin/cache-tick.mjs'), ...args], { encoding: 'utf8', env, timeout: 30_000 })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout
    },
    state: (which = id) => JSON.parse(fs.readFileSync(path.join(cache, 'state', which + '.json'), 'utf8')),
    calls: () => fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [],
  }
}
const ON = { v: 1, all: null, sessions: { [id]: 'on' } }

test('우선순위: 세션 값 → 전부 끄기 → 꺼짐. 전부 켜기로는 Codex가 켜지지 않는다', () => {
  assert.deepEqual(settingOf(undefined, id), { on: false, source: 'default' })
  assert.deepEqual(settingOf({ v: 1, all: 'on' }, id), { on: false, source: 'default' })
  assert.deepEqual(settingOf({ v: 1, all: 'off' }, id), { on: false, source: 'all' })
  assert.deepEqual(settingOf({ v: 1, all: 'off', sessions: { [id]: 'on' } }, id), { on: true, source: 'session' })
  assert.deepEqual(settingOf({ v: 1, all: 'on', sessions: { [id]: 'off' } }, id), { on: false, source: 'session' })
  assert.deepEqual(settingOf({ v: 2, sessions: { [id]: 'on' } }, id), { on: false, source: 'default' })
})

test('기본·전부 켜기·깨진 조종 파일에서는 요청이 0번이고 상태만 적는다', t => {
  const f = fixture(t)
  for (const c of [undefined, { v: 1, all: 'on' }, '{깨짐']) {
    if (c) f.control(c)
    f.tick()
    const s = f.state()
    assert.equal(s.on, false)
    assert.equal(s.canWarm, true)
    assert.equal(s.tokens, 100_000)
    assert.equal(s.estimated, true)
    assert.equal(s.pane, 'w1:p1')
  }
  assert.equal(f.calls().length, 0)
  const text = fs.readFileSync(path.join(f.cache, 'state', id + '.json'), 'utf8')
  assert.ok(!text.includes('비밀') && !text.includes(f.dir))
  assert.equal(fs.statSync(path.join(f.cache, 'state', id + '.json')).mode & 0o777, 0o600)
})

test('켠 세션은 때가 되면 한 번 데우고, 바로 다시 불러도 또 보내지 않는다', t => {
  const f = fixture(t)
  f.control(ON)
  const before = fs.readFileSync(f.rollout, 'utf8')
  f.tick(); f.tick()
  const [call, ...rest] = f.calls()
  assert.equal(rest.length, 0)
  assert.deepEqual(call.args.slice(0, 3), ['exec', 'fork', id])
  for (const a of ['--ephemeral', 'm1', 'low', 'sandbox_mode="read-only"', 'mcp_servers.one.enabled=false', 'notify=[]']) assert.ok(call.args.includes(a), a)
  assert.equal(call.herdr, null)
  const s = f.state()
  assert.equal(s.pings, 1)
  assert.equal(s.lastRead, 99_900)
  assert.ok(s.expiresAt > Date.now() + 119 * MIN)
  assert.equal(fs.readFileSync(f.rollout, 'utf8'), before)
})

test('때가 아니거나, 이미 사라졌거나, 작거나, 일하는 중이면 보내지 않는다', t => {
  for (const o of [{ idleMin: 60 }, { idleMin: 130 }, { tokens: 10_000 }, { status: 'working' }, { status: 'blocked' }, { busy: true }]) {
    const f = fixture(t, o)
    f.control(ON)
    f.tick()
    assert.equal(f.calls().length, 0, JSON.stringify(o))
  }
})

test('사용 한도가 찼거나 알 수 없으면 보내지 않는다', t => {
  for (const limits of ['console.log(JSON.stringify({ primary: { usedPercent: 97 }, secondary: null }))', 'console.log(JSON.stringify({ error: "x" }))', 'process.exit(1)']) {
    const f = fixture(t, { fake: { limits } })
    f.control(ON)
    f.tick()
    assert.equal(f.calls().length, 0)
    assert.equal(f.state().tries, 0)
  }
})

test('보내기 직전에 껐거나 새 턴이 시작되면 요청이 0번이다', t => {
  const off = fixture(t, { fake: { onLimits: `process.getBuiltinModule('fs').writeFileSync(process.env.IDE_MOD_CACHE_DIR + '/control.json', '{"v":1,"all":"off"}')` } })
  off.control(ON)
  off.tick()
  assert.equal(off.calls().length, 0)
  const f = fixture(t, { fake: { onLimits: `process.getBuiltinModule('fs').appendFileSync(process.env.TOUCH, '\\n')` } })
  f.env.TOUCH = f.rollout
  f.control(ON)
  f.tick()
  assert.equal(f.calls().length, 0)
})

test('캐시에 닿지 않거나 도구를 부르려 하면 멈추고, 껐다 켜면 풀린다', t => {
  for (const fake of [{ read: 0 }, { tool: true }]) {
    const f = fixture(t, { fake })
    f.control(ON)
    f.tick(); f.tick()
    assert.equal(f.calls().length, 1)
    assert.equal(f.state().canWarm, false)
    assert.match(f.state().why, /멈췄어요/)
    f.control({ v: 1, all: 'off' })
    f.tick()
    assert.equal(f.state().canWarm, true)
    assert.equal(f.state().on, false)
  }
})

test('쉬는 동안 상한은 3번이고, 새 턴이 끝나면 다시 센다', t => {
  const f = fixture(t)
  f.control(ON)
  f.tick()
  const file = path.join(f.cache, 'state', id + '.json')
  fs.writeFileSync(file, JSON.stringify({ ...f.state(), tries: 3, warmedAt: Date.now() - 90 * MIN }))
  f.tick()
  assert.equal(f.calls().length, 1)
  fs.appendFileSync(f.rollout, JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { input_tokens: 120_000 } } } }) + '\n')
  f.tick()
  assert.equal(f.state().tries, 0)
  assert.equal(f.state().pings, 0)
})

test('바뀔 때만 쓰고, 45초 안에 다시 부르거나 잠겨 있으면 아무것도 하지 않는다', t => {
  const f = fixture(t)
  f.tick()
  const first = f.state().at
  f.tick()
  assert.equal(f.state().at, first)
  fs.rmSync(path.join(f.cache, 'state', id + '.json'))
  const again = () => spawnSync(process.execPath, [path.join(root, 'bin/cache-tick.mjs')], { env: f.env })
  again()
  assert.ok(!fs.existsSync(path.join(f.cache, 'state', id + '.json')))
  fs.mkdirSync(path.join(f.cache, 'tick.lock'))
  f.tick()
  assert.ok(!fs.existsSync(path.join(f.cache, 'state', id + '.json')))
})

test('--dry-run은 파일도 요청도 남기지 않는다', t => {
  const f = fixture(t)
  f.control(ON)
  assert.equal(JSON.parse(f.tick('--dry-run')).length, 2)
  assert.deepEqual(fs.readdirSync(f.cache), ['control.json'])
  assert.equal(f.calls().length, 0)
})

test('agy는 켜도 canWarm false와 까닭만 적는다. 토큰과 시각은 대화 db에서 읽는다', t => {
  const f = fixture(t)
  f.control({ v: 1, all: 'on', sessions: { [agyId]: 'on' } })
  f.tick()
  assert.equal(f.state(agyId).canWarm, false)
  assert.equal(f.state(agyId).on, false)
  assert.equal(f.state(agyId).expiresAt, null)
  assert.equal(f.state(agyId).ttlMs, null)
  assert.match(f.state(agyId).why, /캐시가 이어지지 않아요/)
  // {1:{4:{2:300, 5:20000}}}, {1:{1:1700000000}}
  const gen = Buffer.from('0a09220710ac0228a09c01', 'hex')
  assert.equal(field(gen, [1, 4, 2]), 300)
  assert.equal(field(gen, [1, 4, 5]), 20_000)
  const app = path.join(f.dir, 'agy')
  fs.mkdirSync(path.join(app, 'conversations'), { recursive: true })
  const r = spawnSync('sqlite3', [path.join(app, 'conversations', agyId + '.db'), `create table gen_metadata(idx, data blob); create table steps(idx, step_type, metadata blob); insert into gen_metadata values(0, x'0a09220710ac0228a09c01'); insert into steps values(0, 15, x'0a060880e2cfaa06');`])
  assert.equal(r.status, 0)
  assert.deepEqual(readConversation(agyId, app), { at: 1_700_000_000_000, tokens: 20_300, model: null })
  // 1.19에 모델 이름이 있으면 그 모델의 시간으로 적는다. 모르는 모델은 시각을 적지 않는다
  for (const [model, min] of [['gemini-4-neon', 20], ['gemini-helium-x', 5], ['claude-x', 5], ['gemini-4-hydrogen', null], [null, null]]) {
    const inner = Buffer.concat([Buffer.from('220710ac0228a09c01', 'hex'), model ? Buffer.concat([Buffer.from([0x9a, 1, model.length]), Buffer.from(model)]) : Buffer.alloc(0)])
    const hex = Buffer.concat([Buffer.from([0x0a, inner.length]), inner]).toString('hex')
    assert.equal(spawnSync('sqlite3', [path.join(app, 'conversations', agyId + '.db'), `update gen_metadata set data = x'${hex}'`]).status, 0)
    fs.rmSync(path.join(f.cache, 'tick.json'), { force: true })
    f.tick()
    const s = f.state(agyId)
    assert.deepEqual([s.model, s.ttlMs, s.expiresAt, s.estimated, s.tokens], [model, min && min * 60_000, min && 1_700_000_000_000 + min * 60_000, true, 20_300])
  }
})

test('agy 캐시 시간은 모델마다 다르다', () => {
  assert.deepEqual(['gemini-4-neon-high', 'gemini-helium-4', 'claude-opus-4', 'gemini-4-hydrogen-tiered-high', null, undefined].map(m => ttlOf(m)), [1_200_000, 300_000, 300_000, null, null, null])
})

test('세션 ID 꼴, 누적 사용량, 끝부분만 읽기', t => {
  assert.equal(idOf('/x/rollout-2025-01-01T00-00-00-' + id + '.jsonl'), id)
  assert.equal(idOf('../../etc/passwd'), undefined)
  assert.equal(idOf(undefined), undefined)
  assert.deepEqual(warmUsage({ input_tokens: 57_501, cached_input_tokens: 28_685 }, { input_tokens: 28_688, cached_input_tokens: 0 }), { input: 28_813, read: 28_685 })
  assert.deepEqual(warmUsage({ input_tokens: 100, cached_input_tokens: 90 }, { input_tokens: 500, cached_input_tokens: 400 }), { input: 100, read: 90 })
  assert.ok(!warmArgs(id, { model: 'm' }).includes('--effort'))
  const f = fixture(t)
  fs.appendFileSync(f.rollout, (JSON.stringify({ type: 'response_item', payload: 'x'.repeat(1000) }) + '\n').repeat(3000))
  assert.equal(readRollout(f.rollout).usage.last.input_tokens, 100_000)
})
