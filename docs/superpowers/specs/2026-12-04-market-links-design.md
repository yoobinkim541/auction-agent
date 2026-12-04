# External Market Links Design

로드맵 `2026-12-04-free-parity-roadmap-design.md`의 R3.

## Goal

매물 상세에서 외부 시세·실거래 사이트를 그 매물 위치로 바로 연다.
유료 경매 사이트의 "시세 링크"에 해당한다. 지금은 주소를 손으로 복사해 사이트마다 다시 검색해야 한다.

## Scope

Included:
- 상세 화면의 "외부 시세" 링크 줄(법원경매·더낙찰 확인 링크 바로 아래).
- 위치가 URL로 넘어가는 사이트는 바로 열기, 넘어가지 않는 사이트는 주소를 복사하고 첫 화면 열기.

Out of scope:
- 외부 사이트의 시세를 가져와 화면에 넣기(수집·스크래핑). 링크만 건다.
- 새 서버 API·DB 변경. 웹에서 주소·좌표·유형만으로 만든다.
- 토지이음(토지이용계획). 필지 고유번호(PNU)가 있어야 하는데 지금 매물 행에 없다. R6(정비구역)에서 필지 식별을 다룰 때 함께 본다.
- 현장 모드의 길안내 링크(`web/src/navigation.ts`)는 그대로 둔다.

## Verified URL Formats

2026-12-04에 헤드리스 Chromium으로 서울 강서구 화곡동 899-21(37.5301782, 126.8460742)을 실제로 열어 확인했다.

| 사이트 | 형식 | 확인한 것 | 방식 |
|---|---|---|---|
| 네이버 부동산 | `https://new.land.naver.com/{path}?ms={lat},{lng},17&a={kinds}&e=RETAIL` | 지역 선택이 "서울시 강서구 화곡동", `path`에 맞는 유형 탭이 선택됨 | 바로 열기 |
| KB부동산 | `https://kbland.kr/map?xy={lat},{lng},17` | 주소가 유지되고 지도에 화곡동 단지가 뜸 | 바로 열기 |
| 호갱노노 | `https://hogangnono.com/search?q={지번 주소}` | 제목 "'…화곡동 899-21' 아파트 검색결과", 화곡동 단지 목록 | 바로 열기 |
| 카카오 로드뷰 | `https://map.kakao.com/link/roadview/{lat},{lng}` | `map_attribute=ROADVIEW` 화면으로 넘어감 | 바로 열기 |
| 아실 | `https://asil.kr/asil/index.jsp` | 좌표 파라미터를 붙여도 첫 화면 그대로 | 주소 복사 |
| 디스코 | `https://www.disco.re/` | `/s/{주소}`는 502, `?q=`는 무시됨 | 주소 복사 |
| 밸류맵 | `https://www.valueupmap.com/` | `?lat=&lng=`·`/search?keyword=` 모두 위치가 반영되지 않음 | 주소 복사 |
| 부동산플래닛 | `https://map.bdsplanet.com/` | `?lat=&lng=`·`?center=` 모두 기본 위치(청담동) | 주소 복사 |
| 국토부 실거래가 | `https://rt.molit.go.kr/` | 첫 화면만 있음 | 주소 복사 |

네이버 부동산 유형별 `path`·`kinds`(각각 열어 탭과 주소 유지 확인):

| 매물 유형 | path | kinds |
|---|---|---|
| 아파트 | `complexes` | `APT:ABYG:JGC` |
| 오피스텔 | `complexes` | `OPST` |
| 다세대·연립 | `houses` | `VL` |
| 단독·다가구 | `houses` | `DDDGG:JWJT:SGJT:HOJT` |
| 상가 | `offices` | `SG:SMS:GJCG:APTHGJ:GM` |
| 토지 | `offices` | `TJ` |
| 기타 | 링크 없음 | — |

## Rules

- 좌표가 없는 매물: 좌표가 필요한 링크(네이버 부동산·KB부동산·카카오 로드뷰)를 만들지 않는다.
- 호갱노노·아실은 아파트·오피스텔에만, 디스코·밸류맵은 그 밖의 유형에만 보인다. 부동산플래닛·국토부 실거래가는 모든 유형.
- 검색어와 복사하는 주소는 **지번까지만**(건물명·층·호 제거). 지번을 못 찾으면 주소 전체.
- "주소 복사" 링크는 표시로 구분하고, 누르면 복사 결과와 붙여넣을 주소를 한 줄로 알려준다. 클립보드를 쓸 수 없으면(비보안 접속 등) 직접 입력하라고 주소를 보여준다.
- 모든 링크는 새 탭, `rel="noopener noreferrer"`.

## Input Guards (리뷰 1차 반영)

- 좌표는 대한민국 범위(위도 33~39, 경도 124~132) 안일 때만 쓴다. 범위 밖이면 좌표가 없는 매물과 같게 처리한다.
- 지번은 뒤에 공백·쉼표·괄호·`번지`·`외`·문자열 끝이 올 때만 지번으로 본다. 도로명 주소의 건물번호를 지번으로 자르지 않는다.
- 주소가 비면 주소로 찾는 링크(호갱노노, 주소 복사 방식 전부)를 내지 않고 좌표 링크만 낸다.
- 유형 표는 `Object.hasOwn`으로 조회해 `constructor` 같은 값이 유형으로 통하지 않게 한다.
- 복사 실패(클립보드 없음·권한 거부)에는 주소를 직접 적어 넣으라는 안내를 주소와 함께 보여 준다.

## Architecture

- `web/src/market-links.ts`: 순수 함수 `lotAddress(address)`, `buildMarketLinks({ address, propertyType, lat, lng })` → `MarketLink[]`(`id`, `label`, `url`, `mode: 'direct' | 'copy'`, `hint`).
- `web/src/MarketLinks.tsx`: 링크 줄과 복사 안내.
- `web/src/Detail.tsx`: 확인 링크(`.srclinks`) 아래에 넣는다.
- `ListingService.SELECT_BODY`(상세 응답)에 `lat`·`lng`·`crawled_at`을 넣는다. 목록 응답에는 있었지만 상세 응답에 빠져 있어, 상세 화면에서는 좌표가 늘 비어 있었다(배포 후 브라우저 확인에서 좌표 링크가 하나도 안 나와 발견). 같은 이유로 현장 모드 길안내도 주소 검색으로만 열리고 있었다 — 함께 고쳐진다.

## Error Handling

- 클립보드 실패: 링크는 그대로 열리고, 안내 줄에 주소를 보여준다.
- 외부 사이트가 형식을 바꾸면 링크가 첫 화면으로 떨어질 수 있다. 수집에 쓰지 않으므로 다른 기능에는 영향이 없다.

## Testing

- `web/src/market-links.test.ts`: 지번 자르기(건물명·층·호, 산 번지, 가, 외 n필지), 유형별 링크 구성, 네이버 유형 매핑, 좌표 없음·NaN.
- 브라우저: 배포 후 아파트·토지 매물에서 링크 줄 확인, 네이버 부동산·KB 링크가 가리키는 주소가 매물 주소와 같은 동인지, 복사 안내 문구. 데스크톱·모바일 폭.

## Limits

- 외부 사이트 형식은 그 사이트가 바꾸면 깨진다. 확인 날짜를 코드 주석과 이 문서에 적어 둔다.
- 네이버 부동산은 `new.land.naver.com`(기존 화면) 형식이다. 새 화면(`fin.land.naver.com/map?center={lng}-{lat}&zoom=17`)도 열리는 것을 확인했지만, 유형 코드는 확인하지 못해 쓰지 않았다.
- 호갱노노 검색은 지번과 같은 동의 단지 목록을 보여준다. 그 단지를 바로 열지는 않는다.
