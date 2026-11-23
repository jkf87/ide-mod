import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

export function sessionId(input) {
  return [input.session_id, input.conversation_id, input.conversationId].find(id => typeof id === 'string' && uuid.test(id))
}

export function handoff(input) {
  const id = sessionId(input)
  if (!id) return null
  const app = process.env.ANTIGRAVITY_APP_DATA_DIR || path.join(homedir(), '.gemini', 'antigravity-cli')
  const logs = path.join(app, 'brain', id, '.system_generated', 'logs')
  const candidates = []
  for (const supplied of [input.transcript_path, input.transcriptPath]) {
    if (typeof supplied !== 'string' || !path.isAbsolute(supplied) || /[\x00-\x1f\x7f]/.test(supplied)) continue
    const file = path.normalize(supplied)
    if (!file.split(path.sep).includes(id)) continue
    if (path.basename(file) === 'transcript_full.jsonl') candidates.push(path.join(path.dirname(file), 'transcript.jsonl'))
    candidates.push(file)
  }
  candidates.push(path.join(logs, 'transcript.jsonl'), path.join(logs, 'transcript_full.jsonl'), path.join(app, 'conversations', id + '.db'))
  const file = candidates.find(candidate => {
    try { return statSync(candidate).isFile() } catch { return false }
  })
  const resume = 'agy --conversation ' + id
  return { session_id: id, address: file || resume, path: file || null, resume }
}
