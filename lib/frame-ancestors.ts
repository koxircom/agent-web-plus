const SOURCE_EXPRESSION = /^(?:\*|[a-z][a-z0-9+.-]*:|(?:[a-z][a-z0-9+.-]*:\/\/)?(?:\*|(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(?:\d{1,5}|\*))?\/?)$/i;

let warnedValue: string | undefined;

export function frameAncestorSources(value = process.env.PI_WEB_FRAME_ANCESTORS): string[] {
  const entries = (value ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
  const valid = entries.filter((entry) => SOURCE_EXPRESSION.test(entry));
  if (valid.length !== entries.length && warnedValue !== value) {
    warnedValue = value;
    const invalid = entries.filter((entry) => !valid.includes(entry));
    console.warn(`[agent-web] PI_WEB_FRAME_ANCESTORS: ignoring ${invalid.map((entry) => JSON.stringify(entry)).join(", ")}`);
  }
  return valid;
}

export function frameAncestorsDirective(
  value = process.env.PI_WEB_FRAME_ANCESTORS,
): string {
  return ["frame-ancestors", "'self'", ...frameAncestorSources(value)].join(" ");
}

export function pageFramingHeaders(
  value = process.env.PI_WEB_FRAME_ANCESTORS,
): [string, string][] {
  const sources = frameAncestorSources(value);
  const headers: [string, string][] = [
    ["Content-Security-Policy", frameAncestorsDirective(value)],
  ];
  if (sources.length === 0) headers.push(["X-Frame-Options", "SAMEORIGIN"]);
  return headers;
}
