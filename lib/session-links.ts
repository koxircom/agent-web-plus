export function sessionDeepLink(sessionId: string): string {
  return `/?session=${encodeURIComponent(sessionId)}`;
}

export function isPlainActivation(event: {
  button?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): boolean {
  return (event.button === undefined || event.button === 0)
    && !event.ctrlKey
    && !event.metaKey
    && !event.shiftKey
    && !event.altKey;
}
