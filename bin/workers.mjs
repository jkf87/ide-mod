#!/usr/bin/env node
// 작업반장·워커 기록(~/.claude/ide-mod/workers/<패인>.json)을 읽고 쓰는 공용 CLI와 트리 계산.
// Claude Code 쪽은 hooks/register.tsx 가 같은 규칙으로 직접 쓴다 (고치면 둘 다).
// Codex·agy 같은 다른 에이전트는 자기 훅에서 이 CLI를 불러 같은 기록을 남긴다.
// 의존성 없음: node 내장 모듈만 쓴다. 순수 함수는 export 해서 따로 시험할 수 있다.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 보낸 글을 워커 턴으로 맡을 수 있는 시간 (그 뒤에 시작한 턴은 사람이 친 것으로 본다) */
export const WORKER_CLAIM_MS = 120_000
/** 이보다 오래된 워커 기록은 없는 것으로 본다 */
export const WORKER_TTL_MS = 6 * 60 * 60_000

/** 셸 명령을 단순 명령들로 나눈다: 따옴표 안의 글과 here-document 본문은 명령으로 보지 않는다 */
function shellCommands(source) {
  // here-document 본문은 글이지 명령이 아니다
  const text = source.replace(/<<-?[ \t]*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1([^\n]*)\n[\s\S]*?(?:\n[ \t]*\2(?=\n|$)|$)/g, '$3\n')
  const cmds = []
  let words = []
  let cur = ''
  let has = false
  const endWord = () => {
    if (has) words.push(cur)
    cur = ''
    has = false
  }
  const endCmd = () => {
    endWord()
    if (words.length > 0) cmds.push(words)
    words = []
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === "'") {
      const end = text.indexOf("'", i + 1)
      const stop = end < 0 ? text.length : end
      cur += text.slice(i + 1, stop)
      has = true
      i = stop
    } else if (ch === '"') {
      let j = i + 1
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] === '\\' && j + 1 < text.length) j++
        cur += text[j]
      }
      has = true
      i = j
    } else if (ch === '\\' && i + 1 < text.length) {
      if (text[i + 1] !== '\n') {
        cur += text[i + 1]
        has = true
      }
      i++
    } else if (ch === '#' && !has) {
      while (i < text.length && text[i] !== '\n') i++
      endCmd()
    } else if (ch === '$' && text[i + 1] === '(') {
      endCmd()
      i++
    } else if (ch === '$' && text[i + 1] === '{') {
      const end = text.indexOf('}', i)
      const stop = end < 0 ? text.length - 1 : end
      cur += text.slice(i, stop + 1)
      has = true
      i = stop
    } else if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '(' || ch === ')' || ch === '`') endCmd()
    else if (ch === ' ' || ch === '\t' || ch === '\r') endWord()
    else {
      cur += ch
      has = true
    }
  }
  endCmd()
  return cmds
}

const SHELL_PREFIX = new Set(['do', 'then', 'else', 'elif', 'if', 'while', 'until', 'time', 'command', 'exec', 'env', 'nohup', '!', '{'])
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/

/**
 * 셸 명령에서 일을 넘긴 허더 패인 ID: `herdr pane send-text <id> …`, `herdr pane run <id> …`.
 * 명령 자리에 있는 것만 본다 (보내는 글·echo·--command 인자 속에 적힌 예시는 아니다).
 * 같은 명령 안에서 `P=w1:p2; herdr pane run $P …` 처럼 글자 그대로 넣은 변수는 풀고, 그 밖의 변수는 모른다
 */
export function herdrSendTargets(command) {
  const ids = []
  const vars = new Map()
  for (const words of shellCommands(String(command ?? ''))) {
    let i = 0
    while (i < words.length && (ASSIGN.test(words[i]) || SHELL_PREFIX.has(words[i]))) i++
    if (i === words.length) {
      for (const w of words) {
        const m = ASSIGN.exec(w)
        if (m !== null) vars.set(m[1], m[2])
      }
      continue
    }
    const prog = words[i]
    if (!/(?:^|\/)herdr$/.test(prog) && !/^\$\{?HERDR_BIN_PATH\}?$/.test(prog)) continue
    if (words[i + 1] !== 'pane' || (words[i + 2] !== 'send-text' && words[i + 2] !== 'run')) continue
    let j = i + 3
    while (j < words.length && words[j].startsWith('-')) j++
    const raw = words[j] ?? ''
    const ref = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(raw)
    const id = ref === null ? raw : (vars.get(ref[1]) ?? '')
    if (id !== '' && !id.includes('$') && !ids.includes(id)) ids.push(id)
  }
  return ids
}

export const workerFileName = pane => `${String(pane).replace(/[^A-Za-z0-9_-]/g, '_')}.json`

/** 이 턴이 작업반장이 넘긴 일인가: 아직 맡지 않은 새 글이 방금 왔다 */
export function takesWorkerTurn(rec, myPane, now) {
  if (rec === undefined || rec === null || !rec.boss || rec.boss === myPane) return false
  return (rec.takenAt === undefined || rec.sentAt > rec.takenAt) && now - rec.sentAt < WORKER_CLAIM_MS
}

/** 작업반장에게 되돌려 보내는 글인가: 내가 그 패인의 워커라면 보고이지 일을 넘긴 게 아니다 */
export function isReportBack(myRec, target, now) {
  return myRec !== undefined && myRec !== null && myRec.boss === target && now - myRec.sentAt < WORKER_TTL_MS
}

/** 새로 보낸 기록: 일하는 중에 덧붙인 글이면 '일하는 중'을 지키고 보낸 시각만 새로 적는다. since 는 이 관계가 시작된 때 */
export function sentRec(old, pane, boss, bossName, now) {
  const same = old !== undefined && old !== null && old.boss === boss && now - old.sentAt < WORKER_TTL_MS
  const since = same ? (old.since ?? old.sentAt) : now
  if (same && (old.state === 'busy' || old.state === 'ask')) return { ...old, bossName, sentAt: now, since }
  return { pane, boss, bossName, sentAt: now, since, state: 'sent' }
}

/**
 * 트리에 보일 워커 상태. 워커가 적은 기록과 허더가 아는 패인 상태를 함께 본다
 * (훅이 없는 에이전트는 기록이 'sent'에 머물러도 허더 상태로 일하는 중·끝남을 안다).
 * busy 일하는 중 · ask 확인 대기 · sent 방금 보냄 · done 끝남 · idle 쉼 · closed 패인이 닫힘
 */
export function workerState(rec, pane, now) {
  if (pane === undefined || pane === null) return 'closed'
  const hs = pane.agent_status ?? 'unknown'
  if (hs === 'working') return 'busy'
  if (rec.state === 'ask' || hs === 'blocked') return 'ask'
  if (rec.state === 'done') return 'done'
  if (rec.state === 'sent') return now - rec.sentAt < WORKER_CLAIM_MS ? 'sent' : hs === 'done' ? 'done' : 'idle'
  // 기록은 일하는 중인데 허더는 쉬고 있다: 끝남을 못 적고 끝난 것. 허더가 모르는 패인(셸)은 기록을 믿는다
  return hs === 'idle' || hs === 'done' ? 'done' : 'busy'
}

const paneName = pane => {
  for (const v of [pane?.label, pane?.terminal_title_stripped]) {
    const s = String(v ?? '').trim()
    if (s !== '') return s
  }
  const parts = String(pane?.cwd ?? '').split(/[\\/]+/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : ''
}

/**
 * 작업반장 → 워커 트리. recs: 워커 기록들, panes: `herdr pane list`의 패인들.
 * 닫힌 패인의 워커와 6시간 넘은 기록은 뺀다. 서로 보낸 사이(A→B, B→A)는 먼저 시작한 쪽을 작업반장으로 본다.
 * root 를 주면 그 패인 아래만, 없으면 누구의 워커도 아닌 작업반장마다 하나씩.
 */
export function buildTree(recs, panes, now, opts = {}) {
  const byId = new Map(panes.map(p => [p.pane_id, p]))
  const live = recs.filter(r => r && r.pane && r.boss && r.pane !== r.boss && now - r.sentAt < WORKER_TTL_MS && byId.has(r.pane) && byId.has(r.boss))
  const since = r => r.since ?? r.sentAt
  const edges = live.filter(r => {
    const back = live.find(o => o.pane === r.boss && o.boss === r.pane)
    return back === undefined || since(r) <= since(back)
  })
  const kids = new Map()
  for (const r of edges) kids.set(r.boss, [...(kids.get(r.boss) ?? []), r])
  const isWorker = new Set(edges.map(r => r.pane))
  const node = (id, rec, seen) => {
    const p = byId.get(id)
    const mine = seen.has(id) ? [] : (kids.get(id) ?? [])
    const next = new Set(seen).add(id)
    return {
      pane_id: id,
      tab_id: p?.tab_id ?? '',
      name: (rec?.name ?? '').trim() || paneName(p),
      agent: p?.agent ?? '',
      status: p?.agent_status ?? 'unknown',
      state: rec === undefined ? 'boss' : workerState(rec, p, now),
      self: id === (opts.self ?? ''),
      gist: rec?.gist ?? '',
      sentAt: rec?.sentAt,
      takenAt: rec?.takenAt,
      doneAt: rec?.doneAt,
      children: mine.sort((a, b) => since(a) - since(b)).map(r => node(r.pane, r, next)),
    }
  }
  if (opts.root) return kids.has(opts.root) ? [node(opts.root, undefined, new Set())] : []
  return [...kids.keys()].filter(id => !isWorker.has(id)).map(id => node(id, undefined, new Set()))
}

export const STATE_MARK = { boss: '◆', busy: '●', ask: '?', sent: '◌', done: '✓', idle: '○', closed: '×' }
export const STATE_LABEL = { boss: '작업반장', busy: '일하는 중', ask: '확인 대기', sent: '보냄', done: '끝남', idle: '쉼', closed: '닫힘' }

export function elapsed(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000))
  return m < 1 ? '방금' : m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`
}

/** 트리의 워커 수를 상태별로 */
export function treeCounts(root) {
  const c = { total: 0, busy: 0, ask: 0, done: 0 }
  const walk = n => {
    for (const k of n.children) {
      c.total++
      if (k.state === 'busy' || k.state === 'sent') c.busy++
      else if (k.state === 'ask') c.ask++
      else if (k.state === 'done') c.done++
      walk(k)
    }
  }
  walk(root)
  return c
}

/** 트리 한 그루를 줄 목록으로: { prefix: '├─ ', node, text } */
export function treeRows(root, now) {
  const rows = []
  const c = treeCounts(root)
  const head = [`${STATE_MARK.boss} ${root.pane_id}`, root.name, root.agent ? `(${root.agent})` : '', root.self ? '← 나' : ''].filter(Boolean).join(' ')
  const tally = [`워커 ${c.total}`, c.busy ? `일하는 중 ${c.busy}` : '', c.ask ? `확인 대기 ${c.ask}` : '', c.done ? `끝남 ${c.done}` : ''].filter(Boolean).join(' · ')
  rows.push({ prefix: '', node: root, text: `${head} · ${tally}` })
  const walk = (n, indent) => {
    n.children.forEach((k, i) => {
      const isLast = i === n.children.length - 1
      const since = k.state === 'done' ? k.doneAt : k.state === 'busy' ? (k.takenAt ?? k.sentAt) : k.sentAt
      const tail = k.state === 'done' && k.gist ? `끝남: ${k.gist}` : `${STATE_LABEL[k.state] ?? k.state}${since ? ` ${elapsed(now - since)}` : ''}`
      const mark = STATE_MARK[k.state] ?? '·'
      const rest = [k.pane_id, k.agent, k.name, tail].filter(Boolean).join(' · ') + (k.self ? ' ← 나' : '')
      rows.push({ prefix: `${indent}${isLast ? '└─ ' : '├─ '}`, node: k, mark, rest, text: `${mark} ${rest}` })
      walk(k, `${indent}${isLast ? '   ' : '│  '}`)
    })
  }
  walk(root, '')
  return rows
}

/** 화면에 바로 그릴 모양: 작업반장마다 { pane_id, counts, rows: 워커 줄들(작업반장 줄은 뺀다) } */
export const treeViews = (trees, now) => trees.map(t => ({
  pane_id: t.pane_id,
  name: t.name,
  counts: treeCounts(t),
  rows: treeRows(t, now).slice(1).map(r => ({ prefix: r.prefix, mark: r.mark, rest: r.rest, state: r.node.state, pane_id: r.node.pane_id, tab_id: r.node.tab_id, name: r.node.name, agent: r.node.agent })),
}))

export const formatTrees = (trees, now) => trees.map(t => treeRows(t, now).map(r => r.prefix + r.text).join('\n')).join('\n\n')

// ── 파일·허더 ──

export const workersDir = () => process.env.IDE_MOD_WORKERS_DIR || join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'ide-mod', 'workers')

export function readRec(pane, dir = workersDir()) {
  try { return JSON.parse(readFileSync(join(dir, workerFileName(pane)), 'utf8')) } catch { return undefined }
}

/** 임시 파일에 쓰고 이름을 바꿔 넣는다 (읽는 쪽이 반쯤 쓰인 파일을 보지 않게) */
export function writeRec(rec, dir = workersDir()) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, workerFileName(rec.pane))
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600 })
  renameSync(tmp, file)
}

export function listRecs(dir = workersDir()) {
  let names
  try { names = readdirSync(dir) } catch { return [] }
  const recs = []
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const rec = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      if (rec && typeof rec === 'object' && typeof rec.pane === 'string') recs.push(rec)
    } catch { /* 쓰는 중인 파일 */ }
  }
  return recs
}

const herdrBin = () => process.env.HERDR_BIN_PATH || 'herdr'
function runHerdr(args) {
  const r = spawnSync(herdrBin(), args, { encoding: 'utf8', timeout: 5000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
  return r.error || r.status !== 0 ? undefined : (r.stdout ?? '')
}
export function fetchPanes() {
  const out = runHerdr(['pane', 'list'])
  if (out === undefined) return undefined
  try { return JSON.parse(out)?.result?.panes ?? [] } catch { return undefined }
}
function paneInfo(id) {
  const out = runHerdr(['pane', 'get', id])
  if (out === undefined) return undefined
  try { return JSON.parse(out)?.result?.pane } catch { return undefined }
}

// ── CLI ──

const USAGE = [
  '사용법 (허더 안에서, HERDR_PANE_ID 가 내 패인):',
  '  node bin/workers.mjs sent --command "<셸 명령>" | sent <pane_id…>   [--boss <패인>] [--boss-name <이름>]',
  '      작업반장: 다른 패인에 일을 넘겼다고 적는다. --command 는 그 안의 `herdr pane send-text|run <id>` 를 찾는다.',
  '  node bin/workers.mjs turn-start [--pane <패인>] [--name <이름>]',
  '      워커: 턴이 시작될 때. 작업반장이 방금 넘긴 글이면 맡았다고 적고 "worker", 아니면 "person" 을 찍는다.',
  '  node bin/workers.mjs turn-end [--pane <패인>] [--gist <한 줄 요약>] [--aborted]',
  '      워커: 맡은 일이 끝났다고 적는다 (맡은 일이 없으면 아무 일도 안 한다).',
  '  node bin/workers.mjs ask [--pane <패인>]',
  '      워커: 사람 확인을 기다린다고 적는다.',
  '  node bin/workers.mjs role [--pane <패인>]',
  '      지금 이 패인이 맡은 일을 하는 워커면 "worker <작업반장 패인>", 아니면 "none".',
  '  node bin/workers.mjs tree [--root <패인> | --mine] [--json]',
  '      작업반장 → 워커 트리. --mine 은 내 패인 아래만.',
  '  node bin/workers.mjs list [--json]',
  '환경 변수: HERDR_PANE_ID, HERDR_BIN_PATH(기본 herdr), CLAUDE_CONFIG_DIR(기본 ~/.claude), IDE_MOD_WORKERS_DIR(기록 폴더 바꾸기)',
].join('\n')

function parse(argv, flags, values) {
  const o = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (flags.includes(a)) o[a.slice(2)] = true
    else if (values.includes(a)) {
      const v = argv[++i]
      if (v === undefined) throw new Error(`${a} 뒤에 값을 주세요`)
      o[a.slice(2)] = v
    } else if (a.startsWith('--')) throw new Error(`모르는 옵션이에요: ${a}`)
    else o._.push(a)
  }
  return o
}

const say = s => process.stdout.write(`${s}\n`)
const myPane = o => o.pane || process.env.HERDR_PANE_ID || ''

function cmdSent(argv) {
  const o = parse(argv, [], ['--command', '--boss', '--boss-name'])
  const boss = o.boss || process.env.HERDR_PANE_ID || ''
  if (boss === '') return 0 // 허더 밖: 적을 것이 없다
  const raw = [...(o.command !== undefined ? herdrSendTargets(o.command) : []), ...o._]
  if (raw.length === 0) return 0
  const now = Date.now()
  const myRec = readRec(boss)
  const bossName = o['boss-name'] ?? paneName(paneInfo(boss)) ?? ''
  const written = []
  for (const id of raw) {
    // 허더가 받는 패인 이름(번호 등)을 정식 ID(w1:pX)로: 못 받으면 적힌 그대로
    const pane = /^w\d+:p/.test(id) ? id : (paneInfo(id)?.pane_id ?? id)
    if (pane === boss || isReportBack(myRec, pane, now) || written.includes(pane)) continue
    writeRec(sentRec(readRec(pane), pane, boss, bossName, now))
    written.push(pane)
  }
  if (written.length > 0) say(`sent ${written.join(' ')}`)
  return 0
}

function cmdTurnStart(argv) {
  const o = parse(argv, [], ['--pane', '--name'])
  const pane = myPane(o)
  const rec = pane === '' ? undefined : readRec(pane)
  const now = Date.now()
  if (!takesWorkerTurn(rec, pane, now)) {
    say('person')
    return 0
  }
  const name = (o.name ?? '').trim() || paneName(paneInfo(pane)) || rec.name
  writeRec({ ...rec, state: 'busy', takenAt: now, ...(name ? { name } : {}) })
  say(`worker ${rec.boss}`)
  return 0
}

function cmdTurnEnd(argv) {
  const o = parse(argv, ['--aborted'], ['--pane', '--gist'])
  const pane = myPane(o)
  const rec = pane === '' ? undefined : readRec(pane)
  if (rec === undefined || (rec.state !== 'busy' && rec.state !== 'ask')) return 0
  const now = Date.now()
  const gist = o.aborted ? '중간에 멈췄어요' : [...String(o.gist ?? '').replace(/\s+/g, ' ').trim()].slice(0, 40).join('')
  writeRec({ ...rec, state: 'done', doneAt: now, gist, durationMs: now - (rec.takenAt ?? rec.sentAt) })
  say(`done ${rec.boss}`)
  return 0
}

function cmdAsk(argv) {
  const o = parse(argv, [], ['--pane'])
  const pane = myPane(o)
  const rec = pane === '' ? undefined : readRec(pane)
  if (rec === undefined || rec.state !== 'busy') return 0
  writeRec({ ...rec, state: 'ask', askAt: Date.now() })
  say(`ask ${rec.boss}`)
  return 0
}

function cmdRole(argv) {
  const o = parse(argv, [], ['--pane'])
  const pane = myPane(o)
  const rec = pane === '' ? undefined : readRec(pane)
  const isWorker = rec !== undefined && (rec.state === 'busy' || rec.state === 'ask') && Date.now() - rec.sentAt < WORKER_TTL_MS
  say(isWorker ? `worker ${rec.boss}` : 'none')
  return 0
}

function cmdTree(argv) {
  const o = parse(argv, ['--json', '--mine'], ['--root'])
  const self = process.env.HERDR_PANE_ID || ''
  const root = o.root || (o.mine ? self : '')
  if (o.mine && root === '') {
    process.stderr.write('허더 안에서만 써요 (--root <패인> 으로 고르기)\n')
    return 2
  }
  const panes = fetchPanes()
  if (panes === undefined) {
    process.stderr.write('허더 패인 목록을 못 받았어요\n')
    return 1
  }
  const now = Date.now()
  const trees = buildTree(listRecs(), panes, now, { root, self })
  if (o.json) say(JSON.stringify({ at: now, trees, views: treeViews(trees, now) }))
  else say(trees.length === 0 ? '일을 맡긴 워커가 없어요.' : formatTrees(trees, now))
  return 0
}

function cmdList(argv) {
  const o = parse(argv, ['--json'], [])
  const recs = listRecs()
  if (o.json) say(JSON.stringify({ workers: recs }))
  else for (const r of recs) say(`${r.pane} ← ${r.boss} ${r.state}${r.name ? ` ${r.name}` : ''}`)
  return 0
}

function main(argv) {
  const [cmd, ...rest] = argv
  if (cmd === undefined || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    say(USAGE)
    return 0
  }
  const run = { sent: cmdSent, 'turn-start': cmdTurnStart, 'turn-end': cmdTurnEnd, ask: cmdAsk, role: cmdRole, tree: cmdTree, list: cmdList }[cmd]
  if (run === undefined) {
    process.stderr.write(`모르는 명령이에요: ${cmd}\n${USAGE}\n`)
    return 2
  }
  return run(rest)
}

function isMainModule() {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMainModule()) {
  process.stdout.on('error', e => process.exit(e.code === 'EPIPE' ? 0 : 1))
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (e) {
    process.stderr.write(`${e.message}\n`)
    process.exitCode = 2
  }
}
