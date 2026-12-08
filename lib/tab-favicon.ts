import { isTabColor } from "./browser-tab-appearance.ts";
import { BRAND_ICON_SVG_CONSTANTS, BRAND_NAME, BRAND_SVG_CONSTANTS, CODEX_BRAND_SYMBOL_PATH } from "./branding";

export interface TabStatusSnapshot {
  running?: number;
  attention?: number;
  completed?: number;
  completionReviewKnown?: boolean;
  hasAttention?: boolean;
  hasCompleted?: boolean;
  isRunning?: boolean;
  healthy?: boolean;
  disabled?: boolean;
}

type OrbitState = { running: boolean; attention: boolean; completed: boolean; completionUnknown: boolean; unknown: boolean };
const ATTENTION_COLOR = "#ff9a49";
const positive = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0;

function orbitState(status?: TabStatusSnapshot): OrbitState {
  if (status?.disabled) return { running: false, attention: false, completed: false, completionUnknown: false, unknown: false };
  if (status?.healthy === false) return { running: false, attention: false, completed: false, completionUnknown: false, unknown: true };
  const completionUnknown = status?.completionReviewKnown === false;
  const completed = status?.hasCompleted === true || positive(status?.completed);
  const attention = status?.hasAttention === true || positive(status?.attention);
  const running = status?.isRunning === true || positive(status?.running);
  return { running, attention, completed, completionUnknown, unknown: completionUnknown && !running && !attention && !completed };
}

function brandSvg(engine: "pi" | "codex", logoColor: string): string {
  const c = BRAND_SVG_CONSTANTS;
  if (logoColor) {
    const symbol = engine === "codex"
      ? `<path data-brand-symbol="codex" d="${CODEX_BRAND_SYMBOL_PATH}" stroke="${c.symbolColor}" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<path data-brand-symbol="pi" fill="${c.symbolColor}" d="${c.piPath}"/>`;
    const plus = `<circle cx="167" cy="38" r="34" fill="${logoColor}" stroke="${c.symbolColor}" stroke-width="1.6"/><path fill="${c.symbolColor}" d="${c.plusPath}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" data-brand-engine="${engine}"><title>${BRAND_NAME}</title><defs><linearGradient id="tab-disc" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${logoColor}"/><stop offset="100%" stop-color="${logoColor}"/></linearGradient></defs><g transform="${BRAND_ICON_SVG_CONSTANTS.transform}"><circle cx="91.2" cy="96" r="87.5" fill="url(#tab-disc)"/>${symbol}${plus}</g></svg>`;
  }
  const symbolMask = engine === "codex"
    ? `<path data-brand-symbol="codex" d="${CODEX_BRAND_SYMBOL_PATH}" fill="none" stroke="black" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<path data-brand-symbol="pi" fill="black" d="${c.piPath}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" data-brand-engine="${engine}"><title>${BRAND_NAME}</title><defs><mask id="tab-brand-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="220" height="200"><rect x="0" y="0" width="220" height="200" fill="black"/><circle cx="91.2" cy="96" r="87.5" fill="white"/>${symbolMask}<circle cx="167" cy="38" r="38" fill="black"/><circle cx="167" cy="38" r="34" fill="white"/><path fill="black" d="${c.plusPath}"/></mask></defs><g transform="${BRAND_ICON_SVG_CONSTANTS.transform}"><g mask="url(#tab-brand-mask)"><circle cx="91.2" cy="96" r="87.5" fill="#FFFFFF" stroke="rgba(0,0,0,0.22)" stroke-width="2"/><circle cx="167" cy="38" r="34" fill="#FFFFFF" stroke="rgba(0,0,0,0.22)" stroke-width="2"/></g></g></svg>`;
}

/** Independent static indicators: outer radius 22, center diameter 22.
 * Custom branding colors affect only the idle brand, never status semantics. */
export function buildTabFaviconSvg(engine: "pi" | "codex", status?: TabStatusSnapshot, logoColor = "", _frameMs = 0): string {
  logoColor = isTabColor(logoColor) ? logoColor : "";
  const state = orbitState(status);
  if (state.unknown) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-brand-status="unknown" data-brand-engine="${engine}"><title>${BRAND_NAME}: status unknown</title><circle cx="32" cy="32" r="22" fill="none" stroke="#71717a" stroke-width="3" stroke-dasharray="5 5"/></svg>`;
  }
  if (!state.running && !state.attention && !state.completed) return brandSvg(engine, logoColor);
  const kind = state.attention ? "attention" : state.running ? "running" : "completed";
  const completion = state.completionUnknown ? "unknown" : state.completed ? "review-required" : "clear";
  const ring = state.running || state.attention
    ? `<circle data-status-ring="true" cx="32" cy="32" r="22" fill="none" stroke="${state.attention ? ATTENTION_COLOR : "#fff"}" stroke-width="3"/>` : "";
  const dot = state.completed ? '<circle data-completed-dot="true" cx="32" cy="32" r="11" fill="#fff"/>' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" data-brand-engine="${engine}" data-brand-status="${kind}" data-completion-status="${completion}"><title>${BRAND_NAME}: ${kind}${state.completed && kind !== "completed" ? ", completed turn awaiting review" : ""}</title><rect data-status-backplate="true" width="64" height="64" rx="14" fill="#18181b"/>${ring}${dot}</svg>`;
}

export interface TabFaviconController {
  update(status: TabStatusSnapshot): void;
  dispose(): void;
}

/** The native hook is the sole owner of favicon links; static status does not schedule animation. */
export function mountTabFavicon(engine: "pi" | "codex", doc: Document, _win: Window, logoColor = ""): TabFaviconController {
  const icons = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));
  const created = icons.length === 0 ? doc.createElement("link") : null;
  if (created) { created.rel = "icon"; doc.head.appendChild(created); icons.push(created); }
  const attributes = ["href", "type", "sizes"] as const;
  const originals = icons.map(icon => attributes.map(name => icon.getAttribute(name)));
  let status: TabStatusSnapshot = { healthy: false };
  let previous = "";
  let disposed = false;
  const refresh = () => {
    if (disposed) return;
    const href = `data:image/svg+xml,${encodeURIComponent(buildTabFaviconSvg(engine, status, logoColor))}`;
    if (href !== previous) {
      previous = href;
      for (const icon of icons) { icon.href = href; icon.type = "image/svg+xml"; icon.sizes.value = "any"; }
    }
  };
  refresh();
  return {
    update(next) { if (!disposed) { status = next; refresh(); } },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = 0; i < icons.length; i++) {
        if (icons[i] === created) { icons[i].remove(); continue; }
        attributes.forEach((name, j) => {
          const value = originals[i][j];
          if (value === null) icons[i].removeAttribute(name); else icons[i].setAttribute(name, value);
        });
      }
    },
  };
}
