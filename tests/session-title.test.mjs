import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { taskTitle, titleArgs } from '../session-title/title.mjs'

test('titles focus on the subject and use one short verb for the same action', () => {
  const examples = [
    ['로그인 버그 고쳐줘', '로그인 오류 수정'],
    ['로그인 에러를 해결해줘', '로그인 오류 수정'],
    ['Please fix the login bug', '로그인 오류 수정'],
    ['허더 세션을 그래프로 보여주는 기능을 추가해줘', '세션 그래프 추가'],
    ['파일 탐색기 탭을 추가해줘', '파일 탐색기 추가'],
    ['워커만 남은 세션 정리해줘', '워커 세션 정리'],
    ['영상 자막을 편집해줘', '영상 자막 편집'],
    ['문서 표 검수해줘', '문서 표 검사'],
    ['업로드 오류 확인', '업로드 오류 검사'],
    ['영문 보고서를 한국어로 번역해줘', '보고서 한국어 번역'],
    ['세션작업을 3 단어로 요약해주는 기능도 넣으면 좋겠음', '세션 3단어 요약'],
    ['파일을 확인해줘', '파일 검사'],
    ['영문 요약 번역해줘', '영문 요약 번역'],
    ['자료 수집해줘', '자료 수집'],
    ['터미널 메모리 비교해줘', '터미널 메모리 비교']
  ]
  for (const [text, expected] of examples) assert.equal(taskTitle(text), expected, text)
})

test('skip feedback, slash commands, system text, private values, paths, and addresses', () => {
  for (const text of [undefined, '네', '응 진행해', '이어서 계속해줘', '잘했어 이제 계속해', '/ide-mod viewer on',
    '<task-notification>done</task-notification>', 'password: ABC123', 'api_key=Example 로그인', '비밀번호 변경',
    'user@example.org', '/Users/person/file.txt', '010-12345678', 'https://example.org/thing']) {
    assert.equal(taskTitle(text), '', String(text))
  }
  for (const text of ['인증번호 111222\n영상 자막 수정', 'a@b.c 파일 요약', 'a/b/c 로그인 오류 수정', '검수해줘\n# hidden']) {
    assert.ok(!/111222|a@b|a\/b|hidden/u.test(taskTitle(text)))
    assert.ok(taskTitle(text).split(' ').length <= 3)
  }
  assert.equal(titleArgs('codex', '--all', 'session', '파일 정리'), undefined)
})

test('agy portable hook only submits one visual metadata patch for a main Herdr prompt', t => {
  const tmp = mkdtempSync(join(tmpdir(), 'ide-title-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const shim = join(tmp, 'herdr')
  const file = join(tmp, 'captured.json')
  writeFileSync(shim, '#!/usr/bin/env node\nrequire("node:fs").writeFileSync(process.env.CAPTURE,JSON.stringify(process.argv.slice(2)))', { mode: 0o700 })
  const root = fileURLToPath(new URL('../session-title/', import.meta.url))
  const handler = JSON.parse(readFileSync(join(root, 'hooks.json'))).hooks.UserPromptSubmit[0]
  const invoke = (extra = {}, env = {}) => {
    const result = spawnSync(process.execPath, [handler.args[0].replace('${PLUGIN_ROOT}', root)], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'session-one', prompt: '영상 자막 번역해줘', ...extra }),
      env: { ...process.env, CAPTURE: file, HERDR_BIN_PATH: shim, HERDR_PANE_ID: 'w9:pA', ...env },
      encoding: 'utf8'
    })
    assert.equal(result.status, 0)
    assert.deepEqual(JSON.parse(result.stdout), {})
  }
  invoke({ agent_id: 'sub' })
  invoke({}, { HERDR_PANE_ID: '' })
  invoke({}, { HERDR_MAP_TITLES: '0' })
  invoke({ prompt: '네 계속해줘' })
  assert.equal(existsSync(file), false)
  invoke()
  const args = JSON.parse(readFileSync(file))
  assert.deepEqual(args.slice(0,3), ['pane','report-metadata','w9:pA'])
  assert.ok(args.includes('ide_task=영상 자막 번역'))
  assert.ok(args.includes('ide_agent=agy'))
  assert.ok(!args.includes('--title'))
  assert.ok(!args.includes('--state'))
})
