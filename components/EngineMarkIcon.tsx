"use client";

import React from "react";

export type EngineMarkKind = "pi" | "codex" | "acp" | "project";
export type EngineBrandKind = "pi" | "codex" | "acp";

export interface EngineMarkIconProps {
  kind: EngineMarkKind;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export interface EngineBrandLockupProps {
  kind: EngineBrandKind;
  label?: string;
  height?: number;
  className?: string;
  style?: React.CSSProperties;
}

const CODEX_OPENAI_PATH =
  "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";

const PI_AGENT_PATH =
  "M5.2 7.55C5.9 6.05 7.2 5.25 9.15 5.25h9.95a1.15 1.15 0 0 1 0 2.3H16.6l-1.45 7.35c-.22 1.15.1 1.78.78 2 .62.2 1.24-.04 1.64-.56a1 1 0 0 1 1.56 1.24c-.88 1.16-2.36 1.7-3.88 1.28-1.82-.48-2.8-2.06-2.38-4.32l1.36-6.99h-3.48L9.14 15.8c-.38 1.94-1.22 3.2-2.56 3.2A1.44 1.44 0 0 1 5.1 17.5c0-.68.38-1.12.88-1.62.46-.46.78-1.18 1-2.28l1.2-6.05H6.85c-.58 0-.94.26-1.26.74a1 1 0 0 1-1.64-1.14l1.25.4Z";

// Solid sweeping arch silhouette matching the official Antigravity mark (no inner crossbar cutout).
const ANTIGRAVITY_ARCH_PATH =
  "M12 2.95C14.4 2.95 16.2 5.86 17.21 9.95C18.11 13.5 19.35 17.8 21.71 20.15C22.16 20.75 21.6 21.34 20.85 21.14C18.75 20.78 16.75 17.25 15.65 15.55C14.55 13.4 13.33 12.85 12 12.85C10.67 12.85 9.45 13.4 8.35 15.55C7.25 17.25 5.25 20.78 3.15 21.14C2.4 21.34 1.84 20.75 2.29 20.15C4.65 17.8 5.89 13.5 6.79 9.95C7.8 5.86 9.6 2.95 12 2.95Z";

const ENGINE_LOCKUP_VIEWBOX_WIDTH = 104;
const ENGINE_LOCKUP_VIEWBOX_HEIGHT = 20;

const ENGINE_BRAND_LOCKUP_SPEC: Record<EngineBrandKind, {
  defaultLabel: string;
  path: string;
  iconTransform: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  letterSpacing: string;
  textY: number;
}> = {
  acp: {
    defaultLabel: "Antigravity",
    path: ANTIGRAVITY_ARCH_PATH,
    iconTransform: "translate(0 2.47) scale(0.625)",
    fontFamily: '"Google Sans", "Product Sans", var(--font-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontSize: 13.2,
    fontWeight: 500,
    letterSpacing: "-0.02em",
    textY: 14.3,
  },
  codex: {
    defaultLabel: "Codex",
    path: CODEX_OPENAI_PATH,
    iconTransform: "translate(0.24 2.74) scale(0.605)",
    fontFamily: '"OpenAI Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontSize: 13.5,
    fontWeight: 500,
    letterSpacing: "-0.015em",
    textY: 14.4,
  },
  pi: {
    defaultLabel: "Pi Agent",
    path: PI_AGENT_PATH,
    iconTransform: "translate(-1.7 0.54) scale(0.78)",
    fontFamily: "var(--font-mono), ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 12.6,
    fontWeight: 600,
    letterSpacing: "-0.025em",
    textY: 14.2,
  },
};

export function EngineMarkIcon({ kind, size = 14, className, style }: EngineMarkIconProps) {
  const sharedStyle: React.CSSProperties = {
    display: "block",
    flexShrink: 0,
    ...style,
  };

  if (kind === "codex") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="currentColor"
        aria-hidden="true"
        data-pi-engine-mark="codex"
        className={className}
        style={sharedStyle}
      >
        <path d={CODEX_OPENAI_PATH} />
      </svg>
    );
  }

  if (kind === "acp") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="currentColor"
        aria-hidden="true"
        data-pi-engine-mark="acp"
        className={className}
        style={sharedStyle}
      >
        <path d={ANTIGRAVITY_ARCH_PATH} />
      </svg>
    );
  }

  if (kind === "project") {
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        data-pi-engine-mark="project"
        className={className}
        style={sharedStyle}
      >
        <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9.6a1.5 1.5 0 0 1 1.15.54l1.1 1.32A1.5 1.5 0 0 0 13 7.4h5.5A2.5 2.5 0 0 1 21 9.9v7.6a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-10Z" />
      </svg>
    );
  }

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      aria-hidden="true"
      data-pi-engine-mark="pi"
      className={className}
      style={sharedStyle}
    >
      <g transform="translate(12 12) scale(1.18) translate(-12 -12)">
        <path d={PI_AGENT_PATH} />
      </g>
    </svg>
  );
}

/**
 * Unified compact SVG brand lockup (software logo + official-font SVG wordmark)
 * shared by the sidebar switcher menu and the new-session composer engine picker.
 */
export function EngineBrandLockup({
  kind,
  label,
  height = 19,
  className,
  style,
}: EngineBrandLockupProps) {
  const spec = ENGINE_BRAND_LOCKUP_SPEC[kind];
  const text = label || spec.defaultLabel;
  const width = Math.round((ENGINE_LOCKUP_VIEWBOX_WIDTH / ENGINE_LOCKUP_VIEWBOX_HEIGHT) * height);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${ENGINE_LOCKUP_VIEWBOX_WIDTH} ${ENGINE_LOCKUP_VIEWBOX_HEIGHT}`}
      width={width}
      height={height}
      overflow="visible"
      fill="currentColor"
      role="img"
      aria-label={text}
      data-pi-engine-lockup={kind}
      className={`agent-engine-lockup agent-engine-label-${kind}${className ? ` ${className}` : ""}`}
      style={{
        display: "block",
        flexShrink: 0,
        ...style,
      }}
    >
      <g transform={spec.iconTransform} data-pi-engine-mark={kind}>
        <path d={spec.path} />
      </g>
      <text
        x="22"
        y={spec.textY}
        fill="currentColor"
        fontFamily={spec.fontFamily}
        fontSize={spec.fontSize}
        fontWeight={spec.fontWeight}
        letterSpacing={spec.letterSpacing}
      >
        {text}
      </text>
    </svg>
  );
}
