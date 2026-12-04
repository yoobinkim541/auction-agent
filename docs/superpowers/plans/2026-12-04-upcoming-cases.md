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

- [x] **Step 1** 루트·web tsc 통과, vitest 111 파일 1,085건 통과, Java `ListingServiceIntegrationTest` 10건·`ListingControllerTest` 19건 통과.
- [x] **Step 2** 배포 뒤 서버에서 `UPCOMING_REQUEST_LIMIT=25 npm run collect:upcoming` — 고양지원 1곳, 요청 19건(담당계 18곳), 차단 없음,
  사건 770건 저장, 좌표 768건. 상한 25라 다음 법원(어림 13건)은 시작하지 않았다. 이름 칸은 테이블에 없다.
- [x] **Step 3** 실측에서 목록 구분 04(자동차 19건)가 나와 부동산 구분(01·02·03)만 받도록 고치고 저장된 19건을 지웠다(751건).
- [x] **Step 4** `GET /api/listings/1352899/nearby` — `upcomingTotal` 48, `upcoming` 20건(가까운 순), `upcomingSweptAt` 있음.
  수집 전 법원(서울서부 1342753)은 0건 + `upcomingSweptAt` null.
- [x] **Step 5** 브라우저: 1352899 "반경 안 경매 예정 48건" 표 20줄·한계 문구, 390px 에서 표만 가로 스크롤(페이지 넘침 없음),
  1342753 "아직 수집하지 않았습니다" 문구.
- [x] **Step 6** 알림 경로(발송 없이 stdout 확인, 끝난 뒤 원복): 설정 없음 → 무출력. 3건을 미알림으로 돌리고 다른 지역 → 무출력,
  `경기도 고양시 일산동구` → 3건 출력, 재실행 → 무출력. 관심물건 1건을 잠시 ★로 두고 반경 안 2건·먼 1건 → 반경 안 2건만 출력.

### Task 6: 1차 리뷰(89점) 반영

- [x] **Step 1** 어림이 상한 전체보다 큰 법원은 요청 없이 실패로 남기고 건너뛴다(뒤의 법원이 굶지 않게). 세션은 첫 요청 직전에 연다.
- [x] **Step 2** 통합 테스트에 공고를 훑은 적 없는 법원의 매물을 넣어 `upcomingSweptAt` null 을 단언한다.
- [x] **Step 3** 종기 1년 조건을 화면과 알림에 똑같이 적용하고, 종기를 모르는 사건은 처음 본 날로 따진다(+통합 테스트 2건).
- [x] **Step 4** `parseUpcomingCases`·`parseCourtDepts` 가 `ipcheck=false` 면 null.
- [x] **Step 5** 도로명 주소만 바뀌어도 좌표를 다시 찾는다. 번지·건물번호가 없으면 좌표 찾기용 주소를 비운다.
- [x] **Step 6** 예정 사건 표의 거리와 개시결정 사이 여백, 관심물건 좌표 고르는 순서(화면과 같게), 반올림 전 거리로 가장 가까운 곳 고르기.

- [x] **Step 7** 검증: 루트·web tsc 통과, vitest 114 파일 1,108건 통과(R6 작업 중인 테스트 3 파일 포함), Java 통합 10건·컨트롤러 19건 통과.
  배포 뒤 서버에서 `UPCOMING_REQUEST_LIMIT=5` → 15곳 모두 "요청 상한(5건)보다 큰 법원이라 건너뜀", 요청 0건(세션도 열지 않음).
  그 기록을 지우고 `UPCOMING_REQUEST_LIMIT=15` → 남양주지원 1곳, 요청 9건(담당계 8곳), 사건 350건·좌표 350건, 차단 없음.
  `GET /api/listings/1352899/nearby` 는 전과 같이 48건.
