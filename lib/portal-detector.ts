import type { AgentMessage } from "./types";

export interface DetectedPortal {
  port: number;
  protocol: "http" | "https";
  originalHost: string;
  displayHost: string;
  url: string;
  probeUrl: string;
  serviceName?: string;
  source: "assistant" | "bash";
}

export interface PortalProbeResult {
  port: number;
  url: string;
  reachable: boolean;
  statusCode?: number;
  title?: string;
}

export interface DetectPortalsOptions {
  browserHostname?: string;
  selfPort?: number | string | null;
  excludedPorts?: number[];
  maxMessages?: number;
  maxPortals?: number;
}

export interface ValidatedProbeTarget {
  url: string;
  probeUrl: string;
  port: number;
  hostname: string;
}

export interface ProbePortalOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_MAX_MESSAGES = 24;
const DEFAULT_MAX_PORTALS = 6;
const DEFAULT_PROBE_TIMEOUT_MS = 800;
const MAX_PROBE_HTML_BYTES = 16_384;

// Well-known non-HTTP ports ignored only when matched without an explicit http(s):// scheme
const NON_HTTP_BARE_PORTS = new Set([22, 3306, 5432, 6379, 27017]);

const SERVICE_HINTS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\bvite\b/i, label: "Vite" },
  { pattern: /\bnext(?:\.js)?\b/i, label: "Next.js" },
  { pattern: /\bmkdocs\b/i, label: "MkDocs" },
  { pattern: /\bstorybook\b/i, label: "Storybook" },
  { pattern: /\bfastapi\b|\buvicorn\b/i, label: "FastAPI" },
  { pattern: /\bflask\b/i, label: "Flask" },
  { pattern: /\bdjango\b/i, label: "Django" },
  { pattern: /\bstreamlit\b/i, label: "Streamlit" },
  { pattern: /\bgradio\b/i, label: "Gradio" },
  { pattern: /\bastro\b/i, label: "Astro" },
  { pattern: /\bnuxt\b/i, label: "Nuxt" },
  { pattern: /\bsvelte(?:kit)?\b/i, label: "SvelteKit" },
  { pattern: /\bwebpack\b|\brspack\b/i, label: "Dev Server" },
  { pattern: /\bhttp\.server\b/i, label: "Python HTTP" },
  { pattern: /\bexpress\b/i, label: "Express" },
  { pattern: /\bodoo\b/i, label: "Odoo" },
  { pattern: /\bn8n\b/i, label: "n8n" },
];

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

const FULL_URL_RE =
  /(https?):\/\/(\[::1\]|localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}):(\d{1,5})(?=[^\d]|$)/gi;

const BARE_LOCAL_HOST_PORT_RE =
  /(?:^|[\s(\["'`=])(\[::1\]|localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{1,5})(?=[/\s)\]"'`,;:]|$)/gi;

export function stripAnsiSequences(text: string): string {
  return text.replace(ANSI_ESCAPE_RE, "");
}

function parsePortNumber(value: number | string | null | undefined): number | null {
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!/^\d{1,5}$/.test(trimmed)) return null;
    const n = Number.parseInt(trimmed, 10);
    return n >= 1 && n <= 65535 ? n : null;
  }
  return null;
}

function parseValidIpv4Octets(hostname: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return null;
  const octets = [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
    Number.parseInt(match[4], 10),
  ];
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return null;
  // Reject leading zeros like 0177.0.0.1 to prevent octal ambiguity
  if (match.slice(1).some((part) => part.length > 1 && part.startsWith("0"))) return null;
  return [octets[0], octets[1], octets[2], octets[3]];
}

export function isPrivateOrLoopbackIpHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  const octets = parseValidIpv4Octets(host);
  if (!octets) return false;
  const [a, b, c, d] = octets;
  if (a === 127 && b === 0 && c === 0 && d === 1) return true;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isLoopbackOrWildcardHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "0.0.0.0" ||
    lower === "::1" ||
    lower === "[::1]"
  );
}

function inferServiceName(contextText: string): string | undefined {
  for (const hint of SERVICE_HINTS) {
    if (hint.pattern.test(contextText)) {
      return hint.label;
    }
  }
  return undefined;
}

function formatHostForUrl(host: string): string {
  if (host.includes(":") && !host.startsWith("[")) {
    return `[${host}]`;
  }
  return host;
}

function extractMessageScanChunks(message: AgentMessage): Array<{ text: string; source: "assistant" | "bash" }> {
  if (!message || typeof message !== "object") return [];
  if (message.role === "assistant") {
    if (message.retryAttempt) return [];
    const chunks: Array<{ text: string; source: "assistant" | "bash" }> = [];
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string" && block.text) {
          chunks.push({ text: block.text, source: "assistant" });
        }
      }
    }
    return chunks;
  }
  if (message.role === "toolResult") {
    const chunks: Array<{ text: string; source: "assistant" | "bash" }> = [];
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block && typeof block === "object" && block.type === "text" && typeof block.text === "string" && block.text) {
          chunks.push({ text: block.text, source: "bash" });
        }
      }
    }
    return chunks;
  }
  if (message.role === "bashExecution") {
    if (typeof message.output === "string" && message.output) {
      return [{ text: message.output, source: "bash" }];
    }
    return [];
  }
  return [];
}

export function detectPortalsFromMessages(
  messages: AgentMessage[],
  options: DetectPortalsOptions = {},
): DetectedPortal[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];

  const maxMessages = Math.max(1, options.maxMessages ?? DEFAULT_MAX_MESSAGES);
  const maxPortals = Math.max(1, options.maxPortals ?? DEFAULT_MAX_PORTALS);
  const browserHostnameRaw = options.browserHostname?.trim() || "localhost";
  const browserHostname = formatHostForUrl(browserHostnameRaw);

  const excluded = new Set<number>();
  const selfPort = parsePortNumber(options.selfPort);
  if (selfPort !== null) excluded.add(selfPort);
  for (const extra of options.excludedPorts ?? []) {
    const parsed = parsePortNumber(extra);
    if (parsed !== null) excluded.add(parsed);
  }

  const recent = messages.slice(-maxMessages);
  const byPort = new Map<number, DetectedPortal>();

  // Scan newest -> oldest so the most recently started/mentioned portals appear first.
  for (let i = recent.length - 1; i >= 0; i--) {
    const chunks = extractMessageScanChunks(recent[i]);
    for (let c = chunks.length - 1; c >= 0; c--) {
      const { text, source } = chunks[c];
      const cleanText = stripAnsiSequences(text);
      const lines = cleanText.split(/\r?\n/);

      for (let lineIdx = lines.length - 1; lineIdx >= 0; lineIdx--) {
        const line = lines[lineIdx];
        if (!line) continue;
        const contextWindow = lines.slice(Math.max(0, lineIdx - 2), lineIdx + 2).join("\n");
        const serviceHint = inferServiceName(contextWindow);

        const matches: Array<{
          protocol: "http" | "https";
          host: string;
          port: number;
          hasScheme: boolean;
        }> = [];

        FULL_URL_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = FULL_URL_RE.exec(line)) !== null) {
          const protocol = match[1].toLowerCase() === "https" ? "https" : "http";
          const host = match[2];
          const port = parsePortNumber(match[3]);
          if (port === null) continue;
          if (!isLoopbackOrWildcardHost(host) && !parseValidIpv4Octets(host)) continue;
          matches.push({ protocol, host, port, hasScheme: true });
        }

        BARE_LOCAL_HOST_PORT_RE.lastIndex = 0;
        while ((match = BARE_LOCAL_HOST_PORT_RE.exec(line)) !== null) {
          const host = match[1];
          const port = parsePortNumber(match[2]);
          if (port === null || NON_HTTP_BARE_PORTS.has(port)) continue;
          matches.push({ protocol: "http", host, port, hasScheme: false });
        }

        for (let m = matches.length - 1; m >= 0; m--) {
          const item = matches[m];
          if (excluded.has(item.port)) continue;
          const existing = byPort.get(item.port);
          if (existing) {
            if (!existing.serviceName && serviceHint) {
              existing.serviceName = serviceHint;
            }
            continue;
          }

          const isLoopback = isLoopbackOrWildcardHost(item.host);
          const displayHost = isLoopback ? browserHostname : formatHostForUrl(item.host);
          const probeHost = isLoopback ? "127.0.0.1" : formatHostForUrl(item.host);

          byPort.set(item.port, {
            port: item.port,
            protocol: item.protocol,
            originalHost: item.host,
            displayHost,
            url: `${item.protocol}://${displayHost}:${item.port}`,
            probeUrl: `${item.protocol}://${probeHost}:${item.port}`,
            ...(serviceHint ? { serviceName: serviceHint } : {}),
            source,
          });

          if (byPort.size >= maxPortals) {
            return Array.from(byPort.values());
          }
        }
      }
    }
  }

  return Array.from(byPort.values());
}

/**
 * Validates that a probe URL strictly targets `127.0.0.1`, `localhost`, `::1`,
 * or RFC1918 private IPv4 ranges (`10.x`, `192.168.x`, `172.16-31.x`) to prevent SSRF.
 */
export function validateProbeTargetUrl(rawUrl: string): ValidatedProbeTarget | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) return null;

  // Reject raw authority obfuscation (decimal/octal/hex IP) before URL parser normalizes it
  const schemeMatch = /^(https?):\/\/([^/?#]+)/i.exec(trimmed);
  if (!schemeMatch) return null;
  const authority = schemeMatch[2];
  if (!authority || authority.includes("@") || authority.includes("\\")) return null;
  const rawHost = authority.startsWith("[")
    ? authority.replace(/\]:\d+$/, "]")
    : authority.replace(/:\d+$/, "");
  if (!isPrivateOrLoopbackIpHost(rawHost)) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;

  const hostname = parsed.hostname.toLowerCase();
  if (!isPrivateOrLoopbackIpHost(hostname)) return null;

  const port = parsed.port
    ? parsePortNumber(parsed.port)
    : parsed.protocol === "https:"
      ? 443
      : 80;
  if (port === null) return null;

  const normalizedProbeHost = hostname === "localhost" ? "127.0.0.1" : formatHostForUrl(hostname);
  const canonicalUrl = `${parsed.protocol}//${formatHostForUrl(hostname)}:${port}${parsed.pathname === "/" ? "" : parsed.pathname}`;
  const probeUrl = `${parsed.protocol}//${normalizedProbeHost}:${port}${parsed.pathname === "/" ? "/" : parsed.pathname}${parsed.search}`;

  return {
    url: canonicalUrl,
    probeUrl,
    port,
    hostname,
  };
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractHtmlTitle(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]{1,160}?)<\/title>/i.exec(html);
  if (!match?.[1]) return undefined;
  const decoded = decodeBasicHtmlEntities(match[1]).slice(0, 80);
  return decoded || undefined;
}

export async function probePortalTarget(
  input: { url: string; probeUrl?: string },
  options: ProbePortalOptions = {},
): Promise<PortalProbeResult | { error: string; status: number }> {
  const validatedDisplay = validateProbeTargetUrl(input.url);
  if (!validatedDisplay) {
    return {
      error: "只允许探测 127.0.0.1 或私有内网段 (10.x / 192.168.x / 172.16-31.x) 的 HTTP/HTTPS 端口",
      status: 400,
    };
  }

  let effectiveProbeUrl = validatedDisplay.probeUrl;
  if (input.probeUrl !== undefined) {
    const validatedProbe = validateProbeTargetUrl(input.probeUrl);
    if (!validatedProbe) {
      return {
        error: "probeUrl 仅允许探测 127.0.0.1 或私有内网段 (10.x / 192.168.x / 172.16-31.x)",
        status: 400,
      };
    }
    effectiveProbeUrl = validatedProbe.probeUrl;
  }

  const timeoutMs = Math.max(100, Math.min(options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS, 2000));
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(effectiveProbeUrl, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal: controller.signal,
      headers: {
        Accept: "text/html,application/json;q=0.9,*/*;q=0.5",
      },
    });

    let title: string | undefined;
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
      try {
        const reader = response.body?.getReader();
        if (reader) {
          const chunks: Uint8Array[] = [];
          let total = 0;
          while (total < MAX_PROBE_HTML_BYTES) {
            const { done, value } = await reader.read();
            if (done || !value) break;
            chunks.push(value);
            total += value.byteLength;
          }
          void reader.cancel().catch(() => {});
          const merged = new Uint8Array(Math.min(total, MAX_PROBE_HTML_BYTES));
          let offset = 0;
          for (const chunk of chunks) {
            const slice = chunk.subarray(0, merged.byteLength - offset);
            merged.set(slice, offset);
            offset += slice.byteLength;
            if (offset >= merged.byteLength) break;
          }
          const html = new TextDecoder("utf-8", { fatal: false }).decode(merged);
          title = extractHtmlTitle(html);
        } else {
          const text = (await response.text()).slice(0, MAX_PROBE_HTML_BYTES);
          title = extractHtmlTitle(text);
        }
      } catch {
        // Ignore body parse issues; statusCode already confirms reachability
      }
    }

    return {
      port: validatedDisplay.port,
      url: validatedDisplay.url,
      reachable: true,
      statusCode: response.status,
      ...(title ? { title } : {}),
    };
  } catch {
    return {
      port: validatedDisplay.port,
      url: validatedDisplay.url,
      reachable: false,
    };
  } finally {
    clearTimeout(timer);
  }
}
