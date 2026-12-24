type FileViewerModule = typeof import("../components/FileViewer");

let preloadPromise: Promise<FileViewerModule> | null = null;

/**
 * Warm the lazily split FileViewer chunk while the shell is idle or a local
 * file link is hovered, so the first click does not pay the module download
 * and parse cost on the critical path.
 */
export function preloadFileViewer(): Promise<FileViewerModule> {
  if (!preloadPromise) {
    preloadPromise = import("../components/FileViewer").catch((error) => {
      preloadPromise = null;
      throw error;
    });
  }
  return preloadPromise;
}
