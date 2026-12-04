# 정비구역 표시 (R6) Plan

Spec: `docs/superpowers/specs/2026-12-04-redevelopment-zones-design.md`

### Task 1: 출처 확인

- [x] **Step 1** VWorld 주소 검색·토지이용계획을 서버에서 불러 필드·오류 모양·보정 동작을 확인한다.
- [x] **Step 2** 진행 물건 260건 표본으로 지정 코드·이름 분포와 실패 비율을 본다.
- [x] **Step 3** 서울 정비사업 정보몽땅 목록 화면의 구조·건수·진행단계 분포를 확인한다. 경기·인천은 쓸 만한 목록이 없음을 확인한다.
- [x] **Step 4** 토지이음·서울 도시계획포털·경기 온누리 링크를 열어 본다.

### Task 2: 분류와 파싱

- [x] **Step 1** `shared/zones.ts` — 지정 분류, 관계, 지번 자르기, PNU 대조, 단계 묶음, 대표지번 일치(+테스트).
- [x] **Step 2** `pipeline/location/zones.ts` — VWorld 응답 파싱, 조회 순회, 요청(+테스트).
- [x] **Step 3** `crawler/adapters/seoul-cleanup.ts` — 사업장 목록 파싱·받기(+테스트).

### Task 3: 저장과 배치

- [x] **Step 1** `db/schema.sql` — `gm_listing_zones`, `gm_redevelopment_projects`.
- [x] **Step 2** `scripts/zone-budget.ts`(+테스트), `scripts/collect-zones.ts`, `package.json` `collect:zones`.
- [x] **Step 3** `deploy/evening-collect.sh` — 예정 사건 알림 뒤에 실행. `.env.example` 에 설정 안내.

### Task 4: API와 화면

- [x] **Step 1** `ListingService.zonesJson`, `GET /api/listings/{id}/zones` + 통합·컨트롤러 테스트.
- [x] **Step 2** `web/src/api.ts`, `web/src/zones.ts`, `web/src/ZonePanel.tsx`, `Detail.tsx`, `styles.css` + 테스트.

### Task 5: 검증과 배포

- [x] **Step 1** 루트·web `tsc --noEmit` 통과, `npx vitest run` 117파일 1,124건 통과(8건 건너뜀), Java `ListingServiceIntegrationTest` 11건·`ListingControllerTest` 20건 통과(운영 DB 스키마에 임시 테이블로 실행).
- [x] **Step 2** 2026-12-04 서버 실측.
  - 1차(`ZONE_LOOKUP_LIMIT` 기본 1,500): 정보몽땅 1,197곳 갱신(요청 1회), 대표지번 좌표 1,015/1,197곳(나머지는 준공 등으로 지번이 없어진 곳 — 예: 개포동 656), 매물 1,500건 저장(ok 1,237 · no_jibun 178 · not_found 85), VWorld 1,959회, 오류 0, 10분 54초.
  - not_found 85건 중 80건이 인천 서구·중구·남구였다. 2026-07 인천 행정구역 개편(서구 → 서해구·검단구, 중구·동구 → 제물포구·영종구)과 2018년 남구 → 미추홀구 개명으로 법원 주소의 옛 자치구 이름을 VWorld 가 찾지 못한 것. `renamedQuery` 로 자치구를 뺀 주소를 한 번 더 찾고 결과 자치구·지번이 맞을 때만 받게 고쳤다(커밋 `3fc06d0`).
  - 2차(수정 배포 뒤, 인천 not_found 80건 삭제 후 `ZONE_LOOKUP_LIMIT=8000`): 8,000건 저장(ok 7,267 · no_jibun 707 · not_found 25 · mismatch 1), VWorld 10,751회, 오류 0, 35분 54초. 두 번째 실행에서 사업장 목록은 "7일 안에 받았음 — 건너뜀".
  - 누적 9,420건: ok 8,504(지정 있음 440) · no_jibun 885 · not_found 30 · mismatch 1. 인천 옛 자치구 매물은 ok 491 · not_found 2 · mismatch 1 로 바뀌었다. 남은 not_found 는 화성시 오산동 13건·용인 처인구 15건 등(자치구를 넣어도 VWorld 가 찾지 못함 — Limits).
  - 지정 건수(매물·지정 쌍): 정비구역 포함 146·저촉 5·접함 60, 재정비촉진 포함 86·저촉 1·접함 5, 소규모주택정비 포함 125·접함 9, 주거환경개선 포함 19·접함 2, 정비예정 포함 8·접함 1, 도시재생 포함 17.
- [x] **Step 3** `GET /api/listings/{id}/zones` 실측: 800413(구로구 고척동 253-5, 정비구역 포함 + 가까운 사업장 5곳, 127m "고척동 253번지 일대 주택재개발"), 3587(지정 없음 · status ok · zones 빈 배열), 1217025(수원 팔달구, 정비구역 접함 · projectsCovered false · projects 빈 배열), 140563(도로명 주소 · no_jibun), 904248(not_found), 499040(조회 전 · status null), 99999999(404).
- [x] **Step 4** 브라우저(헤드리스 Chromium, 운영 화면) 데스크톱 1365px: 800413 "정비사업 관련 구역 안의 필지입니다", 3587 "지정이 없습니다", 1217025 "맞닿은 필지입니다(구역 안은 아님)" + 서울 밖 안내, 904248 "확인하지 못했습니다 … 아니라는 뜻이 아닙니다". 390px: 구획 폭 354px, 문서 폭 390px(가로 넘침 없음).

## Review Round 1 Follow-up (88점 → 수정)

- [x] VWorld 토지이용계획: `response` 봉투의 `resultCode` 도 확인(치명 코드는 중단, 그 밖은 일시 오류), `totalCount` 는 숫자·숫자 문자열만(빈 값·null 은 `no_data` 로 저장하지 않음). 지번 검색 좌표가 비었거나 우리나라 범위 밖(0,0)이면 받지 않음. 실제 무자료 응답(`{"response":{"resultCode":"","totalCount":"0",…}}`)과 잘못된 키 응답(`{"landUses":{"resultCode":"INVALID_KEY",…}}`)을 서버에서 받아 형식 확인.
- [x] 접함: 구역 유형 설명을 중립 문장으로 바꾸고 접함 줄에 "구역 경계에 맞닿아 있을 뿐 구역 안은 아닙니다"를 붙임.
- [x] 정보몽땅: 잘림 검사를 표의 `<tr>` 줄 수로(`<tbody 속성>` 허용), `seoulProjectsFromHtml` 로 분리해 최소·최대 가드 테스트.
- [x] `collect-zones`: 사업장 좌표 단계에서 인증키·한도 오류면 매물 조회를 건너뜀. 오류 중단은 연속 10건 기준(성공하면 초기화).
- [x] 화면: 진행단계와 묶음 이름이 같으면 한 번만, 단계 링크가 없는 지역(인천)은 "아래 링크"를 약속하지 않음, 표 머리 정렬.
- [x] 검증: 루트·web `tsc --noEmit` 통과, `npx vitest run` 117 파일 1,129건 통과. 배포(`706981b`, web) 뒤 `ZONE_LOOKUP_LIMIT=100 npm run collect:zones` → 남은 매물 78건 저장(ok 76 · no_jibun 2), VWorld 114건, 오류 0건. 브라우저에서 접함 매물 1217025 의 새 문구 확인.
- 실행하지 못한 것: 실제 잘못된 키로 배치를 돌리는 확인은 조회 대기 매물이 0건이라 호출이 일어나지 않았다(단위 테스트로만 확인).
