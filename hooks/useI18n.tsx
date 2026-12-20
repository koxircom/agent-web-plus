"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  getLocalePlugin,
  getSupportedLocaleMetadata,
  getSupportedLocales,
  isSupportedLocale,
  loadLocalePlugin,
  resolveBrowserLocale,
} from "@/lib/i18n/registry";
import { translateMessage } from "@/lib/i18n/format";
import type { Locale, LocalePlugin, TranslationParams } from "@/lib/i18n/types";

const LOCALE_STORAGE_KEY = "pi-locale";
const defaultLocale: Locale = "zh-CN";

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: string, params?: TranslationParams) => string;
  supportedLocales: LocalePlugin[];
}

const I18nContext = createContext<I18nContextValue | null>(null);

function getMessages(): Record<string, Record<string, string>> {
  return Object.fromEntries(getSupportedLocales().flatMap((id) => {
    const plugin = getLocalePlugin(id);
    return plugin ? [[id, plugin.messages]] : [];
  }));
}

function readInitialLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored === "en" || stored === "zh-CN" || stored === "zh-TW") return stored;
  } catch {
    // 隐私模式或存储不可用时继续使用浏览器语言。
  }
  return resolveBrowserLocale(window.navigator.languages.length ? window.navigator.languages : [window.navigator.language]);
}

/**
 * 提供 Agent Web Plus 的界面语言状态和翻译能力。
 * @param props React 子节点和可选的首次渲染语言；默认使用简体中文
 * @returns 包含语言上下文的 React 节点
 */
export function I18nProvider({ children, initialLocale = defaultLocale }: { children: React.ReactNode; initialLocale?: Locale }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [hydrated, setHydrated] = useState(false);
  const [loadedVersion, setLoadedVersion] = useState(0);
  const mountedRef = useRef(true);
  const targetLocaleRef = useRef<Locale>(initialLocale);

  const supportedLocales = useMemo<LocalePlugin[]>(
    () => getSupportedLocaleMetadata().map((meta) => getLocalePlugin(meta.id) ?? {
      id: meta.id,
      label: meta.label,
      messages: {},
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadedVersion],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const messages = useMemo(() => getMessages(), [loadedVersion]);

  useEffect(() => {
    mountedRef.current = true;
    const next = readInitialLocale();
    targetLocaleRef.current = next;

    const applyLoaded = (plugin: LocalePlugin | undefined) => {
      if (!mountedRef.current || targetLocaleRef.current !== next) return;
      if (plugin) {
        setLoadedVersion((v) => v + 1);
        setLocaleState(next);
        document.documentElement.lang = next;
      }
      setHydrated(true);
    };

    const existing = getLocalePlugin(next);
    if (existing) {
      applyLoaded(existing);
    } else {
      // Keep rendering the already-loaded locale while the target chunk loads asynchronously.
      setHydrated(true);
      void loadLocalePlugin(next).then(applyLoaded).catch(() => {});
    }

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setLocale = useCallback((next: Locale) => {
    if (!isSupportedLocale(next)) return;
    targetLocaleRef.current = next;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // 存储失败不影响当前页面内的语言切换。
    }
    const existing = getLocalePlugin(next);
    if (existing) {
      setLocaleState(next);
      document.documentElement.lang = next;
      return;
    }
    void loadLocalePlugin(next)
      .then((plugin) => {
        if (!mountedRef.current || !plugin || targetLocaleRef.current !== next) return;
        setLoadedVersion((v) => v + 1);
        setLocaleState(next);
        document.documentElement.lang = next;
      })
      .catch(() => {});
  }, []);

  const activeLocale = hydrated ? locale : initialLocale;
  const translationLocale = messages[activeLocale] ? activeLocale : defaultLocale;
  const t = useCallback((key: string, params?: TranslationParams) => translateMessage(translationLocale, key, messages, params), [translationLocale, messages]);
  const value = useMemo(() => ({ locale: activeLocale, setLocale, t, supportedLocales }), [activeLocale, setLocale, t, supportedLocales]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/**
 * 获取当前组件树中的国际化能力。
 * @returns 当前 locale、翻译函数、语言切换函数和支持的语言列表
 * @throws 当组件不在 I18nProvider 内时抛出异常
 */
export function useI18n(): I18nContextValue {
  const context = useContext(I18nContext);
  if (!context) throw new Error("useI18n must be used inside I18nProvider");
  return context;
}
