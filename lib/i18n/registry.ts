import { zhCNLocale } from "./messages/zh-CN";
import type { Locale, LocalePlugin } from "./types";

/** 内置语言的轻量元数据，供首屏渲染语言选择器而无需提前加载全量翻译字典。 */
export interface LocaleMetadata {
  id: Locale;
  label: string;
}

const LOCALE_METADATA: readonly LocaleMetadata[] = [
  { id: "en", label: "English" },
  { id: "zh-CN", label: "简体中文" },
  { id: "zh-TW", label: "繁體中文" },
];

const localeCache = new Map<string, LocalePlugin>([
  [zhCNLocale.id, zhCNLocale],
]);

const pendingLoads = new Map<string, Promise<LocalePlugin | undefined>>();

const localeLoaders: Record<Exclude<Locale, "zh-CN">, () => Promise<LocalePlugin>> = {
  en: () => import("./messages/en").then((module) => module.enLocale),
  "zh-TW": () => import("./messages/zh-TW").then((module) => module.zhTWLocale),
};

/** 判断给定标识是否为受支持的内置语言。 */
export function isSupportedLocale(id: string): id is Locale {
  return id === "en" || id === "zh-CN" || id === "zh-TW";
}

/** 获取所有内置语言的稳定元数据列表。 */
export function getSupportedLocaleMetadata(): readonly LocaleMetadata[] {
  return LOCALE_METADATA;
}

/**
 * 根据标识同步获取已加载的语言包。
 * 默认内置 `zh-CN` 始终同步可用；`en` 与 `zh-TW` 需在 `loadLocalePlugin` 完成后可读。
 * @param id 要查询的语言标识
 * @returns 已加载的语言包，未加载或不存在时返回 undefined
 */
export function getLocalePlugin(id: string): LocalePlugin | undefined {
  return localeCache.get(id);
}

/**
 * 按需异步加载指定语言包并缓存到模块内存中。
 * 并发或重复请求同一语言会复用同一 Promise 与缓存实例。
 * @param id 目标语言标识
 * @returns 加载完成的语言包；不支持的语言返回 undefined
 */
export async function loadLocalePlugin(id: string): Promise<LocalePlugin | undefined> {
  const cached = localeCache.get(id);
  if (cached) return cached;
  if (!isSupportedLocale(id) || id === "zh-CN") return localeCache.get(id);

  const pending = pendingLoads.get(id);
  if (pending) return pending;

  const promise = localeLoaders[id]()
    .then((plugin) => {
      localeCache.set(plugin.id, plugin);
      return plugin;
    })
    .finally(() => {
      pendingLoads.delete(id);
    });

  pendingLoads.set(id, promise);
  return promise;
}

/** 获取当前已注册语言的稳定顺序列表。 */
export function getSupportedLocales(): string[] {
  return LOCALE_METADATA.map((meta) => meta.id);
}

/**
 * 将浏览器语言列表解析为 Agent Web Plus 内置语言。
 * @param languages 浏览器按优先级排列的语言列表
 * @returns 匹配的内置语言，无法匹配时返回英语
 */
export function resolveBrowserLocale(languages: readonly string[]): Locale {
  for (const language of languages) {
    const normalized = language.toLowerCase();
    if (normalized === "en" || normalized.startsWith("en-")) return "en";
    if (normalized === "zh" || normalized === "zh-cn" || normalized.startsWith("zh-cn-")
      || normalized === "zh-sg" || normalized.startsWith("zh-sg-")
      || normalized === "zh-hans" || normalized.startsWith("zh-hans-")) return "zh-CN";
    if (normalized === "zh-tw" || normalized.startsWith("zh-tw-")
      || normalized === "zh-hk" || normalized.startsWith("zh-hk-")
      || normalized === "zh-mo" || normalized.startsWith("zh-mo-")
      || normalized === "zh-hant" || normalized.startsWith("zh-hant-")) return "zh-TW";
    if (normalized.startsWith("zh-")) return "zh-CN";
  }
  return "en";
}
