import { normalizeWorkflow, runWorkflow } from "../extension/workflow-engine.js";

const normalizeAction = (action) => action?.type && ["click", "wait"].includes(action.type) ? { ...action, requiresHumanApproval: Boolean(action.requiresHumanApproval) } : null;

const rawWorkflow = {
  format: "taskpilot-workflow",
  version: 2,
  name: "엔진 통합 검증",
  safety: { maxIterations: 10 },
  steps: [
    { id: "ready", type: "if", condition: { type: "exists", selector: "#ready" }, then: [
      { id: "rows", type: "forEach", selector: "#rows > tr", limit: 2, itemAlias: "row", body: [
        { id: "open", type: "action", action: { type: "click", selector: "${row} .detail", label: "상세 열기" } }
      ] },
      { id: "twice", type: "repeat", count: 2, body: [
        { id: "pause", type: "action", action: { type: "wait", duration: 120, label: "화면 안정화" } }
      ] },
      { id: "retry", type: "retry", attempts: 2, delayMs: 1, body: [
        { id: "retry-action", type: "action", action: { type: "click", selector: "#retry", label: "재시도 대상" } }
      ] }
    ], else: [{ id: "stop-log", type: "log", message: "준비되지 않은 화면" }] }
  ]
};

const workflow = normalizeWorkflow(rawWorkflow, normalizeAction);
if (!workflow) throw new Error("워크플로우 정규화에 실패했습니다.");

const executed = [];
let retryAttempts = 0;
const result = await runWorkflow(workflow, {
  sleep: async () => undefined,
  evaluateCondition: async (condition) => condition.type === "exists" && condition.selector === "#ready",
  resolveElements: async () => ["#row-1", "#row-2"],
  executeAction: async (action) => {
    executed.push(action);
    if (action.selector === "#retry") { retryAttempts += 1; return retryAttempts === 1 ? { ok: false, message: "첫 시도 실패" } : { ok: true }; }
    return { ok: true };
  }
});

if (!result.ok) throw new Error(result.message);
if (executed.filter((action) => action.selector?.includes("#row-")).length !== 2) throw new Error("forEach 반복 실행 수가 맞지 않습니다.");
if (executed.filter((action) => action.type === "wait").length !== 2) throw new Error("repeat 반복 실행 수가 맞지 않습니다.");
if (retryAttempts !== 2) throw new Error("retry 재시도 횟수가 맞지 않습니다.");
if (result.runtime.iterations !== 4) throw new Error("반복 카운터가 예상과 다릅니다.");
console.log("workflow-engine.test.mjs: PASS", result.runtime);
