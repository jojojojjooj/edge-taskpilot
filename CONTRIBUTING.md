# Contributing to TaskPilot

버그 수정과 기능 제안은 환영합니다. 변경 전에는 관련 이슈를 만들거나 기존 이슈를 확인하고, 한 변경 범위에 집중한 브랜치를 사용해 주세요.

## 개발 원칙

모든 페이지 행동은 CSS 선택자 기반이어야 하며, 좌표 기반 행동·임의 스크립트 실행·자동 제출은 허용하지 않습니다. 민감 필드 제외, 영향 큰 행동 승인, 반복 상한, 타임아웃, 화면 검증을 약화하는 변경은 수용하지 않습니다.

## Pull Request 확인 목록

```bash
pnpm check
node tests/workflow-engine.test.mjs
node --check extension/background.js
node --check extension/content.js
node --check extension/popup.js
```

새 제어 노드는 스키마 문서, 정규화 제한, 실행 상한, 실패 처리, 테스트를 함께 추가해야 합니다.
