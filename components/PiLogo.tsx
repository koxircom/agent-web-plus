import React from "react";

export const PI_LOGO_PATHS = [
  "M0 0H3V2H2V1H1V2H2V3H1V4H0Z",
  "M3 2H4V4H3Z",
] as const;

export interface PiLogoProps extends Omit<React.SVGProps<SVGSVGElement>, "width" | "height" | "viewBox" | "fill"> {
  size?: number | string;
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Official monochrome 4×4 geometric Pi pixel logo.
 */
export function PiLogo({
  size = 16,
  width,
  height,
  className,
  style,
  ...rest
}: PiLogoProps) {
  const w = width ?? size;
  const h = height ?? size;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 4 4"
      width={w}
      height={h}
      fill="currentColor"
      aria-hidden="true"
      data-pi-logo="pixel"
      className={className}
      style={{
        display: "block",
        flexShrink: 0,
        ...style,
      }}
      {...rest}
    >
      <path d={PI_LOGO_PATHS[0]} />
      <path d={PI_LOGO_PATHS[1]} />
    </svg>
  );
}

export default PiLogo;
