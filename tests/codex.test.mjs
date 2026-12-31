import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const session = '01999999-1111-7111-8111-000000000001'
const turn = '01999999-1111-7111-8111-000000000002'
const next = '01999999-1111-7111-8111-000000000003'
const json = p => JSON.parse(readFileSync(p, 'utf8'))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ide-mod-codex-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const home = join(dir, "codex home 'a'")
  const shim = join(dir, 'herdr')
  writeFileSync(shim, `#!/usr/bin/env node
const [,,cmd, sub, id] = process.argv
if (process.env.SOCKET_DENIED) { console.error('Operation not permitted'); process.exit(1) }
const panes = ['w9:p1','w9:p2'].map(p => ({pane_id:p,agent:'codex',agent_session:{agent:'codex',value:process.env.PANE_SESSION}}))
if (sub === 'report-metadata') require('node:fs').writeFileSync(process.env.TITLE_CAPTURE, JSON.stringify(process.argv.slice(2)))
if (sub === 'get') console.log(JSON.stringify({result:{pane:panes.find(p=>p.pane_id===id)}}))
if (sub === 'list') console.log(JSON.stringify({result:{panes}}))
`, { mode: 0o700 })
  const env = { ...process.env, TITLE_CAPTURE: join(dir, 'title.json'), CODEX_HOME: home, IDE_MOD_WORKERS_DIR: join(dir, 'workers'),
    HERDR_BIN_PATH: shim, HERDR_PANE_ID: 'w9:p2', CODEX_THREAD_ID: session, CODEX_SESSION_ID: session, PANE_SESSION: session }
  const run = (file, args = [], extra = {}, input = '') => spawnSync(process.execPath, [join(root, file), ...args],
    { encoding: 'utf8', env: { ...env, ...extra }, input })
  const call = (...args) => {
    const r = run(...args)
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  const hook = (name, fields = {}) => call('codex/hook.mjs', [], {}, JSON.stringify({
    hook_event_name: name, session_id: session, turn_id: turn, ...fields }))
  const rollout = (id, day = '01') => {
    const base = join(home, 'sessions', '2026', '11', day)
    mkdirSync(base, { recursive: true })
    const p = join(base, 'rollout-2026-11-' + day + 'T12-30-00-' + id + '.jsonl')
    writeFileSync(p, JSON.stringify({ type: 'session_meta', payload: { id } }) + '\n')
    return realpathSync(p)
  }
  return { dir, home, call, run, hook, rollout, rec: join(env.IDE_MOD_WORKERS_DIR, 'w9_p2.json') }
}

test('handoff prints just the exact path on line one, and a resumable command for this home', t => {
  const f = fixture(t)
  const p = f.rollout(session)
  f.rollout(next, '02')
  const result = JSON.parse(f.call('bin/codex-handoff.mjs', ['--json']))
  assert.equal(result.path, p)
  assert.equal(result.session_id, session)
  assert.equal(result.resume, "CODEX_HOME='" + f.home.replaceAll("'", "'\\''") + "' codex resume " + session + ' --no-daemon')
  assert.deepEqual(f.call('bin/codex-handoff.mjs').trimEnd().split('\n'), [p, result.resume])
  const outside = { HERDR_PANE_ID: '', CODEX_THREAD_ID: '', CODEX_SESSION_ID: next }
  assert.equal(JSON.parse(f.call('bin/codex-handoff.mjs', ['--json'], outside)).session_id, next)
  assert.equal(JSON.parse(f.call('bin/codex-handoff.mjs', ['--json'], { PANE_SESSION: p })).path, p)
})

test('missing, conflicting and duplicate sessions fail without selecting a neighbor', t => {
  const f = fixture(t)
  f.rollout(next)
  for (const extra of [{}, { PANE_SESSION: '' }, { PANE_SESSION: next }, { HERDR_PANE_ID: '', CODEX_THREAD_ID: '', CODEX_SESSION_ID: '' }]) {
    const r = f.run('bin/codex-handoff.mjs', ['--json'], extra)
    assert.equal(r.status, 1)
    assert.ok(JSON.parse(r.stdout).error)
  }
  f.rollout(session)
  f.rollout(session, '02')
  assert.equal(f.run('bin/codex-handoff.mjs').status, 1)
})

test('a denied socket can use only the binding confirmed by a hook for this session and pane', t => {
  const f = fixture(t)
  const p = f.rollout(session)
  assert.equal(f.run('bin/codex-handoff.mjs', [], { SOCKET_DENIED: '1' }).status, 1)
  f.hook('SessionStart')
  assert.equal(JSON.parse(f.call('bin/codex-handoff.mjs', ['--json'], { SOCKET_DENIED: '1' })).path, p)
  assert.equal(f.run('bin/codex-handoff.mjs', [], { SOCKET_DENIED: '1', HERDR_PANE_ID: 'w9:p1' }).status, 1)
  f.hook('SessionEnd')
  assert.equal(f.run('bin/codex-handoff.mjs', [], { SOCKET_DENIED: '1' }).status, 1)
})

test('worker start, ask, stop and notify are scoped to the exact turn', t => {
  const f = fixture(t)
  f.call('bin/workers.mjs', ['sent', '--boss', 'w9:p1', '--command', 'herdr pane run w9:p2 task'])
  assert.equal(f.hook('UserPromptSubmit'), '')
  assert.equal(json(f.rec).state, 'busy')
  f.hook('PermissionRequest', { turn_id: next })
  assert.equal(json(f.rec).state, 'busy')
  assert.equal(f.hook('PermissionRequest'), '')
  assert.equal(json(f.rec).state, 'ask')
  f.hook('Stop', { last_assistant_message: '  완료했어요.\n추가 설명' })
  assert.equal(json(f.rec).gist, '완료했어요.')
  assert.equal(json(f.rec).state, 'done')
  const previous = readFileSync(f.rec, 'utf8')
  f.hook('UserPromptSubmit', { turn_id: next })
  f.hook('Stop', { turn_id: next, last_assistant_message: '직접 입력' })
  assert.equal(readFileSync(f.rec, 'utf8'), previous)
  const event = id => JSON.stringify({ type: 'agent-turn-complete', 'thread-id': session, 'turn-id': id })
  const notify = raw => f.call('codex/notify.mjs', ['--ide-mod-notify-v1', process.execPath, '-e',
    'process.stdout.write(JSON.stringify(process.argv.slice(1)))', 'literal $x', raw])
  assert.equal(notify(event(turn)), '')
  for (const raw of [event(next), 'malformed', JSON.stringify({ type: 'other' })]) {
    assert.deepEqual(JSON.parse(notify(raw)), ['literal $x', raw])
  }
})

test('successful Bash sends go through workers.mjs and preserve the boss tree', t => {
  const f = fixture(t)
  const fields = { tool_name: 'Bash', tool_input: { command: 'herdr pane send-text w9:p1 "hello"' }, tool_response: '' }
  const target = join(f.dir, 'workers', 'w9_p1.json')
  for (const change of [{ tool_name: 'mcp__something' }, { tool_response: { exit_code: 1 } },
    { tool_response: 'Error: Os { kind: PermissionDenied }' }, { tool_response: '{"error":{"code":"pane_not_found"}}' },
    { tool_input: { command: "printf '%s' 'herdr pane run w9:p1 echo'" } },
    { tool_input: { command: "cat <<'EOF'\nherdr pane run w9:p1 echo\nEOF" } },
    { agent_id: 'child' }, { session_id: next }]) {
    f.hook('PostToolUse', { ...fields, ...change })
    assert.equal(existsSync(target), false)
  }
  f.hook('PostToolUse', fields)
  assert.equal(json(target).boss, 'w9:p2')
  assert.equal(json(target).state, 'sent')
  const output = JSON.parse(f.hook('UserPromptSubmit', { prompt: '$ide-mod:ide-mod-workers' }))
  assert.match(output.hookSpecificOutput.additionalContext, /w9:p1/)
})

test('interrupted worker leaves a done record; malformed input and non-Herdr hooks stay quiet', t => {
  const f = fixture(t)
  f.call('bin/workers.mjs', ['sent', 'w9:p2', '--boss', 'w9:p1'])
  assert.equal(f.call('codex/hook.mjs', [], { HERDR_PANE_ID: '' }, JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: session, turn_id: turn })), '')
  assert.equal(json(f.rec).state, 'sent')
  assert.equal(f.call('codex/hook.mjs', [], {}, '<broken>'), '')
  f.hook('UserPromptSubmit')
  f.hook('Interrupt')
  assert.equal(json(f.rec).gist, '중간에 멈췄어요')
})

test('dry-run, merge, backup, reinstall, edited notify chain and uninstall preserve user settings', t => {
  const f = fixture(t)
  const install = (...args) => f.call('codex/install.mjs', ['--codex-home', f.home, ...args])
  install('--dry-run')
  assert.equal(existsSync(f.home), false)
  mkdirSync(f.home)
  const cfg = join(f.home, 'config.toml')
  const hooks = join(f.home, 'hooks.json')
  const original = `# user config\n'notify' = [ # comment\n  "/original path/notify", 'turn-ended', '["previous"]',\n]\n[tui]\nstatus_line = ["model"]\n[other]\nnotify = ['keep']\n`
  const custom = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'existing' }] }] }, another: 1 }
  writeFileSync(cfg, original)
  writeFileSync(hooks, JSON.stringify(custom))
  install('--dry-run')
  assert.equal(readFileSync(cfg, 'utf8'), original)
  install()
  const files = readdirSync(f.home)
  const backups = files.filter(p => p.endsWith('.bak'))
  assert.equal(backups.length, 2)
  assert.equal(readFileSync(join(f.home, backups.find(s => s.startsWith('config.'))), 'utf8'), original)
  assert.deepEqual(json(hooks).hooks.Stop[0], custom.hooks.Stop[0])
  const merged = readFileSync(cfg, 'utf8')
  assert.match(merged, /--ide-mod-notify-v1/)
  assert.match(install(), /변경 없음/)
  assert.deepEqual(readdirSync(f.home), files)
  writeFileSync(cfg, merged.replace('turn-ended', 'user-edited'))
  const later = json(hooks)
  later.hooks.Stop.push({ hooks: [{ type: 'command', command: 'added later' }] })
  writeFileSync(hooks, JSON.stringify(later))
  install('--uninstall', '--dry-run')
  assert.ok(existsSync(join(f.home, 'skills', 'ide-mod-workers')))
  install('--uninstall')
  assert.equal(readFileSync(cfg, 'utf8'), original.replace('turn-ended', 'user-edited'))
  assert.deepEqual(json(hooks).hooks.Stop, [custom.hooks.Stop[0], later.hooks.Stop.at(-1)])
  assert.equal(existsSync(join(f.home, 'skills', 'ide-mod-workers')), false)
  assert.match(install('--uninstall'), /변경 없음/)
})

test('installer validates all inputs before writing; missing notify config stays absent', t => {
  const f = fixture(t)
  mkdirSync(f.home)
  const cfg = join(f.home, 'config.toml')
  const hooks = join(f.home, 'hooks.json')
  writeFileSync(cfg, 'notify = [broken')
  assert.equal(f.run('codex/install.mjs').status, 1)
  assert.equal(existsSync(hooks), false)
  rmSync(cfg)
  const conflict = join(f.home, 'skills', 'ide-mod-handoff')
  mkdirSync(conflict, { recursive: true })
  assert.equal(f.run('codex/install.mjs').status, 1)
  assert.equal(existsSync(hooks), false)
  rmSync(conflict, { recursive: true })
  f.call('codex/install.mjs')
  assert.equal(existsSync(cfg), false)
  assert.ok(existsSync(join(f.home, 'skills', 'ide-mod-handoff', 'SKILL.md')))
})

test('a delayed stop cannot finish a later worker on the same pane', t => {
  const f = fixture(t)
  const send = () => f.call('bin/workers.mjs', ['sent', 'w9:p2', '--boss', 'w9:p1'])
  send()
  f.hook('UserPromptSubmit')
  f.hook('Stop', { last_assistant_message: 'first' })
  send()
  f.hook('UserPromptSubmit', { turn_id: next })
  f.hook('Stop', { last_assistant_message: 'late duplicate' })
  assert.equal(json(f.rec).state, 'busy')
  f.hook('Stop', { turn_id: next, last_assistant_message: 'second' })
  assert.equal(json(f.rec).gist, 'second')
})

test('title belongs to this exact pane, never to a nested or different session', t => {
  const f = fixture(t)
  const file = join(f.dir, 'title.json')
  f.hook('UserPromptSubmit', { agent_id: 'child', prompt: '다른 문서 작성해줘' })
  assert.equal(existsSync(file), false)
  f.hook('UserPromptSubmit', { prompt: '영상 자막을 편집해줘' })
  const rec = json(file)
  assert.deepEqual(rec.slice(0,3), ['pane', 'report-metadata', 'w9:p2'])
  assert.ok(rec.includes('ide_task=영상 자막 편집'))
  assert.ok(rec.includes('ide_session=' + session.slice(-12)))
  assert.ok(rec.includes('ide_agent=codex'))
  f.hook('UserPromptSubmit', { session_id: next, prompt: '다른 문서 작성해줘' })
  assert.deepEqual(json(file), rec)
})
