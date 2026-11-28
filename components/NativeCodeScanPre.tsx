"use client";

import type { ComponentProps } from "react";
import { useNativeCodeScanGuard } from "@/hooks/useNativeCodeScanGuard";

/** Native preformatted content owns its scan-protection attributes. */
export function NativeCodeScanPre(props: ComponentProps<"pre">) {
  const scanGuard = useNativeCodeScanGuard();
  return <pre {...props} {...scanGuard} />;
}
