#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { codexHome, quote } from './runtime.mjs'

const base = dirname(fileURLToPath(import.meta.url))
const events = ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PermissionRequest', 'Stop', 'Interrupt', 'SessionEnd']
const command = 'node ' + quote(join(base, 'hook.mjs')) + ' || true'
const isObject = o => o && typeof o === 'object' && !Array.isArray(o)

function mergeHooks(before, uninstall) {
  const doc = before === null ? {} : JSON.parse(before)
  if (!isObject(doc) || ('hooks' in doc && !isObject(doc.hooks))) throw new Error('hooks.json 형식을 확인하세요.')
  let changed = false
  for (const name of events) {
    const groups = Object.hasOwn(doc.hooks ?? {}, name) ? doc.hooks[name] : []
    if (!Array.isArray(groups) || groups.some(g => !isObject(g) || !Array.isArray(g.hooks))) throw new Error(name + ' 훅 형식을 확인하세요.')
    const owned = h => h?.type === 'command' && h.command === command
    const has = groups.some(g => g.hooks.some(owned))
    if (has === !uninstall) continue
    changed = true
    doc.hooks ??= {}
    if (uninstall) {
      const kept = groups.flatMap(g => {
        if (!g.hooks.some(owned)) return [g]
        const hooks = g.hooks.filter(h => !owned(h))
        return hooks.length ? [{ ...g, hooks }] : []
      })
      if (kept.length) doc.hooks[name] = kept
      else delete doc.hooks[name]
    } else {
      doc.hooks[name] = [...groups, { ...(name === 'PostToolUse' ? { matcher: 'Bash' } : {}), hooks: [{ type: 'command', command, timeout: 8 }] }]
    }
  }
  return changed ? JSON.stringify(doc, null, 2) + '\n' : before
}

function mergeConfig(before, uninstall) {
  if (before === null) return null
  const args = [join(base, 'notify_config.py'), uninstall ? 'uninstall' : 'install', 'node', join(base, 'notify.mjs')]
  const r = spawnSync('python3', args, { input: before, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (r.status !== 0) throw new Error(r.stderr?.trim() || 'python3와 tomllib 또는 pip 내장 tomli가 필요해요.')
  if (r.stderr) process.stderr.write(r.stderr)
  return r.stdout
}

function plan(home, uninstall) {
  const edits = []
  for (const [file, merge] of [['hooks.json', mergeHooks], ['config.toml', mergeConfig]]) {
    const location = join(home, file)
    const path = lstatSync(location, { throwIfNoEntry: false })?.isSymbolicLink() ? realpathSync(location) : location
    const before = existsSync(path) ? readFileSync(path, 'utf8') : null
    const after = merge(before, uninstall)
    if (before !== after) edits.push({ path, before, after })
  }
  for (const skill of ['ide-mod-handoff', 'ide-mod-workers']) {
    const path = join(home, 'skills', skill)
    const dest = join(base, 'skills', skill)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    const owned = stat?.isSymbolicLink() && resolve(dirname(path), readlinkSync(path)) === dest
    if (stat && !owned && !uninstall) throw new Error('같은 이름의 기존 스킬이 있어요: ' + path)
    if (uninstall ? owned : !stat) edits.push({ path, dest, uninstall })
  }
  return edits
}

function apply(edits) {
  const stamp = Date.now() + '-' + randomUUID()
  for (const e of edits) {
    if (e.dest || e.before === null) continue
    if (readFileSync(e.path, 'utf8') !== e.before) throw new Error('설정이 바뀌었어요. 다시 실행하세요.')
    const backup = e.path + '.ide-mod-' + stamp + '.bak'
    copyFileSync(e.path, backup, constants.COPYFILE_EXCL)
    chmodSync(backup, 0o600)
    console.log('백업 ' + backup)
  }
  for (const e of edits) {
    mkdirSync(dirname(e.path), { recursive: true, mode: 0o700 })
    if (e.dest) {
      if (e.uninstall) rmSync(e.path)
      else symlinkSync(e.dest, e.path, 'dir')
      continue
    }
    if ((existsSync(e.path) ? readFileSync(e.path, 'utf8') : null) !== e.before) throw new Error('설정이 바뀌었어요. 다시 실행하세요.')
    const tmp = e.path + '.' + stamp + '.tmp'
    try {
      writeFileSync(tmp, e.after, { flag: 'wx', mode: statSync(e.path, { throwIfNoEntry: false })?.mode ?? 0o600 })
      renameSync(tmp, e.path)
    } finally { rmSync(tmp, { force: true }) }
  }
}

try {
  const { values } = parseArgs({ options: { 'codex-home': { type: 'string' }, 'dry-run': { type: 'boolean' }, uninstall: { type: 'boolean' } } })
  const home = resolve(values['codex-home'] ?? codexHome())
  const dry = values['dry-run']
  const lock = join(home, '.ide-mod-install.lock')
  if (!dry) {
    mkdirSync(home, { recursive: true, mode: 0o700 })
    mkdirSync(lock)
  }
  try {
    const edits = plan(home, Boolean(values.uninstall))
    for (const e of edits) console.log((dry ? '예정 ' : '대상 ') + e.path)
    if (!dry) apply(edits)
    if (!edits.length) console.log('변경 없음')
    if (!dry && !values.uninstall && edits.length) console.log('Codex에서 /hooks를 열어 새 ide-mod 훅을 검토하세요.')
  } finally { if (!dry) rmSync(lock, { recursive: true }) }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
