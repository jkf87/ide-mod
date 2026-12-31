# agy에서 대화 넘기기와 워커 보기

Antigravity CLI 1.5.14에서 확인했어요. 저장소를 내려받은 뒤 설치하고 agy를 새로 열어요.

```sh
node ~/ide-mod/agy/install.mjs
```

## 현재 대화 넘기기

상태줄의 **핸드오프**에 지금 대화의 기록 파일이 나와요. 기록이 아직 없으면 같은 대화를 여는 `agy --conversation <ID>`가 나와요. 첫 입력 전에는 세션 ID가 비어 있어요. 좁은 패인에서는 경로를 `…`로 줄이고, ID 한 개도 들어가지 않으면 다음 줄에 이어서 표시해요.

전체 주소를 복사하려면 **현재 agy의 셸**에서 첫 번째 명령을 실행해요. 첫 줄에 주소만 출력해요. 두 번째 명령은 파일 주소와 재개 명령을 한 줄 JSON으로 출력해요.

```sh
node ~/ide-mod/bin/agy-handoff.mjs
node ~/ide-mod/bin/agy-handoff.mjs --json
```

셸에서는 agy가 설정한 `ANTIGRAVITY_CONVERSATION_ID`를 사용해요. 상태줄이나 훅의 JSON을 표준 입력으로 넘길 수도 있어요. ID를 확인할 수 없으면 종료 코드 1과 함께 표준 오류에 이유를 표시해요.

## Herdr에서 일 맡기기

작업반장 agy가 셸에서 `herdr pane run <패인> '<요청>'`을 실행하면 성공한 전달을 기록해요. `herdr pane send-text`는 글만 입력하므로 상대 패인에서 Enter까지 입력해야 턴이 시작돼요. agy 워커가 일을 맡으면 일하는 중, 도구 승인을 기다리면 확인 대기, 답하면 끝남과 답변 첫 줄이 표시돼요.

작업반장 패인에서 **`/workers`**를 입력하면 워커 트리가 나와요. 상태줄의 `워커 1 · 일하는 중 0`은 최근 6시간의 직속 워커 기록에서 계산해요. 여기서 일하는 중에는 방금 보낸 요청도 포함돼요. 패인의 실제 열림·닫힘까지 확인하려면 트리를 열어요. agy가 Herdr 소켓 사용 권한을 물으면 실행할 명령과 대상 패인을 확인해요.

공용 기록은 작업반장이 보낸 뒤 120초 안에 시작한 첫 턴을 맡은 일로 처리해요. 패인에 보낸 글과 직접 입력한 글이 동시에 대기하면 입력 출처를 구별할 수 없어요. 권한 대기 감지에는 ide-mod 상태줄이 필요해요.

## 설치 확인과 제거

```sh
node ~/ide-mod/agy/install.mjs --dry-run
node ~/ide-mod/agy/install.mjs --uninstall
```

설치기는 `~/.gemini/config/hooks.json`에 `ide-mod-workers` 그룹을 추가하고 `skills/workers/SKILL.md`를 설치해요. 상태줄은 `~/.gemini/antigravity-cli/settings.json`에서 설정해요. 기존에 사용 중인 다른 상태줄 명령이 있으면 두 출력을 함께 표시해요. 변경할 기존 파일의 사본은 설정 폴더의 `.ide-mod-agy-backup-*`에 남겨요. 제거할 때는 설치 기록을 사용해 기존 상태줄 설정을 복원해요.

임시 프로젝트에서 시험하려면 그 프로젝트의 `.agents` 폴더를 지정해요. 별도로 지정한 폴더에는 훅과 스킬, 시험용 `settings.json`이 함께 들어가요. 시험 세션에서만 이 설정을 적용하려면 해당 프로젝트에서 실행해요.

```sh
node ~/ide-mod/agy/install.mjs --config-dir "$PWD/.agents"
IDE_MOD_WORKERS_DIR="$PWD/.test-workers" agy --settings "$PWD/.agents/settings.json"
```

훅과 상태줄이 받는 필드는 Google 문서에서 확인할 수 있어요. [훅 입력](https://antigravity.google/docs/hooks) · [상태줄 입력](https://antigravity.google/docs/cli/statusline/)

## 캐시는 상태만 보여요

agy 대화는 캐시를 데우지 않아요. 대화를 복사해(ACP `session/fork`) 보내 봤더니 원본의 캐시가 살아 있어도 0토큰을 읽었어요(agy 1.6.7, `gemini-4-neon-high`, 2번 가운데 2번). 시스템 프롬프트 앞쪽에 적히는 대화 번호가 복사하면 바뀌어서 그런 것으로 보여요(기록으로 본 추정). `bin/cache-tick.mjs`는 모델 이름, 대화 토큰 수, 캐시가 사라질 추정 시각만 적어요. 시간은 마지막 응답의 모델로 정해요.

| 모델 | 추정 시간 | 잰 값 (쉰 뒤에도 캐시가 남은 건 / 전체) |
|---|---|---|
| `gemini-4-neon*` | 20분 | 6~10분 31/32, 10~20분 20/22, 20~40분 6/14 (agy 저장소 이슈 2712) |
| `gemini-helium*` | 5분 | 4~6분 3/10, 6분 넘음 0/47 (이슈 2712) |
| `claude-*` | 5분 | 5분 안 40/40, 5~30분 0/15 (이슈 1678 댓글) |
| 그 밖 | 모름 | 잰 값이 없어요 |
