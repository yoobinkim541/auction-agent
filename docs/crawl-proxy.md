# 크롤 프록시 — 집(주거용) IP로 나가기 (SSH SOCKS)

## 왜 필요한가

이 Oracle VM의 **데이터센터 IP**가 양쪽 소스에서 막힌다:

- **법원경매**(courtauction.go.kr): VM IP를 API 레벨에서 차단(`ipcheck:false` / 빈 결과). → 폴백이 "성공"으로 찍혀도 0건.
- **더낙찰옥션**: 개인 구독 계정을 **클라우드 IP로 로그인**하는 것 자체가 계정 플래그 트리거(→ 비정상접속 차단).

해법: 크롤 트래픽을 **집(주거용) 회선**으로 내보낸다. SSH SOCKS 터널을 쓰면 추가 데몬 없이 가능하다.
코드는 프록시 경로를 소스별로 분리한다. Playwright(더낙찰)는 `CRAWL_PROXY`를 쓰고, 법원경매 `fetch`는 기본 직접망이며 필요할 때만 `COURTAUCTION_PROXY`를 쓴다. `COURTAUCTION_USE_CRAWL_PROXY=true`를 설정한 경우에만 법원경매도 `CRAWL_PROXY`를 공유한다(socks5/socks4/http 지원).

> ⚠️ 더낙찰은 프록시만으로 안 풀린다 — **계정 플래그**가 먼저 해제돼야 한다(1577-9352 전화). 프록시는
> 계정 복구 후 재발(클라우드 IP 로그인) 방지용. 법원경매는 프록시만으로 바로 효과가 있다.

---

## 1. 터널 띄우기 — 둘 중 하나

집 PC의 OpenSSH가 7.6+ 인지 확인(`ssh -V`). 둘 다 VM에 `127.0.0.1:1080` SOCKS5를 만든다.

### A. 역방향(권장) — 집이 공유기/NAT 뒤일 때
집 PC에서 실행(집→VM 접속이라 집에 공인 SSH가 필요 없음):

```bash
# 집 PC에서
ssh -N -R 1080 ubuntu@<VM_공인_IP>
#   -R 1080  : VM의 127.0.0.1:1080 에 리버스 SOCKS5 (트래픽은 집 회선으로 egress)
#   -N       : 셸 없이 터널만
```

### B. 정방향 — 집에 공인 SSH(포트포워딩)가 있을 때
VM에서 실행(VM→집 접속):

```bash
# VM에서
ssh -N -D 1080 <집계정>@<집_공인_IP>
```

### 끊겨도 살아나게(권장: autossh)
```bash
# 집 PC(역방향 예)
autossh -M 0 -N -R 1080 ubuntu@<VM_공인_IP> \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes
```
상시 운영이면 systemd(리눅스)/launchd(맥) 서비스로 등록.

---

## 2. VM에서 프록시 지정

`.env` 에 추가(크롤러는 `dotenv/config` 로 자동 로드):

```
CRAWL_PROXY=socks5://127.0.0.1:1080
CRAWL_HOME_IPS=<집_회선_공인_IP>
# 법원경매도 같은 집 터널을 써야 할 때만 아래 둘 중 하나 사용
# COURTAUCTION_PROXY=socks5://127.0.0.1:1080
# COURTAUCTION_USE_CRAWL_PROXY=true
```

`CRAWL_HOME_IPS`는 더낙찰 계정 보호용 필수 안전핀이다. 보강 스크립트는 **등록된 집 IP와 정확히 일치하고 주거용 통신사 조직 정보가 확인될 때만** 로그인한다. 데이터센터 조직은 등록 IP여도 거부하며 조직 정보가 불명확해도 실패로 닫는다. 집 IP가 바뀌면 아래 검증 명령의 egress 값을 다시 등록한다.

여러 회선이면 순차 폴백(차단 시 다음으로):
```
CRAWL_PROXIES=socks5://127.0.0.1:1080,socks5://127.0.0.1:1081
```

법원경매는 직접망(또는 `COURTAUCTION_PROXY`)으로 시작하고, 수집 도중 IP 차단(`ipcheck=false`)을 만나면
`COURTAUCTION_FALLBACK_PROXIES`의 다음 egress로 남은 수집을 이어간다. 이어갈 때 문서 보유·재수집 대상을 DB에서 다시 읽어
이미 받은 상세는 다시 받지 않는다. 모두 차단되면 `crawl_runs`에 `blocked`로 남고 당일 실패 알림이 간다.
```
COURTAUCTION_FALLBACK_PROXIES=socks5://127.0.0.1:1080,socks5://127.0.0.1:1081
```
두 번째 터널(예: 라즈베리파이 1081)은 집 쪽에서 `ssh -N -R 1081:...`를 따로 띄워야 하며, `scripts/tunnel-health.sh`는 지금 1080만 본다.

---

## 3. 검증 (터널 띄운 상태에서, VM에서)

```bash
# (a) 터널 자체 — 집 IP가 떠야 함(217.142.149.79=VM이면 실패)
curl --socks5-hostname 127.0.0.1:1080 https://api.ipify.org ; echo

# (b) 더낙찰 코드 경로 — crawlFetch egress가 집 IP인지
CRAWL_PROXY=socks5://127.0.0.1:1080 npx tsx -e \
  "import {crawlFetch} from './crawler/proxy.ts'; crawlFetch('https://api.ipify.org').then(r=>r.text()).then(t=>console.log('egress',t))"

# (c) 법원경매 전용 코드 경로 — COURTAUCTION_PROXY egress가 집 IP인지
COURTAUCTION_PROXY=socks5://127.0.0.1:1080 npx tsx -e \
  "import {courtAuctionFetch} from './crawler/proxy.ts'; courtAuctionFetch('https://api.ipify.org').then(r=>r.text()).then(t=>console.log('egress',t))"

# (d) 법원경매만 프록시로 실제 수집(차단 풀렸는지)
COURTAUCTION_PROXY=socks5://127.0.0.1:1080 npm run crawl -- --source=courtauction --max=10
```

(d)에서 `[courtauction] 수집 완료: N건`(N>0)이면 성공. 0건/IP 차단 로그면 터널 egress IP를 (a)로 다시 확인.

---

## 4. 주의

- **집 PC가 켜져 있고 터널이 살아 있어야** cron 크롤이 나간다. 꺼지면 fetch 실패 → (더낙찰은) 쿨다운/폴백.
- 법원경매는 필요할 때 `COURTAUCTION_PROXY`로만 프록시를 탄다. 더낙찰은 **계정 해제(전화) 후** `CRAWL_PROXY`+등록 집 IP로 돌려야 재플래그를 피한다.
- VM `sshd`는 기본값(`AllowTcpForwarding yes`)이면 역방향 SOCKS에 추가 설정 불필요(127.0.0.1 바인딩이라 `GatewayPorts` 불필요).
- 프록시는 IP 우회용이 아니라 **본래의 주거용 회선으로 정직하게 나가기** 위한 것. 수집량은 여전히 천천히
  (`CRAWL_MIN_REQ_MS`/`CRAWL_REQ_JITTER_MS`), 약관 범위 내에서.

---

## 5. 무인 운영 — 권장 최종 구성 (창 없음 · 자동 · 중복 방지)

여러 런처/재접속 루프를 쓰면 ssh가 중복돼 1080 포트 충돌(`remote port forwarding failed`)·좀비 세션이 생긴다.
아래 구성이 이를 **구조적으로** 막는다.

**홈(Windows) — 작업 스케줄러 단일 인스턴스 (관리자 PowerShell 1회):**
```powershell
$act = New-ScheduledTaskAction -Execute "ssh" -Argument "-N -R 1080 ubuntu@<VM_공인_IP> -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o StrictHostKeyChecking=accept-new"
$trg = New-ScheduledTaskTrigger -AtLogOn
$set = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -RestartCount 9999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
$prn = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U
Register-ScheduledTask -TaskName "AuctionTunnel" -Action $act -Trigger $trg -Settings $set -Principal $prn -Force
```
- `S4U` = 창 없이 백그라운드(로그오프해도 유지) · `IgnoreNew` = 중복 실행 불가 · `RestartCount` = autossh 대체(끊기면 1분 내 재시작). 키인증(passphrase 없는 키) 선행 필요. 시작프로그램 VBS/while 루프는 쓰지 말 것(중복 원인).

**VM — 죽은 터널 자동 정리 (`/etc/ssh/sshd_config.d/60-tunnel-keepalive.conf`):**
```
ClientAliveInterval 30
ClientAliveCountMax 3
```
→ 끊긴 reverse-tunnel 세션을 ~90초 내 종료해 1080 포트를 신속 해제(좀비·포트점유 예방). `sudo sshd -t && sudo systemctl reload ssh`.

**VM — 사전 경보:** `scripts/tunnel-health.sh`를 crontab `0 */3 * * *`로. egress가 집 IP가 아니면(다운) **상태 변화 시에만** 텔레그램. (크롤 시점 헬스체크 `daily-parse.sh`와 별개로, 새벽 크롤 전에 다운을 미리 감지.)

**홈 PC 절전 금지:** `powercfg /change standby-timeout-ac 0` + 덮개 닫을 때 "아무것도 안 함"(전원 연결 시) — 새벽 크롤 때 깨어 있어야 함.

> 꼬였을 때 리셋: 홈 PC **재부팅**(누적 런처 정리) → 로그인 시 작업이 무창 단일 터널 자동 시작. VM에서 `ss -tn | grep :22 | grep <집IP>` 가 1줄이면 정상.

---

## 6. 호출량 설계 — 문건·송달 내역 수집 (`npm run collect:docs`)

법원경매정보 호출을 늘리는 수집이라 한도를 코드에 박아 둔다(`scripts/case-docs-budget.ts`).

| 항목 | 값 | 근거 |
|---|---|---|
| 사건당 요청 | 1건 (`/pgj/pgj15A/selectDlvrOfdocDtsDtl.on`) | 문건·송달 목록이 한 응답에 같이 온다 |
| 실행당 세션 | 1회 (`/pgj/index.on` GET 1건) | 기존 결과 수집과 같은 방식 |
| 하루 상한 | 기본 120건, 환경변수로 올려도 400건 | `CASE_DOCS_LIMIT`, `CASE_DOCS_HARD_LIMIT` |
| 요청 간격 | 전역 최소 2.5초, 사건 사이 1.5~3.5초 쉼 | 실측 평균 3초(12건 36초). 120건이면 6~8분 |
| 실행 시각 | 20:00 저녁 수집(`deploy/evening-collect.sh`) 안, 결과 수집 뒤 | 다른 법원경매 수집과 겹치지 않게 순차 실행 |
| 재수집 주기 | 관심·검토 20시간 / 추천 후보 3일(기일 3일 전부터 20시간) / 그 밖 7일 | 같은 사건을 매일 다시 받지 않는다 |
| 멈춤 조건 | `ipcheck=false` 1회, 또는 연속 실패 5건 | 차단·장애 때 헛호출을 하지 않는다 |

비교: 같은 저녁 배치의 결과 수집은 최대 45건(`RESULT_LIMIT` 30 + `RESULT_BACKFILL_LIMIT` 15), 아침 배치는 최대 660건이다.
진행 중인 수도권 사건은 약 9천 건이라 하루 120건으로는 전부를 볼 수 없다. 그래서 관심 표시한 물건 → 추천 후보 → 기일이 가까운 사건 순으로
고르고, 화면에는 수집하지 않은 사건을 "아직 수집하지 않음"으로 밝힌다. 끄려면 `CASE_DOCS_LIMIT=0`.

## 7. 호출량 설계 — 경매 예정 사건 수집 (`npm run collect:upcoming`)

배당요구종기 공고(`PGJ142M01`)는 법원 + 담당계를 골라야 목록이 나온다(담당계를 비우면 0건). 그래서 법원 1곳을 훑는 데
담당계 목록 1건 + 담당계 수만큼의 요청이 든다. 한도는 `scripts/upcoming-budget.ts`에 박아 둔다.

| 항목 | 값 | 근거 |
|---|---|---|
| 법원당 요청 | 1건(`/pgj/pgj002/selectCortOfcDeptLst.on`) + 담당계마다 1건(`/pgj/pgj142/searchDstrtDemnLstprdPbanc.on`) | 서울서부는 담당계 9곳 → 10건, 고양지원은 18곳 → 19건(2026-12-04 실측, 770건) |
| 실행당 세션 | 1회 (`/pgj/index.on` GET 1건) | 다른 수집과 같은 방식 |
| 하루 요청 상한 | 기본 60건, 환경변수로 올려도 200건 | `UPCOMING_REQUEST_LIMIT`, `UPCOMING_HARD_REQUEST_LIMIT` |
| 법원 재수집 주기 | 7일 (`UPCOMING_SWEEP_DAYS`, 최소 3일) | 공고는 개시결정 뒤 한 번 올라와 종기(2~3달 뒤)까지 그대로 있다 |
| 요청 간격 | 전역 최소 2.5초, 요청 사이 1.5~3.5초 쉼 | 문건 수집과 같다. 60건이면 3~4분 |
| 실행 시각 | 20:00 저녁 수집 안, 문건 수집 뒤 | 법원경매정보 호출이 겹치지 않게 순차 실행 |
| 멈춤 조건 | `ipcheck=false` 1회, 또는 법원 2곳 연속 실패 | 차단·장애 때 헛호출을 하지 않는다 |

수도권 법원 16곳을 다 훑으면 160~300건(법원당 10~19건)이라 하루 60건으로는 3~5일 걸리고, 그 뒤로는 7일마다 같은 양이 나뉘어 나간다.
법원은 통째로만 저장한다(담당계 하나라도 실패하면 그 법원은 다음 날 다시). 담당계 수를 모르는 법원은 13건으로 어림하고,
어림이 남은 상한을 넘으면 그 법원부터 시작하지 않는다. 어림이 상한 전체보다 큰 법원은 요청 없이 오류로만 남기고 건너뛰며,
훑을 법원이 하나도 없는 날에는 세션도 열지 않는다. 끄려면 `UPCOMING_REQUEST_LIMIT=0`.

좌표는 법원경매정보가 아니라 카카오 주소 검색(`KAKAO_REST_KEY`, 기존 입지분석과 같은 키)으로 찾는다. 한 번 실행에
`UPCOMING_GEOCODE_LIMIT`(기본 1,500)건까지, 연속 20건을 못 찾으면 멈춘다.

저녁 배치의 법원경매정보 호출 합계(기본값): 결과 수집 최대 45건 + 문건 120건 + 예정 사건 60건 = 225건.

