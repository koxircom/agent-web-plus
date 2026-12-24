import type { CSSProperties } from "react";

export function StopwatchIcon({
  size = 14,
  style,
  className,
}: {
  size?: number;
  style?: CSSProperties;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-pi-stopwatch-icon="true"
      className={className}
      style={{
        display: "inline-block",
        flexShrink: 0,
        verticalAlign: "middle",
        ...style,
      }}
    >
      <line x1="6" y1="1.75" x2="10" y2="1.75" />
      <line x1="8" y1="1.75" x2="8" y2="4" />
      <line x1="12.35" y1="4.05" x2="13.6" y2="5.3" />
      <circle cx="8" cy="9.25" r="5.25" />
      <path d="M8 6.5v2.75l1.9 1.15" />
    </svg>
  );
}
