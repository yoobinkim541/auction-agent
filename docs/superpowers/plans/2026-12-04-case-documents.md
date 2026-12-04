# Case Documents & Deliveries Implementation Plan (R4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사건 문건·송달 내역을 수집해 진행 신호를 상세 화면과 관심 물건 알림에 낸다 (spec: `docs/superpowers/specs/2026-12-04-case-documents-design.md`).

**Architecture:** 저녁 배치가 예산 안에서 사건을 골라 법원경매정보를 1건씩 조회 → `gm_case_events` 저장 → API가 사건 단위로 내려줌 → 웹이 표시. 신호 분류는 `shared/`의 순수 함수.

**Tech Stack:** TypeScript(tsx, zod, pg), Spring Boot(JDBC), React 19, Vitest, JUnit.

## Global Constraints

- 법원경매정보 호출은 `docs/crawl-proxy.md` §6 한도 안. 사용자 동작으로 법원을 호출하지 않는다.
- 표시·알림 전용. 정밀 평가·ML·권리분석 결과를 바꾸지 않는다.
- 수집하지 않은 것을 "없음"으로 보이게 하지 않는다.

---

## File Structure

- `shared/case-signals.ts`(+test): 신호 분류·요약.
- `crawler/adapters/courtauction.ts`(+test): 사건번호 변환, 파싱, 수집.
- `db/schema.sql`: `gm_case_events`, `gm_case_doc_fetches`.
- `scripts/case-docs-budget.ts`(+test), `scripts/collect-case-docs.ts`: 예산·대상·저장.
- `scripts/watch-format.ts`(+test), `scripts/watch-favorites.ts`: 알림.
- `deploy/evening-collect.sh`, `package.json`, `docs/crawl-proxy.md` §6.
- `server/.../ListingService.java`, `ListingController.java`(+tests): API.
- `web/src/api.ts`, `case-docs.ts`(+test), `CaseDocsPanel.tsx`(+test), `Detail.tsx`, `styles.css`.

### Task 1: 출처 조사

- [x] **Step 1** 법원경매정보 사건 상세 화면 정의(`PGJ15AF03.xml`)에서 문건·송달 조회 주소와 본문 형식 확인.
- [x] **Step 2** 사건 10건을 3초 간격으로 조회해 응답 모양·사건번호 내부 형식·제목 종류 확인.
- [x] **Step 3** 대금 미납·재매각이 기일 결과 코드로 드러나는지 운영 DB에서 확인(`03/010` 158건 모두 뒤에 매각기일).
- [x] **Step 4** 진행 사건 수·기일 분포로 하루 예산과 우선순위 결정.

### Task 2: 신호 분류

- [x] **Step 1** `classifyCaseEvent`, `toCaseEventRows`, `summarizeSignals`, `hasOpenLienClaim`, `isCaseSignal`.
- [x] **Step 2** 실제 제목으로 테스트(신호·비신호·순번·요약 순서·취하 뒤 재신고).

### Task 3: 수집

- [x] **Step 1** `courtInternalCaseNo`, `parseCaseDocuments`, `collectCaseDocuments`(차단·연속 실패 중단).
- [x] **Step 2** 스키마 2개 표.
- [x] **Step 3** `readCaseDocsOptions`(상한·주기) + 테스트.
- [x] **Step 4** `collect-case-docs.ts`: 대상 선정 SQL, 저장, 첫 수집 무알림, 실패 기록.
- [x] **Step 5** `npm run collect:docs`, 저녁 배치 연결, `docs/crawl-proxy.md` §6.

### Task 4: 알림

- [x] **Step 1** `caseSignalLine` + 테스트.
- [x] **Step 2** `watch-favorites.ts`: ★ 물건의 새 신호를 싣고 `notified` 표시.

### Task 5: API

- [x] **Step 1** `ListingService.caseDocsJson`, `GET /api/listings/{id}/case-docs`.
- [x] **Step 2** 컨트롤러 테스트(200·404), 통합 테스트(사건 공유, 물건별 재매각, 다른 법원 분리, 미수집, 없는 매물).

### Task 6: 화면

- [x] **Step 1** `caseDocsView`: 미수집·오래됨·신호 요약·교차 경고·재매각 + 테스트.
- [x] **Step 2** `CaseDocsPanel`: 경고, 신호 목록, 문건 표(접기), 송달(접힘) + 렌더 테스트.
- [x] **Step 3** `Detail`에 삽입, CSS.

### Task 7: 검증·배포

- [x] **Step 1** `npx tsc --noEmit -p .`, `(cd web && npx tsc --noEmit -p .)`, `npx vitest run`, Java 테스트(컨트롤러 19, 통합 9).
- [x] **Step 2** 배포(스키마 적용) 후 서버에서 실제 수집: 12건 36초(실패 0, 541줄), 지정 3건(198줄). 같은 사건 재수집 시 줄 수 28 → 28.
- [x] **Step 3** 알림 경로: 한 사건을 잠시 ★로 두고 신호 줄 1개를 지운 뒤 재수집 → `watch:favs`가 그 신호를 1회 싣고 두 번째 실행에서는 싣지 않음. 확인 뒤 ★와 `gm_watch_state`를 되돌림.
- [x] **Step 4** 브라우저: 유치권 신고 사건(1081755), 재매각·이의신청 사건(1011044), 미수집 매물(1342753), 모바일 폭 390px 가로 넘침 0.
- [x] **Step 5** 실제 화면에서 임차인 경고가 물건 여러 개인 사건에 과하게 뜨는 것을 확인 → 주의색으로 낮추고 "다른 물건의 임차인일 수 있음"을 덧붙임.

### Task 8: 리뷰 1차(84점) 반영

- [x] **Step 1** 분류: 배제신청 취하를 유치권 취하로 보지 않음, 신청·신고를 거두는 문건은 원래 신호에서 제외, 경매 취하 범위 축소, 임차인 권리신고 단독 포함. `hasOpenLienClaim`은 신고 건수가 더 많으면 살아 있다고 봄.
- [x] **Step 2** 수집 순회를 `runCaseDocsCollection`으로 분리(요청·대기 주입). 차단은 목록 파싱보다 먼저 판정하고 실패로 기록한 뒤 중단. 테스트 6건.
- [x] **Step 3** 달력에 없는 날짜의 줄은 버림(`parseCourtDate`).
- [x] **Step 4** `voidedSales` 날짜별 중복 제거 + 통합 테스트. 알림은 물건당 한 번, 실제로 실은 줄만 `notified`.
- [x] **Step 5** 대금 미납 기록이 없으면 재매각이라고 단정하지 않음. 앞선 매각가 표시. 패널이 매물이 바뀌면 이전 내역을 비움.
- [x] **Step 6** (R3 2차 98점의 low) 낼 링크가 없으면 "외부 시세" 라벨도 내지 않음 + 테스트.
