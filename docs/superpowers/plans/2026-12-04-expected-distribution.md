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
- [x] **Step 3** 배포 후 브라우저(데스크톱·모바일 폭): 대항력 임차인 매물에서 입찰가를 올리면 인수액이 줄어드는지, 미상 담보권 안내가 보이는지. 구간 표시는 운영 자료에 해당 매물이 없어 브라우저로 보지 못했다 → Task 4의 렌더 테스트로 확인.

### Task 4: 리뷰 1차(78점) 반영

- [x] **Step 1** 엔진: 최악 가정을 `Infinity`로(같은 날짜 임차인 몫 0), 숫자 아닌 입찰가 0 처리, 조세 예비 상한, `distributionAtBid` 옵션 타입 좁히기, 임차인 결과에 `demandedDistribution`·`notes`, 종기 도과 인수 사유 문구. 테스트 4건 추가.
- [x] **Step 2** `distributionView`: `storedRisk`, `noRegistry`.
- [x] **Step 3** `DistributionPanel`: 표 없는 상태 문구(임차인 없음 단정 제거, 명세서·현황조사서 안내, 저장된 위험 경고), 저장값 불일치를 표 위로·붉은 글씨, 등기 없음 경고, 종기 도과 표기, 정밀 평가 규칙에 따른 바로가기, 표 열 간격.
- [x] **Step 4** `web/src/DistributionPanel.test.tsx` 8건. `npx tsc`(루트·웹), `npx vitest run` 전체.
- [ ] **Step 5** 배포 후 브라우저: 1357232(표), 904487(채권액 미상 안내), 표 열 간격.
