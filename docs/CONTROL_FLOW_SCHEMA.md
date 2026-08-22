# TaskPilot Control-Flow Workflow Schema v2

## 설계 목적

v2는 선형 `actions` 배열의 한계를 보완하기 위해, 제한된 선언형 제어 노드를 제공합니다. 이 엔진은 페이지의 요소를 직접 해석하지만, 임의 JavaScript, 좌표 생성, 네트워크 호출, 자동 제출을 제공하지 않습니다.

| 노드 | 역할 | 안전 상한 |
| --- | --- | --- |
| `action` | 허용 행동 하나를 실행 | 전체 80개 행동 |
| `if` | 조건 결과에 따라 `then` 또는 `else` 실행 | 중첩 깊이 8 |
| `forEach` | 보이는 요소 선택자를 순회 | 최대 20개 요소, 전체 반복 40회 |
| `repeat` | 고정 횟수만큼 본문 실행 | 최대 10회, 전체 반복 40회 |
| `retry` | 본문 실패 시 제한적으로 재시도 | 최대 3회 |
| `waitFor` | 선택자가 보일 때까지 대기 | 최대 10초 |
| `waitForText` | 본문 문구가 보일 때까지 대기 | 최대 10초 |
| `assertVisibleText` | 현재 화면 문구를 검증 | 실패 시 기본 중단 |
| `log` | 실행 로그 기록 | 브라우저 행동 없음 |

## 형식

```json
{
  "format": "taskpilot-workflow",
  "version": 2,
  "name": "업무 검토 흐름",
  "origin": "https://example.gov",
  "variables": { "reviewStatus": "미처리" },
  "safety": {
    "maxIterations": 20,
    "stopOnUnexpectedPage": true,
    "stopOnLoginPrompt": true
  },
  "steps": []
}
```

문자열 안의 `${variable}`은 `variables` 또는 반복 항목 별칭으로 치환됩니다. `forEach`의 `itemAlias`가 `row`이면 본문에서 `${row}`을 사용할 수 있습니다.

## 조건

```json
{ "type": "exists", "selector": "#ready" }
{ "type": "notExists", "selector": ".loading" }
{ "type": "textIncludes", "selector": "body", "value": "조회 완료" }
{ "type": "textEquals", "selector": "#status", "value": "미처리" }
{ "all": [ { "type": "exists", "selector": "#ready" } ] }
{ "any": [ { "type": "exists", "selector": ".notice" } ] }
{ "not": { "type": "exists", "selector": ".error" } }
```

## 안전 동작

실행 전과 각 노드 전에 현재 도메인과 로그인·민감 입력 화면을 확인합니다. 60초 실행 시간, 80개 행동, 중첩 깊이, 반복·재시도 상한을 넘기면 중단합니다. `requiresHumanApproval`이 있는 행동 또는 제출·삭제·결제·전송으로 보이는 행동이 포함된 워크플로우는 팝업의 이중 승인 없이는 실행되지 않습니다.
