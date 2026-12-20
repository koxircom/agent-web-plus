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
const ICON_ATTRS = ["href", "type", "sizes"] as const;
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

function brandSvg(engine: "pi" | "codex" | "acp", logoColor: string): string {
  const c = BRAND_SVG_CONSTANTS;
  if (logoColor) {
    const symbol = engine === "codex"
      ? `<path data-brand-symbol="codex" d="${CODEX_BRAND_SYMBOL_PATH}" stroke="${c.symbolColor}" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<g data-brand-symbol="pi" fill="${c.symbolColor}" transform="translate(43.2 48) scale(24)"><path d="M0 0H3V2H2V1H1V2H2V3H1V4H0Z"/><path d="M3 2H4V4H3Z"/></g>`;
    const plus = `<circle cx="167" cy="38" r="34" fill="${logoColor}" stroke="${c.symbolColor}" stroke-width="1.6"/><path fill="${c.symbolColor}" d="${c.plusPath}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" data-brand-engine="${engine}"><title>${BRAND_NAME}</title><defs><linearGradient id="tab-disc" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${logoColor}"/><stop offset="100%" stop-color="${logoColor}"/></linearGradient></defs><g transform="${BRAND_ICON_SVG_CONSTANTS.transform}"><circle cx="91.2" cy="96" r="87.5" fill="url(#tab-disc)"/>${symbol}${plus}</g></svg>`;
  }
  const symbolMask = engine === "codex"
    ? `<path data-brand-symbol="codex" d="${CODEX_BRAND_SYMBOL_PATH}" fill="none" stroke="black" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`
    : `<g data-brand-symbol="pi" fill="black" transform="translate(43.2 48) scale(24)"><path d="M0 0H3V2H2V1H1V2H2V3H1V4H0Z"/><path d="M3 2H4V4H3Z"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" data-brand-engine="${engine}"><title>${BRAND_NAME}</title><defs><mask id="tab-brand-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="220" height="200"><rect x="0" y="0" width="220" height="200" fill="black"/><circle cx="91.2" cy="96" r="87.5" fill="white"/>${symbolMask}<circle cx="167" cy="38" r="38" fill="black"/><circle cx="167" cy="38" r="34" fill="white"/><path fill="black" d="${c.plusPath}"/></mask></defs><g transform="${BRAND_ICON_SVG_CONSTANTS.transform}"><g mask="url(#tab-brand-mask)"><circle cx="91.2" cy="96" r="87.5" fill="#FFFFFF" stroke="rgba(0,0,0,0.22)" stroke-width="2"/><circle cx="167" cy="38" r="34" fill="#FFFFFF" stroke="rgba(0,0,0,0.22)" stroke-width="2"/></g></g></svg>`;
}

/** Independent static indicators: outer radius 22, center diameter 22.
 * Custom branding colors affect only the idle brand, never status semantics. */
export function buildTabFaviconSvg(engine: "pi" | "codex" | "acp", status?: TabStatusSnapshot, logoColor = "", _frameMs = 0): string {
  logoColor = isTabColor(logoColor) ? logoColor : "";
  const state = orbitState(status);
  if (state.unknown) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" data-brand-status="unknown" data-brand-engine="${engine}"><title>${BRAND_NAME}: status unknown</title><circle cx="32" cy="32" r="22" fill="none" stroke="#71717a" stroke-width="3" stroke-dasharray="5 5"/></svg>`;
  }
  if (!state.running && !state.attention && !state.completed) return brandSvg(engine, logoColor);
  const kind = state.attention ? "attention" : state.running ? "running" : "completed";
  const completion = state.completionUnknown ? "unknown" : state.completed ? "review-required" : "clear";
  const ring = state.running || state.attention
    ? `<circle data-status-ring="true" cx="32" cy="32" r="22" fill="none" stroke="${state.attention ? ATTENTION_COLOR : "#fff"}" stroke-width="3"/>` : "";
  const dot = state.completed ? '<circle data-completed-dot="true" cx="32" cy="32" r="11" fill="#fff"/>' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" data-brand-engine="${engine}" data-brand-status="${kind}" data-completion-status="${completion}"><title>${BRAND_NAME}: ${kind}${state.completed && kind !== "completed" ? ", completed turn awaiting review" : ""}</title><rect data-status-backplate="true" width="64" height="64" rx="14" fill="#18181b"/>${ring}${dot}</svg>`;
}

export interface TabFaviconController {
  update(status: TabStatusSnapshot): void;
  dispose(): void;
}

function shouldRasterizeSvgFavicon(win: Window): boolean {
  const ua = typeof win?.navigator?.userAgent === "string" ? win.navigator.userAgent : "";
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR|Android/i.test(ua);
}

function rasterizeSvgToPng(
  svgHref: string,
  doc: Document,
  win: Window,
  onReady: (pngHref: string) => void,
): void {
  const ImageCtor = (win as Window & { Image?: typeof Image }).Image;
  if (typeof ImageCtor !== "function" || typeof doc.createElement !== "function") return;
  const img = new ImageCtor();
  img.onload = () => {
    try {
      const canvas = doc.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, 64, 64);
      ctx.drawImage(img, 0, 0, 64, 64);
      const png = canvas.toDataURL("image/png");
      if (png.startsWith("data:image/png")) onReady(png);
    } catch {
      // Keep SVG fallback when canvas rasterization is unavailable.
    }
  };
  img.src = svgHref;
}

/** The native hook is the sole owner of favicon links; static status does not schedule animation. */
export function mountTabFavicon(engine: "pi" | "codex" | "acp", doc: Document, win: Window, logoColor = ""): TabFaviconController {
  const tracked = new Map<HTMLLinkElement, { created: boolean; originals: (string | null)[] }>();
  const registerIcon = (icon: HTMLLinkElement, created: boolean) => {
    if (tracked.has(icon)) return;
    tracked.set(icon, {
      created,
      originals: ICON_ATTRS.map((name) => icon.getAttribute(name)),
    });
  };
  const initialIcons = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));
  for (const icon of initialIcons) registerIcon(icon, false);
  if (tracked.size === 0) {
    const created = doc.createElement("link");
    created.rel = "icon";
    doc.head.appendChild(created);
    registerIcon(created, true);
  }

  let status: TabStatusSnapshot = { healthy: false };
  let previousSvgHref = "";
  let appliedHref = "";
  let appliedType = "image/svg+xml";
  let appliedSizes = "any";
  let renderGeneration = 0;
  let applying = false;
  let disposed = false;

  const applyToLinks = () => {
    if (disposed || !appliedHref) return;
    applying = true;
    try {
      for (const icon of tracked.keys()) {
        // Set type and sizes before href so browsers do not fetch SVG/PNG data
        // URLs while the link still declares an earlier image/x-icon type.
        if (icon.getAttribute("type") !== appliedType) icon.type = appliedType;
        if (icon.getAttribute("sizes") !== appliedSizes) icon.sizes.value = appliedSizes;
        if (icon.getAttribute("href") !== appliedHref) icon.href = appliedHref;
      }
    } finally {
      applying = false;
    }
  };

  const syncHeadIcons = () => {
    if (disposed) return;
    const current = Array.from(doc.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));
    let needsApply = false;
    for (const icon of current) {
      if (!tracked.has(icon)) {
        registerIcon(icon, false);
        needsApply = true;
      } else if (
        icon.getAttribute("href") !== appliedHref ||
        icon.getAttribute("type") !== appliedType ||
        icon.getAttribute("sizes") !== appliedSizes
      ) {
        needsApply = true;
      }
    }
    if (needsApply) applyToLinks();
  };

  const headNode = doc.head as unknown as { nodeType?: number };
  const observer = typeof MutationObserver === "function" && typeof headNode?.nodeType === "number"
    ? new MutationObserver(() => {
        if (!disposed && !applying) syncHeadIcons();
      })
    : null;
  observer?.observe(doc.head, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["href", "rel", "type", "sizes"],
  });

  const refresh = () => {
    if (disposed) return;
    const svgHref = `data:image/svg+xml,${encodeURIComponent(buildTabFaviconSvg(engine, status, logoColor))}`;
    if (svgHref === previousSvgHref) return;
    previousSvgHref = svgHref;
    const generation = ++renderGeneration;
    appliedHref = svgHref;
    appliedType = "image/svg+xml";
    appliedSizes = "any";
    applyToLinks();
    if (shouldRasterizeSvgFavicon(win)) {
      rasterizeSvgToPng(svgHref, doc, win, (pngHref) => {
        if (disposed || generation !== renderGeneration) return;
        appliedHref = pngHref;
        appliedType = "image/png";
        appliedSizes = "64x64";
        applyToLinks();
      });
    }
  };

  refresh();
  return {
    update(next) { if (!disposed) { status = next; refresh(); } },
    dispose() {
      if (disposed) return;
      disposed = true;
      renderGeneration++;
      observer?.disconnect();
      applying = true;
      try {
        for (const [icon, record] of tracked) {
          if (record.created) {
            icon.remove();
            continue;
          }
          ICON_ATTRS.forEach((name, index) => {
            const value = record.originals[index];
            if (value === null) icon.removeAttribute(name);
            else icon.setAttribute(name, value);
          });
        }
        tracked.clear();
      } finally {
        applying = false;
      }
    },
  };
}
