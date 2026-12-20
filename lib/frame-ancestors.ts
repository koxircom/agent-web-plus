const SOURCE_EXPRESSION = /^(?:\*|[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(?:\d{1,5}|\*))?\/?)$/i;

let warnedValue: string | undefined;

export function frameAncestorSources(value = process.env.PI_WEB_FRAME_ANCESTORS): string[] {
  const entries = (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const valid = entries.filter((entry) => SOURCE_EXPRESSION.test(entry));
  if (valid.length !== entries.length && warnedValue !== value) {
    warnedValue = value;
    const invalid = entries.filter((entry) => !valid.includes(entry));
    console.warn(`[pi-web] PI_WEB_FRAME_ANCESTORS: ignoring ${invalid.map((entry) => JSON.stringify(entry)).join(", ")}`);
  }
  return valid;
}

/**
 * Hostname of a Host header or authority, without the port. IPv6 literals keep
 * their brackets stripped so they can be re-wrapped as a CSP host source.
 */
export function framingHostname(host: string | null | undefined): string {
  const raw = (host ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 1 ? raw.slice(1, end) : "";
  }
  const colon = raw.indexOf(":");
  return colon === -1 ? raw : raw.slice(0, colon);
}

/**
 * Ancestors for the same machine on any port. The Live Portal preview frames a
 * sibling port of this app (for example :30141 framing :30140), which `'self'`
 * cannot express because a port change is a different origin. Limiting the
 * sources to the requesting hostname keeps the relaxation on one machine.
 *
 * Set PI_WEB_FRAME_ANCESTORS_SAME_HOST=0 to fall back to `'self'` only.
 */
export function sameHostFrameAncestorSources(host: string | null | undefined): string[] {
  if (process.env.PI_WEB_FRAME_ANCESTORS_SAME_HOST === "0") return [];
  const hostname = framingHostname(host);
  if (!hostname) return [];
  const literal = hostname.includes(":") ? `[${hostname}]` : hostname;
  return [`http://${literal}:*`, `https://${literal}:*`];
}

export function frameAncestorsDirective(
  value = process.env.PI_WEB_FRAME_ANCESTORS,
  extraSources: readonly string[] = [],
): string {
  const sources = [...frameAncestorSources(value), ...extraSources];
  return ["frame-ancestors", "'self'", ...sources].join(" ");
}

export function pageFramingHeaders(
  value = process.env.PI_WEB_FRAME_ANCESTORS,
  extraSources: readonly string[] = [],
): [string, string][] {
  const sources = [...frameAncestorSources(value), ...extraSources];
  const headers: [string, string][] = [
    ["Content-Security-Policy", frameAncestorsDirective(value, extraSources)],
  ];
  if (sources.length === 0) headers.push(["X-Frame-Options", "SAMEORIGIN"]);
  return headers;
}
