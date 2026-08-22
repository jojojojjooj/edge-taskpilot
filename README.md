# TaskPilot

**Microsoft Edge용 로컬 AI 기반 웹업무 자동화 확장프로그램**입니다. TaskPilot은 DOM 기반 클릭·입력 기록, 페이지 요소 감지, 시각 오버레이, Gemma 4 E2B 로컬 AI 제안, 실행 전 승인, JSON 워크플로우 라이브러리를 제공합니다.

> 이 프로젝트는 운영체제 전체를 조작하는 오토마우스가 아닙니다. Edge의 일반 웹페이지에서 CSS 선택자로 식별된 요소만 다루며, 민감 입력 필드와 영향이 큰 행동은 안전 정책으로 제한합니다.

## 핵심 기능

| 영역 | 제공 기능 |
| --- | --- |
| 기록·재생 | 클릭, 입력, 선택, 키, 스크롤을 기록하고 승인 뒤 재생합니다. |
| 로컬 AI | Ollama OpenAI 호환 API와 `gemma4:e2b`를 기본값으로 사용해 행동 초안을 만듭니다. |
| 제어 흐름 v2 | `if`, `forEach`, `repeat`, `retry`, `waitFor`, `waitForText`, `assertVisibleText`, `log`를 제한된 범위에서 실행합니다. |
| 안전 | 최대 60초, 최대 80개 행동, 최대 40회 반복, 최대 3회 재시도와 민감 화면·도메인 변경 중단을 적용합니다. |
| 워크플로우 이동 | v1 선형 워크플로우와 v2 제어 흐름 워크플로우를 JSON으로 내보내고 검증 후 가져옵니다. |
| 화면 관찰 | 감지 요소는 청록색, 클릭·입력·자동화 대상은 앰버색으로 표시합니다. |

## 설치

1. 릴리스 ZIP을 압축 해제합니다.
2. Edge 주소창에서 `edge://extensions`를 엽니다.
3. **개발자 모드**를 켜고 **압축해제된 확장 프로그램 로드**를 누릅니다.
4. `manifest.json`이 있는 `extension` 폴더를 선택합니다.

## Gemma 4 E2B 로컬 연결

Ollama를 설치한 뒤 다음을 실행합니다.

```powershell
ollama pull gemma4:e2b
ollama serve
```

확장 프로그램 설정에서 다음 값을 확인하고 **연결 확인**을 누르세요.

```text
Endpoint: http://127.0.0.1:11434/v1/chat/completions
Model:    gemma4:e2b
```

Ollama OpenAI 호환 API는 Chat Completions와 JSON 응답 모드를 지원합니다.[1]

## 제어 흐름 워크플로우

v0.5.0부터 `examples/control-flow-review-workflow.v2.json`과 같은 v2 JSON을 가져올 수 있습니다. 엔진은 선언형 노드만 해석하며, AI가 좌표·임의 자바스크립트·네트워크 요청을 생성하거나 실행할 수는 없습니다.

```json
{
  "format": "taskpilot-workflow",
  "version": 2,
  "safety": { "maxIterations": 20, "stopOnUnexpectedPage": true, "stopOnLoginPrompt": true },
  "steps": [
    { "type": "if", "condition": { "type": "exists", "selector": "#ready" }, "then": [] },
    { "type": "forEach", "selector": "table tbody tr", "limit": 10, "itemAlias": "row", "body": [] }
  ]
}
```

상세 스키마와 제한은 [제어 흐름 스키마 문서](docs/CONTROL_FLOW_SCHEMA.md)를 보세요.

## 개발·검증

```bash
pnpm check
node tests/workflow-engine.test.mjs
node --check extension/background.js
```

## 보안과 책임 있는 사용

테스트 계정과 비민감 데이터로 먼저 검증하세요. 제출·전송·삭제·결제·저장 덮어쓰기처럼 되돌리기 어려운 행동은 워크플로우에 넣지 않거나, 반드시 승인 요구 행동으로 표시해야 합니다. 보안 이슈는 공개 이슈가 아니라 [SECURITY.md](SECURITY.md)의 절차를 따라 신고해 주세요.

## 라이선스와 기여

이 프로젝트는 [MIT 라이선스](LICENSE)로 배포합니다. 기여 절차는 [CONTRIBUTING.md](CONTRIBUTING.md)를 참고하세요.

## References

[1] [Ollama Docs — OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility)
