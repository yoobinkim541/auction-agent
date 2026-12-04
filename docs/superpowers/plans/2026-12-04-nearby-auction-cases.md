# Nearby Auction Cases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 매물 상세에 반경 내 낙찰 사례와 진행 중 경매 물건을 보여준다 (spec: `docs/superpowers/specs/2026-12-04-nearby-auction-cases-design.md`).

**Architecture:** Spring `ListingService.nearbyJson`이 `gm_listings` 좌표, `gm_auction_results`, `gm_outcome_trust`를 SQL 한 문장(CTE `near` → `sold_all`·`active_all`)으로 읽어 JSON 객체를 돌려준다. 웹은 응답 행에서 낙찰가율 사분위를 순수 함수로 계산해 상세 섹션에 그린다.

**Tech Stack:** Spring Boot + NamedParameterJdbcTemplate, PostgreSQL(확장 추가 없음), React 19 + TypeScript, Vitest.

## Global Constraints

- 새 테이블·새 수집·새 의존성 없음.
- 예상 낙찰가·정밀 추천·ML 계산에 반영하지 않는다.
- `String.formatted`를 거치지 않는 SQL로 쓴다(퍼센트 기호 제약 회피).
- 반경 100~5,000m, 기간 1~36개월로 서버에서 자른다.
- 기준 매물 자신은 법원·사건·물건번호로 제외한다.

---

## File Structure

- `server/src/main/java/com/gyeongmae/service/ListingService.java`: `nearbyJson(id, radiusM, months, sameType)`.
- `server/src/test/java/com/gyeongmae/web/ListingControllerTest.java`, `server/src/test/java/com/gyeongmae/service/ListingServiceIntegrationTest.java`: 서버 테스트.
- `server/src/main/java/com/gyeongmae/web/ListingController.java`: `GET /api/listings/{id}/nearby`.
- `web/src/api.ts`: `Nearby`, `NearbySold`, `NearbyActive`, `fetchNearby`.
- `web/src/nearby.ts`: `summarizeNearby`, `distanceLabel`, `MIN_QUARTILE_CASES`, `SAME_SITE_M`.
- `web/src/nearby.test.ts`: 순수 함수 테스트.
- `web/src/NearbyPanel.tsx`: 상세 섹션.
- `web/src/Detail.tsx`: 섹션 삽입(입지분석 위).
- `web/src/styles.css`: `.nearby-*`.
- `shared/katec.ts`, `shared/katec.test.ts`: KATEC → WGS84 변환, 법원 목록 행 좌표 읽기.
- `crawler/adapters/courtauction.ts`: `rowToScraped`가 법원 좌표로 `lat`·`lng`를 채운다.

### Task 1: 서버 조회

**Files:** `ListingService.java`, `ListingController.java`

**Interfaces:**

```
GET /api/listings/{id}/nearby?radius=1000&months=24&sameType=true
200 { radius, months, sameType, propertyType, geocoded, coverageFrom,
      sold: [{ listing_id, court, case_no, item_no, address, property_type,
               appraisal_value, sold_amount, sold_on, distance_m, fail_count }], soldTotal, soldExcluded,
      active: [{ listing_id, court, case_no, item_no, address, property_type,
                 appraisal_value, min_bid_price, fail_count, sale_date, distance_m }], activeTotal }
404 매물 없음
```

- [x] **Step 1** 기준 매물 조회. 없으면 `null`(컨트롤러 404), 좌표 없으면 `geocoded: false`와 빈 목록.
- [x] **Step 2** 공통 CTE `near`: 사건·물건별 최신 매물행 → 위·경도 상자 → 하버사인 ≤ 반경 → 자기 자신 제외 → 유형 조건.
- [x] **Step 3** 낙찰 사례: `near` × 최근 매각 기일 1건(lateral), 감정가 > 0, 기간 조건, 유찰 횟수 서브쿼리. 최근순 50건 + 전체 건수.
- [x] **Step 4** 진행 물건: `sale_date >= current_date`, 가까운 순 20건 + 전체 건수.
- [x] **Step 5** 컨트롤러 매핑.

### Task 2: 웹 계산

**Files:** `web/src/nearby.ts`, `web/src/nearby.test.ts`

- [x] **Step 1** `summarizeNearby(rows, appraisal)`: 유효 행의 낙찰가율 정렬 → 4건 이상이면 선형 보간 사분위, 감정가가 있으면 환산가.
- [x] **Step 2** 테스트: 사분위 값, 4건 미만, 무효 행 제외, 감정가 없음, 거리 표기.

### Task 3: 웹 화면

**Files:** `web/src/api.ts`, `web/src/NearbyPanel.tsx`, `web/src/Detail.tsx`, `web/src/styles.css`

- [x] **Step 1** `fetchNearby`와 응답 타입.
- [x] **Step 2** `NearbyPanel`: 반경 칩(300m/1km/3km), 같은 유형 체크, 요약·환산·사례 표·진행 물건 표, 좌표 없음·오류·표본 부족 문구.
- [x] **Step 3** `Detail`에 삽입, 좁은 화면 가로 스크롤 스타일.

### Task 4: 검증

- [x] **Step 1** `npx tsc --noEmit -p .`, `(cd web && npx tsc --noEmit -p .)`, `npx vitest run web/src/nearby.test.ts`.
- [x] **Step 2** 서버 컴파일(`mvn -q -o -DskipTests compile`).
- [x] **Step 3** 배포 후 실제 매물로 API 확인: 반경 300 → 1000 → 3000에서 건수 비감소, 모든 `distance_m ≤ radius`, 자기 자신 없음, 없는 id 404.
- [x] **Step 4** 브라우저 데스크톱·모바일 폭에서 섹션 확인.

### Task 5: 좌표 정합 (Task 4 Step 4에서 발견)

브라우저 확인에서 반경 1km 목록에 다른 구·시 주소가 섞여 나왔다. 원인은 `gm_listings.lat/lng`가 행의 주소와 어긋난 것.

- [x] **Step 1** `shared/katec.ts`: KATEC → WGS84. 운영 DB의 주소 일치 행으로 오차 5m 이내 확인.
- [x] **Step 2** 크롤러가 목록 행의 법원 좌표를 `lat`·`lng`로 저장(upsert는 새 값이 있으면 덮어쓴다).
- [x] **Step 3** 기존 행 일괄 보정: `raw_json`의 `xCordi`·`yCordi`로 `lat`·`lng` 갱신(1회).
- [x] **Step 4** 같은 매물로 API·브라우저 재확인: 반경 안 주소가 같은 생활권인지.

### Task 6: 리뷰 1차 반영 (`docs/superpowers/reviews/R1-1.md`)

- [x] **Step 1** 매각 조건을 낙찰 통계와 맞춤: `kind_cd = '01'`, `result_cd = '001'`. 유찰 횟수도 매각기일만. 결과 신뢰 판정이 `quarantined`인 사례 제외, 뺀 건수 `soldExcluded`.
- [x] **Step 2** 진행 물건: 최근 7일 안 수집 + 그 기일에 매각 결과가 없는 것.
- [x] **Step 3** SQL 한 문장으로 합침(`nearbyJson`, 목록·건수 같은 스냅샷). 물건번호 빈 값 맞춤, 위·경도 상자 여유.
- [x] **Step 4** 화면: 환산값 경고, 수집 시작일(`coverageFrom`), 격리 건수, 좌표 출처 문구, 기간 선택(6·12·24개월). 쓰지 않는 `area_m2` 제거.
- [x] **Step 5** 서버 테스트: 컨트롤러 1건, PostgreSQL 통합 3건(`RUN_PRECISION_DB_TESTS=1`).
- [x] **Step 6** 배포 후 API·브라우저 재확인.

### Task 8: 리뷰 2차(89점) 반영

- [x] **Step 1** 이상 낙찰가율(20% 미만·150% 초과)을 SQL에서 직접 걸러 신뢰 판정 표에 없는 사례도 뺀다. 통합 테스트에 판정 행 없는 160% 사례와, 낙찰가율은 정상인데 판정이 격리한 사례를 따로 둔다.
- [x] **Step 2** 수집 범위 문구를 "수도권 법원 16곳"으로 고친다(전국이 아니다).
- [x] **Step 3** 같은 사건의 다른 수집원 행이 더 최근에 수집된 경우에도 자기 자신이 빠지는지 테스트(픽스처 9200008의 수집 시각을 기준 매물보다 뒤로).
- [x] **Step 4** 좌표가 없는 매물에서는 반경·기간·유형 선택을 숨긴다.
- [x] **Step 5** 웹 `tsc`, 서버 `ListingControllerTest` 18건·`ListingServiceIntegrationTest` 7건 통과.
