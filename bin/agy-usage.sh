#!/bin/sh
# Antigravity 사용 한도: 대화형 agy의 상태줄(bin/agy-statusline.mjs)이 ~/.cache/ide-mod/agy-usage.tsv 에
# 남긴 값(탭으로 나눈 줄들)을 찍는다.
#   sh bin/agy-usage.sh
#
# agy를 띄우지 않는다. 예전에는 `agy -p=/usage`(비대화형)로 물었는데, 비대화형 실행은 계정이
# 막힐 우려가 있어 뺐다 (2026-11-23). agy는 허더 패인에서 대화형으로만 쓴다.
# 하루 넘게 agy를 안 써서 값이 낡았으면 아무것도 찍지 않는다 (띠에서 그 묶음이 빠진다).
max_age=86400
dir="${XDG_CACHE_HOME:-$HOME/.cache}/ide-mod"
cache="$dir/agy-usage.tsv"
mkdir -p "$dir" 2>/dev/null || exit 1

now=$(date +%s)
mtime() { stat -f %m "$1" 2>/dev/null || stat -c %Y "$1" 2>/dev/null || echo 0; }
age() { [ -e "$1" ] && echo $((now - $(mtime "$1"))) || echo 999999; }

[ -s "$cache" ] && [ "$(age "$cache")" -lt "$max_age" ] && cat "$cache" && exit 0
exit 75
