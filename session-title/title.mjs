// Shared, deterministic title extraction. Never call a model, read a transcript or run a command.
const verbs = [
  ['수정', /^(?:수정|고치|고쳐|해결|바꿔|수리|교정|개선|fix|repair|correct|debug)/iu],
  ['번역', /^(?:번역|옮겨|translat)/iu],
  ['편집', /^(?:편집|자르|잘라|컷편집|edit|trim)/iu],
  ['비교', /^(?:비교|대조|compar)/iu],
  ['정리', /^(?:일괄정리|정리|청소|clean)/iu],
  ['삭제', /^(?:삭제|제거|지워|없애|remove|delete)/iu],
  ['추가', /^(?:추가|넣어|붙여|붙이|도입|add|integrat)/iu],
  ['연결', /^(?:연결해|연동|connect|link)/iu],
  ['검사', /^(?:검사|검수|검증|테스트|확인해|확인하|확인$|점검|체크|test|check|verify|review|validat)/iu],
  ['설치', /^(?:설치|install)/iu],
  ['분석', /^(?:분석|analy[sz])/iu],
  ['수집', /^(?:수집|모아|collect|gather)/iu],
  ['조사', /^(?:조사|검색|찾아|리서치|research|search|find)/iu],
  ['요약', /^(?:요약|줄여|summari[sz])/iu],
  ['측정', /^(?:측정|재줘|measure|benchmark)/iu],
  ['변환', /^(?:변환|convert)/iu],
  ['복구', /^(?:복구|복원|되돌려|restore|recover)/iu],
  ['배포', /^(?:배포|deploy)/iu],
  ['업로드', /^(?:업로드|올려|upload)/iu],
  ['다운로드', /^(?:다운로드|내려받|download)/iu],
  ['작성', /^(?:작성|제작|생성|구현|만들|만드|만들어|짜줘|write|create|build|implement|generate)/iu],
  ['실행', /^(?:실행|돌려|run$)/iu],
]
const omit = new Set(('그리고 그럼 그래서 이번 이번에 지금 우리 제가 나는 내가 너가 여기 여기서 거기 거기서 이거 이건 저거 이걸 이게 이거랑 그것 그거 그건 그걸 그게 이거는 먼저 기존 현재 방금 그냥 진짜 아주 너무 잘 좀 더 일단 바로 몇 다시 기존처럼 그대로 직접 이제 남은 좋긴한데 좋겠음 좋을듯 좋겠어 가능할까 오키 어 어어 잘했어 아까 오케이 오키 응 네 넵 좋아 혹시 꼭 진행 진행중 중 주세요 부탁 부탁해 부탁드립니다 해줘 해주세요 해 줄래 해서 하고 하는 할 해보자 작업 작업을 기능 옵션 가능 가능하면 필요 그 다음 다음에 해당 관련 새로운 새 서로 대해 대한 보고 싶어 해야 될듯 되는 하면 같아 것 같음 부분 내용 방식 하나 번 계속 이어서 사용 사용해서 사용하는 이런 이렇게 다음과 위 아래 다음의 다음을 없이 같은 부탁드려 보고서로서 다 한 사람 기준 에서 여기까지 대한 통해 아직 이제부터 please a an in it on to and with of for is at using this that the my can you just then now again continue proceed use all from as me help i would like want when how if some into need').split(' '))
const names = new Map(Object.entries({
  허더: 'Herdr', 허더덱: 'Herdr', herdr: 'Herdr', 코덱스: 'Codex', codex: 'Codex', 클로드: 'Claude',
  claude: 'Claude', agy: 'agy', 'ide-mod': 'ide-mod', 오비스: 'Ovis', ovis: 'Ovis', 버그: '오류',
  에러: '오류', bug: '오류', error: '오류', login: '로그인', pdf: 'PDF', ppt: 'PPT', 유튜브: '유튜브',
  램: '메모리', ram: '메모리', 세션작업: '세션', fanout: '팬아웃',
}))
const suffix = /(?:에서는|으로는|에서|에게|으로|하고|까지|에도|에는|으로도|[을를은이가의와과도만에로])$/u
const ignore = /^(?:부탁|진행해|계속해|이어서|알겠|고마워|알았어|좋아|가능할|해주|해줘|해도|했으|되지|하려|하려고|해주세요|같은데|있을|있어|있나|안녕|감사|됐어|끝났|괜찮|되겠|하면|하는데|[0-9]+$)/u
const secrets = /(?:password|passwd|api[_ -]?key|access[_ -]?key|secret|cookie|bearer|token|비밀번호|인증번호|비밀키|시크릿|계좌번호|주민번호|연락처|개인정보|시드구문|주민등록|카드번호|비번|토큰|인증키|전화번호|sk-[a-z0-9]|gh[pousr]_|AKIA[A-Z0-9])/iu

export function taskTitle(text) {
  if (typeof text !== 'string' || /^\s*(?:\/|\$|<|# AGENTS\.md|\[system|\[tool)/iu.test(text)) return ''
  const lines = text.slice(0, 4096).normalize('NFC').replace(/```[\s\S]*?(?:```|$)/gu, ' ')
    .split(/\r?\n/u).filter(s => !secrets.test(s) && !/^\s*(?:#|> |\{|<|\[\{|---)/u.test(s))
    .slice(0, 3).join(' ')
    .replace(/\S*(?:[\\/@=]|:\/\/|\d{5})\S*|`[^`]*`/gu, ' ')
    .replace(/[“"‘'].*?[”"’']/gu, ' ')
    .replace(/(\d{1,3})\s+(단어|분|초|장|개|회|쪽)/gu, '$1$2')
  const topics = []
  let action = ''
  const words = (lines.match(/[\p{L}\p{N}][\p{L}\p{N}._+-]*/gu) || []).slice(0, 64)
  for (const [i, token] of words.entries()) {
    const raw = token.replace(/[._+-]+$/u, '')
    if (/^[0-9a-f]{12,}$/iu.test(raw) || !raw || raw.length > 22 || omit.has(raw.toLowerCase()) || ignore.test(raw)) continue
    const verb = verbs.find(([, match]) => match.test(raw))
    // In '영문 요약 번역해줘', 요약 is the object of 번역.
    const object = verb && raw === verb[0] && !action && words.slice(i + 1, i + 4)
      .some(next => verbs.some(([, pattern]) => pattern.test(next)))
    if (verb && !object) {
      if (!action || ['작성', '실행', '업로드', '다운로드', '연결'].includes(action)) action = verb[0]
      if (topics.length >= 2 && /[줘요다]$/u.test(raw)) break
      continue
    }
    let word = raw
    const stripped = word.replace(suffix, '')
    if (stripped.length >= 2 || /[a-z]/iu.test(stripped) || ['앱','창','탭','표','훅','글'].includes(stripped)) word = stripped
    const key = word.toLowerCase()
    if (omit.has(key) || ignore.test(word) || word.length > 15 || /(?:했는데|라면|하는|해줘|같은|있는|합니다|있음|가능한|싶은|보이는|같은데|하면|싶다|지만|니까|하고자|가지고|합니다|주세요)$/u.test(word)) continue
    if (word.length < 2 && !names.has(key) && !['앱', '탭', '훅', '웹', '글', '창', '표', '맵', '봇', '컷'].includes(word)) continue
    const topic = names.get(key) || word
    if (!topics.some(w => w.toLowerCase() === topic.toLowerCase())) topics.push(topic)
  }
  if (!topics.length) return ''
  // A project prefix is less useful than the object and action when space is tight.
  if (action && topics.length > 2 && ['Herdr', 'Codex', 'Claude', 'ide-mod', 'agy', '영문'].includes(topics[0])) topics.shift()
  const selected = topics.slice(0, action ? 2 : 3)
  if (action && !selected.includes(action)) selected.push(action)
  return selected.join(' ')
}

// A separate metadata token leaves labels, resume commands, status and worker links untouched.
export function titleArgs(agent, pane, session, text) {
  if (!/^(?:w[0-9A-HJKMNP-TV-Z]+:)?p[0-9A-HJKMNP-TV-Z]+$/u.test(pane || '') ||
      !/^[a-zA-Z0-9_-]{1,128}$/u.test(session || '')) return
  const title = taskTitle(text)
  if (!title) return
  return ['pane', 'report-metadata', pane, '--source', 'ide-mod:title', '--ttl-ms', '21600000',
    '--token', 'ide_agent=' + agent, '--token', 'ide_session=' + session.slice(-12), '--token', 'ide_task=' + title]
}
