/**
 * Operational Cartography: captures replayable intent and observes user-defined page conditions only.
 * Detectors report state; they never click, type, submit, or otherwise act on a page.
 */

const recordingState = { active: false, inputTimers: new WeakMap(), scrollTimer: null };
const detectorState = { detectors: [], matches: new Map(), observer: null, debounce: null, settings: { detectionPrecision: "balanced", detectionDebounceMs: 180 } };

function isVisible(element) {
  if (!(element instanceof Element)) return false;
  const style = window.getComputedStyle(element); const rect = element.getBoundingClientRect();
  return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
}

function compactText(value, limit = 160) { return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit); }
function cssEscape(value) { return window.CSS?.escape ? window.CSS.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, "\\$&"); }

function selectorFor(element) {
  if (!(element instanceof Element)) return "";
  if (element.id) return `#${cssEscape(element.id)}`;
  for (const attribute of ["data-testid", "data-test", "data-qa", "name", "aria-label"]) {
    const value = element.getAttribute(attribute);
    if (value && value.length < 100) { const candidate = `[${attribute}="${cssEscape(value)}"]`; if (document.querySelectorAll(candidate).length === 1) return candidate; }
  }
  const parts = []; let current = element;
  while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body && parts.length < 5) {
    let part = current.tagName.toLowerCase();
    const className = [...current.classList].find((name) => /^[a-zA-Z][\w-]{1,40}$/.test(name) && !/^(active|selected|focus|hover|open)$/i.test(name));
    if (className) part += `.${cssEscape(className)}`;
    const siblings = current.parentElement ? [...current.parentElement.children].filter((sibling) => sibling.tagName === current.tagName) : [];
    if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
    parts.unshift(part); const candidate = parts.join(" > "); if (document.querySelectorAll(candidate).length === 1) return candidate; current = current.parentElement;
  }
  return parts.join(" > ");
}

function sensitiveField(element) {
  if (!(element instanceof Element)) return true;
  const type = String(element.getAttribute("type") || "").toLowerCase(); const autocomplete = String(element.getAttribute("autocomplete") || "").toLowerCase();
  const evidence = `${element.getAttribute("name") || ""} ${element.id || ""} ${element.getAttribute("aria-label") || ""} ${autocomplete}`.toLowerCase();
  return type === "password" || type === "file" || /password|passcode|otp|one-time|credit|card|cvv|token|secret|인증|비밀번호|카드/.test(evidence);
}

function meaningfulTarget(element) { return element?.closest?.("button, a, input, textarea, select, [role='button'], [contenteditable='true']") || element; }
function actionLabel(element) { return compactText(element?.getAttribute?.("aria-label") || element?.innerText || element?.value || element?.getAttribute?.("title") || element?.name); }
function shouldRequireApproval(element) { const type = String(element?.getAttribute?.("type") || "").toLowerCase(); return type === "submit" || /(submit|delete|remove|pay|purchase|send|transfer|제출|삭제|결제|구매|송금|전송)/i.test(actionLabel(element)); }
function record(action) { if (recordingState.active) chrome.runtime.sendMessage({ type: "RECORD_ACTION", action }).catch(() => undefined); }

function onClick(event) { const element = meaningfulTarget(event.target); if (!element || sensitiveField(element)) return; record({ type: "click", selector: selectorFor(element), label: actionLabel(element), requiresHumanApproval: shouldRequireApproval(element) }); }
function recordInput(element) { if (!element || sensitiveField(element)) return; const value = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element.value : ""; if (value) record({ type: "type", selector: selectorFor(element), label: actionLabel(element), value }); }
function onInput(event) { const element = event.target; if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || sensitiveField(element)) return; clearTimeout(recordingState.inputTimers.get(element)); recordingState.inputTimers.set(element, setTimeout(() => recordInput(element), 700)); }
function onChange(event) { const element = event.target; if (!(element instanceof HTMLSelectElement)) return; record({ type: "select", selector: selectorFor(element), label: actionLabel(element), value: element.value, requiresHumanApproval: shouldRequireApproval(element) }); }
function onKeyDown(event) { if (event.isComposing || !["Enter", "Tab", "Escape"].includes(event.key)) return; const element = meaningfulTarget(event.target); if (sensitiveField(element)) return; record({ type: "key", selector: selectorFor(element), label: actionLabel(element), key: event.key, requiresHumanApproval: event.key === "Enter" && shouldRequireApproval(element) }); }
function onScroll() { clearTimeout(recordingState.scrollTimer); recordingState.scrollTimer = setTimeout(() => record({ type: "scroll", x: window.scrollX, y: window.scrollY }), 650); }
function installListeners() { document.addEventListener("click", onClick, true); document.addEventListener("input", onInput, true); document.addEventListener("change", onChange, true); document.addEventListener("keydown", onKeyDown, true); window.addEventListener("scroll", onScroll, { passive: true }); }
function removeListeners() { document.removeEventListener("click", onClick, true); document.removeEventListener("input", onInput, true); document.removeEventListener("change", onChange, true); document.removeEventListener("keydown", onKeyDown, true); window.removeEventListener("scroll", onScroll); }

function setNativeValue(element, value) { const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); }
async function waitForElement(selector, timeout = 4500) { const startedAt = Date.now(); while (Date.now() - startedAt < timeout) { const element = document.querySelector(selector); if (element && isVisible(element)) return element; await new Promise((resolve) => setTimeout(resolve, 120)); } return null; }

async function playAction(action) {
  if (action.type === "scroll") { window.scrollTo({ left: action.x || 0, top: action.y || 0, behavior: "smooth" }); return { ok: true }; }
  const element = await waitForElement(action.selector); if (!element) return { ok: false, error: "기록된 화면 요소를 찾지 못했습니다." };
  element.scrollIntoView({ block: "center", behavior: "smooth" }); element.focus?.({ preventScroll: true });
  if (action.type === "click") { element.click(); return { ok: true }; }
  if (action.type === "type") { if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) || sensitiveField(element)) return { ok: false, error: "민감하거나 입력할 수 없는 필드입니다." }; setNativeValue(element, action.value || ""); return { ok: true }; }
  if (action.type === "select") { if (!(element instanceof HTMLSelectElement)) return { ok: false, error: "선택 목록이 아닙니다." }; element.value = action.value || ""; element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); return { ok: true }; }
  if (action.type === "key") { const key = action.key || "Enter"; element.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, bubbles: true })); element.dispatchEvent(new KeyboardEvent("keyup", { key, code: key, bubbles: true })); return { ok: true }; }
  return { ok: false, error: "지원하지 않는 동작입니다." };
}

function findTextElement(needle, precision = "balanced") {
  const target = compactText(needle, 240).toLowerCase(); if (!target || !document.body) return null;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT); let element; let attempts = 0; let best = null; let bestLength = Infinity;
  while ((element = walker.nextNode()) && attempts < 1200) {
    attempts += 1; if (!isVisible(element)) continue;
    const text = compactText(element.innerText || element.textContent, 500).toLowerCase();
    const matched = precision === "strict" ? text === target : text.includes(target);
    if (matched && text.length < bestLength) { best = element; bestLength = text.length; }
  }
  return best;
}

function findDetectorMatch(detector, settings = detectorState.settings) {
  let element = null;
  if (detector.selector) { try { element = document.querySelector(detector.selector); } catch { return { ok: false, error: "CSS 선택자 문법이 올바르지 않습니다." }; } }
  if (!element && detector.text) element = findTextElement(detector.text, settings.detectionPrecision);
  if (!element || !isVisible(element)) return { ok: true, present: false };
  if (detector.text) {
    const candidateText = compactText(element.innerText || element.textContent, 500).toLowerCase();
    const targetText = compactText(detector.text, 240).toLowerCase();
    const matched = settings.detectionPrecision === "strict" ? candidateText === targetText : candidateText.includes(targetText);
    if (!matched) return { ok: true, present: false };
  }
  return { ok: true, present: true, match: compactText(actionLabel(element) || element.innerText || element.textContent, 180), selector: selectorFor(element) };
}

function showDetectorToast(detector, match) {
  const existing = document.getElementById("taskpilot-detector-toast"); existing?.remove();
  const toast = document.createElement("div"); toast.id = "taskpilot-detector-toast";
  toast.innerHTML = `<div style="font:700 10px/1.1 ui-monospace,monospace;letter-spacing:.08em;color:#74dedb">TASKPILOT · ELEMENT DETECTED</div><div style="font:700 13px/1.4 system-ui,sans-serif;margin-top:7px;color:#fff">${String(detector.name).replace(/[<>&]/g, "")}</div><div style="font:400 11px/1.45 system-ui,sans-serif;margin-top:4px;color:#b9d9d8">${String(match || "조건이 현재 화면에 표시되었습니다.").replace(/[<>&]/g, "")}</div>`;
  toast.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483647;max-width:280px;padding:14px 15px;background:#102A43;border-left:3px solid #0C9CAB;box-shadow:0 12px 30px rgba(0,0,0,.23);border-radius:2px;";
  document.documentElement.appendChild(toast); setTimeout(() => toast.remove(), 6200);
}

function evaluateDetectors() {
  detectorState.detectors.forEach((detector) => {
    const outcome = findDetectorMatch(detector); const previous = detectorState.matches.get(detector.id) || false; const present = Boolean(outcome.present);
    if (present === previous) return;
    detectorState.matches.set(detector.id, present);
    if (present) { showDetectorToast(detector, outcome.match); chrome.runtime.sendMessage({ type: "ELEMENT_DETECTED", detectorId: detector.id, match: outcome.match }).catch(() => undefined); }
    else chrome.runtime.sendMessage({ type: "ELEMENT_CLEARED", detectorId: detector.id }).catch(() => undefined);
  });
}

function installDetectorObserver() {
  detectorState.observer?.disconnect(); if (!detectorState.detectors.length) return;
  detectorState.observer = new MutationObserver(() => { clearTimeout(detectorState.debounce); detectorState.debounce = setTimeout(evaluateDetectors, detectorState.settings.detectionDebounceMs || 180); });
  detectorState.observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden", "disabled"] }); evaluateDetectors();
}

function setDetectors(detectors, settings) { detectorState.detectors = Array.isArray(detectors) ? detectors : []; detectorState.settings = { ...detectorState.settings, ...(settings || {}) }; detectorState.matches.clear(); installDetectorObserver(); }
function labelFor(element) { if (element.id) { const label = document.querySelector(`label[for="${cssEscape(element.id)}"]`); if (label) return compactText(label.innerText); } return compactText(element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.name || element.innerText); }
function getContext() {
  const interactive = [...document.querySelectorAll("button, a[href], input, textarea, select, [role='button']")].filter((element) => isVisible(element) && !sensitiveField(element)).slice(0, 80).map((element) => ({ selector: selectorFor(element), tag: element.tagName.toLowerCase(), type: element.getAttribute("type") || "", label: labelFor(element), text: compactText(element.innerText || element.value || "", 120), disabled: Boolean(element.disabled), href: element instanceof HTMLAnchorElement ? `${new URL(element.href).origin}${new URL(element.href).pathname}` : "" })).filter((item) => item.selector);
  const headings = [...document.querySelectorAll("h1, h2, h3, [role='heading']")].filter(isVisible).slice(0, 18).map((element) => compactText(element.innerText, 160)).filter(Boolean);
  return { page: { title: compactText(document.title, 180), origin: location.origin, path: location.pathname, headings }, interactive };
}

function evaluateWorkflowCondition(condition) {
  if (!condition || typeof condition !== "object") return false;
  if (Array.isArray(condition.all)) return condition.all.every(evaluateWorkflowCondition);
  if (Array.isArray(condition.any)) return condition.any.some(evaluateWorkflowCondition);
  if (condition.not) return !evaluateWorkflowCondition(condition.not);
  let elements = [];
  try { elements = [...document.querySelectorAll(condition.selector || "")].filter(isVisible); } catch { return false; }
  if (condition.type === "exists") return elements.length > 0;
  if (condition.type === "notExists") return elements.length === 0;
  const expected = compactText(condition.value, 240).toLowerCase();
  const text = elements.map((element) => compactText(element.innerText || element.textContent, 500).toLowerCase()).join(" ");
  if (condition.type === "textIncludes") return text.includes(expected);
  if (condition.type === "textEquals") return elements.some((element) => compactText(element.innerText || element.textContent, 500).toLowerCase() === expected);
  return false;
}

function resolveWorkflowElements(selector, limit = 10) {
  try { return [...document.querySelectorAll(selector)].filter(isVisible).slice(0, Math.min(20, Math.max(1, Number(limit) || 10))).map(selectorFor).filter(Boolean); }
  catch { return []; }
}

function checkWorkflowSafety() {
  const passwordInput = document.querySelector("input[type='password'], input[autocomplete='one-time-code'], input[autocomplete='cc-number']");
  if (passwordInput && isVisible(passwordInput)) return { ok: false, message: "로그인 또는 민감 입력 필드를 감지했습니다." };
  const bodyText = compactText(document.body?.innerText, 1200).toLowerCase();
  if (/(로그인|sign in|log in|인증 코드|verification code|one-time code)/i.test(bodyText) && document.querySelector("form input")) return { ok: false, message: "로그인 또는 인증 화면으로 보이는 상태를 감지했습니다." };
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "START_RECORDING") { recordingState.active = true; installListeners(); sendResponse({ ok: true }); return; }
  if (message?.type === "STOP_RECORDING") { recordingState.active = false; removeListeners(); sendResponse({ ok: true }); return; }
  if (message?.type === "GET_CONTEXT") { sendResponse(getContext()); return; }
  if (message?.type === "PLAY_ACTION") { playAction(message.action).then(sendResponse).catch((error) => sendResponse({ ok: false, error: error.message })); return true; }
  if (message?.type === "SYNC_DETECTORS") { setDetectors(message.detectors, message.settings); sendResponse({ ok: true }); return; }
  if (message?.type === "TEST_DETECTOR") { sendResponse(findDetectorMatch(message.detector, message.settings)); return; }
  if (message?.type === "EVALUATE_WORKFLOW_CONDITION") { sendResponse({ ok: true, value: evaluateWorkflowCondition(message.condition) }); return; }
  if (message?.type === "RESOLVE_WORKFLOW_ELEMENTS") { sendResponse({ ok: true, selectors: resolveWorkflowElements(message.selector, message.limit) }); return; }
  if (message?.type === "CHECK_WORKFLOW_SAFETY") { sendResponse(checkWorkflowSafety()); return; }
});

chrome.runtime.sendMessage({ type: "GET_DETECTORS_FOR_PAGE" }).then((response) => setDetectors(response?.detectors || [], response?.settings)).catch(() => undefined);
