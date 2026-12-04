#!/usr/bin/env bash
# 로드맵 단계를 Antigravity CLI(agy)에게 채점시킨다. 결과는 docs/superpowers/reviews/<stage>-<n>.md.
# 사용: scripts/review-stage.sh R2 <base-commit> "<spec 경로> <plan 경로> [추가 안내]"
set -euo pipefail
cd "$(dirname "$0")/.."

stage="$1"; base="$2"; brief="$3"
dir=docs/superpowers/reviews
n=$(( $(find "$dir" -name "$stage-*.md" | wc -l) + 1 ))
out="$dir/$stage-$n.md"

prompt="너는 이 저장소의 엄격한 코드 리뷰어다. $dir/RUBRIC.md 를 먼저 읽고 그 규칙과 출력 형식을 그대로 따른다.
대상 단계: $stage
문서와 안내: $brief
변경 범위: git diff $base..HEAD (git log --oneline $base..HEAD 로 커밋을 본다). 변경된 파일은 전체를 읽고, 호출하는 쪽·불리는 쪽도 필요한 만큼 읽는다.
이전 리뷰가 $dir/$stage-*.md 에 있으면 읽고, 고쳐졌는지 확인한다. 고쳐진 지적을 되풀이하지 않는다.
파일을 수정하지 않는다."

agy -p "$prompt" --mode plan --model gemini-4-neon-high --print-timeout 1500s > "$out"
echo "$out"
