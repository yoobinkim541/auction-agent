# Expected Distribution Table Implementation Plan

Spec: `docs/superpowers/specs/2026-12-04-expected-distribution-design.md`

## File Structure

- `pipeline/rights/engine.ts`: `distributionAtBid`, `BidDistribution`, `isSecuredClaim`, `DistributionOptions.unknownClaimAmount`.
- `pipeline/rights/engine.test.ts`: `distributionAtBid` 테스트.
- `web/src/api.ts`: `RightsObj.classified`·`tenants` 타입.
- `web/src/distribution.ts`, `web/src/distribution.test.ts`: `distributionView`.
- `web/src/DistributionPanel.tsx`: 화면.
- `web/src/Detail.tsx`: 권리분석 아래에 삽입.
- `web/src/styles.css`: `.dist-table`, 가로 스크롤 클래스를 `.table-scroll` 하나로 합침.

### Task 1: 엔진

- [x] **Step 1** `unknownClaimAmount` 옵션. 기본 0에서 기존 결과가 그대로인지 기존 테스트로 확인.
- [x] **Step 2** `distributionAtBid`·`BidDistribution`·`isSecuredClaim`.
- [x] **Step 3** 테스트 7건.

### Task 2: 웹

- [x] **Step 1** `RightsObj` 타입 정리.
- [x] **Step 2** `distributionView`와 테스트 6건.
- [x] **Step 3** `DistributionPanel`, `Detail` 삽입, 스타일.

### Task 3: 검증

- [x] **Step 1** `npx tsc --noEmit -p .`, `(cd web && npx tsc --noEmit -p .)`, `npx vitest run pipeline/rights web/src/distribution.test.ts`.
- [x] **Step 2** 운영 DB 전체 분석을 `distributionAtBid`에 넣어 예외 없이 도는지, 최저가에서 저장된 인수금액과 어긋나는 건수를 센다.
- [x] **Step 3** 배포 후 브라우저(데스크톱·모바일 폭): 대항력 임차인 매물에서 입찰가를 올리면 인수액이 줄어드는지, 미상 담보권 경고와 구간이 보이는지.
