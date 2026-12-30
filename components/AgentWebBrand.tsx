"use client";

import React from "react";
import { BRAND_SVG_CONSTANTS, WELCOME_BRAND_SVG_CONSTANTS, BRAND_ICON_SVG_CONSTANTS, BRAND_NAME, CODEX_BRAND_SYMBOL_PATH } from "@/lib/branding";
import { PI_LOGO_PATHS } from "./PiLogo";

export interface AgentWebBrandProps {
  variant?: "pi" | "codex";
  presentation?: "compact" | "welcome";
  className?: string;
  style?: React.CSSProperties;
  width?: number | string;
  height?: number | string;
  ariaLabel?: string;
  title?: string;
  priority?: boolean;
}

/**
 * Agent Web Plus 核心原生矢量品牌标识组件 (816x186 exact viewBox, 纯矢量无外链)
 * 纯白单色镂空 π+ / Codex 几何标志 + Agent Web Plus 字标，支持暗黑/浅色及自定义 CSS 主题。
 */
export function AgentWebBrand({
  variant = "pi",
  presentation = "compact",
  className,
  style,
  width = 215,
  height = 49,
  ariaLabel,
  title,
}: AgentWebBrandProps) {
  const c = presentation === "welcome" ? WELCOME_BRAND_SVG_CONSTANTS : BRAND_SVG_CONSTANTS;
  const id = React.useId();
  const codex = variant === "codex";
  const label = codex ? BRAND_NAME : `π+ ${BRAND_NAME}`;
  const maskId = `${id}-brand-mask`;
  const brandColor = "var(--pi-brand-fg, #FFFFFF)";
  const wordmark = c.wordmark;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={c.viewBox}
      data-pi-brand-engine={variant}
      width={width}
      height={height}
      preserveAspectRatio="xMinYMid meet"
      fill="none"
      role="img"
      aria-label={ariaLabel ?? label}
      className={className}
      style={{
        display: "block",
        flexShrink: 0,
        maxWidth: "100%",
        objectFit: "contain",
        objectPosition: "left center",
        color: brandColor,
        ...style,
      }}
    >
      {(title ?? label) && <title>{title ?? label}</title>}
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="220" height="200">
          <rect x="0" y="0" width="220" height="200" fill="black" />
          <circle cx="91.2" cy="96" r="87.5" fill="white" />
          {codex ? (
            <path
              data-pi-brand-part="codex-symbol"
              d={CODEX_BRAND_SYMBOL_PATH}
              fill="none"
              stroke="black"
              strokeWidth="13"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <g id="symbol-pi" fill="black" transform="translate(43.2 48) scale(24)">
              <path d={PI_LOGO_PATHS[0]} />
              <path d={PI_LOGO_PATHS[1]} />
            </g>
          )}
          <circle cx="167" cy="38" r="38" fill="black" />
          <circle cx="167" cy="38" r="34" fill="white" />
          <path id="symbol-plus" fill="black" d={c.plusPath} />
        </mask>
      </defs>
      <g id="brand-graphic" mask={`url(#${maskId})`}>
        <circle id="flat-main-disc" cx="91.2" cy="96" r="87.5" fill={brandColor} />
        <circle id="flat-plus-disc" cx="167" cy="38" r="34" fill={brandColor} />
      </g>
      <g id="brand-typography">
        <text
          data-pi-brand-part="wordmark"
          fill={brandColor}
          fontFamily="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
          fontSize={c.wordmark.fontSize}
          fontWeight={c.wordmark.fontWeight}
          letterSpacing={c.wordmark.letterSpacing}
          x={wordmark.piX}
          y={wordmark.y}
        >
          <tspan fill={brandColor}>Agent Web </tspan>
          <tspan fill={brandColor}>Plus</tspan>
        </text>
      </g>
    </svg>
  );
}

export interface AgentWebBrandIconProps {
  variant?: "pi" | "codex" | "acp";
  className?: string;
  style?: React.CSSProperties;
  size?: number | string;
  ariaLabel?: string;
}

/**
 * 单独圆盘 π+ / Codex 纯白镂空原生矢量图标组件（用于欢迎页居中标志、登录页等）
 */
export function AgentWebBrandIcon({
  variant = "pi",
  className,
  style,
  size = 48,
  ariaLabel = `π+ ${BRAND_NAME}`,
}: AgentWebBrandIconProps) {
  const c = BRAND_SVG_CONSTANTS;
  const icon = BRAND_ICON_SVG_CONSTANTS;
  const id = React.useId();
  const maskId = `${id}-icon-mask`;
  const codex = variant === "codex";
  const acp = variant === "acp";
  const brandColor = "var(--pi-brand-fg, #FFFFFF)";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={icon.viewBox}
      data-pi-brand-engine={variant}
      width={size}
      height={size}
      fill="none"
      role="img"
      aria-label={ariaLabel}
      className={className}
      style={{
        display: "block",
        flexShrink: 0,
        color: brandColor,
        ...style,
      }}
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="220" height="200">
          <rect x="0" y="0" width="220" height="200" fill="black" />
          <circle cx="91.2" cy="96" r="87.5" fill="white" />
          {codex ? (
            <path
              data-pi-brand-part="codex-symbol"
              d={CODEX_BRAND_SYMBOL_PATH}
              fill="none"
              stroke="black"
              strokeWidth="13"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : acp ? (
            <path
              data-pi-brand-part="acp-symbol"
              d="M91.2 44 L106 81.2 L143.2 96 L106 110.8 L91.2 148 L76.4 110.8 L39.2 96 L76.4 81.2 Z"
              fill="black"
            />
          ) : (
            <g id="icon-symbol-pi" fill="black" transform="translate(43.2 48) scale(24)">
              <path d={PI_LOGO_PATHS[0]} />
              <path d={PI_LOGO_PATHS[1]} />
            </g>
          )}
          <circle cx="167" cy="38" r="38" fill="black" />
          <circle cx="167" cy="38" r="34" fill="white" />
          <path id="icon-symbol-plus" fill="black" d={c.plusPath} />
        </mask>
      </defs>
      <g transform={icon.transform}>
        <g id="icon-brand-graphic" mask={`url(#${maskId})`}>
          <circle id="icon-flat-main-disc" cx="91.2" cy="96" r="87.5" fill={brandColor} />
          <circle id="icon-flat-plus-disc" cx="167" cy="38" r="34" fill={brandColor} />
        </g>
      </g>
    </svg>
  );
}

export default AgentWebBrand;
