# 경매 예정 사건 (R5) Plan

Spec: `docs/superpowers/specs/2026-12-04-upcoming-cases-design.md`

### Task 1: 출처 확인

- [x] **Step 1** 화면 XML(`PGJ142M01.xml`)과 `pgj.js`에서 담당계 목록·공고 목록 요청을 찾는다.
- [x] **Step 2** 서울서부 경매1계로 실제 응답을 받아 필드·건수·이름 노출을 확인한다(요청 3건).

### Task 2: 파싱과 수집 순회

- [x] **Step 1** `shared/upcoming.ts` — 타입, 목록 구분 라벨, 관심 지역, 거리, 알림 본문, 좌표 찾기 순회.
- [x] **Step 2** `crawler/adapters/courtauction.ts` — `parseUpcomingCases`, `parseCourtDepts`, `runUpcomingSweep`, `collectUpcomingCases`.
- [x] **Step 3** 테스트(이름 필드 버림, 상한, 차단, 연속 실패).

### Task 3: 저장과 배치

- [x] **Step 1** `db/schema.sql` — `gm_upcoming_cases`, `gm_upcoming_sweeps`.
- [x] **Step 2** `scripts/upcoming-budget.ts`(+테스트), `scripts/collect-upcoming.ts`, `scripts/watch-upcoming.ts`, `package.json`.
- [x] **Step 3** `deploy/evening-collect.sh` — 문건 수집 뒤에 수집·알림.
- [x] **Step 4** `docs/crawl-proxy.md` §7.

### Task 4: API와 화면

- [x] **Step 1** `ListingService.nearbyJson` — `upcoming`, `upcomingTotal`, `upcomingSweptAt` + 통합 테스트.
- [x] **Step 2** `web/src/api.ts`, `web/src/nearby.ts`, `web/src/NearbyPanel.tsx`(`NearbyUpcomingBlock`) + 테스트.

### Task 5: 검증과 배포

- [ ] **Step 1** 루트·web tsc, vitest 전체, Java 테스트.
- [ ] **Step 2** 배포 뒤 서버에서 실제 수집 1회 — 요청 수, 차단 여부, 저장 건수, 이름 미저장, 좌표.
- [ ] **Step 3** API·브라우저(데스크톱·모바일) 확인.
- [ ] **Step 4** 알림 경로 확인(관심 지역 임시 지정 → 1회 발송 → 재실행 무음 → 원복).
