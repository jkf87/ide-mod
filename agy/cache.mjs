// 쉬는 agy 대화의 캐시 상태만 읽는다. 데우지 않는다.
// 대화를 복사(ACP session/fork)해 데워 보니 원본의 캐시가 살아 있어도 0토큰을 읽었다(2026-12-31, agy 1.6.7, gemini-4-neon-high).
// 까닭은 추정이다: 시스템 프롬프트 앞쪽에 대화 번호가 적히는데 복사하면 번호가 바뀌어, 그 뒤가 모두 새 글이 된다.
import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const MIN = 60_000
// 마지막 응답 뒤 캐시가 남는 시간. 모두 잰 값으로 한 추정이고, 잰 값이 없는 모델은 적지 않는다
const TTL = [
  // agy 저장소 이슈 2712: 6~10분 31/32, 10~20분 20/22, 20~40분 6/14. 이 맥: 5~30분 23/24, 30~60분 2/4, 60분 넘음 0/4
  ['gemini-4-neon', 20 * MIN],
  // 이슈 2712: 4~6분 3/10, 6분 넘음 0/47
  ['gemini-helium', 5 * MIN],
  // 이슈 1678 댓글: 5분 안 40/40, 5~30분 0/15
  ['claude-', 5 * MIN],
]
/** 모델 이름으로 정한 캐시 시간(ms). 모르면 null */
export const ttlOf = model => TTL.find(([name]) => model?.startsWith(name))?.[1] ?? null
export const WHY = 'agy는 대화를 복사하면 대화 번호가 바뀌어 캐시가 이어지지 않아요. 그래서 데울 수 없어요'

function varint(b, i) {
  let r = 0
  for (let s = 1; i < b.length; s *= 128) {
    const x = b[i++]
    r += (x & 0x7f) * s
    if (x < 0x80) return [r, i]
  }
  throw new Error('eof')
}
/** protobuf에서 번호 길(path)을 따라간 값 하나. 숫자 아니면 바이트 */
export function field(b, path) {
  for (let i = 0; i < b.length;) {
    let key, v
    ;[key, i] = varint(b, i)
    const type = key & 7
    const hit = Math.floor(key / 8) === path[0]
    if (type === 0) { [v, i] = varint(b, i); if (hit && path.length === 1) return v }
    else if (type === 1) i += 8
    else if (type === 5) i += 4
    else if (type === 2) {
      ;[v, i] = varint(b, i)
      if (hit) return path.length > 1 ? field(b.subarray(i, i + v), path.slice(1)) : b.subarray(i, i + v)
      i += v
    } else return
  }
}

/** 마지막 응답의 시각·모델과 대화 토큰 수. 읽기 전용으로 열고, 못 읽으면 undefined */
export function readConversation(id, app = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity-cli')) {
  const db = join(app, 'conversations', id + '.db')
  if (!existsSync(db)) return
  // WAL이 없으면 읽기 전용으로 열리지 않아 immutable로 연다
  const wal = existsSync(db + '-wal') && statSync(db + '-wal').size > 0
  const uri = 'file:' + encodeURI(db).replaceAll('?', '%3f').replaceAll('#', '%23') + (wal ? '?mode=ro' : '?immutable=1')
  const sql = 'select hex(data) from gen_metadata order by idx desc limit 1; select hex(metadata) from steps where step_type=15 order by idx desc limit 1;'
  const r = spawnSync('sqlite3', ['-readonly', uri, sql], { encoding: 'utf8', timeout: 3000, maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) return
  const [gen, step] = r.stdout.trim().split('\n').map(h => Buffer.from(h, 'hex'))
  if (!gen || !step) return
  try {
    const tokens = (field(gen, [1, 4, 2]) ?? 0) + (field(gen, [1, 4, 5]) ?? 0)
    const name = field(gen, [1, 19])
    const model = Buffer.isBuffer(name) && /^[\w.-]{1,60}$/.test(name.toString()) ? name.toString() : null
    const at = field(step, [1, 1])
    return at > 1.5e9 && at < 1e11 ? { at: at * 1000, tokens: tokens || null, model } : undefined
  } catch { return undefined }
}
