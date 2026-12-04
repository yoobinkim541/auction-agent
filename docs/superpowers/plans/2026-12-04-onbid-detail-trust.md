# 공매 확장 — 온비드 물건 상세·입찰 이력, 신탁사 공매 (R7) Plan

Spec: `docs/superpowers/specs/2026-12-04-onbid-detail-trust-design.md`

### Task 1: 출처 확인

- [x] **Step 1** data.go.kr 15157247(물건 상세)·15157251(입찰정보) 명세(swagger)에서 요청 인자·응답 칸을 옮긴다.
- [x] **Step 2** 서버 키로 두 API 를 불러 본다 → 둘 다 `403 SERVICE_KEY_IS_NOT_REGISTERED_ERROR`(returnReasonCode 30). 활용신청이 열릴 때까지 실제 응답은 받지 못했다.
- [x] **Step 3** 신탁사 14곳의 첫 화면·공매 게시판·robots.txt 를 받아 수집 가능한 4곳(우리·코리아·코람코·하나)을 고른다. 한국자산신탁은 robots 가 막아 링크만 건다.

### Task 2: 정규화와 파싱

- [x] **Step 1** `shared/onbid-detail.ts` — 화면과 저장이 함께 쓰는 모양, 매각 주체.
- [x] **Step 2** `crawler/adapters/onbid-detail.ts` — zod 읽기, 날짜·금액·글 정리, 이름 가리기, URL 걸러내기, 두 API 요청(+테스트). `crawler/adapters/onbid.ts` 는 오류 본문의 코드·메시지를 읽게 고친다.
- [x] **Step 3** `shared/trust-sources.ts`, `crawler/adapters/trust-notices.ts` — 4곳 파서·시도 읽기·받기(+테스트).

### Task 3: 저장과 배치

- [x] **Step 1** `db/schema.sql` — `gm_onbid_details`, `gm_trust_notices`.
- [x] **Step 2** `scripts/onbid-detail-run.ts`(순수 실행 함수 + 테스트), `scripts/collect-onbid-details.ts`, `scripts/collect-trust-notices.ts`, `package.json` 명령 둘.
- [x] **Step 3** `deploy/daily-parse.sh` — `crawl:onbid` 뒤에 실행(상세 배치가 멈추면 알림). `.env.example` 설정 안내.

### Task 4: API와 화면

- [x] **Step 1** `OnbidService`(`seller`·`has_detail`, `detailJson`, `trustNotices`), `OnbidController`(상세·신탁 공고) + `OnbidServiceIntegrationTest`.
- [x] **Step 2** `web/src/api.ts`, `OnbidDetail.tsx`, `TrustNotices.tsx`, `OnbidPanel.tsx`(매각 주체 선택·신탁 꼬리표·상세 펼침), `styles.css` + 테스트.

### Task 5: 검증과 배포

- [x] **Step 1** 루트·web `tsc --noEmit` 통과, `npx vitest run` 121파일 1,167건 통과(8건 건너뜀), Java `OnbidServiceIntegrationTest` 4건·`ListingServiceIntegrationTest` 11건·`ListingControllerTest` 20건 통과(운영 DB 스키마에 임시 테이블로 실행).
- [x] **Step 2** 2026-12-04 서버 실측(배포 `0f5777e` → `3c0a47c`).
  - `npm run collect:trust-notices`: 우리 10건(수도권 2) · 코리아 10건(수도권 0 — 첫 쪽이 광주·대구·세종 등) · 코람코 10건(수도권 6) · 하나 12건(수도권 6). 실패 0, 종료 코드 0. 저장 42행, 게시일을 읽지 못한 행 0.
  - `ONBID_DETAIL_LIMIT=5 npm run collect:onbid-details`: "대상 5건 중 0건 저장 … 호출 1회" + "활용신청 필요 — … SERVICE_KEY_IS_NOT_REGISTERED_ERROR", 종료 코드 1. 키가 열리지 않아 첫 호출에서 멈추는 길만 실측했다. `gm_onbid_details` 0행.
- [x] **Step 3** API 실측: `/api/onbid/items?seller=trust` 1,290건 · `seizure` 770건 · `public` 243건(합 2,303 = 필터 없는 전체), 행마다 `seller`·`has_detail: false`. 상세: 목록에 있는 물건 200 `{"bid": null, "detail": null, "bidFetchedAt": null, "detailFetchedAt": null}`, 없는 물건 404, 숫자가 아닌 공매조건번호 400. `/api/onbid/trust-notices` 14건 + 신탁사 4곳의 마지막 수집 시각(`2026-12-04 20:20`), `?region=인천` 1건.
- [x] **Step 4** 브라우저(헤드리스 Chromium, 운영 화면).
  - 실제 자료: 공매 탭에 매각 주체 선택(전체·신탁사·압류재산·국공유·기타), "상세(미수집)" 버튼 100행, 펼치면 "아직 상세를 받지 않았습니다 …", 신탁사 선택 시 "1,290건" · 신탁 꼬리표 100행 · 펼치면 신탁 안내. 신탁사 공고 표 14행 · 마지막 수집 시각 4곳 · 링크 6개.
  - 받은 상세의 모양은 실제 자료가 없어 상세 API 응답을 표본으로 바꿔 끼워 확인했다(요청 가로채기, 운영 DB 는 건드리지 않음): 면적·감정평가·임대차·점유관계·등기 주요정보·배분요구·공매재산명세·입찰 조건·정정내역 구획과 맨 아래 한계 문구.
  - 390px: 처음에는 펼친 상세가 가로 스크롤되는 표 폭(760px)을 따라가 잘렸다 → 상세를 보이는 폭에 붙게 고쳤다(`3c0a47c`). 고친 뒤 상세 16~374px, 문서 폭 390px(가로 넘침 없음). 1365px: 상세 폭 980px.
- [ ] **Step 5** 활용신청이 열린 뒤 실제 응답으로 상세·입찰정보 정규화를 대조한다. 지금 스키마는 명세에서 옮긴 것이라, 실제 응답이 명세와 다르면 그 물건은 "실패"로 세고 연속 5건에서 멈춘다(틀린 값을 저장하지 않는다). 그때까지 매일 아침 배치는 1회 호출 뒤 멈추고 알림을 보낸다.
