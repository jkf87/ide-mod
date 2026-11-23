// bin/workers.mjs 시험: node --test tests/workers.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildTree, formatTrees, herdrSendTargets, isReportBack, sentRec, takesWorkerTurn, treeCounts, treeViews, workerState, WORKER_CLAIM_MS } from '../bin/workers.mjs'

const CLI = fileURLToPath(new URL('../bin/workers.mjs', import.meta.url))
const NOW = 10_000_000
const pane = (pane_id, agent_status = 'idle', extra = {}) => ({ pane_id, tab_id: 'w1:t1', agent: 'codex', agent_status, terminal_title_stripped: pane_id, ...extra })

test('보낸 패인 찾기와 워커 턴 판정', () => {
  assert.deepEqual(herdrSendTargets('herdr pane send-text w1:pB "일해" && herdr pane send-keys w1:pB Enter'), ['w1:pB'])
  assert.deepEqual(herdrSendTargets('"$HERDR_BIN_PATH" pane run 33 "npm test"; /opt/bin/herdr pane send-text w2:p4 hi'), ['33', 'w2:p4'])
  assert.deepEqual(herdrSendTargets('herdr pane read w1:pB && herdr pane send-text "$ID" hi'), [])
  // 명령 자리에 있는 것만: 보내는 글·echo·--command 인자·here-document 속 예시는 아니다
  assert.deepEqual(herdrSendTargets(`printf '%s' 'herdr pane send-text w9:p99 example'`), [])
  assert.deepEqual(herdrSendTargets(`node bin/workers.mjs sent --command 'herdr pane send-text w6:p1 "hi"'`), [])
  assert.deepEqual(herdrSendTargets('herdr pane send-text w1:pB "예: herdr pane run w1:pZ ls" # herdr pane run w1:pY x'), ['w1:pB'])
  assert.deepEqual(herdrSendTargets("cat > TASK.md <<'E'\nherdr pane send-text w1:pZ 일해\nE\nherdr pane run w1:pC 'cat TASK.md'"), ['w1:pC'])
  // 같은 명령 안에서 글자 그대로 넣은 변수는 푼다 (명령 치환으로 받은 값은 모른다)
  assert.deepEqual(herdrSendTargets('P=w1:pB; for i in 1 2; do herdr pane send-text $P hi; done; env X=1 ${HERDR_BIN_PATH} pane run "${P}" ls'), ['w1:pB'])
  assert.deepEqual(herdrSendTargets('T=$(herdr pane split w1:pA); herdr pane run $T codex'), [])
  const rec = { pane: 'w1:pB', boss: 'w1:pA', bossName: '반장', sentAt: NOW, state: 'sent' }
  assert.equal(takesWorkerTurn(rec, 'w1:pB', NOW + 30_000), true)
  assert.equal(takesWorkerTurn(rec, 'w1:pB', NOW + WORKER_CLAIM_MS + 1), false)
  assert.equal(takesWorkerTurn({ ...rec, takenAt: NOW + 1 }, 'w1:pB', NOW + 30_000), false)
  assert.equal(takesWorkerTurn(undefined, 'w1:pB', NOW), false)
  assert.equal(isReportBack(rec, 'w1:pA', NOW + 1000), true)
  assert.equal(isReportBack(rec, 'w1:pC', NOW + 1000), false)
  assert.equal(sentRec({ ...rec, state: 'busy', since: 5 }, 'w1:pB', 'w1:pA', '반장', NOW + 9).since, 5)
  assert.equal(sentRec(rec, 'w1:pB', 'w1:pZ', '다른 반장', NOW + 9).since, NOW + 9)
})

test('워커 상태: 기록과 허더 상태를 함께 본다', () => {
  const rec = { pane: 'w1:pB', boss: 'w1:pA', sentAt: NOW, state: 'sent' }
  assert.equal(workerState(rec, undefined, NOW), 'closed')
  assert.equal(workerState(rec, pane('w1:pB', 'working'), NOW + 999_999), 'busy') // 훅이 없는 에이전트도 허더가 알려 준다
  assert.equal(workerState(rec, pane('w1:pB', 'idle'), NOW + 1000), 'sent')
  assert.equal(workerState(rec, pane('w1:pB', 'idle'), NOW + WORKER_CLAIM_MS + 1), 'idle')
  assert.equal(workerState(rec, pane('w1:pB', 'blocked'), NOW + 1000), 'ask')
  assert.equal(workerState({ ...rec, state: 'busy' }, pane('w1:pB', 'idle'), NOW + 1000), 'done')
  assert.equal(workerState({ ...rec, state: 'busy' }, pane('w1:pB', 'unknown'), NOW + 1000), 'busy')
  assert.equal(workerState({ ...rec, state: 'done' }, pane('w1:pB', 'idle'), NOW + 1000), 'done')
})

test('트리: 닫힌 패인·오래된 기록은 빼고, 서로 보낸 사이는 먼저 시작한 쪽이 작업반장', () => {
  const panes = [pane('w1:pA'), pane('w1:pB', 'working'), pane('w1:pC'), pane('w1:pD')]
  const recs = [
    { pane: 'w1:pB', boss: 'w1:pA', sentAt: NOW, since: NOW - 500, state: 'busy', takenAt: NOW, name: '번역' },
    { pane: 'w1:pA', boss: 'w1:pB', sentAt: NOW + 100, since: NOW + 100, state: 'sent' }, // 워커의 보고
    { pane: 'w1:pC', boss: 'w1:pA', sentAt: NOW, state: 'done', doneAt: NOW + 60_000, gist: '오탈자 3개 고쳤어요' },
    { pane: 'w1:pD', boss: 'w1:pB', sentAt: NOW, state: 'sent' },
    { pane: 'w1:pX', boss: 'w1:pA', sentAt: NOW, state: 'busy' }, // 닫힌 패인
    { pane: 'w1:pD', boss: 'w1:pC', sentAt: NOW - 7 * 3_600_000, state: 'busy' }, // 6시간 넘음
  ]
  const trees = buildTree(recs, panes, NOW + 90_000, { self: 'w1:pA' })
  assert.equal(trees.length, 1)
  assert.equal(trees[0].pane_id, 'w1:pA')
  assert.deepEqual(trees[0].children.map(k => [k.pane_id, k.state]), [['w1:pB', 'busy'], ['w1:pC', 'done']])
  assert.deepEqual(trees[0].children[0].children.map(k => k.pane_id), ['w1:pD'])
  assert.deepEqual(treeCounts(trees[0]), { total: 3, busy: 2, ask: 0, done: 1 })
  const text = formatTrees(trees, NOW + 90_000)
  assert.match(text, /◆ w1:pA .*← 나 · 워커 3 · 일하는 중 2 · 끝남 1/)
  assert.match(text, /├─ ● w1:pB · codex · 번역 · 일하는 중 1분/)
  assert.match(text, /│ {2}└─ ◌ w1:pD/)
  assert.match(text, /└─ ✓ w1:pC · codex · w1:pC · 끝남: 오탈자 3개 고쳤어요/)
  assert.deepEqual(treeViews(trees, NOW).map(v => v.rows.map(r => r.pane_id))[0], ['w1:pB', 'w1:pD', 'w1:pC'])
  assert.deepEqual(buildTree(recs, panes, NOW, { root: 'w1:pB' }).map(t => t.children.map(k => k.pane_id)), [['w1:pD']])
  assert.deepEqual(buildTree(recs, panes, NOW, { root: 'w1:pD' }), [])
})

test('CLI: 작업반장이 보내고, 워커가 맡고 끝낸다 (사람이 친 턴은 워커가 아니다)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ide-mod-workers-'))
  const run = (paneId, ...args) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', env: { ...process.env, IDE_MOD_WORKERS_DIR: dir, HERDR_PANE_ID: paneId, HERDR_BIN_PATH: '/nonexistent/herdr' } })
  const rec = () => JSON.parse(readFileSync(join(dir, 'w1_pB.json'), 'utf8'))
  try {
    assert.equal(run('w1:pB', 'turn-start').stdout.trim(), 'person')
    assert.equal(run('w1:pA', 'sent', '--command', 'herdr pane send-text w1:pB "번역해"', '--boss-name', '반장').stdout.trim(), 'sent w1:pB')
    assert.equal(rec().state, 'sent')
    assert.equal(run('w1:pB', 'role').stdout.trim(), 'none')
    assert.equal(run('w1:pB', 'turn-start', '--name', '번역').stdout.trim(), 'worker w1:pA')
    assert.equal(run('w1:pB', 'role').stdout.trim(), 'worker w1:pA')
    // 보고는 작업반장을 워커로 만들지 않는다
    assert.equal(run('w1:pB', 'sent', 'w1:pA').stdout.trim(), '')
    assert.equal(run('w1:pB', 'ask').stdout.trim(), 'ask w1:pA')
    assert.equal(run('w1:pB', 'turn-end', '--gist', '1장을  번역했어요.').stdout.trim(), 'done w1:pA')
    assert.deepEqual([rec().state, rec().gist, rec().name], ['done', '1장을 번역했어요.', '번역'])
    // 끝난 뒤 사람이 직접 친 턴
    assert.equal(run('w1:pB', 'turn-start').stdout.trim(), 'person')
    assert.equal(run('w1:pB', 'turn-end', '--gist', '다른 일').stdout.trim(), '')
    assert.equal(rec().gist, '1장을 번역했어요.')
    // 허더 밖(HERDR_PANE_ID 없음)에서는 아무 것도 적지 않는다
    assert.equal(run('', 'sent', 'w1:pZ').stdout.trim(), '')
    assert.equal(run('w1:pA', 'nope').status, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
