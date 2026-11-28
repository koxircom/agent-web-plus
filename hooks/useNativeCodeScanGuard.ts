"use client";

import { createContext } from "react";
import { useEnhancementPreference } from "@/hooks/useEnhancementPreference";

const enabledAttributes = {
  "data-pi-native-code-guard": "true",
  "data-no-translate": "true",
  translate: "no",
  spellCheck: false,
} as const;
const disabledAttributes = { "data-pi-native-code-guard": "true" } as const;
export type NativeCodeScanAttributes = typeof enabledAttributes | typeof disabledAttributes;
export const NativeCodeScanGuardContext = createContext<NativeCodeScanAttributes>(enabledAttributes);

/** React owns these attributes for native code; the legacy scanner owns the rest. */
export function useNativeCodeScanGuard() {
  return useEnhancementPreference("code-block-scan-guard") ? enabledAttributes : disabledAttributes;
}
