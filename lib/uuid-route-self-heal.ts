export interface UuidRouteLocationLike {
  pathname?: string;
  search?: string;
  replace?: (url: string) => void;
}

export interface UuidRouteWindowLike {
  location?: UuidRouteLocationLike;
}

const UUID_ROUTE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function performUuidRouteSelfHeal(
  targetWindow?: UuidRouteWindowLike | null,
): boolean {
  const win =
    targetWindow ??
    (typeof window !== "undefined" ? (window as UuidRouteWindowLike) : undefined);
  try {
    const loc = win?.location;
    if (!loc || typeof loc.replace !== "function") return false;
    const rawPath = String(loc.pathname || "").replace(/^\/+|\/+$/g, "");
    if (!UUID_ROUTE_RE.test(rawPath)) return false;
    const targetSearch = new URLSearchParams(loc.search || "");
    targetSearch.set("session", rawPath);
    loc.replace(`/?${targetSearch.toString()}`);
    return true;
  } catch {
    return false;
  }
}
