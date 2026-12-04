"use client";

import { useEffect, useState } from "react";
import {
  getCachedWebUserCapabilities,
  resolveWebUserCapabilities,
  subscribeWebUserCapabilities,
  type WebUserCapabilities,
} from "@/lib/web-user-client";

export function useWebUserCapabilities(): WebUserCapabilities {
  const [caps, setCaps] = useState<WebUserCapabilities>(() => getCachedWebUserCapabilities());

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeWebUserCapabilities((next) => {
      if (active) setCaps(next);
    });
    const current = getCachedWebUserCapabilities();
    if (current.loaded) {
      setCaps(current);
    } else {
      void resolveWebUserCapabilities().then((next) => {
        if (active) setCaps(next);
      });
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return caps;
}
