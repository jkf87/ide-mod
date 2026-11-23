import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
function execute(cmd, args, opts = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 90000, ...opts })
  assert.ifError(result.error)
  assert.equal(result.status, 0, result.stderr.slice(-1500))
  return result.stdout.trim()
}
const node = (file, args, opts) => execute(process.execPath, [path.join(root, file), ...args], opts)
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ide-mod-agy-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('설치 미리 보기, 기존 설정 백업·병합, 중복 설치 및 선택적 제거', t => {
  const parent = temp(t)
  const dir = path.join(parent, '.agents')
  const install = (...args) => node('agy/install.mjs', ['--config-dir', dir, ...args])
  install('--dry-run')
  assert.ok(!fs.existsSync(dir))
  fs.mkdirSync(dir)
  const hooks = path.join(dir, 'hooks.json')
  const settings = path.join(dir, 'settings.json')
  const originalHooks = '{"team":{"enabled":false}}'
  const originalSettings = '{"statusLine":{"command":"echo team","padding":1},"model":"team"}'
  fs.writeFileSync(hooks, originalHooks)
  fs.writeFileSync(settings, originalSettings)
  install()
  const backup = path.join(dir, fs.readdirSync(dir).find(s => s.startsWith('.ide-mod-agy-backup-')))
  assert.equal(fs.readFileSync(path.join(backup, 'hooks.json'), 'utf8'), originalHooks)
  assert.equal(fs.readFileSync(path.join(backup, 'settings.json'), 'utf8'), originalSettings)
  assert.equal(install(), '변경 없음')
  const edited = read(settings)
  assert.equal(edited.model, 'team')
  assert.match(edited.statusLine.command, /stack-status\.mjs/)
  edited.statusLine.padding = 2
  fs.writeFileSync(settings, JSON.stringify(edited))
  install('--uninstall')
  assert.deepEqual(read(hooks), JSON.parse(originalHooks))
  assert.deepEqual(read(settings), { model: 'team', statusLine: { command: 'echo team', padding: 2 } })
  assert.ok(!fs.existsSync(path.join(dir, 'skills/workers/SKILL.md')))
  assert.equal(install('--uninstall'), '변경 없음')
})

test('기본 경로에서 훅과 CLI 설정을 따로 설치하고, 설치 뒤 추가한 훅을 보존한다', t => {
  const home = temp(t)
  const env = { ...process.env, HOME: home }
  const dir = path.join(home, '.gemini/config')
  const cliSettings = path.join(home, '.gemini/antigravity-cli/settings.json')
  const install = (...args) => node('agy/install.mjs', args, { env })
  install()
  assert.match(read(cliSettings).statusLine.command, /agy-statusline\.mjs/)
  assert.equal(fs.existsSync(path.join(dir, 'settings.json')), false)
  const hooksFile = path.join(dir, 'hooks.json')
  const hooks = read(hooksFile)
  const userHook = { type: 'command', command: 'echo user' }
  hooks['ide-mod-workers'].Stop.push(userHook)
  fs.writeFileSync(hooksFile, JSON.stringify(hooks))
  install('--uninstall')
  assert.deepEqual(read(hooksFile), { 'ide-mod-workers': { Stop: [userHook] } })
  assert.equal(fs.existsSync(cliSettings), false)
  assert.equal(fs.existsSync(path.join(dir, 'skills/workers')), false)
})

// 실제 agy는 띄우지 않는다: 비대화형(agy -p)은 계정이 막힐 우려가 있어 쓰지 않는다.
// agy 1.5.14가 실제로 준 Stop 입력과 대화 기록 모양을 그대로 본뜬 파일로 시험한다.
test('agy의 Stop 입력, 대화 기록과 핸드오프 CLI 주소 일치', t => {
  const dir = temp(t)
  const app = path.join(dir, 'app')
  const stop = { hookEventName: 'Stop', conversationId: '29e821d4-a06f-4f5a-8a2f-24c8f3aae801', fullyIdle: true, continuationActive: false }
  const logs = path.join(app, 'brain', stop.conversationId, '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true })
  fs.writeFileSync(path.join(logs, 'transcript.jsonl'), [
    { step_index: 0, type: 'USER_INPUT', content: 'Reply with just AGY-TEST-OK. Use no tools.' },
    { step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', content: 'AGY-TEST-OK' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  process.env.ANTIGRAVITY_APP_DATA_DIR = app
  t.after(() => { delete process.env.ANTIGRAVITY_APP_DATA_DIR })
  const env = { ...process.env, ANTIGRAVITY_CONVERSATION_ID: stop.conversationId }
  const cli = (...args) => node('bin/agy-handoff.mjs', args, { env, input: '' })
  const info = JSON.parse(cli('--json'))
  assert.equal(info.session_id, stop.conversationId)
  assert.equal(cli(), info.path)
  assert.equal(node('bin/agy-handoff.mjs', [], { input: JSON.stringify(stop) }), info.path)
  const rows = fs.readFileSync(info.path, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.ok(rows.some(r => r.type === 'PLANNER_RESPONSE' && r.content?.includes('AGY-TEST-OK')))
  // 같은 실제 ID라도 저장소가 비어 있으면 다른 세션을 선택하지 않는다.
  const empty = { ...env, ANTIGRAVITY_APP_DATA_DIR: dir }
  assert.equal(node('bin/agy-handoff.mjs', [], { env: empty, input: '' }), 'agy --conversation ' + stop.conversationId)
  delete empty.ANTIGRAVITY_CONVERSATION_ID
  const unknown = spawnSync(process.execPath, [path.join(root, 'bin/agy-handoff.mjs')], { env: empty, input: '', encoding: 'utf8' })
  assert.equal(unknown.status, 1)
  assert.equal(unknown.stdout, '')
})
