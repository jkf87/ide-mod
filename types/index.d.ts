export type ViewMode = 'code' | 'rendered'

/** 이번 세션에 사람이 보낸 요청 하나 */
export type SysStat = {
  at: number
  memTotal: number
  memUsed: number
  /** 1 정상, 2 경고, 4 위험 (macOS 메모리 압력) */
  pressure: number
  swapUsed: number
  diskTotal: number
  diskFree: number
  /** 메모리를 많이 쓰는 앱 (이름별로 합침) */
  top: { name: string; bytes: number }[]
}

/** 사용 한도 창 하나: 쓴 비율(0~100)과 리셋 시각(ms) */
export type LimitWindow = { label: string; pct: number; resetsAt?: number }

export type LimitsSnapshot = {
  /** Claude: 5시간·주간·모델별 주간, 컨텍스트 사용률 */
  claude: LimitWindow[]
  context?: number
  codex: LimitWindow[]
  /** Antigravity: Gemini·Claude·GPT 각각 5시간·주간 */
  agy: { group: string; windows: LimitWindow[] }[]
  /** 각 출처를 마지막으로 받은 시각, 받지 못한 이유 */
  at: { claude?: number; codex?: number; agy?: number }
  errors: { claude?: string; codex?: string; agy?: string }
}

/** 이 세션의 메인 에이전트가 받은 마지막 응답: 컨텍스트, 프롬프트 캐시 적중, 생성 속도 */
export type SessionPerf = {
  /** 컨텍스트 창 사용률(0~100)과 토큰 수, 창 크기 */
  context?: number
  contextTokens?: number
  window?: number
  /** 마지막 응답의 입력 중 캐시에서 읽은 비율(0~100) */
  cacheHit?: number
  /** 이 세션 메인 응답을 모두 더한 캐시 적중률(0~100)과 그 재료 */
  sessionHit?: number
  readTokens: number
  inputTokens: number
  /** 마지막 응답의 출력 속도(토큰/초)와 첫 조각까지 걸린 시간 */
  tokPerSec?: number
  firstMs?: number
  outputTokens?: number
  /** 마지막 메인 응답이 끝난 시각 ($.clock.now) */
  at?: number
  /** 캐시 유지: 알아낸 캐시 수명(ms), 마지막으로 유지 요청을 보낸 시각과 횟수, 그때 캐시에서 읽은 토큰 */
  ttlMs?: number
  keptAt?: number
  pings?: number
  keptRead?: number
  /** 띠의 남은 시간을 다시 그리게 하는 분 단위 시계 */
  minute?: number
}

/** bin/herdr-panes.mjs list --json 의 패인 하나 */
export type HerdrPane = {
  pane_id: string
  tab_id: string
  /** 탭 번호와 이름 ("30 허더") */
  tab_name?: string
  name: string
  agent: string
  /** idle | working | done | unknown */
  status: string
  cwd: string
  /** 이 세션이 도는 패인 */
  self: boolean
  lastAsk: string
  lastAnswer: string
}

export type PeerRow = {
  name: string
  ref: string
  status: string
  detail: string
}

/** 다른 사람이 같은 코드를 찾아가는 데 필요한 git 위치 */
export type GitInfo = {
  /** 저장소 최상위 폴더 이름 */
  name: string
  /** 원격 주소; 계정·토큰은 뺀다 */
  remote?: string
  branch: string
  head: string
  /** 원격에 올리지 않은 커밋 수; 원격 브랜치가 없으면 없음 */
  unpushed?: number
  /** 최근 커밋 "해시 제목" (최신부터) */
  recent: string[]
  /** 커밋하지 않은 변경 파일 (최대 30개); 내용은 넘기지 않는다 */
  dirty: string[]
}

/** 다른 사람에게 넘기는 핸드오프: Artifact 페이지와 handoff.json 에 그대로 실린다 */
export type ShareDoc = {
  format: 'ide-mod/handoff@1'
  title: string
  /** 대화를 보고 쓴 인수인계서 (마크다운, 비밀을 가린 뒤) */
  note: string
  memo: string
  git?: GitInfo
  createdAt: number
}

export type ShareState = {
  phase: 'idle' | 'writing' | 'ready' | 'publishing' | 'published' | 'error'
  doc?: ShareDoc
  url?: string
  error?: string
  at?: number
}

export type RequestItem = {
  n: number
  text: string
  at: number
  status: 'running' | 'done' | 'stopped'
  /** 이 요청을 처리한 턴 */
  turnId?: string
  /** Claude 답의 첫 줄 */
  answer: string
  endedAt?: number
  /** 같은 폴더의 지난 세션에서 온 요청이면 그 세션 ID 앞 8자 */
  from?: string
  /** 에이전트가 적은 예상 소요시간(분), 마지막으로 적은 값 */
  estimate?: number
}

export type GateCheck = { label: string; count: number; limit: number; isHard: boolean }

/** 한국어 문체 게이트 결과 (noslop-ko grep 게이트와 같은 기준) */
export type GateResult = {
  path: string
  verdict: 'pass' | 'warn' | 'stop'
  violations: number
  checks: GateCheck[]
  examples: string[]
  sentences: number
  longRuns: number
  at: number
}

/** 강의 모드 자막 */
export type Caption = { text: string; prev: string; step: number; startedAt: number }

declare module 'claude-code' {
  interface PluginState {
    'ide-mod': {
      // ── 탐색기 ──
      /** 트리의 뿌리 폴더(절대 경로); 빈 문자열이면 작업 폴더 */
      root: string
      /** 펼친 폴더들(절대 경로) */
      expanded: string[]
      /** 탭으로 열어 둔 파일들, 연 순서대로 */
      tabs: string[]
      /** 지금 보이는 탭; 빈 문자열이면 없음 */
      active: string
      /** 트리 창이 보여주는 첫 줄 */
      treeOffset: number
      /** 파일마다 보던 첫 줄 */
      offsets: Record<string, number>
      /** 마크다운을 렌더링할지 원문 코드로 볼지 */
      mode: ViewMode
      /** 새로고침 때 올리는 값; 트리·파일을 다시 읽게 한다 */
      rev: number
      /** 이번 세션에 Claude가 고친 파일들 */
      touched: string[]
      /** 트리를 접었는지 (좁은 화면에서는 파일만 보기) */
      isTreeHidden: boolean
      /** 트리에서 마지막으로 누른 폴더 (f가 Finder로 여는 곳); 파일을 누르면 비운다 */
      pickedDir: string

      // ── 이 세션 ──
      /** 예상 소요시간·자막의 경과 시간을 다시 그리게 하는 시계 (메인이 일하는 동안 5초마다) */
      tick: number
      /** 입력창 위 띠 맨 아래 핸드오프 줄(대화 기록 주소 + 복사)을 그릴지 (/ide addr on|off) */
      isHandoffLineOn: boolean
      /** 핸드오프 화면: false면 주소만, true면 보낼 세션 목록·핸드오프 글까지 (m으로 바꾼다) */
      isHandoffDetail: boolean
      /** 내가 일을 맡긴 워커 트리 (bin/workers.mjs tree 의 views[0]); 워커가 없으면 rows가 비어 있다 */
      workerTree: { rows: { prefix: string; mark: string; rest: string; state: string; pane_id: string; tab_id: string; name: string; agent?: string }[]; counts: { total: number; busy: number; ask: number; done: number } }
      /** 입력창 위 띠에 워커 트리를 그릴지 (/panes tree on|off) */
      isWorkerTreeOn: boolean

      // ── 허더 세션 (/panes) ──
      /** 받은 패인 목록과 그때 범위(all이면 모든 탭), 받은 시각, 못 받은 이유 */
      panes: { list: HerdrPane[]; isAll: boolean; at: number; error?: string; isLoading?: boolean; bossOf?: Record<string, string> }
      /** 닫으려고 고른 패인 ID들 */
      panesPicked: string[]
      /** [고른 것 닫기]를 한 번 누른 시각 (5초 안에 한 번 더 누르면 닫는다); null이면 아님 */
      panesArmedAt: number | null
      /** 마지막 닫기 결과 줄들 */
      panesResult: string[]

      // ── 요청 기록 ──
      /** 왼쪽 칸: 파일 트리 또는 요청 기록 */
      leftMode: 'files' | 'requests' | 'handoff' | 'panes'
      requests: RequestItem[]
      /** 같은 폴더에서 연 지난 세션들의 요청 (오래된 것부터, n은 음수) */
      pastRequests: RequestItem[]
      /** 오른쪽에 펼친 요청 번호; 0이면 가장 최근 */
      selectedRequest: number
      requestOffset: number
      /** 오른쪽: all 이번 세션 요청 전부를 이어서, one 고른 요청 하나 */
      requestView: 'all' | 'one'
      /** 요청 기록 범위: all = 같은 폴더의 지난 세션·agy·Codex까지, session = 이 세션만 */
      requestScope: 'all' | 'session'

      // ── 알림 소리 ──
      /** voice 이 세션이 끝나면 소리 + "세션 이름. 답 요약" 읽기(30초 넘은 턴), sound 이 PC 세션이 전부 끝났을 때만 소리, off 끔 */
      alert: 'voice' | 'sound' | 'off'
      /** 메인 에이전트가 백그라운드로 돌려 둔 명령·워크플로 (작업 ID → 시작 시각); 남아 있으면 "끝남" 소리를 미룬다 */
      bgWork: Record<string, number>

      // ── 세션 길이 ──
      sessionLengthConfig: { on: boolean; threshold: number }
      sessionContextTokens: number
      sessionLengthNotified: number | null

      // ── 예상 소요시간 ──
      /** 요청마다 에이전트가 첫 줄에 예상 소요시간을 적게 할지 */
      isEstimateOn: boolean
      /** 지금 도는 요청의 예상: 적은 값(분), 다시 적으라고 한 횟수, 넘겼다고 알린 예상 */
      estimateRun: { minutes?: number; reminded: number; overFor?: number } | null
      /** 사람 요청 턴의 시계: 사람 기다린 시간은 pausedMs로 뺀다 */
      turnClock: { turnId: string; startAt: number; pausedMs: number } | null

      // ── 시스템 상태 ──
      /** 메모리·스왑·디스크 (보드가 떠 있을 때 10초마다) */
      sys: SysStat | null
      /** 메모리를 많이 쓰는 앱 줄을 펼쳤는지 */
      showProcs: boolean

      // ── 사용 한도 띠 (입력창 위) ──
      limits: LimitsSnapshot
      /** full: 출처마다 한 줄, compact: 한 줄, off: 숨김 */
      /** line 한 줄(도트 게이지), rows 출처마다 한 줄, off; 예전 값 full·compact도 읽는다 */
      limitsLayout: string
      perf: SessionPerf

      // ── 자동으로 열기 ──
      /** 이 세션에서 IDE 창을 저절로 한 번 열었는지 (/reload-plugins 뒤에 다시 열지 않게) */
      autoOpened: boolean

      // ── 핸드오프 ──
      /** ListAgents로 받은 다른 세션들 (핸드오프 화면을 열 때·r로 새로 받음) */
      peers: PeerRow[]
      /** 이 세션이 다른 세션에 불리는 이름 */
      selfName: string
      /** 알림에 적을 이름을 ListAgents로 마지막에 받은 시각 (30초마다 다시 받아 /rename 을 따라간다) */
      selfNameAt: number | null
      /** 허더 안에서 돌 때 허더 패널·탭 이름 (알림에서 Claude 세션 이름보다 먼저) */
      herdrName: string
      /** 마지막으로 보낸 핸드오프 결과 */
      handoffSent: { to: string; at: number; ok: boolean; reason?: string } | null
      /** 핸드오프 화면 오른쪽: local 이 PC의 다른 세션에게, share 다른 사람에게(Artifact) */
      handoffView: 'local' | 'share'
      /** 다른 사람에게 넘길 인수인계서와 게시 상태 */
      share: ShareState

      // ── HWP 뷰어 ──
      /** doc: 쪽을 글자 격자로(기본), image: rhwp가 그린 쪽 그림 */
      hwpView: 'doc' | 'image'
      hwpPages: Record<string, number>

      // ── 강의 모드·문체 게이트 ──
      isLecture: boolean
      caption: Caption
      gate: GateResult | null
      isGateOn: boolean
      isGateOpen: boolean

      // ── 작업 진행 (창 맨 아래) ──
      /** Claude가 TaskCreate·TaskUpdate·TodoWrite로 적은 할 일 */
      tasks: { id: string; subject: string; status: 'pending' | 'in_progress' | 'completed' }[]
    }
  }
}
