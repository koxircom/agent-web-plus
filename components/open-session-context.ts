"use client";

import { createContext } from "react";

export const OpenSessionContext = createContext<((sessionId: string) => boolean) | null>(null);
