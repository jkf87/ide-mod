import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { herdrSendTargets, listRecs, readRec, workersDir, WORKER_TTL_MS } from '../bin/workers.mjs'
import { handoff, sessionId } from './session.mjs'

const cli = fileURLToPath(new URL('../bin/workers.mjs', import.meta.url))
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
  encoding: 'utf8', timeout: 4500, stdio: ['ignore', 'pipe', 'ignore'],
}).stdout?.trim() || ''

// 패인 기록은 공용 CLI만 바꾼다. 이 표식은 같은 패인의 이전 대화가 현재 일을 끝내는 것을 막는다.
function marker(id, pane) {
  return join(workersDir(), '.agy', encodeURIComponent(pane) + '.' + id)
}
function ownsTurn(id, pane, rec) {
  if (!rec?.takenAt || !['busy', 'ask'].includes(rec.state)) return false
  try { return readFileSync(marker(id, pane), 'utf8') === String(rec.takenAt) } catch { return false }
}

export function statusChanged(input) {
  const pane = process.env.HERDR_PANE_ID
  const id = sessionId(input)
  if (!pane || !id) return
  if (input.tool_confirmation_pending === true) {
    const rec = readRec(pane)
    if (rec?.state === 'busy' && ownsTurn(id, pane, rec)) run('ask')
  } else if (['idle', 'error'].includes(input.agent_state) && !input.task_count && ownsTurn(id, pane, readRec(pane))) {
    // Esc로 중단하면 Stop 없이 idle로 돌아올 수 있다.
    finish(input, id, pane, true)
  }
}

export function workerSummary() {
  const pane = process.env.HERDR_PANE_ID
  if (!pane) return ''
  const now = Date.now()
  const children = listRecs().filter(r => r.boss === pane && r.pane !== pane && now - r.sentAt < WORKER_TTL_MS)
  if (!children.length) return ''
  const working = children.filter(r => r.state === 'busy' || r.state === 'sent').length
  return '워커 ' + children.length + ' · 일하는 중 ' + working
}

// 큰 대화나 도구 출력이 훅을 막지 않도록 끝의 256 KiB만 읽는다.
function tailSteps(input) {
  const file = handoff(input)?.path
  if (!file?.endsWith('.jsonl')) return []
  const fd = openSync(file, 'r')
  try {
    const size = fstatSync(fd).size
    const start = Math.max(0, size - 256 * 1024)
    const bytes = Buffer.alloc(size - start)
    const count = readSync(fd, bytes, 0, bytes.length, start)
    const lines = bytes.subarray(0, count).toString('utf8').split('\n')
    if (start !== 0) lines.shift()
    const steps = []
    for (const line of lines) {
      try { steps.push(JSON.parse(line)) } catch { /* 쓰는 중인 마지막 줄 */ }
    }
    return steps
  } finally { closeSync(fd) }
}

function finish(input, id, pane, idleFallback = false) {
  if (!ownsTurn(id, pane, readRec(pane))) return
  let gist = ''
  try {
    for (const row of tailSteps(input).reverse()) {
      if (row.type === 'USER_INPUT') break
      if (row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && !row.tool_calls?.length && typeof row.content === 'string') {
        gist = row.content.trim().split(/\r?\n/)[0].trim().slice(0, 250)
        break
      }
    }
  } catch { /* 기록이 아직 없는 턴 */ }
  const aborted = input.error || /CANCEL|ABORT|INTERRUPT|ERROR/i.test(input.terminationReason || '') || (idleFallback && !gist)
  if (aborted) run('turn-end', '--aborted')
  else run('turn-end', '--gist', gist)
  rmSync(marker(id, pane), { force: true })
}

// 1.5.14에서는 셸이 1로 끝나도 PostToolUse.error가 비어 있고 해당 transcript 행은 훅 이후에 쓰인다.
// 해당 stepIdx의 종료 코드를 확인할 때까지 보류한다. stdout에 나온 문구는 판정에서 제외한다.
function flushCommands(input, pending) {
  let files
  try { files = readdirSync(pending) } catch { return }
  const steps = tailSteps(input)
  for (const file of files) {
    if (!/^\d+$/.test(file)) continue
    const row = steps.find(r => r.step_index === Number(file) && r.type === 'GENERIC')
    if (!row && input.hookEventName !== 'Stop') continue
    const header = String(row?.content || '').split(/(?:^|\n)Command output:/, 1)[0]
    const code = header.match(/^Command exited with code (-?\d+)\.\s*$/m)?.[1]
    const saved = join(pending, file)
    const claimed = saved + '.' + process.pid
    try { renameSync(saved, claimed) } catch (err) { if (err.code === 'ENOENT') continue; throw err }
    try {
      if (code === '0') run('sent', '--command', readFileSync(claimed, 'utf8'))
    } finally { rmSync(claimed, { force: true }) }
  }
  try { rmdirSync(pending) } catch { /* 다른 도구 호출이 남아 있다. */ }
}

export async function hook(input) {
  const pane = process.env.HERDR_PANE_ID
  const id = sessionId(input)
  if (!pane || !id) return
  const file = marker(id, pane)
  const pending = file + '.commands'
  if (['PreInvocation', 'PostInvocation', 'Stop'].includes(input.hookEventName)) flushCommands(input, pending)
  if (input.hookEventName === 'PreInvocation' && input.invocationNum === 0) {
    rmSync(file, { force: true })
    let role = run('turn-start')
    // run 이 글+Enter를 먼저 보내면 작업반장의 PostToolUse 기록이 조금 늦게 도착할 수 있다.
    if (role === 'person') {
      for (let i = 0; i < 8; i++) {
        await new Promise(resolve => setTimeout(resolve, 100))
        const rec = readRec(pane)
        if (rec?.state === 'sent') { role = run('turn-start'); break }
      }
    }
    if (role.startsWith('worker ')) {
      const rec = readRec(pane)
      if (rec?.takenAt) {
        mkdirSync(join(workersDir(), '.agy'), { recursive: true, mode: 0o700 })
        const tmp = file + '.' + process.pid
        writeFileSync(tmp, String(rec.takenAt), { mode: 0o600 })
        renameSync(tmp, file)
      }
    }
  } else if (input.hookEventName === 'PostToolUse' && !input.error && input.toolCall?.name === 'run_command') {
    const cmd = input.toolCall.args?.CommandLine
    if (typeof cmd === 'string' && herdrSendTargets(cmd).length && Number.isSafeInteger(input.stepIdx)) {
      mkdirSync(pending, { recursive: true, mode: 0o700 })
      writeFileSync(join(pending, String(input.stepIdx)), cmd, { mode: 0o600 })
      flushCommands(input, pending)
    }
  } else if (input.hookEventName === 'Stop' && !input.continuationActive && input.fullyIdle !== false) {
    finish(input, id, pane)
  }
}
