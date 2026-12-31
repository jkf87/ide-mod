import { readFileSync } from 'node:fs'
import { recordTitle } from './write.mjs'

try {
  if (process.env.HERDR_PANE_ID) {
    const event = JSON.parse(readFileSync(0, 'utf8'))
    if (event.hook_event_name === 'UserPromptSubmit' && !event.agent_id)
      recordTitle('agy', event.session_id, event.prompt)
  }
} catch { /* A title must never interrupt a turn. */ }
console.log('{}')
