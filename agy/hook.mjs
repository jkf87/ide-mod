import { readFileSync } from 'node:fs'
import { hook } from './bridge.mjs'

try { await hook(JSON.parse(readFileSync(0, 'utf8'))) } catch { /* 훅 오류가 agy를 멈추지 않게 한다. */ }
console.log('{}')
