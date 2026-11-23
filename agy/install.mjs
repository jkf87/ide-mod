#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs, isDeepStrictEqual as equal } from 'node:util'
import { fileURLToPath } from 'node:url'

const { values } = parseArgs({ options: {
  'config-dir': { type: 'string' }, 'dry-run': { type: 'boolean' }, uninstall: { type: 'boolean' },
} })
const defaultDir = path.join(os.homedir(), '.gemini', 'config')
const dir = path.resolve(values['config-dir'] || defaultDir)
const settingsPath = dir === defaultDir ? path.join(dir, '..', 'antigravity-cli', 'settings.json') : path.join(dir, 'settings.json')
const hooksPath = path.join(dir, 'hooks.json')
const skillPath = path.join(dir, 'skills', 'workers', 'SKILL.md')
const manifest = path.join(dir, '.ide-mod-agy.json')
const group = 'ide-mod-workers'
const root = fileURLToPath(new URL('../', import.meta.url))
const quote = s => /^[\w./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'"
const command = rel => 'node ' + quote(path.join(root, rel))
const handler = { type: 'command', command: command('agy/hook.mjs'), timeout: 8 }
const events = { PreInvocation: [handler], PostInvocation: [handler], PostToolUse: [{ matcher: '^run_command$', hooks: [handler] }], Stop: [handler] }
const skill = fs.readFileSync(new URL('./skills/workers/SKILL.md', import.meta.url), 'utf8')
  .replace('node ~/ide-mod/bin/workers.mjs', () => command('bin/workers.mjs'))
const json = value => JSON.stringify(value, null, 2) + '\n'
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function read(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (err) { if (err.code === 'ENOENT') return null; throw err }
}
function config(file) {
  const raw = read(file)
  const value = raw === null ? {} : JSON.parse(raw)
  if (!object(value)) throw Error('설정이 JSON 객체여야 해요: ' + file)
  return value
}
function statusFields(previous) {
  const cmd = command('bin/agy-statusline.mjs')
  const old = previous?.command
  const own = [cmd, 'node ~/ide-mod/bin/agy-statusline.mjs', command('bin/agy-statusline.mjs').replace(/^node /, quote(process.execPath) + ' ')]
  const stack = typeof old === 'string' && old.trim() && previous.enabled !== false && !own.includes(old)
  return { type: 'command', command: stack ? command('agy/stack-status.mjs') + ' ' + Buffer.from(old).toString('base64') : cmd, enabled: true }
}
function plan() {
  const changes = []
  const add = (file, content) => {
    const before = read(file)
    if (before !== content) changes.push({ file, before, content })
  }
  const hooks = config(hooksPath)
  const settings = config(settingsPath)
  const saved = read(manifest)
  const installed = saved === null ? null : JSON.parse(saved)
  if (installed && (installed.version !== 1 || installed.root !== root)) throw Error('다른 설치 기록이 있어요: ' + manifest)
  if (values.uninstall && !installed) return changes
  const old = settings.statusLine
  const state = installed || { version: 1, root, previous: old ?? null, hadStatus: Object.hasOwn(settings, 'statusLine'),
    hadHooksFile: read(hooksPath) !== null, hadSettingsFile: read(settingsPath) !== null,
    hadSkillDir: fs.existsSync(path.dirname(skillPath)), hadSkillsDir: fs.existsSync(path.join(dir, 'skills')),
    hadSkill: read(skillPath) !== null, hadGroup: Object.hasOwn(hooks, group), fields: statusFields(old) }

  if (values.uninstall) {
    if (!state.hadGroup && object(hooks[group])) {
      const remaining = { ...hooks[group] }
      for (const event of Object.keys(events)) {
        const entries = remaining[event]
        if (!Array.isArray(entries)) continue
        const kept = entries.flatMap(entry => {
          if (equal(entry, events[event][0])) return []
          if (event === 'PostToolUse' && entry?.matcher === events[event][0].matcher && Array.isArray(entry.hooks)) {
            return [{ ...entry, hooks: entry.hooks.filter(h => !equal(h, handler)) }]
          }
          return [entry]
        })
        if (kept.length) remaining[event] = kept
        else delete remaining[event]
      }
      if (!equal(remaining, hooks[group])) {
        if (Object.keys(remaining).length) hooks[group] = remaining
        else delete hooks[group]
        add(hooksPath, state.hadHooksFile || Object.keys(hooks).length ? json(hooks) : null)
      }
    }
    if (!state.hadSkill && read(skillPath) === skill) add(skillPath, null)
    if (object(old)) {
      const restored = { ...old }
      for (const [key, value] of Object.entries(state.fields)) {
        if (old[key] !== value) continue
        if (object(state.previous) && Object.hasOwn(state.previous, key)) restored[key] = state.previous[key]
        else delete restored[key]
      }
      if (Object.keys(restored).length) settings.statusLine = restored
      else if (state.hadStatus) settings.statusLine = state.previous
      else delete settings.statusLine
      if (!equal(old, settings.statusLine)) add(settingsPath, state.hadSettingsFile || Object.keys(settings).length ? json(settings) : null)
    }
    add(manifest, null)
    return changes
  }
  if (hooks[group] !== undefined && !equal(hooks[group], events)) throw Error('같은 이름의 사용자 훅이 있어요: ' + group)
  if (read(skillPath) !== null && read(skillPath) !== skill) throw Error('다른 /workers 스킬이 있어요: ' + skillPath)
  if (installed && old?.command !== state.fields.command && old?.command !== state.previous?.command) throw Error('설치 뒤 상태줄 명령이 바뀌었어요. 기존 명령을 보존해요.')
  if (!installed) add(manifest, json(state))
  if (!equal(hooks[group], events)) add(hooksPath, json({ ...hooks, [group]: events }))
  const next = { ...(object(old) ? old : {}), ...state.fields }
  if (!equal(old, next)) add(settingsPath, json({ ...settings, statusLine: next }))
  add(skillPath, skill)
  return changes
}

function apply(changes) {
  if (!changes.length) { console.log('변경 없음'); return }
  for (const { file, content } of changes) console.log((content === null ? '제거 ' : '작성 ') + file)
  if (values['dry-run']) return
  let backup
  for (const { file, before } of changes) {
    if (before === null) continue
    if (!fs.lstatSync(file).isFile()) throw Error('일반 파일만 변경해요: ' + file)
    if (!backup) backup = fs.mkdtempSync(path.join(dir, '.ide-mod-agy-backup-'))
    fs.writeFileSync(path.join(backup, path.basename(file)), before, { mode: 0o600, flag: 'wx' })
  }
  if (backup) console.log('백업 ' + backup)
  for (const { file, before, content } of changes) {
    if (file === manifest && content === null) {
      const state = JSON.parse(before)
      for (const [folder, existed] of [[path.dirname(skillPath), state.hadSkillDir], [path.join(dir, 'skills'), state.hadSkillsDir]]) {
        if (existed !== false) continue
        try { fs.rmdirSync(folder) } catch (err) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(err.code)) throw err }
      }
    }
    if (read(file) !== before) throw Error('설정이 작업 중 바뀌었어요: ' + file)
    if (content === null) { fs.unlinkSync(file); continue }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp = file + '.' + process.pid + '.tmp'
    try {
      fs.writeFileSync(tmp, content, { mode: before === null ? 0o600 : fs.statSync(file).mode & 0o777, flag: 'wx' })
      fs.renameSync(tmp, file)
    } finally { fs.rmSync(tmp, { force: true }) }
  }
}

let lock
try {
  if (!values['dry-run'] && (!values.uninstall || fs.existsSync(manifest))) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = path.join(dir, '.ide-mod-agy.lock')
    fs.mkdirSync(file)
    lock = file
  }
  apply(plan())
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally { if (lock) fs.rmdirSync(lock) }
