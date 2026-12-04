# 정비구역 표시 (R6) Design

## Goal

매물 필지가 정비구역 등 정비사업 관련 구역 안인지, 그리고 가까운 정비사업장의 추진 단계를 매물 상세에 보여 준다.

- 구역 여부: 필지의 토지이용계획에서 정비구역·재정비촉진지구·정비예정구역·주거환경개선·소규모주택정비·도시재생 지정을 고른다.
- 추진 단계: 서울시 정비사업 정보몽땅의 사업장 목록(진행단계 포함)에서 같은 자치구의 가까운 사업장을 붙인다.

유료 서비스의 "재개발·재건축 정보"에 해당한다. 새 유료 API 는 쓰지 않는다(이미 쓰는 `VWORLD_KEY` 와 공개 웹 화면 1장).

## Non-Goals

- 추천·정밀 평가·ML 입력으로 쓰지 않는다. 표시만 한다(`gm_location_analysis.land_use_flags` 와 기존 판정은 건드리지 않는다).
- 구역 경계 도형을 저장하거나 지도에 그리지 않는다. 매물이 어느 사업장 구역에 속하는지 확정하지 않는다.
- 분양 자격(권리산정기준일·현금청산·조합원 지위 양도 제한)을 판정하지 않는다.
- 경기·인천의 추진 단계는 수집하지 않는다(같은 형태의 공개 목록을 찾지 못했다). 구역 여부만 보여 주고 링크를 건다.
- 사용자가 화면을 열 때 외부를 부르지 않는다. 수집은 저녁 배치에서만 한다.

## Sources

2026-12-04 서버에서 실제로 불러 확인했다.

### 구역 여부 — VWorld

- 주소 검색 `GET https://api.vworld.kr/req/address?service=address&request=getcoord&type=parcel&address=<지번 주소>`
  → `response.refined.structure.level4LC`(PNU 19자리), `response.result.point`. 없는 지번은 `status: NOT_FOUND`.
  없는 지번을 가까운 필지로 보정해 주기도 한다("한남동 686" → 686-1). 그래서 PNU 뒤 9자리(대지/산 1 + 본번 4 + 부번 4)가
  물어본 지번과 같을 때만 받는다.
- 토지이용계획 `GET https://api.vworld.kr/ned/data/getLandUseAttr?pnu=<PNU>&numOfRows=100`
  → `landUses.field[]` 의 `prposAreaDstrcCode`·`prposAreaDstrcCodeNm`·`cnflcAt`(1 포함, 2 저촉, 3 접함). 같은 지정이 여러 줄 온다.
  대장에 없는 필지는 `landUses` 없이 `{response: {totalCount: "0"}}` 이 온다. 인증키 오류는 `landUses.resultCode: INVALID_KEY`.
- 수도권 진행 물건 260건 표본: 지번 없는 주소 19, 주소 검색 실패 18, 조회 성공 223(보정으로 버린 것 0). 223필지에서 본
  정비사업 관련 코드: `UDT100` 정비구역 9, `UDA100` 재정비촉진지구 2, `UDS100` 주거환경개선지구 2,
  `UDK200` 소규모주택정비 관리지역 3, `UDK300` 소규모주택정비사업의 사업시행구역 1, `UBX200` 도시재생 활성화 지역 1.
  이름이 비슷하지만 무관한 것: `UII100` 도시교통정비지역 18, 택지개발지구, 도시개발구역, 벤처기업육성촉진지구, 리모델링지구(건축법).
- VWorld 데이터 API 의 도시계획 레이어(`LT_C_UQ141` 등)는 정비구역 이름을 주지 않아 쓰지 않는다.

### 추진 단계 — 서울시 정비사업 정보몽땅

- `GET https://cleanup.seoul.go.kr/cleanup/bsnssttus/lscrMainIndx.do?cpage=1&pageSize=3000` — 사업장 목록 화면. `pageSize` 를 크게 주면
  전체가 한 장에 온다(1,197곳, 약 1MB). `robots.txt` 없음, 화면의 meta robots 는 `index,follow`.
- 한 줄: 번호·자치구·사업구분·사업장명·대표지번·진행단계·…·버튼(`cafeOpenPopup('<누리집 ID>')`, 373곳은 `mapOpenPopup('<지도 ID>')`).
- 진행단계 분포: 조합설립인가 390, 추진위원회승인 162, 조합해산 94, 사업시행인가 87, 정비계획 수립 69, 관리처분인가 67, 조합청산 53,
  이전고시 52, 정비구역지정 41, 착공 38, 준공인가 29, 빈값 25, 조합원 모집신고 25, 분양 16, 철거 11, 안전진단 10, 그 밖에 드문 자유 문구.
- 사업구분: 재건축 393, 재개발(주택정비형) 322, 가로주택정비 209, 재개발(도시정비형) 152, 지역주택 63, 소규모재건축 40, 리모델링 14, 소규모재개발 4.
- 진행단계는 조합이 입력하는 값이다. 대표지번은 구역 안의 한 필지일 뿐 구역 경계가 아니다.

### 링크 (2026-12-04 에 열어 확인)

- 토지이음 `https://www.eum.go.kr/web/ar/lu/luLandDet.jsp?isNoScr=script&mode=search&pnu=<PNU>` — 그 필지의 토지이용계획 화면이 열린다.
- 서울 도시계획포털 지도 `https://urban.seoul.go.kr/view/map/mapPopup.html?recordCode=<지도 ID>` — 구역 경계 지도.
- 경기도 정비사업 온누리 `https://www.gg.go.kr/onnuri/view.do?no=109` — 검색 화면(매물로 바로 가는 주소는 없다).

## Call Budget

법원경매정보는 부르지 않는다(`docs/crawl-proxy.md` 의 제한과 무관).

| 대상 | 양 | 설정 |
|---|---|---|
| VWorld(무료 하루 40,000건, 좌표 찾기와 공용) | 매물 1건당 최대 2건, 하루 매물 1,500건(호출 3,000건) | `ZONE_LOOKUP_LIMIT`(0 이면 끔, 고정 한도 8,000) |
| 〃 사업장 대표지번 좌표 | 사업장 1곳당 1건, 첫 실행에 약 1,200건, 그 뒤로는 새 사업장만 | `PROJECT_GEOCODE_LIMIT` 1,500 |
| 정보몽땅 | 7일에 요청 1건 | `ZONE_PROJECT_REFRESH_DAYS`(0 이면 끔) |

- 같은 지번은 한 실행에서 한 번만 조회한다(같은 건물의 여러 호).
- 같은 매물은 90일 뒤에 다시 조회한다(`ZONE_RECHECK_DAYS`, 30~365). 진행 물건 약 9,500건이면 첫 일주일에 한 바퀴 돈다.
- 호출 사이 120ms. 인증키·한도 오류면 즉시 멈추고, 형식·네트워크 오류가 10건 이어지면 멈춘다. 오류가 난 매물은 저장하지 않아 다음 날 다시 본다.
- 정보몽땅 응답이 500곳 미만이거나 표를 못 찾으면 기존 목록을 그대로 둔다.

## Data

- `gm_listing_zones(listing_id PK, status, jibun, pnu, zones jsonb, checked_at)`
  - `status`: `ok`(토지이용계획을 읽음 — `zones` 가 비면 해당 없음), `no_jibun`, `not_found`, `mismatch`, `no_data`.
  - `zones`: `[{code, name, kind, relation}]`. `kind` 는 redevelopment·promotion·planned·improvement·small·regeneration,
    `relation` 은 inside(포함)·partial(일부 저촉)·adjacent(접함).
- `gm_redevelopment_projects(source, key, gu, kind, name, lot, stage, map_id, lat, lng, geocode_tried_at, fetched_at)`
  - `source` 는 지금 `seoul` 하나. `key` 는 누리집 ID(없으면 자치구|사업장명|대표지번). 목록을 받을 때마다 한 문장으로 바꿔 넣고
    사라진 사업장은 지운다. 대표지번이 그대로면 좌표를 물려받는다.

## Classification

`shared/zones.ts`.

- 확인한 코드 6개는 코드로, 모르는 코드는 이름 규칙으로 가른다(정비예정구역, 재정비촉진, 소규모주택정비·가로주택정비, 주거환경개선,
  도시재생, `정비구역` 으로 시작하거나 재개발·재건축 구역). 규칙에 맞지 않는 이름은 버린다 — 도시교통정비지역 같은 것이 섞이지 않게.
- 같은 지정이 여러 줄이면 필지에 더 깊이 걸친 관계 하나만 남긴다(포함 > 저촉 > 접함). 관계 코드를 모르면 그 줄은 버린다.
- "접함"은 구역 경계에 닿았을 뿐 안이 아니다. 화면은 포함·저촉이 하나라도 있을 때만 "구역 안"이라고 쓴다.
- 진행단계는 여섯 묶음으로 보여 준다(계획·구역지정, 추진위·조합, 사업시행인가, 관리처분인가, 철거·착공·분양, 준공·종료).
  원문도 함께 보여 주고, 묶지 못한 문구는 원문만 보여 준다.

## Matching Projects To A Listing

구역 경계가 없어 확정할 수 없다. 후보만 보여 준다.

- 서울 매물(주소가 `서울`로 시작)이고 좌표가 있을 때, 같은 자치구에서 대표지번 좌표가 1km 안인 사업장을 가까운 순으로 5곳.
- 사업장 대표지번이 매물 지번과 같으면 "대표지번 일치" 표시를 붙이고 맨 앞에 둔다(숫자 경계까지 본다: 138 ≠ 1380, 138-2).
- 화면 문구에 "가깝다고 그 구역에 들어간다는 뜻이 아니다"를 적고, 지도 ID 가 있는 사업장은 경계 지도로 링크한다.

## API

`GET /api/listings/{id}/zones` → 매물이 없으면 404.

```
{ status, checkedAt, jibun, pnu, zones[], geocoded, projectsCovered, projectsFetchedAt, projectRadius,
  projects[{name, kind, stage, gu, lot, map_id, distance_m}] }
```

`status` 가 null 이면 아직 조회하지 않은 매물이다. `projectsCovered` 는 서울 매물만 true.

## UI

매물 상세 "정비구역" 섹션(`web/src/ZonePanel.tsx`, "토지이용 규제 · 이슈" 위).

- 조회 전: "아직 조회하지 않았습니다. 정비구역이 아니라는 뜻이 아닙니다."
- 확인 실패(no_jibun·not_found·mismatch·no_data): 까닭 + "정비구역이 아니라는 뜻이 아닙니다."
- 지정 없음: "…지정이 없습니다 (지번 · 조회일)".
- 지정 있음: "구역 안의 필지" 또는 "맞닿은 필지(구역 안은 아님)" + 지정별 이름·관계·설명.
- 한계 문구(대표 지번 한 필지, 지정 전 단계·최근 변경 누락, 분양 자격 별도 확인, 추천에 쓰지 않음).
- 서울: 가까운 사업장 표(사업장·사업구분·진행단계·대표지번·거리) + 한계 문구. 서울 밖: 단계 자료가 없다는 안내.
- 링크: 토지이음(PNU 가 있을 때), 서울 정보몽땅 또는 경기도 정비사업 온누리.

## Tests

- 분류·지번·PNU 대조·대표지번 일치·단계 묶음 — `shared/zones.test.ts`.
- VWorld 응답 파싱(정상·보정·없음·대장 없음·잘림·형식 오류·인증키 오류), 조회 순회(같은 지번 1회, 상태별 저장, 일시 오류 미저장,
  연속 오류·인증키 오류 중단, 호출 상한) — `pipeline/location/zones.test.ts`.
- 정보몽땅 목록 파싱(칸·ID·중복·빈 줄·표 없음) — `crawler/adapters/seoul-cleanup.test.ts`.
- 설정 한도 — `scripts/zone-budget.test.ts`.
- 서버: 지정·사업장 고르기(자치구·반경·좌표·출처·5곳), 조회 전, 서울 밖, 404 — `ListingServiceIntegrationTest`, `ListingControllerTest`.
- 화면: 상태별 문구·표·링크 — `web/src/zones.test.ts`, `web/src/ZonePanel.test.tsx`.
- 실측: 서버에서 실제 수집, API, 브라우저(데스크톱·390px).

## Limits

- 대표 지번 한 필지만 본다. 여러 필지에 걸친 물건의 다른 필지, 도로명 주소뿐인 매물은 확인하지 못한다.
- 토지이용계획에 올라오기 전 단계(신속통합기획·모아타운 후보지·주민 동의 중)와 최근 지정·해제는 빠진다. 최대 90일 묵은 값일 수 있다.
- 코드 분류는 223필지 표본에서 본 6개 코드와 이름 규칙이다. 처음 보는 이름의 지정은 놓칠 수 있다.
- 재정비촉진지구 안이라도 존치지역일 수 있고, 도시재생 활성화 지역은 철거형 사업이 아닐 수 있다(화면에 적는다).
- 추진 단계는 서울만 있고, 매물과 사업장의 연결은 거리로 고른 후보다. 대표지번이 구역 반대편이면 1km 밖이라 빠질 수 있다.
- 진행단계는 조합 입력값이라 늦거나 비어 있을 수 있다(25곳이 빈값). 지역주택조합처럼 정비구역이 아닌 사업장도 목록에 있다.
- 정보몽땅 화면 구조가 바뀌면 목록 갱신이 멈춘다(기존 목록은 남고 화면에 기준일이 보인다).
