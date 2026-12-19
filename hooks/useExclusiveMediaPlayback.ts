"use client";

import { useEffect } from "react";

type MediaWindow = Window & { __PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__?: boolean };
let owners = 0;
let dispose: (() => void) | null = null;

/** Keep the current document's native audio and video playback exclusive. */
function acquire(): () => void {
  if (typeof window === "undefined") return () => {};
  if (owners++ === 0) {
    const win = window as MediaWindow;
    const onPlay = (event: Event) => {
      const current = event.target;
      if (!(current instanceof HTMLMediaElement)) return;
      for (const media of document.querySelectorAll<HTMLMediaElement>("audio, video")) {
        if (media !== current && !media.paused) {
          try { media.pause(); } catch { /* Some media implementations reject pause. */ }
        }
      }
    };
    win.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ = true;
    window.addEventListener("play", onPlay, true);
    dispose = () => {
      window.removeEventListener("play", onPlay, true);
      delete win.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__;
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owners--;
    if (owners === 0) { dispose?.(); dispose = null; }
  };
}

export function useExclusiveMediaPlayback(): void {
  useEffect(() => acquire(), []);
}
