# External Market Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 매물 상세에서 외부 시세·실거래 사이트를 그 위치로 연다 (spec: `docs/superpowers/specs/2026-12-04-market-links-design.md`).

**Architecture:** 웹 순수 함수가 주소·좌표·유형으로 링크 목록을 만들고, 상세 화면이 한 줄로 그린다. 새 API·DB 변경 없음(상세 응답에 빠져 있던 좌표 열만 추가).

**Tech Stack:** React 19 + TypeScript, Vitest.

## Global Constraints

- 실제로 열어 확인한 URL 형식만 "바로 열기"로 쓴다. 나머지는 주소 복사 + 첫 화면.
- 외부 사이트 내용을 가져오지 않는다.
- 추천·정밀 평가·ML 계산과 무관하다.

---

## File Structure

- `web/src/market-links.ts`: `lotAddress`, `buildMarketLinks`, `MarketLink`.
- `web/src/market-links.test.ts`: 순수 함수 테스트.
- `web/src/MarketLinks.tsx`: 링크 줄.
- `web/src/Detail.tsx`: 삽입.
- `web/src/styles.css`: `.market-links*`.

### Task 1: URL 형식 확인

- [x] **Step 1** 후보 사이트를 같은 좌표·주소로 브라우저에서 열어 최종 주소·제목·본문에 그 동 이름이 나오는지 본다.
- [x] **Step 2** 위치가 반영된 형식만 채택(네이버 부동산·KB부동산·호갱노노·카카오 로드뷰). 나머지는 주소 복사 방식.
- [x] **Step 3** 네이버 부동산 유형 6가지를 각각 열어 탭·주소 유지 확인.

### Task 2: 링크 생성

**Files:** `web/src/market-links.ts`, `web/src/market-links.test.ts`

- [x] **Step 1** `lotAddress`: 지번까지만 남긴다.
- [x] **Step 2** `buildMarketLinks`: 좌표 유무·유형에 따라 목록 구성.
- [x] **Step 3** 테스트 6건.

### Task 3: 화면

**Files:** `web/src/MarketLinks.tsx`, `web/src/Detail.tsx`, `web/src/styles.css`

- [x] **Step 1** 링크 줄, "주소 복사" 표시, 복사 결과 안내(성공·실패).
- [x] **Step 2** `Detail`의 확인 링크 아래 삽입.

### Task 4: 검증

- [x] **Step 1** `npx tsc --noEmit -p .`, `(cd web && npx tsc --noEmit -p .)`, `npx vitest run web/src/market-links.test.ts`.
- [x] **Step 2** 첫 배포 후 브라우저 확인에서 좌표 링크가 나오지 않음 → 상세 응답(`SELECT_BODY`)에 `lat`·`lng`·`crawled_at` 추가, 통합 테스트 `detailCarriesCoordinatesForMapAndMarketLinks`.
- [x] **Step 3** 다시 배포 후 브라우저: 아파트·토지 매물의 링크 구성, 네이버 부동산·KB 링크가 매물과 같은 동을 여는지, 복사 안내, 모바일 폭.

### Task 5: 리뷰 1차(86점) 반영

- [x] **Step 1** `lotAddress` 경계: 지번 뒤에 공백·쉼표·괄호·`번지`·`외`·끝이 올 때만 지번으로 본다(도로명 건물번호와 구분).
- [x] **Step 2** 좌표가 대한민국 범위(위도 33~39, 경도 124~132) 밖이면 좌표 없음으로 처리. 유형 조회는 `Object.hasOwn`.
- [x] **Step 3** 주소가 비면 주소가 필요한 링크(호갱노노·주소 복사)를 내지 않는다.
- [x] **Step 4** 복사 로직을 `copyToClipboard`·`copyStatusText`로 분리해 실패 경로(클립보드 없음·거부)를 테스트.
- [x] **Step 5** `MarketLinks.test.tsx`: 새 탭 속성, "주소 복사" 표시는 복사 링크에만, 클릭 전 안내 없음.
- [x] **Step 6** 모바일에서 "주소 복사" 배지가 줄 사이에서 쪼개지지 않게 `nowrap`.
- [x] **Step 7** 통합 테스트에 `crawled_at` 확인 추가.
