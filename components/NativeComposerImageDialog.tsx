"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { NativeImageAnnotationEditor } from "./NativeImageAnnotationEditor";
import styles from "./NativeComposerImageDialog.module.css";

export type ComposerImageReplacement = { data: string; mimeType: string; previewUrl: string };
export type ComposerGalleryItem = {
  src: string;
  alt?: string;
  editContext?: { replace?: (replacement: ComposerImageReplacement) => Promise<boolean | void> | boolean | void } | null;
};

type PendingAction = { type: "close" } | { type: "navigate"; index: number };

/** The composer owns attachment data. This dialog only holds a snapshot and
 * asks the supplied replacement callback to commit an edited image. */
export function NativeComposerImageDialog({ items, initialIndex, onClose, triggerRef, closeRequest = 0 }: {
  items: ComposerGalleryItem[];
  initialIndex: number;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  closeRequest?: number;
}) {
  const [index, setIndex] = useState(() => Math.max(0, Math.min(items.length - 1, initialIndex)));
  const [dirty, setDirty] = useState(false);
  const [exitRequest, setExitRequest] = useState(0);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pendingRef = useRef<PendingAction | null>(null);
  const current = items[index];

  const execute = useCallback((action: PendingAction) => {
    pendingRef.current = null;
    if (action.type === "close") { onClose(); return; }
    setDirty(false);
    setIndex(action.index);
  }, [onClose]);
  const request = useCallback((action: PendingAction) => {
    if (action.type === "navigate" && (action.index < 0 || action.index >= items.length)) return;
    if (dirty) {
      pendingRef.current = action;
      setExitRequest(value => value + 1);
      return;
    }
    execute(action);
  }, [dirty, execute, items.length]);
  const requestRef = useRef(request);
  requestRef.current = request;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const previousCloseRequest = useRef(closeRequest);

  useEffect(() => {
    if (previousCloseRequest.current === closeRequest) return;
    previousCloseRequest.current = closeRequest;
    requestRef.current({ type: "close" });
  }, [closeRequest]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    if (!dialog) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    const mobile = window.matchMedia?.("(max-width: 768px), (hover: none)").matches;
    const marker = `awp-image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    let pushed = false;
    if (mobile) {
      try { window.history.pushState({ ...window.history.state, __awpImageDialog: marker }, ""); pushed = true; } catch { /* preview still works */ }
    }
    const onPop = () => {
      pushed = false;
      // Keep the dialog's history entry while the user decides whether to
      // discard edits; otherwise the underlying page has already navigated.
      if (dirtyRef.current && mobile) {
        try { window.history.pushState({ ...window.history.state, __awpImageDialog: marker }, ""); pushed = true; } catch { /* preserve the editing dialog */ }
      }
      requestRef.current({ type: "close" });
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      if (pushed && window.history.state?.__awpImageDialog === marker) window.history.back();
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [triggerRef]);

  const handleCancel = () => execute(pendingRef.current ?? { type: "close" });
  const handleSave = async (replacement: ComposerImageReplacement) => {
    if (!current?.editContext?.replace) return false;
    const result = await current.editContext.replace(replacement);
    if (result === false) return false;
    onClose();
    return true;
  };
  if (!current) return null;

  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-label="图片预览"
      onCancel={event => { event.preventDefault(); request({ type: "close" }); }}
      onClick={event => { if (event.target === event.currentTarget) request({ type: "close" }); }}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); request({ type: "close" }); }
        else if (event.key === "ArrowLeft") { event.preventDefault(); request({ type: "navigate", index: index - 1 }); }
        else if (event.key === "ArrowRight") { event.preventDefault(); request({ type: "navigate", index: index + 1 }); }
      }}>
      {items.length > 1 && <>
        <button type="button" className={`${styles.nav} ${styles.previous}`} aria-label="上一张截图" disabled={index === 0}
          onClick={() => request({ type: "navigate", index: index - 1 })}>‹</button>
        <button type="button" className={`${styles.nav} ${styles.next}`} aria-label="下一张截图" disabled={index === items.length - 1}
          onClick={() => request({ type: "navigate", index: index + 1 })}>›</button>
      </>}
      <NativeImageAnnotationEditor
        key={`${index}:${current.src}`}
        src={current.src}
        onSave={handleSave}
        onCancel={handleCancel}
        onDirtyChange={setDirty}
        onContinue={() => { pendingRef.current = null; }}
        exitRequest={exitRequest}
        closeButtonRef={closeRef}
        onRequestClose={() => request({ type: "close" })}
        galleryLabel={items.length > 1 ? `${index + 1} / ${items.length}` : undefined}
      />
    </dialog>
  );
}
