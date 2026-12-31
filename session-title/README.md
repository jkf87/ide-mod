# Herdr 작업 제목

사용자가 새 요청을 보내면 훅이 대상과 동작을 최대 세 단어로 줄입니다. 같은 동작에는 같은 용어를 씁니다. 예를 들어 '버그 고쳐줘'와 '에러를 해결해줘'는 모두 '오류 수정'으로 표시합니다. [ASD-STE100](https://asd-ste100.org/about.html)의 일관된 용어 사용 원칙을 한국어에 적용합니다.

| 실행 환경 | 적용 방법 |
|---|---|
| Claude Code, 같은 플러그인을 쓰는 Claude-GLM | ide-mod 0.31.0의 `prompt.submit`이 제목을 전송합니다. |
| Codex | [기존 브리지](../codex/README.md)의 `UserPromptSubmit`을 사용합니다. 패널과 세션이 일치해야 합니다. |
| Antigravity CLI | 저장소 루트에서 `agy plugin install "$PWD/session-title"`을 실행합니다. `agy plugin list --json`에서 `ide-mod-session-title`과 `UserPromptSubmit`을 확인합니다. 기존 워커 훅과 상태줄 설정을 그대로 유지합니다. |

새 세션에 적용합니다. 원격 기기는 에이전트를 실행하는 곳에 같은 훅이 있어야 합니다. 해당 기기에서 Herdr가 전달하는 `HERDR_PANE_ID`와 `HERDR_BIN_PATH`를 사용합니다. 에이전트가 실행되는 셸에 `HERDR_MAP_TITLES=0`을 설정하면 이후 제목 전송을 끕니다. agy에서 제목 플러그인만 끄려면 `agy plugin disable ide-mod-session-title`을 실행합니다.

`herdr pane report-metadata`로 표시용 토큰 `ide_task`, `ide_agent`, `ide_session`(세션 ID 끝 12자)을 보냅니다. 유효 시간은 6시간입니다. 원래 패널 이름, 상태, 재시작 정보와 워커 기록은 유지합니다. 제목은 Herdr 조회 권한이 있는 사람에게 보입니다. 민감한 키워드가 있는 줄, 경로, 이메일과 코드 블록은 건너뜁니다. 모든 개인정보를 식별할 수는 없습니다. 제목 훅은 입력 원문을 파일로 저장하지 않습니다.

별도 모델은 호출하지 않습니다. 짧은 명사구와 동작을 고르는 규칙이므로 복잡한 지시는 첫 과제 위주로 표시될 수 있습니다. 제목이 비어 있으면 기존 정보를 표시합니다. 제목은 세션 종료 근거로 쓰지 않습니다.
