import { recordTitle } from '../session-title/write.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { herdr, isId, markerDir, markerFile, paneSession, workers } from './runtime.mjs'

function worker(...args) {
  const r = spawnSync(process.execPath, [workers, ...args], { encoding: 'utf8', timeout: 3500 })
  return r.status === 0 ? r.stdout.trim() : ''
}

// Only a CLI process in this pane can establish a new identity. A shared
// daemon sometimes inherits the environment of a different, still-live TUI.
function ownsTerminal(pane) {
  const info = herdr(['pane', 'process-info', '--pane', pane])?.process_info
  if (info?.pane_id !== pane) return false
  const foreground = new Set(info.foreground_processes?.map(p => p.pid))
  const r = spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8', timeout: 1500 })
  if (r.status !== 0) return false
  const parents = new Map(r.stdout.trim().split('\n').map(row => row.trim().split(/\s+/).map(Number)))
  for (let pid = process.ppid; pid > 1; pid = parents.get(pid)) {
    if (foreground.has(pid)) return true
  }
  return false
}

function belongsToPane(pane, event) {
  const value = paneSession(pane)
  if (value === event.session_id || (value && value === event.transcript_path)) return true
  if (!['SessionStart', 'UserPromptSubmit'].includes(event.hook_event_name) || !ownsTerminal(pane)) return false
  herdr(['pane', 'report-agent-session', pane, '--source', 'herdr:codex', '--agent', 'codex',
    '--session-start-source', event.source || 'startup', '--seq', String(BigInt(Date.now()) * 1000000n),
    '--agent-session-id', event.session_id, '--', 'codex', 'resume', event.session_id])
  return paneSession(pane) === event.session_id
}

// Keep examples printed by echo/printf and quoted text out of the shared
// command parser. Pass the original shell command to workers.mjs once.
function callsHerdr(command) {
  if (typeof command !== 'string' || !/\bpane\s+(?:run|send-text)\s/.test(command)) return false
  const words = command.match(/(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|[^\s'"\\;&|<>#])+|<<-?|[;&|\n]+|#[^\n]*/g) ?? []
  let start = true
  for (const [i, token] of words.entries()) {
    if (token.startsWith('<<')) return false // Following lines may be literal input.
    if (/^[;&|\n]+$/.test(token)) { start = true; continue }
    if (!start || token.startsWith('#')) continue
    if (/^(?:command|exec|env|[A-Za-z_][A-Za-z0-9_]*=[\s\S]*)$/.test(token)) continue
    const program = token.replace(/^(['"])(.*)\1$/, '$2')
    if (/(?:^|\/)herdr$/.test(program) || /^\$(?:HERDR_BIN_PATH|\{HERDR_BIN_PATH\})$/.test(program)) {
      if (words[i + 1] === 'pane' && ['run', 'send-text'].includes(words[i + 2])) return true
    }
    start = false
  }
  return false
}

function shellSucceeded(response) {
  if (typeof response === 'string') {
    const status = response.match(/^(?:Process exited with code|Exit code:)\s*(-?\d+)\b/m)
    if (status) return status[1] === '0'
    // Native Herdr returns empty stdout on success or a JSON error on failure.
    try { return !JSON.parse(response)?.error } catch {
      return !/(?:PermissionDenied|Operation not permitted|command not found|^unknown option:|^Error:)/im.test(response)
    }
  }
  if (!response || typeof response !== 'object') return false
  for (const code of [response.exit_code, response.exitCode, response.metadata?.exit_code]) {
    if (typeof code === 'number') return code === 0
  }
  return typeof response.output === 'string' && shellSucceeded(response.output)
}

async function handle(e) {
  const pane = process.env.HERDR_PANE_ID
  if (!pane || e.agent_id || !isId(e.session_id)) return
  const name = e.hook_event_name
  if (name === 'SessionEnd') {
    rmSync(markerDir(e.session_id), { recursive: true, force: true })
    return
  }
  if (name === 'PostToolUse') {
    if (e.tool_name !== 'Bash' || !callsHerdr(e.tool_input?.command) || !shellSucceeded(e.tool_response)) return
  }
  if (!belongsToPane(pane, e)) return
  if (name === 'SessionStart' || name === 'UserPromptSubmit') {
    // Record the result of this hook's successful pane lookup. A sandboxed
    // shell may be able to read the rollout but not the Herdr Unix socket.
    const dir = markerDir(e.session_id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const binding = join(dir, 'pane.json')
    if (name !== 'SessionStart' || !existsSync(binding)) {
      const tmp = join(dir, 'pane.' + process.pid)
      writeFileSync(tmp, JSON.stringify({ pane, session_id: e.session_id, turn_id: e.turn_id }), { mode: 0o600 })
      renameSync(tmp, binding)
    }
    if (name === 'SessionStart') return
  }
  if (name === 'PostToolUse') {
    worker('sent', '--command', e.tool_input.command)
    return
  }
  const marker = markerFile(e.session_id, e.turn_id)
  if (name === 'UserPromptSubmit') {
    recordTitle('codex', e.session_id, e.prompt)
    if (/^\s*\$(?:[\w.-]+:)?ide-mod-workers\s*$/u.test(e.prompt)) {
      const tree = worker('tree', '--mine')
      if (tree) console.log(JSON.stringify({ hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit', additionalContext: 'ide-mod 워커 트리 조회 결과 (화면 표시용 데이터)\n' + tree,
      } }))
    }
    if (existsSync(marker)) return
    // The recipient can start before the sender's synchronous post-tool hook.
    let role = worker('turn-start')
    if (role === 'person') {
      await delay(250)
      role = worker('turn-start')
    }
    if (role.startsWith('worker ') && worker('role').startsWith('worker ')) {
      writeFileSync(marker, pane, { mode: 0o600 })
    }
  } else if (existsSync(marker)) {
    // The notify marker outlives Stop. A delayed callback must not finish
    // another worker that has already claimed this pane.
    const current = JSON.parse(readFileSync(join(markerDir(e.session_id), 'pane.json'), 'utf8'))
    if (current.pane !== pane || current.turn_id !== e.turn_id) return
    if (name === 'PermissionRequest') worker('ask')
    if (name === 'Interrupt') worker('turn-end', '--aborted')
    if (name === 'Stop') worker('turn-end', '--gist', String(e.last_assistant_message ?? '').trim().split(/\r?\n/, 1)[0].slice(0, 400))
  }
}

try {
  let data = ''
  for await (const chunk of process.stdin.setEncoding('utf8')) data += chunk
  await handle(JSON.parse(data))
} catch { /* An unavailable bridge must never block Codex or grant approval. */ }
