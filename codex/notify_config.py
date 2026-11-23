"""Insert/remove our argv prefix in the root notify array, preserving TOML text."""
import json
import re
import sys

try:
    import tomllib
except ImportError:
    from pip._vendor import tomli as tomllib

action, node, script = sys.argv[1:]
text = sys.stdin.buffer.read().decode()
config = tomllib.loads(text)
old = config.get("notify", [])
if not isinstance(old, list) or not all(isinstance(s, str) for s in old):
    sys.exit("notify 설정에는 문자열 배열이 필요해요.")
if config.get("features", {}).get("hooks") is False:
    print("features.hooks = false 설정이 있어요. 훅을 쓰려면 활성화하세요.", file=sys.stderr)

prefix = [node, script, "--ide-mod-notify-v1"]
installed = len(old) >= 3 and old[1:3] == prefix[1:]
if len(old) >= 3 and old[2] == prefix[2] and not installed:
    sys.exit("다른 경로에서 설치한 ide-mod notify가 있어요. 기존 설치로 먼저 제거하세요.")
needs_edit = installed if action == "uninstall" else not installed
if old and needs_edit:
    encoded = ", ".join(json.dumps(s, ensure_ascii=False) for s in prefix) + ", "
    wanted = old[3:] if installed else prefix + old
    expected = {**config, "notify": wanted}
    # The same text can occur in a table or a multiline string. Validate the
    # whole parsed document for each candidate before returning any edit.
    for m in re.finditer(r'''(?m)^[ \t]*(?:notify|"notify"|'notify')[ \t]*=[ \t]*\[''', text):
        pos = m.end()
        tail = text[pos:]
        if installed:
            # A TOML formatter may have reflowed or requoted our three args.
            for comma in re.finditer(",", tail):
                end = comma.end()
                try:
                    items = tomllib.loads("args = [" + tail[:end] + "]")["args"]
                except ValueError:
                    continue
                if items == old[:3]:
                    tail = tail[end:]
                    if tail.startswith(" "):
                        tail = tail[1:]
                    break
                if len(items) >= 3:
                    break
            else:
                continue
            changed = text[:pos] + tail
        else:
            changed = text[:pos] + encoded + tail
        try:
            matches = tomllib.loads(changed) == expected
        except ValueError:
            matches = False
        if matches:
            text = changed
            break
    else:
        sys.exit("notify 배열의 위치나 래퍼 표기를 확인할 수 없어 설정을 보존했어요.")
sys.stdout.buffer.write(text.encode())
