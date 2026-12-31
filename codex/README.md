# Codex CLI에서 핸드오프와 워커 트리 보기

## 설치

```sh
node ~/ide-mod/codex/install.mjs
```

허더 패인에서 `codex --no-daemon`으로 시작한 뒤 `/hooks`에서 ide-mod 훅을 검토하고 신뢰하세요. 이 실행 옵션은 패인마다 별도의 Codex 프로세스를 사용해요. 공유 데몬에서는 셸과 훅이 다른 패인의 `HERDR_PANE_ID`를 물려받을 수 있어요. 훅을 처음 신뢰한 뒤 새 턴에서 사용할 수 있어요.

설치에는 Node.js와 Python 3의 TOML 파서(`tomllib` 또는 pip에 포함된 `tomli`)가 필요해요. 설치기가 기존 훅에 항목을 추가하고 두 스킬을 이 저장소에 연결하므로 사용 중에는 저장소를 같은 위치에 두세요. 설정을 바꿀 때마다 원래 파일 옆에 `.ide-mod-*.bak` 백업을 만들어요.

| 하려는 일 | 명령 |
| --- | --- |
| 변경할 파일을 먼저 확인해요 | `node ~/ide-mod/codex/install.mjs --dry-run` |
| 다른 Codex 홈에 설치해요 | `node ~/ide-mod/codex/install.mjs --codex-home /경로/홈` |
| 제거해요 | `node ~/ide-mod/codex/install.mjs --uninstall` |

별도 홈에서 제거할 때도 같은 `--codex-home`을 지정하세요. 제거하면 ide-mod 훅과 두 스킬 링크를 지우고 기존 notify 명령을 다시 맨 앞으로 돌려요.

## 세션을 넘기거나 이어서 열어요

Codex에 `$ide-mod-handoff`를 입력하세요. 첫 줄에 현재 대화 기록의 절대 경로가 나오고, 둘째 줄에 이어서 열 명령이 나와요. 다른 터미널에서 둘째 줄을 실행하면 같은 대화를 열어요. 사용자 지정 홈으로 시작했다면 재개 명령에 그 경로도 들어가요.

셸에서 직접 확인하거나 JSON으로 받을 수도 있어요.

```sh
node ~/ide-mod/bin/codex-handoff.mjs
node ~/ide-mod/bin/codex-handoff.mjs --json
```

허더에서는 현재 패인의 `agent_session.value`를 확인해요. 셸에서 허더 소켓 접근이 거부되면 같은 세션·패인의 훅이 확인해 둔 ID를 사용해요. 허더 밖에서는 `CODEX_THREAD_ID` 또는 `CODEX_SESSION_ID`를 사용해요. ID가 충돌하거나 해당 rollout 파일을 하나로 특정할 수 없으면 오류와 종료 코드 1을 반환해요.

상태줄에는 `/statusline`에서 세션 ID 항목을 추가하세요. 현재 세션에서 ID만 표시하려면 `/statusline thread-id`를 입력하세요. 전체 파일 경로와 재개 명령은 핸드오프 스킬에서 함께 볼 수 있어요.

## 패인에 일을 맡겨요

작업반장 Codex가 셸로 `herdr pane send-text <패인> <글>` 또는 `herdr pane run <패인> <명령>`을 실행하면 훅이 공용 워커 기록에 인계를 남겨요. 작업반장과 워커는 같은 기록 폴더를 사용해야 해요. 두 패인 모두 시험 폴더를 쓰려면 Codex를 시작하기 전에 같은 `IDE_MOD_WORKERS_DIR`를 지정하세요.

받는 Codex가 120초 안에 턴을 시작하면 워커 트리에 ‘일하는 중’이 떠요. 권한 확인을 기다리면 ‘확인 대기’, 끝나면 마지막 답 첫 줄의 요약과 함께 ‘끝남’이 떠요. 붙여넣은 글이 입력창에 남아 있으면 Enter를 누르세요. 작업반장 Codex에 `$ide-mod-workers`를 입력하면 `workers.mjs tree --mine`의 현재 결과를 볼 수 있어요. 공용 기록은 패인과 인계 시각을 사용하므로 아직 접수하지 않은 인계가 있으면 그다음 입력을 워커 턴으로 처리해요.

워커 턴의 완료 이벤트는 외부 notify 명령에 전달하지 않아요. 사람 턴은 기존 notify 프로그램에 원래 인자와 JSON을 그대로 넘겨요. 기존 notify가 없으면 래퍼도 설치하지 않아요. 터미널 자체의 벨·배너는 Codex의 별도 `tui.notifications` 설정을 따라요.

Codex CLI 0.171.0 및 Herdr 0.9.5에서 확인했어요. [Codex 훅](https://learn.chatgpt.com/docs/hooks) · [알림 설정](https://learn.chatgpt.com/docs/config-file/config-advanced#notifications) · [상태줄 명령](https://learn.chatgpt.com/docs/developer-commands?surface=cli) · [스킬](https://learn.chatgpt.com/docs/build-skills)

## 쉬는 세션의 캐시를 데워요

`bin/cache-tick.mjs`는 허더 패인에 떠 있는 Codex 세션의 캐시 상태를 적고, **직접 켠 세션만** 캐시가 사라지기 전에 한 번 읽어요. 기본은 꺼짐이고 「전부 켜기」로도 켜지지 않아요. Codex 캐시는 데우지 않아도 2시간쯤 남기 때문이에요(이 맥의 기록으로 잰 추정값).

- 쉰 지 85분이 되면 `codex exec fork <ID> --ephemeral`로 대화를 한 번 읽어요. 원래 대화와 세션 목록에는 아무것도 남지 않아요. 읽기 전용 샌드박스로 돌고 훅·MCP·알림을 꺼요.
- 쉬는 동안 3번, 4시간 30분까지만 보내요. 대화가 2만 토큰 미만이거나, 일하는 중이거나, 사용 한도가 95%를 넘었거나 한도를 읽지 못하면 보내지 않아요.
- 캐시에 닿지 않으면 멈추고 까닭을 적어요. 껐다가 다시 켜면 한 번 더 해 봐요.

늘 떠 있는 프로그램이 아니에요. 누가 1분마다 불러 줘야 돌아요. 파일도 요청도 없이 상태만 보려면 `node ~/ide-mod/bin/cache-tick.mjs --dry-run`을 실행하세요. Codex CLI 0.180.0-alpha.5.1에서 확인했어요.
