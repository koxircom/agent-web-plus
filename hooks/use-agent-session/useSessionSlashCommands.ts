import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { sendAgentCommand } from "@/lib/agent-client";
import type { SlashCommandInfo, SlashCommandsResponse } from "./session-types-and-utils";

export interface SessionSlashCommandsOptions {
  sessionIdRef: MutableRefObject<string | null>;
  ensureNewSession: () => Promise<string | null>;
}

export function useSessionSlashCommands(options: SessionSlashCommandsOptions) {
  const { sessionIdRef, ensureNewSession } = options;
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);

  const slashCommandsRef = useRef<SlashCommandInfo[]>([]);
  const slashCommandsLoadRef = useRef<Promise<SlashCommandInfo[] | null> | null>(null);
  const slashCommandsGenerationRef = useRef(0);

  const replaceSlashCommands = useCallback((commands: SlashCommandInfo[]) => {
    slashCommandsRef.current = commands;
    setSlashCommands(commands);
  }, []);

  const clearSlashCommands = useCallback(() => {
    slashCommandsGenerationRef.current += 1;
    slashCommandsLoadRef.current = null;
    replaceSlashCommands([]);
  }, [replaceSlashCommands]);

  const requestSlashCommands = useCallback((): Promise<SlashCommandInfo[] | null> => {
    const generation = ++slashCommandsGenerationRef.current;
    const current = () => slashCommandsGenerationRef.current === generation;
    const load = (async () => {
      const sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) {
        if (current()) replaceSlashCommands([]);
        return [] as SlashCommandInfo[];
      }
      setSlashCommandsLoading(true);
      try {
        const data = await sendAgentCommand<SlashCommandsResponse>(sid, { type: "get_commands" });
        const commands = data?.commands ?? [];
        if (current()) replaceSlashCommands(commands);
        return commands;
      } catch (e) {
        console.error("Failed to load slash commands:", e);
        if (current()) replaceSlashCommands([]);
        return null;
      } finally {
        if (current() || !slashCommandsLoadRef.current) setSlashCommandsLoading(false);
      }
    })();
    slashCommandsLoadRef.current = load;
    const settle = () => {
      if (slashCommandsLoadRef.current === load) slashCommandsLoadRef.current = null;
    };
    load.then(settle, settle);
    return load;
  }, [ensureNewSession, replaceSlashCommands, sessionIdRef]);

  const loadSlashCommands = useCallback(async () => (await requestSlashCommands()) ?? [], [requestSlashCommands]);

  const requestArgumentCompletions = useCallback(async (name: string, prefix: string, signal: AbortSignal) => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid || signal.aborted || sid !== sessionIdRef.current) return null;
    const data = await sendAgentCommand<Array<{ value: string; label: string; description?: string }> | null>(sid, {
      type: "get_argument_completions",
      name,
      prefix,
    }, { signal });
    return signal.aborted || sid !== sessionIdRef.current ? null : (data ?? null);
  }, [ensureNewSession, sessionIdRef]);

  const slashCommandsForMcp = useCallback(async (): Promise<SlashCommandInfo[] | null> => {
    const pending = slashCommandsLoadRef.current;
    const known = slashCommandsRef.current;
    if (!pending && known.length > 0) return known;
    const loaded = await (pending ?? requestSlashCommands()).catch(() => null);
    return loaded ?? (known.length > 0 ? known : null);
  }, [requestSlashCommands]);

  return {
    slashCommands,
    slashCommandsLoading,
    clearSlashCommands,
    loadSlashCommands,
    requestArgumentCompletions,
    slashCommandsForMcp,
  };
}
