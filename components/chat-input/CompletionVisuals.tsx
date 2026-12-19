"use client";

import React from "react";

export function renderHighlightedMatch(text: string, query: string): React.ReactNode {
  const q = (query || "").trim();
  if (!q || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = q.toLowerCase();
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let key = 0;

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerQuery, cursor);
    if (idx === -1) {
      nodes.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) {
      nodes.push(text.slice(cursor, idx));
    }
    nodes.push(
      <span
        key={key++}
        style={{ color: "#4f8ff7", fontWeight: 600 }}
      >
        {text.slice(idx, idx + q.length)}
      </span>,
    );
    cursor = idx + q.length;
  }
  return nodes;
}

export function stripLeadingCategoryEmoji(label: string): string {
  return (label || "").replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/u, "").trim() || label;
}

export function SlashCommandKindIcon({ command, size = 14 }: { command: { name?: string; source?: string }; size?: number }) {
  const name = (command.name || "").toLowerCase();
  const shared = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    style: { flexShrink: 0, color: "var(--text-dim)" },
  };

  if (command.source === "skill") {
    return (
      <svg {...shared}>
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="M9.5 9.5 7 12l2.5 2.5" />
        <path d="M14.5 9.5 17 12l-2.5 2.5" />
      </svg>
    );
  }

  if (
    name === "goal"
    || name === "compact"
    || name === "schedule"
    || name === "loop"
    || name === "durable"
    || name === "reload"
  ) {
    return (
      <svg {...shared}>
        <circle cx="12" cy="13" r="7.5" />
        <path d="M12 9.5V13l2.2 1.8" />
        <path d="M9.5 2.5h5" />
        <path d="M12 2.5v3" />
      </svg>
    );
  }

  if (
    name === "grill-me"
    || name === "plan"
    || name === "ask"
    || name === "swarm"
    || name === "share"
    || name === "handoff"
    || name === "help"
  ) {
    return (
      <svg {...shared}>
        <path d="M21 14a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
        <path d="M8.5 8.5h7" />
        <path d="M8.5 12h4.5" />
      </svg>
    );
  }

  return (
    <svg {...shared}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M8 9.5 11 12 8 14.5" />
      <path d="M12.5 14.5h3.5" />
    </svg>
  );
}

export function AtMentionKindIcon({ id, category, size = 14 }: { id: string; category?: string; size?: number }) {
  const shared = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    style: { flexShrink: 0, color: "var(--text-dim)" },
  };

  if (id === "chrome-use") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="9" fill="#34a853" />
        <path d="M12 3a9 9 0 0 1 7.79 4.5H12z" fill="#ea4335" />
        <path d="M19.79 7.5A9 9 0 0 1 12 21l3.9-6.75z" fill="#fbbc04" />
        <circle cx="12" cy="12" r="4.2" fill="#18181b" />
        <circle cx="12" cy="12" r="3" fill="#4285f4" />
      </svg>
    );
  }

  if (id === "subagent") {
    return (
      <svg {...shared} style={{ flexShrink: 0, color: "#f59e0b" }}>
        <circle cx="12" cy="6" r="2.5" />
        <circle cx="6.5" cy="17" r="2.5" />
        <circle cx="17.5" cy="17" r="2.5" />
        <path d="M10.7 8.2 7.8 14.8" />
        <path d="M13.3 8.2 16.2 14.8" />
        <path d="M9 17h6" />
      </svg>
    );
  }

  if (id === "web_search") {
    return (
      <svg {...shared}>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.8-3.8" />
      </svg>
    );
  }

  if (id === "playwright") {
    return (
      <svg {...shared}>
        <path d="M9 3h6" />
        <path d="M10 3v5.5L5.3 17a2.5 2.5 0 0 0 2.2 3.7h9a2.5 2.5 0 0 0 2.2-3.7L14 8.5V3" />
      </svg>
    );
  }

  if (id === "systematic-debugging") {
    return (
      <svg {...shared}>
        <path d="M8 9h8v5a4 4 0 0 1-8 0V9Z" />
        <path d="M10 9V7a2 2 0 0 1 4 0v2" />
        <path d="M4 11h4M16 11h4M5 15.5l3-1M19 15.5l-3-1" />
      </svg>
    );
  }

  if (id === "synology-docker-ops") {
    return (
      <svg {...shared}>
        <rect x="3" y="4" width="18" height="6" rx="1.5" />
        <rect x="3" y="14" width="18" height="6" rx="1.5" />
        <path d="M7 7h.01M7 17h.01" />
      </svg>
    );
  }

  if (id === "local-clash-proxy") {
    return (
      <svg {...shared}>
        <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" />
      </svg>
    );
  }

  if (id === "haier-codex-remote") {
    return (
      <svg {...shared}>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8M12 16v4" />
      </svg>
    );
  }

  if (id === "android-automate") {
    return (
      <svg {...shared}>
        <rect x="7" y="2.5" width="10" height="19" rx="2" />
        <path d="M11 18h2" />
      </svg>
    );
  }

  if (id === "llm-wiki") {
    return (
      <svg {...shared}>
        <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" />
        <path d="M8 7h7M8 11h5" />
      </svg>
    );
  }

  if (id === "target-goal") {
    return (
      <svg {...shared}>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="12" cy="12" r="1" fill="currentColor" />
      </svg>
    );
  }

  if (id === "workflow-plan" || id === "workflow-todo") {
    return (
      <svg {...shared}>
        <path d="M9 6h11M9 12h11M9 18h11" />
        <path d="M4 6h.01M4 12h.01M4 18h.01" />
      </svg>
    );
  }

  if (id === "workflow-constraint") {
    return (
      <svg {...shared}>
        <path d="M12 3 4 6.5v5.5c0 4.6 3.4 8.5 8 9.5 4.6-1 8-4.9 8-9.5V6.5L12 3Z" />
        <path d="M12 9v4M12 16.5h.01" />
      </svg>
    );
  }

  if (id === "workflow-idea") {
    return (
      <svg {...shared}>
        <path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.8 10.6c.7.6 1.3 1.4 1.5 2.4h4.6c.2-1 .8-1.8 1.5-2.4A6 6 0 0 0 12 3Z" />
      </svg>
    );
  }

  if (id === "workflow-acceptance") {
    return (
      <svg {...shared}>
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 12.5 2.3 2.3 4.7-5.1" />
      </svg>
    );
  }

  if (category === "workflow") {
    return (
      <svg {...shared}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M8 13h8M8 17h5" />
      </svg>
    );
  }

  return (
    <svg {...shared}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9.5 9.5 7 12l2.5 2.5" />
      <path d="M14.5 9.5 17 12l-2.5 2.5" />
    </svg>
  );
}
