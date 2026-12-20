"use client";

import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { ChatInputHandle } from "@/components/ChatInput";
import type { AddHistoryImage } from "@/components/NativeHistoryImageContext";
import { readHistoryImageFile } from "@/lib/history-image-file";

/** Bind asynchronous image reads to the committed composer and draft owner. */
export function useHistoryImageAdder(owner: string | undefined, inputRef: RefObject<ChatInputHandle | null>): AddHistoryImage {
  const ownerRef = useRef(owner);
  const operationsRef = useRef(new Set<AbortController>());
  useLayoutEffect(() => {
    ownerRef.current = owner;
    return () => {
      ownerRef.current = undefined;
      for (const operation of operationsRef.current) operation.abort();
      operationsRef.current.clear();
    };
  }, [owner]);
  return useCallback(async (item, signal) => {
    const input = inputRef.current;
    if (!owner || ownerRef.current !== owner || !input) throw new Error("当前对话不可用");
    const instanceToken = input.instanceToken;
    const operation = new AbortController();
    const abort = () => operation.abort();
    if (signal.aborted) operation.abort();
    else signal.addEventListener("abort", abort, { once: true });
    operationsRef.current.add(operation);
    try {
      const file = await readHistoryImageFile(item, operation.signal);
      const current = inputRef.current;
      if (operation.signal.aborted || ownerRef.current !== owner || current?.instanceToken !== instanceToken) throw new Error("当前对话已切换，请重新添加");
      const added = await current.addHistoryImage(file, operation.signal);
      if (operation.signal.aborted || ownerRef.current !== owner || inputRef.current?.instanceToken !== instanceToken) return false;
      if (!added) throw new Error("图片未能添加，请检查图片大小或数量");
      return true;
    } catch (error) {
      if (operation.signal.aborted && !signal.aborted) throw new Error("当前对话已切换，请重新添加");
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
      operationsRef.current.delete(operation);
    }
  }, [owner, inputRef]);
}
