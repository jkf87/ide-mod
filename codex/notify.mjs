// The original notify argv follows our marker. Codex appends its JSON as
// one final argument. Never parse/re-serialize it on the forwarding path.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { markerFile } from './runtime.mjs'

const [flag, command, ...args] = process.argv.slice(2)
let quiet = false
try {
  const event = JSON.parse(args.at(-1))
  quiet = event.type === 'agent-turn-complete' && existsSync(markerFile(event['thread-id'], event['turn-id']))
} catch { /* Forward unknown or malformed notification payloads. */ }

if (flag === '--ide-mod-notify-v1' && command && !quiet) {
  const r = spawnSync(command, args, { stdio: 'inherit' })
  process.exitCode = r.status ?? 1
}
