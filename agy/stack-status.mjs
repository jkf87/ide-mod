// 기존 사용자 상태줄과 ide-mod에 동일한 agy 입력을 전달한다.
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const raw = readFileSync(0)
const run = (program, args) => new Promise(resolve => {
  const child = execFile(program, args, { timeout: 3300, maxBuffer: 256 * 1024 }, (error, stdout) => resolve(error ? '' : stdout.trimEnd()))
  child.stdin.on('error', () => {})
  child.stdin.end(raw)
})
const previous = Buffer.from(process.argv[2], 'base64').toString('utf8')
const current = fileURLToPath(new URL('../bin/agy-statusline.mjs', import.meta.url))
const lines = await Promise.all([run('/bin/sh', ['-c', previous]), run(process.execPath, [current])])
console.log(lines.filter(Boolean).join('\n'))
