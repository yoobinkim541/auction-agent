# Case Documents & Deliveries Design (R4)

로드맵: `docs/superpowers/specs/2026-12-04-free-parity-roadmap-design.md` R4.

## Goal

법원 사건의 문건 접수·송달 내역을 모아, 입찰자가 놓치기 쉬운 사건 진행 신호(유치권 신고, 공유자 우선매수 신고,
농지취득자격증명, 집행정지·취하, 매각 이의, 기일 연기, 대금 미납 뒤 재매각)를 매물 상세에 보여 주고, 관심 물건에 새 신호가
생기면 알린다.

## Scope

- 포함: 법원경매정보 문건·송달 수집(배치), 제목 기반 신호 분류, 상세 화면 구역, 관심 물건 알림, 재매각·대금 미납 이력 표시.
- 제외: 문건 원문(법원이 제공하지 않음), 신고의 인용·기각 판단, 사용자가 누를 때 법원을 호출하는 즉시 조회,
  신호를 추천·정밀 평가·ML·권리분석 점수에 반영하는 일.

## Source (2026-12-04 실측)

- `POST https://www.courtauction.go.kr/pgj/pgj15A/selectDlvrOfdocDtsDtl.on`
- 본문 `{"dma_srchDlvrOfdocDts":{"cortOfcCd":"<법원코드>","csNo":"<내부 14자리>","srchFlag":"F"}}`
- 사건번호는 내부 형식만 받는다: `2026타경50708` → `2026` + `0130` + 6자리(`050708`). 사람이 읽는 형식은 HTTP 500.
- 응답 `data`: `ipcheck`, `dlt_ofdocDtsLst[{ofdocRcptYmd, rcptDts, rcptRslt}]`(문건),
  `dlt_dlvrDtsLst[{dlvrbkRegYmd, dlvrDts, lastDlvrblRchYmd}]`(송달). 이름은 법원이 가려서 준다(김OO).
- 사건 10건으로 확인. 대금 미납은 문건에 없고 기일 결과에 있다(아래).

## Call Budget

`docs/crawl-proxy.md` §6. 사건당 1요청, 하루 기본 120건(상한 400건), 요청 간격 2.5~4초, 20:00 배치에서 결과 수집 뒤 순차 실행.
`ipcheck=false` 1회 또는 연속 실패 5건이면 멈춘다. 진행 중 사건 약 9천 건 전부를 보지 않는다.

우선순위(`scripts/collect-case-docs.ts`):

1. 관심 표시(★) 또는 검토·임장·입찰검토로 결정한 물건의 사건 — 20시간마다.
2. 정밀 평가가 추천·조건부인 물건의 사건 — 3일마다, 매각기일 3일 전부터는 20시간마다.
3. 매각기일이 14일 안인 사건 — 7일마다.

같은 단계 안에서는 한 번도 수집하지 않은 사건, 그다음 기일이 가까운 사건 순이다.

## Data

- `gm_case_events(court, case_no, kind, event_date, body, seq, result, signal, notified, first_seen_at)`.
  유일키 `(court, case_no, kind, event_date, body, seq)` — 같은 날 같은 문구가 여러 번 오면 `seq`로 구분한다.
  다시 수집해도 줄이 늘지 않고 `result`(송달 결과)만 갱신된다.
- `gm_case_doc_fetches(court, case_no, fetched_at, tried_at, n_docs, n_deliveries, error)` — 사건별 마지막 성공·시도.
- 사건을 처음 수집할 때 들어온 줄은 `notified=true`로 넣는다. 이미 지난 문건으로 알림이 쏟아지지 않게 하기 위해서다.

## Signals

`shared/case-signals.ts`. 문건 제목 문자열만 본다.

| 신호 | 색 | 잡는 문구 예 |
|---|---|---|
| 유치권 신고 | 위험 | 유치권신고서, 유치권 권리신고서 |
| 공유자 우선매수 신고 | 주의 | 공유자우선매수신고서 |
| 농지취득자격증명 | 주의 | 농지취득자격증명 |
| 매각 결정 다툼 | 주의 | 매각불허가신청서, 이의신청서(즉시항고장) — 배당이의는 제외 |
| 집행정지·회생 관련 | 주의 | 강제집행정지, 중지명령, 개인회생 |
| 경매 취하 관련 | 주의 | 경매신청취하서 |
| 유치권 배제 신청 | 참고 | 유치권배제신청서 |
| 유치권 취하·포기 | 참고 | 유치권신고 취하서, 유치권 포기서 |
| 매각기일 연기·변경 신청 | 참고 | 매각기일연기신청서, 기일추정신청 — 보정기일 연기는 제외 |
| 임차인 권리신고·배당요구 | 참고 | 임차인 … 권리신고 및 배당요구신청서 |
| 임차인 통지 / 공유자 통지 | 참고 | 송달: 임차인통지서, 공유자통지서 |

위험색은 유치권 신고 하나뿐이다. 낙찰자가 돈을 더 물 수 있는 신호이기 때문이다. 나머지는 일정이 바뀌거나 경쟁 조건이 달라지는 신호다.

재매각·대금 미납은 문건이 아니라 `gm_auction_results`에서 낸다.

- 재매각: 매각(`kind_cd=01`, `result_cd=001`) 뒤 같은 물건에 매각기일(`kind_cd=01`)이 또 잡혔다.
- 대금 미납: `kind_cd=03`, `result_cd=010`. 2026-12-04 운영 DB의 158건 모두 그 뒤에 매각기일이 다시 잡혔다.

## Rules

- 표시와 알림에만 쓴다. `gm_precision_evaluations`, 권리분석 결과, ML 입력을 바꾸지 않는다.
- "신고가 접수됐다"까지만 말한다. 받아들여졌는지, 성립하는지는 말하지 않는다.
- 수집하지 않은 사건을 "문건 없음"으로 보이게 하지 않는다. 수집 전이라고 밝히고 직접 확인을 안내한다.
- 신호가 없을 때도 제목만 본 것이라고 밝힌다.
- 수집한 지 8일이 넘은 내역은 주의색으로 알린다.
- 다른 자료와 어긋나면 알린다.
  - 붉게: 살아 있는 유치권 신고(마지막 취하보다 뒤)가 있는데 권리분석 `red_flags`에 유치권이 없다.
  - 주의색: 문건·송달에 임차인이 나오는데 이 물건의 수집한 임차인 내역이 0명이다. 문건은 사건 단위라 다른 물건의
    임차인일 수 있어 그 점을 함께 적는다.

## Architecture

- `crawler/adapters/courtauction.ts`: `courtInternalCaseNo`, `parseCaseDocuments`(zod), `collectCaseDocuments`.
- `scripts/collect-case-docs.ts`(+ `case-docs-budget.ts`): 대상 선정, 저장. `npm run collect:docs`, `deploy/evening-collect.sh`.
- `scripts/watch-favorites.ts`: ★ 물건의 새 신호(처음 본 지 7일 안)를 관심물건 변동 알림에 싣고 `notified=true`.
- API `GET /api/listings/{id}/case-docs` → `{fetchedAt, docs[], deliveries[], voidedSales[], paymentDefaults[]}`. 없는 매물 404.
- 웹 `CaseDocsPanel`(권리분석·예상배당표 아래), 표시 규칙은 `web/src/case-docs.ts`.

## Error Handling

- 차단(`ipcheck=false`): 즉시 중단, 그 사건은 실패로 기록.
- 응답에 목록이 없으면 실패로 기록하고 기존 줄을 지우지 않는다. 문건 0건(빈 배열)과 구분한다.
- 사건번호를 내부 형식으로 못 바꾸는 사건(타경이 아닌 것)은 대상에서 뺀다.
- 실패한 사건은 `tried_at`·`error`만 갱신한다. `fetched_at`은 마지막 성공 시각으로 남아 화면이 그 시각을 보여 준다.
- API 실패 시 화면은 "불러오지 못했습니다"만 표시하고 다른 구역에 영향이 없다.

## Testing

- 분류: 실제 응답에서 본 제목으로 신호·비신호 확인(`shared/case-signals.test.ts`).
- 어댑터: 사건번호 변환, 응답 파싱(빈 목록·목록 없음·차단) (`crawler/adapters/courtauction.test.ts`).
- 예산: 상한·주기 환경변수 처리(`scripts/case-docs-budget.test.ts`).
- API: 사건 공유·물건별 재매각·다른 법원 같은 사건번호 분리·미수집·없는 매물(통합 테스트), 404(컨트롤러 테스트).
- 화면: 미수집, 신호 없음, 유치권 교차 경고, 오래된 내역, 접기, 재매각(`CaseDocsPanel.test.tsx`, `case-docs.test.ts`).
- 운영: 서버에서 소량 실제 수집 → DB 줄 확인 → 브라우저로 수집·미수집 매물 확인.

## Limits

- 하루 120건이라 대부분의 매물은 "아직 수집하지 않음"으로 나온다.
- 제목만 보므로 제목에 드러나지 않는 사정은 잡지 못하고, 법원이 제목 표기를 바꾸면 놓친다.
- 알림은 ★ 물건만, 그리고 그 사건을 두 번째로 수집한 뒤부터 나온다.
- 대금 미납 코드(`03`/`010`)의 뜻은 법원 문서가 아니라 운영 데이터 158건의 전후 관계로 확인했다.
- 수집 범위는 기존 수집과 같은 수도권 법원 16곳이다.
