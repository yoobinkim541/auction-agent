#!/usr/bin/env bash
# 저녁 2차 결과 수집 — 당일 오후 기일의 낙찰/유찰 결과를 같은 날 포착(collect:results 1차 활성 + 2차 소급).
#   pgj15A 소급이 있어 타이밍은 비필수지만, 같은 날 한 번 더 돌려 대시보드·학습 데이터를 더 신선하게 유지.
#   (06:00 daily-parse 와 별개. 2차 소급은 '6일 내 재수집 스킵' 가드로 저녁엔 대부분 스킵 → 중복 부하↓.)
cd /home/ubuntu/projects/gyeongmae-agent || exit 1
export PATH="/home/ubuntu/.local/bin:$PATH"
NOTIFY="scripts/notify-telegram.sh"   # 경매 전용 봇
# 저녁 배치는 당일 결과 신선도용이다. evening 프로파일은 1차/2차를 bounded로 줄이고 3차 Phase2 미매칭 백필은 별도 retry worker/아침 배치로 넘긴다.
export COLLECT_RESULTS_PROFILE="${COLLECT_RESULTS_PROFILE:-evening}"
export COURT_REQ_TIMEOUT_MS="${COURT_REQ_TIMEOUT_MS:-8000}"
echo "[$(date '+%F %T')] === evening collect start ==="
npm run collect:results
rc=$?
echo "[$(date '+%F %T')] === evening collect done (rc=$rc) ==="

# 사건 문건·송달 내역(유치권 신고·공유자 우선매수 등) — 하루 상한 CASE_DOCS_LIMIT(기본 120건). docs/crawl-proxy.md §6.
#   결과 수집 뒤에 순차로 돌려 법원경매정보 호출이 겹치지 않게 하고, 새 신호는 바로 아래 관심물건 알림에 실린다.
npm run collect:docs
echo "[$(date '+%F %T')] === case docs done (rc=$?) ==="

# 관심물건(★) 변동 알림(발품절감 ②·⑤) — 당일 기일 결과(유찰/매각) 반영 직후가 가장 신선. 변동 시에만 발송.
WATCH=$(npm run --silent watch:favs 2>/dev/null)
if [ -n "$WATCH" ]; then
  bash "$NOTIFY" "관심물건 변동" "완료" "${WATCH}" 2>/dev/null || true
fi

# 경매 예정 사건(배당요구종기 공고) — 요청 상한 UPCOMING_REQUEST_LIMIT(기본 60건), 법원마다 7일에 한 번. docs/crawl-proxy.md §7.
#   문건 수집 뒤에 순차로 돌려 법원경매정보 호출이 겹치지 않게 한다. 관심 지역·관심물건 근처의 새 사건만 알린다.
npm run collect:upcoming
echo "[$(date '+%F %T')] === upcoming cases done (rc=$?) ==="
UPCOMING=$(npm run --silent watch:upcoming 2>/dev/null)
if [ -n "$UPCOMING" ]; then
  bash "$NOTIFY" "경매 예정 신규 접수" "완료" "${UPCOMING}" 2>/dev/null || true
fi

# 정비구역 표시(R6) — 법원경매정보가 아니라 VWorld(하루 ZONE_LOOKUP_LIMIT, 기본 1,500건)와 서울 정보몽땅(7일에 요청 1건)을 부른다.
npm run collect:zones
echo "[$(date '+%F %T')] === zones done (rc=$?) ==="

# D-1 입찰 준비 패키지(발품절감 ③) — 내일 기일 매물의 보증금·법원·딥링크·준비물. 대상 있을 때만 발송.
PREP=$(npm run --silent bid:prep 2>/dev/null)
if [ -n "$PREP" ]; then
  bash "$NOTIFY" "내일 입찰 준비" "완료" "${PREP}" 2>/dev/null || true
fi
