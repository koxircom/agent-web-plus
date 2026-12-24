/* eslint-disable @typescript-eslint/no-explicit-any */
const SVG_NS = "http://www.w3.org/2000/svg";

export const STOPWATCH_ICON_VIEWBOX = "0 0 16 16";

export function createStopwatchSvgElement(doc: any, size = 14): any {
  if (!doc || typeof doc.createElementNS !== "function") return null;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", STOPWATCH_ICON_VIEWBOX);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-pi-stopwatch-icon", "true");
  if (svg.style) {
    svg.style.display = "inline-block";
    svg.style.flexShrink = "0";
    svg.style.verticalAlign = "middle";
  }

  const add = (tag: string, attrs: Record<string, string>) => {
    const el = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.appendChild(el);
  };

  add("line", { x1: "6", y1: "1.75", x2: "10", y2: "1.75" });
  add("line", { x1: "8", y1: "1.75", x2: "8", y2: "4" });
  add("line", { x1: "12.35", y1: "4.05", x2: "13.6", y2: "5.3" });
  add("circle", { cx: "8", cy: "9.25", r: "5.25" });
  add("path", { d: "M8 6.5v2.75l1.9 1.15" });
  return svg;
}

export function setStopwatchBadgeContent(
  doc: any,
  badge: any,
  text: string,
  size = 14,
): void {
  if (!badge) return;
  let icon = badge.querySelector?.('[data-pi-stopwatch-icon="true"]') ?? null;
  let label = badge.querySelector?.('[data-pi-stopwatch-label="true"]') ?? null;
  if (!icon || !label) {
    if (doc && typeof doc.createElement === "function" && typeof badge.appendChild === "function") {
      badge.textContent = "";
      const svg = createStopwatchSvgElement(doc, size);
      if (svg) {
        badge.appendChild(svg);
        icon = svg;
      }
      label = doc.createElement("span");
      label.setAttribute("data-pi-stopwatch-label", "true");
      badge.appendChild(label);
    } else {
      if (badge.textContent !== text) badge.textContent = text;
      return;
    }
  }
  if (label.textContent !== text) {
    label.textContent = text;
  }
}
