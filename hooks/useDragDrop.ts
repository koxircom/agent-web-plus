"use client";

import { useState, useCallback, useRef } from "react";
import { readSessionDrag, SESSION_DRAG_MIME } from "@/lib/session-drag";
import { FILE_ENTRY_DRAG_MIME, readFileEntryMention } from "@/lib/file-manage-client";
import type { SessionReferenceTarget } from "@/lib/session-reference-target";

function draggedKind(e: React.DragEvent): "session" | "entry" | "files" | null {
  if (e.dataTransfer.types.includes(SESSION_DRAG_MIME)) return "session";
  if (e.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) return "entry";
  const hasFiles = e.dataTransfer.types.includes("Files") && Array.from(e.dataTransfer.items).some((item) => item.kind === "file");
  return hasFiles ? "files" : null;
}

export function useDragDrop(onDrop: (files: File[], session?: SessionReferenceTarget, mention?: string) => void) {
  const [isDragOver, setIsDragOver] = useState(false);
  const counterRef = useRef(0);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    if (!draggedKind(e)) return;
    e.preventDefault();
    counterRef.current += 1;
    setIsDragOver(true);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!draggedKind(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback(() => {
    counterRef.current -= 1;
    if (counterRef.current <= 0) {
      counterRef.current = 0;
      setIsDragOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    counterRef.current = 0;
    setIsDragOver(false);
    const session = readSessionDrag(e.dataTransfer);
    const files = session ? [] : Array.from(e.dataTransfer.files);
    onDrop(files, session ?? undefined);
  }, [onDrop]);

  return { isDragOver, handleDragEnter, handleDragOver, handleDragLeave, handleDrop };
}
