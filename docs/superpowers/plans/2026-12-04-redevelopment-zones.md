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

- [ ] **Step 1** 루트·web tsc, vitest 전체, Java 테스트.
- [ ] **Step 2** 배포 뒤 서버에서 `npm run collect:zones` 실측.
- [ ] **Step 3** API 응답 확인(구역 안·지정 없음·서울 밖·조회 전).
- [ ] **Step 4** 브라우저 데스크톱·390px.
