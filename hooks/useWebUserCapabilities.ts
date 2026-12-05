"use client";

import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getCachedWebUserCapabilities,
  normalizeWebUserCapabilitiesPayload,
  primeWebUserCapabilitiesSilent,
  resolveWebUserCapabilities,
  subscribeWebUserCapabilities,
  type WebUserCapabilities,
} from "@/lib/web-user-client";

const WebUserCapabilitiesContext = createContext<WebUserCapabilities | null>(null);

export function WebUserCapabilitiesProvider({
  initialWebUser,
  children,
}: {
  initialWebUser?: unknown;
  children: ReactNode;
}) {
  const initialCaps = useMemo(
    () => (initialWebUser ? normalizeWebUserCapabilitiesPayload(initialWebUser) : null),
    [initialWebUser],
  );
  const primedRef = useRef<unknown>(null);
  if (typeof window !== "undefined" && initialWebUser && primedRef.current !== initialWebUser) {
    primedRef.current = initialWebUser;
    primeWebUserCapabilitiesSilent(initialWebUser);
  }
  return createElement(WebUserCapabilitiesContext.Provider, { value: initialCaps }, children);
}

export function useWebUserCapabilities(): WebUserCapabilities {
  const contextInitial = useContext(WebUserCapabilitiesContext);
  const [caps, setCaps] = useState<WebUserCapabilities>(() => {
    const cached = getCachedWebUserCapabilities();
    return cached.loaded ? cached : (contextInitial ?? cached);
  });

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeWebUserCapabilities((next) => {
      if (active) setCaps(next);
    });
    const current = getCachedWebUserCapabilities();
    if (current.loaded) {
      setCaps(current);
    } else if (contextInitial?.loaded) {
      setCaps(contextInitial);
    } else {
      void resolveWebUserCapabilities().then((next) => {
        if (active) setCaps(next);
      });
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [contextInitial]);

  return caps;
}
