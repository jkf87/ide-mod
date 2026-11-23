#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { handoff } from '../agy/session.mjs'

try {
  const args = process.argv.slice(2)
  if (args.length > 1 || (args.length && args[0] !== '--json')) throw Error('사용법: agy-handoff.mjs [--json]')
  const raw = process.stdin.isTTY ? '' : readFileSync(0, 'utf8').trim()
  const info = handoff(raw ? JSON.parse(raw) : { conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID })
  if (!info) throw Error('현재 agy 세션 ID가 없어요. agy 안에서 실행하거나 상태줄 JSON을 stdin으로 주세요.')
  console.log(args.length ? JSON.stringify(info) : info.address)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
