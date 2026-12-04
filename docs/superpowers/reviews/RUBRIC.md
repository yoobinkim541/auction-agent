# Roadmap Stage Review Rubric

로드맵(`docs/superpowers/specs/2026-12-04-free-parity-roadmap-design.md`)의 각 단계는 외부 리뷰어(Antigravity CLI `agy`)가 이 기준으로 채점한다. 95점 이상이고 `high` 지적이 없어야 단계를 닫는다.

## Reviewer Rules

- 읽기 전용이다. 파일을 고치거나 만들지 않는다. 배포·DB 변경 명령을 실행하지 않는다.
- 주장마다 근거(`파일:줄`)를 단다. 코드를 읽지 않고 추측한 지적은 쓰지 않는다.
- spec·plan에 "하지 않는다"고 적힌 범위(Non-Goals)는 감점하지 않는다. 다만 Non-Goals가 로드맵 단계의 목적을 비울 정도면 지적한다.
- 점수를 후하게 주지 않는다. 실제 사용자가 돈을 잃을 수 있는 잘못된 표시·계산은 `high`다.

## Criteria (100)

| 항목 | 배점 | 본다 |
|---|---|---|
| Spec 일치 | 20 | spec·plan의 요구가 빠짐없이 구현됐는가. 구현이 spec에 없는 일을 하지 않는가. plan 체크 표시가 사실인가 |
| 정확성 | 30 | 계산·SQL·파싱·경계값(빈 값, 0, null, 범위 밖)·동시성·오류 경로 |
| 사용자 안전 | 20 | 화면 문구가 자료의 한계를 숨기지 않는가. 추정치를 확정처럼 보이게 하지 않는가. 법적 판단을 단정하지 않는가 |
| 검증 | 15 | 테스트가 실제 버그를 잡는가. spec의 Testing 항목이 실행됐는가 |
| 코드 품질 | 15 | 기존 패턴 재사용, 죽은 코드·임시 코드·`any` 없음, 불필요한 연산·복사 없음 |

## Output

마지막에 아래 JSON 한 덩어리만 ```json 블록으로 낸다.

```json
{
  "stage": "R1",
  "score": 0,
  "criteria": { "spec": 0, "correctness": 0, "safety": 0, "verification": 0, "quality": 0 },
  "findings": [
    { "severity": "high|medium|low", "where": "path:line", "problem": "…", "fix": "…" }
  ],
  "verdict": "pass|revise"
}
```
