import { collectWorkflowActions, normalizeWorkflow, runWorkflow } from "./workflow-engine.js";

/**
 * Operational Cartography: all AI actions remain drafts, and web element watchers only detect and report.
 * TaskPilot never turns a detected page element into an automatic external action.
 */

const STORAGE = {
  macros: "taskpilot.macros",
  recording: "taskpilot.recording",
  settings: "taskpilot.settings",
  draft: "taskpilot.draft",
  detectors: "taskpilot.detectors"
};

const DEFAULT_SETTINGS = {
  endpoint: "http://127.0.0.1:11434/v1/chat/completions",
  model: "gemma4:e2b",
  safeMode: true,
  userPrompt: "반복 업무를 줄이는 작고 되돌릴 수 있는 다음 단계를 제안하세요. CSS 선택자만 사용하고 좌표를 만들지 마세요. 제출·삭제·결제·전송은 반드시 승인 필요로 표시하세요.",
  detectionPrecision: "balanced",
  detectionDebounceMs: 180,
  overlayDetectionColor: "#0C9CAB",
  overlayInteractionColor: "#C98420",
  overlayOpacity: 0.12,
  overlayShowLabels: true,
  interactionHighlightMs: 2400
};

const ALLOWED_ACTIONS = new Set(["click", "type", "select", "key", "scroll", "wait"]);
const MAX_DETECTORS = 30;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function storageGet(keys) { return chrome.storage.local.get(keys); }
async function storageSet(value) { return chrome.storage.local.set(value); }

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) throw new Error("활성화된 일반 웹 페이지를 찾지 못했습니다.");
  if (!/^https?:/i.test(tab.url)) throw new Error("요소 감지는 일반 웹 페이지(http/https)에서만 사용할 수 있습니다.");
  return tab;
}

function nowLabel() {
  return new Intl.DateTimeFormat("ko-KR", { dateStyle: "short", timeStyle: "short" }).format(new Date());
}

function safeText(value, length = 480) {
  return typeof value === "string" ? value.replace(/[\u0000-\u001F]/g, " ").slice(0, length).trim() : "";
}

function safeHexColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value).toUpperCase() : fallback;
}

function normalizeSettings(input = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...input };
  settings.endpoint = safeText(settings.endpoint, 300);
  settings.model = safeText(settings.model, 120);
  settings.userPrompt = safeText(settings.userPrompt, 1400);
  settings.safeMode = settings.safeMode !== false;
  settings.detectionPrecision = ["balanced", "strict"].includes(settings.detectionPrecision) ? settings.detectionPrecision : "balanced";
  settings.detectionDebounceMs = [180, 360, 650].includes(Number(settings.detectionDebounceMs)) ? Number(settings.detectionDebounceMs) : 180;
  settings.overlayDetectionColor = safeHexColor(settings.overlayDetectionColor, DEFAULT_SETTINGS.overlayDetectionColor);
  settings.overlayInteractionColor = safeHexColor(settings.overlayInteractionColor, DEFAULT_SETTINGS.overlayInteractionColor);
  settings.overlayOpacity = [0.08, 0.12, 0.2, 0.28].includes(Number(settings.overlayOpacity)) ? Number(settings.overlayOpacity) : 0.12;
  settings.overlayShowLabels = settings.overlayShowLabels !== false;
  settings.interactionHighlightMs = [1600, 2400, 4200].includes(Number(settings.interactionHighlightMs)) ? Number(settings.interactionHighlightMs) : 2400;
  return settings;
}

function originFromUrl(url) {
  try { return new URL(url).origin; } catch { return ""; }
}

function isRiskyAction(action) {
  if (action?.requiresHumanApproval) return true;
  const label = `${action?.label || ""} ${action?.text || ""}`.toLowerCase();
  return /(submit|delete|remove|pay|purchase|send|transfer|제출|삭제|결제|구매|송금|전송)/i.test(label);
}

function normalizeAction(action) {
  if (!action || !ALLOWED_ACTIONS.has(action.type)) return null;
  const normalized = {
    type: action.type,
    selector: safeText(action.selector, 600),
    label: safeText(action.label, 160),
    text: safeText(action.text, 700),
    value: safeText(action.value, 800),
    key: safeText(action.key, 40),
    x: Number.isFinite(action.x) ? Math.max(0, Math.floor(action.x)) : undefined,
    y: Number.isFinite(action.y) ? Math.max(0, Math.floor(action.y)) : undefined,
    duration: Number.isFinite(action.duration) ? Math.min(10000, Math.max(100, Math.floor(action.duration))) : undefined,
    requiresHumanApproval: Boolean(action.requiresHumanApproval)
  };
  if (["click", "type", "select", "key"].includes(normalized.type) && !normalized.selector) return null;
  if (normalized.type === "type" && (!normalized.value || action.masked)) return null;
  return normalized;
}

function normalizeDetector(input, tab, existing = {}) {
  const selector = safeText(input?.selector, 500);
  const text = safeText(input?.text, 240);
  if (!selector && !text) throw new Error("CSS 선택자 또는 감지할 문구 중 하나는 입력해야 합니다.");
  const origin = originFromUrl(tab.url);
  if (!origin) throw new Error("현재 페이지 주소를 분석하지 못했습니다.");
  return {
    id: existing.id || crypto.randomUUID(),
    name: safeText(input?.name, 70) || (selector ? `요소 감지 · ${selector.slice(0, 34)}` : `문구 감지 · ${text.slice(0, 34)}`),
    origin,
    selector,
    text,
    enabled: input?.enabled !== false,
    createdAt: existing.createdAt || Date.now(),
    lastDetectedAt: existing.lastDetectedAt || null,
    lastUrl: existing.lastUrl || "",
    lastMatch: existing.lastMatch || "",
    isPresent: Boolean(existing.isPresent),
    lastTabId: existing.lastTabId || null
  };
}

function parseModelContent(payload) {
  const candidate = payload?.choices?.[0]?.message?.content ?? payload?.message?.content ?? payload?.response ?? payload;
  if (typeof candidate === "object") return candidate;
  const raw = String(candidate || "").trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  return JSON.parse(raw);
}

function buildLocalPrompt(context, userPrompt) {
  return [
    "You are TaskPilot, a private browser-workflow assistant. Return JSON only; never use Markdown.",
    "The user wants the next small, reversible steps for the current browser task.",
    "Do not request, infer, or expose passwords, payment details, authentication codes, private messages, or hidden page content.",
    "Never propose irreversible actions (purchase, payment, submission, deletion, sending messages) unless you mark requiresHumanApproval true.",
    "Only use CSS selectors exactly present in the supplied interactive elements. Do not invent selectors.",
    "Allowed action types: click, type, select, key, scroll, wait. Type actions may only contain a value when the field is not sensitive.",
    "Return exactly this object shape: {summary:string, intent:string, assumptions:string[], actions:[{type:string, selector?:string, label?:string, value?:string, key?:string, x?:number, y?:number, duration?:number, requiresHumanApproval?:boolean}]}",
    `Additional user instruction: ${safeText(userPrompt, 1400) || "없음"}`,
    "Context follows:",
    JSON.stringify(context)
  ].join("\n");
}

async function requestLocalPlan(context) {
  const { [STORAGE.settings]: settings = DEFAULT_SETTINGS } = await storageGet(STORAGE.settings);
  const configuration = { ...DEFAULT_SETTINGS, ...settings };
  const response = await fetch(configuration.endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: configuration.model,
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Answer with one valid JSON object only." },
        { role: "user", content: buildLocalPrompt(context, configuration.userPrompt) }
      ]
    })
  });
  if (!response.ok) throw new Error(`로컬 AI 응답 오류: ${response.status}`);
  const parsed = parseModelContent(await response.json());
  const actions = Array.isArray(parsed?.actions) ? parsed.actions.map(normalizeAction).filter(Boolean).slice(0, 12) : [];
  return {
    id: crypto.randomUUID(), createdAt: Date.now(),
    summary: safeText(parsed?.summary, 500) || "현재 화면을 검토했지만 실행 가능한 동작을 확정하지 못했습니다.",
    intent: safeText(parsed?.intent, 300),
    assumptions: Array.isArray(parsed?.assumptions) ? parsed.assumptions.map((item) => safeText(item, 240)).filter(Boolean).slice(0, 6) : [], actions
  };
}

async function sendToTab(tabId, message) {
  try { return await chrome.tabs.sendMessage(tabId, message); }
  catch { throw new Error("이 페이지에는 TaskPilot을 연결할 수 없습니다. 일반 웹 페이지(http/https)에서 다시 시도하세요."); }
}

async function broadcastDetectors(detectors, suppliedSettings) {
  const settings = normalizeSettings(suppliedSettings || (await storageGet(STORAGE.settings))[STORAGE.settings]);
  const tabs = await chrome.tabs.query({});
  await Promise.all(tabs.filter((tab) => /^https?:/i.test(tab.url || "")).map(async (tab) => {
    const rules = detectors.filter((detector) => detector.enabled && detector.origin === originFromUrl(tab.url));
    try { await chrome.tabs.sendMessage(tab.id, { type: "SYNC_DETECTORS", detectors: rules, settings }); } catch { /* not yet injected */ }
  }));
}

async function executeActions(tabId, rawActions, approveHighRisk = false) {
  const { [STORAGE.settings]: settings = DEFAULT_SETTINGS } = await storageGet(STORAGE.settings);
  const actions = rawActions.map(normalizeAction).filter(Boolean);
  if (!actions.length) throw new Error("실행할 수 있는 동작이 없습니다.");
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index];
    if (settings.safeMode !== false && isRiskyAction(action) && !approveHighRisk) {
      return { ok: false, needsApproval: true, index, action, message: "제출·삭제·결제 등 영향이 큰 동작은 별도 확인이 필요합니다." };
    }
    if (action.type === "wait") { await sleep(action.duration || 600); continue; }
    const result = await sendToTab(tabId, { type: "PLAY_ACTION", action });
    if (!result?.ok) return { ok: false, index, action, message: result?.error || "페이지에서 동작을 수행하지 못했습니다." };
    await sleep(220);
  }
  return { ok: true, message: `${actions.length}개 동작을 실행했습니다.` };
}

async function executeWorkflow(tabId, rawWorkflow, approveHighRisk = false) {
  const workflow = normalizeWorkflow(rawWorkflow, normalizeAction);
  if (!workflow) return { ok: false, message: "제어 흐름 워크플로우 형식이 올바르지 않습니다." };
  const { [STORAGE.settings]: storedSettings = DEFAULT_SETTINGS } = await storageGet(STORAGE.settings);
  const settings = normalizeSettings(storedSettings);
  const allActions = collectWorkflowActions(workflow.steps);
  if (settings.safeMode && allActions.some(isRiskyAction) && !approveHighRisk) return { ok: false, needsApproval: true, message: "워크플로우에 영향이 큰 행동이 포함되어 별도 승인이 필요합니다." };
  const origin = originFromUrl((await chrome.tabs.get(tabId)).url || "");
  if (workflow.origin && workflow.safety.stopOnUnexpectedPage && workflow.origin !== origin) return { ok: false, message: "워크플로우가 저장된 도메인과 현재 페이지가 다릅니다." };
  return runWorkflow(workflow, {
    sleep,
    executeAction: (action) => executeActions(tabId, [action], approveHighRisk),
    assertSafe: async () => {
      const current = await chrome.tabs.get(tabId);
      const currentOrigin = originFromUrl(current.url || "");
      if (workflow.origin && workflow.safety.stopOnUnexpectedPage && workflow.origin !== currentOrigin) return { ok: false, message: "실행 중 페이지 도메인이 바뀌어 워크플로우를 중단했습니다." };
      if (!workflow.safety.stopOnLoginPrompt) return { ok: true };
      const safety = await sendToTab(tabId, { type: "CHECK_WORKFLOW_SAFETY" });
      return safety?.ok ? { ok: true } : { ok: false, message: safety?.message || "로그인 또는 민감 입력 화면을 감지해 워크플로우를 중단했습니다." };
    },
    evaluateCondition: async (condition) => {
      const result = await sendToTab(tabId, { type: "EVALUATE_WORKFLOW_CONDITION", condition });
      return Boolean(result?.ok && result.value);
    },
    resolveElements: async (selector, limit) => {
      const result = await sendToTab(tabId, { type: "RESOLVE_WORKFLOW_ELEMENTS", selector, limit });
      return result?.ok && Array.isArray(result.selectors) ? result.selectors : [];
    }
  });
}

async function detectorStateForActiveTab(detectors) {
  try {
    const tab = await getActiveTab();
    return detectors.map((detector) => ({ ...detector, isCurrentPage: detector.origin === originFromUrl(tab.url), isPresentOnCurrentTab: detector.lastTabId === tab.id && detector.isPresent }));
  } catch { return detectors; }
}

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "GET_STATE": {
      const stored = await storageGet([STORAGE.macros, STORAGE.recording, STORAGE.settings, STORAGE.draft, STORAGE.detectors]);
      return {
        macros: stored[STORAGE.macros] || [], recording: stored[STORAGE.recording] || { active: false, actions: [] },
        settings: normalizeSettings(stored[STORAGE.settings] || {}), draft: stored[STORAGE.draft] || null,
        detectors: await detectorStateForActiveTab(stored[STORAGE.detectors] || [])
      };
    }
    case "GET_DETECTORS_FOR_PAGE": {
      const origin = originFromUrl(sender.tab?.url || "");
      const stored = await storageGet([STORAGE.detectors, STORAGE.settings]);
      const detectors = stored[STORAGE.detectors] || [];
      return { detectors: detectors.filter((detector) => detector.enabled && detector.origin === origin), settings: normalizeSettings(stored[STORAGE.settings] || {}) };
    }
    case "SAVE_DETECTOR": {
      const tab = await getActiveTab();
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      const current = detectors.find((item) => item.id === message.detector?.id);
      const detector = normalizeDetector(message.detector, tab, current);
      const next = current ? detectors.map((item) => item.id === detector.id ? detector : item) : [detector, ...detectors].slice(0, MAX_DETECTORS);
      await storageSet({ [STORAGE.detectors]: next });
      await broadcastDetectors(next);
      return { ok: true, detector };
    }
    case "DELETE_DETECTOR": {
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      const next = detectors.filter((detector) => detector.id !== message.detectorId);
      await storageSet({ [STORAGE.detectors]: next }); await broadcastDetectors(next); return { ok: true };
    }
    case "SET_DETECTOR_ENABLED": {
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      const next = detectors.map((detector) => detector.id === message.detectorId ? { ...detector, enabled: Boolean(message.enabled), isPresent: false } : detector);
      await storageSet({ [STORAGE.detectors]: next }); await broadcastDetectors(next); return { ok: true };
    }
    case "TEST_DETECTOR": {
      const tab = await getActiveTab();
      const candidate = normalizeDetector(message.detector, tab);
      const { [STORAGE.settings]: settings = {} } = await storageGet(STORAGE.settings);
      return sendToTab(tab.id, { type: "TEST_DETECTOR", detector: candidate, settings: normalizeSettings(settings) });
    }
    case "ELEMENT_DETECTED": {
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      const next = detectors.map((detector) => detector.id === message.detectorId ? {
        ...detector, isPresent: true, lastTabId: sender.tab?.id || null, lastUrl: sender.tab?.url || "", lastDetectedAt: Date.now(), lastMatch: safeText(message.match, 180)
      } : detector);
      await storageSet({ [STORAGE.detectors]: next });
      if (sender.tab?.id) { await chrome.action.setBadgeText({ tabId: sender.tab.id, text: "!" }); await chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: "#0C9CAB" }); }
      return { ok: true };
    }
    case "ELEMENT_CLEARED": {
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      const next = detectors.map((detector) => detector.id === message.detectorId && detector.lastTabId === sender.tab?.id ? { ...detector, isPresent: false } : detector);
      await storageSet({ [STORAGE.detectors]: next });
      if (sender.tab?.id && !next.some((detector) => detector.isPresent && detector.lastTabId === sender.tab.id)) await chrome.action.setBadgeText({ tabId: sender.tab.id, text: "" });
      return { ok: true };
    }
    case "START_RECORDING": {
      const tab = await getActiveTab();
      const recording = { active: true, tabId: tab.id, title: tab.title || "이름 없는 업무", url: tab.url || "", startedAt: Date.now(), actions: [] };
      await storageSet({ [STORAGE.recording]: recording }); await sendToTab(tab.id, { type: "START_RECORDING" }); return { ok: true, recording };
    }
    case "STOP_RECORDING": {
      const { [STORAGE.recording]: recording } = await storageGet(STORAGE.recording);
      if (!recording?.active) return { ok: false, error: "진행 중인 기록이 없습니다." };
      await sendToTab(recording.tabId, { type: "STOP_RECORDING" }).catch(() => undefined);
      const { [STORAGE.macros]: macros = [] } = await storageGet(STORAGE.macros);
      const macro = { id: crypto.randomUUID(), name: safeText(message.name, 70) || `${recording.title.slice(0, 24)} · ${nowLabel()}`, createdAt: Date.now(), origin: originFromUrl(recording.url), url: recording.url, actions: recording.actions || [] };
      await storageSet({ [STORAGE.macros]: [macro, ...macros].slice(0, 25), [STORAGE.recording]: { active: false, actions: [] } }); return { ok: true, macro };
    }
    case "RECORD_ACTION": {
      const { [STORAGE.recording]: recording } = await storageGet(STORAGE.recording);
      if (!recording?.active || sender.tab?.id !== recording.tabId) return { ok: false };
      const action = normalizeAction(message.action); if (!action) return { ok: false };
      await storageSet({ [STORAGE.recording]: { ...recording, actions: [...recording.actions, { ...action, recordedAt: Date.now() }].slice(0, 600) } }); return { ok: true };
    }
    case "PLAY_MACRO": {
      const { [STORAGE.macros]: macros = [] } = await storageGet(STORAGE.macros); const macro = macros.find((item) => item.id === message.macroId);
      if (!macro) throw new Error("선택한 기록을 찾지 못했습니다."); const tab = await getActiveTab(); return executeActions(tab.id, macro.actions, Boolean(message.approveHighRisk));
    }
    case "ANALYZE_CURRENT_PAGE": {
      const tab = await getActiveTab(); const context = await sendToTab(tab.id, { type: "GET_CONTEXT" }); const draft = await requestLocalPlan(context);
      await storageSet({ [STORAGE.draft]: draft }); return { ok: true, draft };
    }
    case "EXECUTE_ACTIONS": { const tab = await getActiveTab(); return executeActions(tab.id, message.actions || [], Boolean(message.approveHighRisk)); }
    case "VALIDATE_CONTROL_WORKFLOW": { const workflow = normalizeWorkflow(message.workflow, normalizeAction); return workflow ? { ok: true, workflow, actionCount: collectWorkflowActions(workflow.steps).length } : { ok: false, error: "제어 흐름 워크플로우 형식이 올바르지 않습니다." }; }
    case "EXECUTE_CONTROL_WORKFLOW": { const tab = await getActiveTab(); return executeWorkflow(tab.id, message.workflow, Boolean(message.approveHighRisk)); }
    case "SAVE_SETTINGS": {
      const settings = normalizeSettings(message.settings || {});
      const { [STORAGE.detectors]: detectors = [] } = await storageGet(STORAGE.detectors);
      await storageSet({ [STORAGE.settings]: settings });
      await broadcastDetectors(detectors, settings);
      return { ok: true, settings };
    }
    case "TEST_LOCAL_AI": {
      const settings = normalizeSettings(message.settings || {});
      const response = await fetch(settings.endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: settings.model, messages: [{ role: "user", content: "Reply with JSON: {\"ok\":true}" }], temperature: 0 }) });
      if (!response.ok) throw new Error(`연결 확인 실패: ${response.status}`); return { ok: true, message: "로컬 AI 엔드포인트와 모델에 연결했습니다.", checkedAt: Date.now() };
    }
    case "DELETE_MACRO": {
      const { [STORAGE.macros]: macros = [] } = await storageGet(STORAGE.macros); await storageSet({ [STORAGE.macros]: macros.filter((macro) => macro.id !== message.macroId) }); return { ok: true };
    }
    default: return { ok: false, error: "알 수 없는 요청입니다." };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error?.message || "처리 중 오류가 발생했습니다." }));
  return true;
});
