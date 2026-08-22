/**
 * TaskPilot control-flow engine. It interprets only a bounded, declarative subset.
 * The engine never creates browser actions itself: a caller supplies deterministic page helpers.
 */
export const WORKFLOW_FORMAT = "taskpilot-workflow";
export const WORKFLOW_VERSION = 2;
const STEP_TYPES = new Set(["action", "waitFor", "waitForText", "assertVisibleText", "if", "forEach", "repeat", "retry", "log"]);
const MAX_DEPTH = 8;
const MAX_NODES = 160;
const MAX_ACTIONS = 80;
const MAX_ITERATIONS = 40;
const MAX_RETRIES = 3;

const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

function boundedText(value, max = 600) { return typeof value === "string" ? value.replace(/[\u0000-\u001F]/g, " ").slice(0, max).trim() : ""; }
function boundedInt(value, fallback, min, max) { const number = Number(value); return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.floor(number))) : fallback; }

function normalizeCondition(condition, depth = 0) {
  if (!condition || depth > 5) return null;
  if (Array.isArray(condition.all)) { const all = condition.all.map((item) => normalizeCondition(item, depth + 1)).filter(Boolean).slice(0, 12); return all.length ? { all } : null; }
  if (Array.isArray(condition.any)) { const any = condition.any.map((item) => normalizeCondition(item, depth + 1)).filter(Boolean).slice(0, 12); return any.length ? { any } : null; }
  if (condition.not) { const not = normalizeCondition(condition.not, depth + 1); return not ? { not } : null; }
  if (!['exists', 'notExists', 'textIncludes', 'textEquals'].includes(condition.type)) return null;
  const selector = boundedText(condition.selector, 600);
  const value = boundedText(condition.value, 240);
  if (!selector || (['textIncludes', 'textEquals'].includes(condition.type) && !value)) return null;
  return { type: condition.type, selector, value };
}

function normalizeStep(raw, normalizeAction, depth = 0, budget = { nodes: 0 }) {
  if (!raw || depth > MAX_DEPTH || budget.nodes >= MAX_NODES || !STEP_TYPES.has(raw.type)) return null;
  budget.nodes += 1;
  const id = boundedText(raw.id, 80) || crypto.randomUUID();
  const onFailure = ['stop', 'continue'].includes(raw.onFailure) ? raw.onFailure : 'stop';
  if (raw.type === 'action') { const action = normalizeAction(raw.action); return action ? { id, type: 'action', action, onFailure } : null; }
  if (raw.type === 'log') { const message = boundedText(raw.message, 300); return message ? { id, type: 'log', message } : null; }
  if (raw.type === 'waitFor' || raw.type === 'waitForText' || raw.type === 'assertVisibleText') {
    const selector = boundedText(raw.selector, 600); const text = boundedText(raw.text, 240);
    if ((raw.type === 'waitFor' && !selector) || (raw.type !== 'waitFor' && !text)) return null;
    return { id, type: raw.type, selector, text, timeoutMs: boundedInt(raw.timeoutMs, 4000, 250, 10000), onFailure };
  }
  if (raw.type === 'if') {
    const condition = normalizeCondition(raw.condition); if (!condition) return null;
    const then = normalizeSteps(raw.then, normalizeAction, depth + 1, budget); const otherwise = normalizeSteps(raw.else, normalizeAction, depth + 1, budget);
    return { id, type: 'if', condition, then, else: otherwise };
  }
  if (raw.type === 'forEach') {
    const selector = boundedText(raw.selector, 600); const body = normalizeSteps(raw.body, normalizeAction, depth + 1, budget);
    if (!selector || !body.length) return null;
    return { id, type: 'forEach', selector, itemAlias: boundedText(raw.itemAlias, 30) || 'item', limit: boundedInt(raw.limit, 10, 1, 20), body };
  }
  if (raw.type === 'repeat') {
    const body = normalizeSteps(raw.body, normalizeAction, depth + 1, budget); if (!body.length) return null;
    return { id, type: 'repeat', count: boundedInt(raw.count, 1, 1, 10), body };
  }
  if (raw.type === 'retry') {
    const body = normalizeSteps(raw.body, normalizeAction, depth + 1, budget); if (!body.length) return null;
    return { id, type: 'retry', attempts: boundedInt(raw.attempts, 2, 1, MAX_RETRIES), body, delayMs: boundedInt(raw.delayMs, 600, 150, 3000) };
  }
  return null;
}

function normalizeSteps(steps, normalizeAction, depth = 0, budget = { nodes: 0 }) { return Array.isArray(steps) ? steps.map((step) => normalizeStep(step, normalizeAction, depth, budget)).filter(Boolean) : []; }

export function normalizeWorkflow(raw, normalizeAction) {
  if (!raw || typeof raw !== 'object') return null;
  const budget = { nodes: 0 };
  const steps = normalizeSteps(raw.steps, normalizeAction, 0, budget);
  if (!steps.length) return null;
  return {
    format: WORKFLOW_FORMAT,
    version: WORKFLOW_VERSION,
    id: boundedText(raw.id, 80) || crypto.randomUUID(),
    name: boundedText(raw.name, 70) || '제어 흐름 워크플로우',
    description: boundedText(raw.description, 220),
    tags: Array.isArray(raw.tags) ? raw.tags.map((tag) => boundedText(String(tag), 28)).filter(Boolean).slice(0, 8) : [],
    origin: boundedText(raw.origin, 250),
    variables: Object.fromEntries(Object.entries(raw.variables || {}).slice(0, 20).map(([key, value]) => [boundedText(key, 40), boundedText(String(value), 240)]).filter(([key]) => key)),
    safety: {
      maxIterations: boundedInt(raw.safety?.maxIterations, 20, 1, MAX_ITERATIONS),
      stopOnUnexpectedPage: raw.safety?.stopOnUnexpectedPage !== false,
      stopOnLoginPrompt: raw.safety?.stopOnLoginPrompt !== false
    },
    steps,
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    source: raw.source === 'import' ? 'import' : 'control-flow'
  };
}

export function collectWorkflowActions(steps, result = []) {
  (steps || []).forEach((step) => {
    if (step.type === 'action') result.push(step.action);
    if (step.type === 'if') { collectWorkflowActions(step.then, result); collectWorkflowActions(step.else, result); }
    if (['forEach', 'repeat', 'retry'].includes(step.type)) collectWorkflowActions(step.body, result);
  });
  return result.slice(0, MAX_ACTIONS);
}

function resolveTemplate(value, variables) { return typeof value === 'string' ? value.replace(/\$\{([\w.-]+)\}/g, (_match, key) => String(variables[key] ?? '')) : value; }
function resolveDeep(value, variables) { if (Array.isArray(value)) return value.map((item) => resolveDeep(item, variables)); if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveDeep(item, variables)])); return resolveTemplate(value, variables); }

export async function runWorkflow(workflow, helpers) {
  const logs = []; const runtime = { variables: { ...workflow.variables }, actions: 0, iterations: 0, startedAt: Date.now() };
  const log = (level, message, stepId) => logs.push({ at: Date.now(), level, message: boundedText(message, 300), stepId });
  const fail = (message, step) => { const error = new Error(message); error.stepId = step?.id; return error; };
  const condition = async (raw) => helpers.evaluateCondition(resolveDeep(raw, runtime.variables));
  const waitUntil = async (rawCondition, timeoutMs) => { const startedAt = Date.now(); while (Date.now() - startedAt < timeoutMs) { if (await condition(rawCondition)) return true; await helpers.sleep(130); } return false; };
  const runSteps = async (steps) => {
    for (const step of steps) {
      if (Date.now() - runtime.startedAt > 60000) throw fail('워크플로우 실행 시간 제한(60초)을 초과했습니다.', step);
      if (helpers.assertSafe) { const safety = await helpers.assertSafe(); if (!safety?.ok) throw fail(safety?.message || '워크플로우 안전 검사를 통과하지 못했습니다.', step); }
      try {
        if (step.type === 'log') { log('info', resolveTemplate(step.message, runtime.variables), step.id); continue; }
        if (step.type === 'action') {
          if (++runtime.actions > MAX_ACTIONS) throw fail(`행동 수 제한(${MAX_ACTIONS})을 초과했습니다.`, step);
          const result = await helpers.executeAction(resolveDeep(step.action, runtime.variables)); if (!result?.ok) throw fail(result?.message || '페이지 행동 실행에 실패했습니다.', step);
          log('action', `${step.action.type} · ${step.action.label || step.action.selector}`, step.id); continue;
        }
        if (step.type === 'waitFor') { const present = await waitUntil({ type: 'exists', selector: step.selector }, step.timeoutMs); if (!present) throw fail('대기한 화면 요소를 찾지 못했습니다.', step); continue; }
        if (step.type === 'waitForText') { const present = await waitUntil({ type: 'textIncludes', selector: 'body', value: step.text }, step.timeoutMs); if (!present) throw fail('대기한 문구를 찾지 못했습니다.', step); continue; }
        if (step.type === 'assertVisibleText') { if (!(await condition({ type: 'textIncludes', selector: 'body', value: step.text }))) throw fail('예상한 화면 문구를 찾지 못했습니다.', step); continue; }
        if (step.type === 'if') { const result = await condition(step.condition); log('branch', result ? '조건 참: then 분기' : '조건 거짓: else 분기', step.id); await runSteps(result ? step.then : step.else); continue; }
        if (step.type === 'forEach') {
          const selectors = await helpers.resolveElements(resolveTemplate(step.selector, runtime.variables), step.limit);
          for (let index = 0; index < selectors.length; index += 1) { if (++runtime.iterations > workflow.safety.maxIterations) throw fail(`반복 상한(${workflow.safety.maxIterations})을 초과했습니다.`, step); const previous = runtime.variables[step.itemAlias]; runtime.variables[step.itemAlias] = selectors[index]; runtime.variables[`${step.itemAlias}.index`] = String(index); await runSteps(step.body); if (previous === undefined) delete runtime.variables[step.itemAlias]; else runtime.variables[step.itemAlias] = previous; }
          log('loop', `${selectors.length}개 요소 반복 완료`, step.id); continue;
        }
        if (step.type === 'repeat') { for (let index = 0; index < step.count; index += 1) { if (++runtime.iterations > workflow.safety.maxIterations) throw fail(`반복 상한(${workflow.safety.maxIterations})을 초과했습니다.`, step); runtime.variables.repeatIndex = String(index); await runSteps(step.body); } delete runtime.variables.repeatIndex; continue; }
        if (step.type === 'retry') { let completed = false; let lastError; for (let attempt = 1; attempt <= step.attempts; attempt += 1) { try { await runSteps(step.body); completed = true; break; } catch (error) { lastError = error; log('retry', `${attempt}/${step.attempts} 시도 실패: ${error.message}`, step.id); if (attempt < step.attempts) await helpers.sleep(step.delayMs); } } if (!completed) throw lastError; }
      } catch (error) { if (step.onFailure === 'continue') { log('warning', error.message, step.id); continue; } throw error; }
    }
  };
  try { await runSteps(workflow.steps); return { ok: true, message: `${runtime.actions}개 행동, ${runtime.iterations}회 반복을 완료했습니다.`, logs, runtime: { actions: runtime.actions, iterations: runtime.iterations } }; }
  catch (error) { return { ok: false, message: error?.message || '워크플로우 실행이 중단됐습니다.', failedStepId: error?.stepId, logs, runtime: { actions: runtime.actions, iterations: runtime.iterations } }; }
}
