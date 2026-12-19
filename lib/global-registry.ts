/**
 * Type-safe `globalThis` singleton registry helper.
 *
 * Next.js route handlers, server components, and HMR reloads can instantiate
 * multiple module graphs inside the same Node.js process. Centralizing
 * `Symbol.for(...)` access avoids ad-hoc `globalThis as Record<symbol, any>`
 * boilerplate across modules.
 */

function resolveRegistryKey(key: string | symbol): symbol {
  return typeof key === "symbol" ? key : Symbol.for(key);
}

export function getGlobalSingleton<T>(key: string | symbol, factory: () => T): T {
  const store = globalThis as Record<PropertyKey, unknown>;
  const sym = resolveRegistryKey(key);
  if (Object.prototype.hasOwnProperty.call(store, sym) && store[sym] !== undefined) {
    return store[sym] as T;
  }
  const created = factory();
  store[sym] = created;
  return created;
}

export function peekGlobalSingleton<T>(key: string | symbol): T | undefined {
  const store = globalThis as Record<PropertyKey, unknown>;
  const sym = resolveRegistryKey(key);
  return store[sym] as T | undefined;
}

export function setGlobalSingleton<T>(key: string | symbol, value: T): T {
  const store = globalThis as Record<PropertyKey, unknown>;
  const sym = resolveRegistryKey(key);
  store[sym] = value;
  return value;
}

export function deleteGlobalSingleton(key: string | symbol): void {
  const store = globalThis as Record<PropertyKey, unknown>;
  const sym = resolveRegistryKey(key);
  delete store[sym];
}
