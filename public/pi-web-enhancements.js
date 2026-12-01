var COMPOSER_MODE_ICON_MARKUP = {"goal":"<g fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0\" /><path d=\"M12 7a5 5 0 1 0 5 5\" /><path d=\"M13 3.055a9 9 0 1 0 7.941 7.945\" /><path d=\"M15 6v3h3l3 -3h-3v-3l-3 3\" /><path d=\"M15 9l-3 3\" /></g>","plan":"<g fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><path d=\"M3 12h1m8 -9v1m8 8h1m-15.4 -6.4l.7 .7m12.1 -.7l-.7 .7\" /><path d=\"M9 16a5 5 0 1 1 6 0a3.5 3.5 0 0 0 -1 3a2 2 0 0 1 -4 0a3.5 3.5 0 0 0 -1 -3\" /><path d=\"M9.7 17l4.6 0\" /></g>"};
;
/* Shared, side-effect-free accounting used by the generator and Usage plugin. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.PiUsageLedger = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "totalTokens", "messageCount", "calls", "records", "costNano", "unpricedTokens", "missingUsage"];
  const empty = () => Object.fromEntries(fields.map(k => [k, 0]));
  function add(to, from) { for (const k of fields) to[k] += from[k] || 0; return to; }
  function day(timestamp) {
    const ms = typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
    return Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(0, 10) : "unknown";
  }

  const MODEL_CANONICAL_MAP = {
    "gemini-3.8-flash-high": { key: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
    "gemini-3.8-flash": { key: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
    "gemini-3.8-flash-exp-a": { key: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
    "gemini-3.8-flash-exp": { key: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash High" },
    "gemini-2.0-flash": { key: "gemini-2.0-flash", name: "Gemini 2.0 Flash" },
    "gemini-1.5-pro": { key: "gemini-1.5-pro", name: "Gemini 1.5 Pro" },
    "gpt-6-astra": { key: "gpt-6-astra", name: "GPT-6 Astra" },
    "gpt-6.1-sol": { key: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    "gpt-6-sol": { key: "gpt-6-sol", name: "GPT-6 Sol" },
    "gpt-6-luna": { key: "gpt-6-luna", name: "GPT-6 Luna" },
    "gpt-5.6-sol": { key: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    "gpt-5.6-terra": { key: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
    "gpt-5.6-luna": { key: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    "gpt-5.5": { key: "gpt-5.5", name: "GPT-5.5" },
    "gpt-5.4": { key: "gpt-5.4", name: "GPT-5.4" },
    "gpt-5.4-mini": { key: "gpt-5.4-mini", name: "GPT-5.4 mini" },
    "gpt-5.4-nano": { key: "gpt-5.4-nano", name: "GPT-5.4 nano" },
    "gpt-5.4-pro": { key: "gpt-5.4-pro", name: "GPT-5.4 Pro" },
    "gpt-5": { key: "gpt-5", name: "GPT-5" },
    "gpt-5-mini": { key: "gpt-5-mini", name: "GPT-5 mini" },
    "gpt-4o-mini": { key: "gpt-4o-mini", name: "GPT-4o mini" },
    "gpt-4o": { key: "gpt-4o", name: "GPT-4o" },
    "o3": { key: "o3", name: "o3" },
    "o3-mini": { key: "o3-mini", name: "o3-mini" },
    "o3-pro": { key: "o3-pro", name: "o3-pro" },
    "o4-mini": { key: "o4-mini", name: "o4-mini" },
    "o1": { key: "o1", name: "o1" },
    "claude-3.7-sonnet": { key: "claude-3.7-sonnet", name: "Claude 3.7 Sonnet" },
    "claude-3.5-sonnet": { key: "claude-3.5-sonnet", name: "Claude 3.5 Sonnet" },
    "deepseek-flash": { key: "deepseek-flash", name: "DeepSeek V4.1 Flash" },
    "deepseek-v4-pro": { key: "deepseek-v4-pro", name: "DeepSeek V4 Pro" },
    "system-summaries": { key: "system-summaries", name: "工具 / 压缩摘要" },
  };

  // Pi SDK 模型目录参考价/基准价，非账单 (USD / 1M Tokens: [input, output, cacheRead, cacheWrite])
  const STANDARD_RATES = {
    "gemini-3.8-flash-high": [0.10, 0.40, 0.025, 0.025], // Google 官方 Gemini 3.8 Flash High 定价
    "gemini-3.8-flash": [0.10, 0.40, 0.025, 0.025],
    "gemini-3.8-flash-exp-a": [0.10, 0.40, 0.025, 0.025],
    "gemini-3.8-flash-exp": [0.10, 0.40, 0.025, 0.025],
    "gemini-2.0-flash": [0.10, 0.40, 0.025, 0.025],
    "gemini-1.5-pro": [1.25, 5.00, 0.3125, 0.3125],
    "gpt-6-astra": [10.00, 50.00, 1.00, 12.50],
    "gpt-6.1-sol": [2.00, 10.00, 0.10, 2.50], // OpenAI 官方 Standard 定价 (https://developers.openai.com/api/docs/pricing)
    "gpt-6-sol": [2.00, 10.00, 0.20, 2.50],
    "gpt-6-luna": [0.10, 0.50, 0.01, 0.125],
    "gpt-5.6-sol": [4.00, 20.00, 0.40, 5.00], // 最新官方调整下调 20%
    "gpt-5.6-terra": [2.00, 12.00, 0.20, 2.50],
    "gpt-5.6-luna": [0.20, 1.20, 0.02, 0.25],
    "gpt-5.5": [5.00, 30.00, 0.50, 0.00],
    "gpt-5.4": [2.50, 15.00, 0.25, 0.00],
    "gpt-5.4-mini": [0.75, 4.50, 0.075, 0.00],
    "gpt-5.4-nano": [0.20, 1.25, 0.02, 0.00],
    "gpt-5.4-pro": [30.00, 180.00, 0.00, 0.00],
    "gpt-5": [1.25, 10.00, 0.125, 0.00],
    "gpt-5-mini": [0.25, 2.00, 0.025, 0.00],
    "gpt-4o-mini": [0.15, 0.60, 0.075, 0.075],
    "gpt-4o": [2.50, 10.00, 1.25, 1.25],
    "o3": [2.00, 8.00, 0.50, 0.00],
    "o3-mini": [1.10, 4.40, 0.55, 0.00],
    "o3-pro": [20.00, 80.00, 0.00, 0.00],
    "o4-mini": [1.10, 4.40, 0.275, 0.00],
    "o1": [15.00, 60.00, 7.50, 0.00],
    "claude-3.7-sonnet": [3.00, 15.00, 0.30, 0.30],
    "claude-3.5-sonnet": [3.00, 15.00, 0.30, 0.30],
    "deepseek-flash": [0.30, 1.20, 0.006, 0.006], // DeepSeek 官网最新标准高峰价 (空闲5折为 [0.15, 0.60, 0.003, 0.003])
    "deepseek-v4-pro": [1.32, 3.96, 0.044, 0.044], // DeepSeek 官网最新 Pro 高峰价 (空闲5折为 [0.66, 1.98, 0.022, 0.022])
    "system-summaries": [2.50, 10.00, 1.25, 1.25],
  };

  // 规范模型归一化映射：仅显式完整别名白名单，未知保持原样，system仅无模型时归为system-summaries
  function canonicalModel(model, provider, role) {
    const raw = String(model || "").trim();
    const m = raw.toLowerCase();
    if (!m || m === "unknown") {
      if (role === "system") return { key: "system-summaries", name: "工具 / 压缩摘要" };
      return { key: "unknown", name: "未记录模型" };
    }
    if (MODEL_CANONICAL_MAP[m]) return MODEL_CANONICAL_MAP[m];
    const base = m.includes("/") ? m.split("/").pop() : m;
    if (MODEL_CANONICAL_MAP[base]) return MODEL_CANONICAL_MAP[base];
    return { key: raw, name: raw };
  }

  function isValidDay(d) {
    if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const [y, m, dayNum] = d.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, dayNum));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === dayNum;
  }

  function name(id) {
    return canonicalModel(id, null, null).name;
  }

  function resolveRate(pricing, rawModel, provider, canonicalKey, bucketEngine) {
    if (!pricing || typeof pricing !== "object" || !pricing.models || typeof pricing.models !== "object") {
      return null;
    }
    if (pricing.version !== 1 || pricing.currency !== "USD" || pricing.unit !== "per_1m_tokens") {
      return null;
    }
    const models = pricing.models;
    const raw = typeof rawModel === "string" ? rawModel.trim() : "";
    const clean = raw.includes("/") ? raw.split("/").pop().trim() : raw;
    const full = (provider && provider !== "unknown") ? `${provider}/${clean}` : raw;

    const candidateKeys = [raw, clean, full, canonicalKey].filter(Boolean);
    let matched = null;
    let foundKey = false;
    for (const key of candidateKeys) {
      if (Object.prototype.hasOwnProperty.call(models, key)) {
        matched = models[key];
        foundKey = true;
        break;
      }
    }

    if (foundKey) {
      if (matched && typeof matched === "object") {
        const input = matched.input;
        const output = matched.output;
        const cacheRead = matched.cacheRead;
        const cacheWrite = matched.cacheWrite;
        const isValid = v => typeof v === "number" && Number.isFinite(v) && v >= 0;
        if (isValid(input) && isValid(output) && isValid(cacheRead) && isValid(cacheWrite)) {
          return {
            rates: [input, output, cacheRead, cacheWrite],
            source: matched.source || "pricing",
            tiered: Boolean(matched.tiered),
            modelId: matched.modelId || raw,
          };
        }
      }
      // 命中显式条目但非法（缺失/非数字/负数/非法属性等），禁止静默回退 STANDARD 费率
      return null;
    }

    const isCodex = bucketEngine === "codex" || (provider && String(provider).toLowerCase() === "openai-codex");
    if (!isCodex) {
      const stdRate = STANDARD_RATES[canonicalKey] || STANDARD_RATES[clean] || STANDARD_RATES[raw];
      if (Array.isArray(stdRate) && stdRate.length >= 3) {
        return {
          rates: stdRate,
          source: "fallback",
          tiered: false,
          modelId: canonicalKey || clean || raw,
        };
      }
    }

    return null;
  }

  // Only validated Codex lineage changes the conversation dimension. Physical
  // execution buckets, dates, roles and Pi's existing ownership stay intact.
  function conversationId(ledger, id) {
    const seen = new Set([id]);
    let current = id;
    while (true) {
      const parent = ledger.sessions?.[current]?.parentSessionId;
      if (typeof parent !== "string" || !parent.startsWith("codex:") || !ledger.sessions?.[parent]) return current;
      if (seen.has(parent)) return id;
      seen.add(parent);
      current = parent;
    }
  }

  function aggregate(ledger, options = {}) {
    const total = empty(), roles = { main: empty(), subagent: empty(), system: empty() };
    const models = new Map(), sessions = new Map(), allModels = new Map(), physicalSessions = new Set();
    const now = options.now ?? Date.now(), range = options.timeRange || "all";

    const validRanges = ["all", "today", "yesterday", "24h", "7d", "30d", "custom"];
    if (options.timeRange && !validRanges.includes(options.timeRange)) {
      throw new Error(`Invalid timeRange: ${options.timeRange}`);
    }
    const validRoles = ["all", "main", "subagent", "system"];
    if (options.role && !validRoles.includes(options.role)) {
      throw new Error(`Invalid role: ${options.role}`);
    }
    const validEngines = ["all", "pi", "codex"];
    if (options.engine !== undefined && !validEngines.includes(options.engine)) {
      throw new Error(`Invalid engine: ${options.engine}`);
    }
    const selectedEngine = options.engine === undefined ? "all" : options.engine;
    if (options.now !== undefined && (typeof options.now !== "number" || !Number.isFinite(options.now))) {
      throw new Error("Invalid now timestamp");
    }

    const hasModelFilter = Boolean(options.model && options.model !== "all");
    let optCanonicalKey = null;
    let optRaw = null;
    if (hasModelFilter) {
      optRaw = String(options.model).trim();
      const optCanonical = canonicalModel(optRaw);
      if (MODEL_CANONICAL_MAP[optCanonical.key]) {
        optCanonicalKey = optCanonical.key;
      }
    }

    let windowStart = -Infinity, windowEnd = Infinity;
    let startCutoff = "", endCutoff = "";

    if (range === "today") {
      startCutoff = day(now);
      endCutoff = day(now);
    } else if (range === "yesterday") {
      startCutoff = day(now - 86400000);
      endCutoff = day(now - 86400000);
    } else if (range === "24h") {
      windowStart = now - 86400000;
      windowEnd = now;
    } else if (range === "7d") {
      startCutoff = day(now - 6 * 86400000);
      endCutoff = day(now);
    } else if (range === "30d") {
      startCutoff = day(now - 29 * 86400000);
      endCutoff = day(now);
    } else if (range === "custom") {
      if (options.startDate != null && options.startDate !== "") {
        if (!isValidDay(options.startDate)) throw new Error(`Invalid custom startDate: ${options.startDate}`);
        startCutoff = options.startDate;
      }
      if (options.endDate != null && options.endDate !== "") {
        if (!isValidDay(options.endDate)) throw new Error(`Invalid custom endDate: ${options.endDate}`);
        endCutoff = options.endDate;
      }
      if (startCutoff && endCutoff && startCutoff > endCutoff) {
        throw new Error(`Invalid custom date range: startDate ${startCutoff} > endDate ${endCutoff}`);
      }
    }

    let excludedTokens = 0, excludedRecords = 0;

    for (const b of ledger.buckets || []) {
      const bucketEngine = b.engine === undefined ? "pi" : b.engine;
      if (bucketEngine !== "pi" && bucketEngine !== "codex") {
        throw new Error(`Invalid bucket engine: ${bucketEngine}`);
      }
      if (selectedEngine !== "all" && bucketEngine !== selectedEngine) continue;

      const c = canonicalModel(b.model, b.provider, b.role);
      const cKey = c.key;
      allModels.set(cKey, c.name);

      let matchExecutionCandidate = true;
      if (hasModelFilter) {
        if (optCanonicalKey) {
          matchExecutionCandidate = (cKey === optCanonicalKey);
        } else {
          const fullBucketModel = (b.provider && b.provider !== "unknown") ? `${b.provider}/${b.model}` : b.model;
          matchExecutionCandidate = (cKey === optRaw || b.model === optRaw || fullBucketModel === optRaw);
        }
      }

      let matchControllerCandidate = false;
      let ctrlCanonical = null;
      if (b.role === "subagent" && b.controllerModel && b.controllerModel !== "unknown") {
        ctrlCanonical = canonicalModel(b.controllerModel, null, "main");
        if (!hasModelFilter) {
          matchControllerCandidate = true;
        } else {
          if (optCanonicalKey) {
            matchControllerCandidate = (ctrlCanonical.key === optCanonicalKey);
          } else {
            const fullCtrlModel = (b.controllerProvider && b.controllerProvider !== "unknown") ? `${b.controllerProvider}/${b.controllerModel}` : b.controllerModel;
            matchControllerCandidate = (ctrlCanonical.key === optRaw || b.controllerModel === optRaw || fullCtrlModel === optRaw);
          }
        }
      }

      // 如果既非目标执行模型，也非目标 controller 的调度子任务，则跳过
      if (!matchExecutionCandidate && !matchControllerCandidate) continue;

      let item;
      if (range === "24h") {
        let dayStart = -Infinity, dayEnd = Infinity;
        let dayKnown = false;
        if (b.day !== "unknown") {
          dayStart = Date.parse(`${b.day}T00:00:00+08:00`);
          dayEnd = dayStart + 86400000;
          dayKnown = Number.isFinite(dayStart);
        }
        const overlaps24h = !dayKnown || (dayEnd > windowStart && dayStart <= windowEnd);

        if (Array.isArray(b.timeline)) {
          const filtered = { ...b, ...empty() };
          let matched = 0;
          for (const entry of b.timeline) {
            const ts = entry[0];
            if (typeof ts === "number" && Number.isFinite(ts)) {
              if (ts > windowStart && ts <= windowEnd) {
                matched++;
                for (let i = 0; i < fields.length; i++) {
                  filtered[fields[i]] += entry[1 + i] || 0;
                }
              }
            } else {
              if (overlaps24h) {
                excludedTokens += entry[1 + 4] || 0;
                excludedRecords += entry[1 + 7] || 0;
              }
            }
          }
          if (matched === 0) continue;
          item = filtered;
        } else {
          if (!overlaps24h) {
            continue;
          }
          if (dayKnown && dayStart > windowStart && dayEnd - 1 <= windowEnd) {
            item = { ...b };
          } else {
            excludedTokens += b.totalTokens;
            excludedRecords += b.records;
            continue;
          }
        }
      } else {
        if (startCutoff && (b.day === "unknown" || b.day < startCutoff)) continue;
        if (endCutoff && (b.day === "unknown" || b.day > endCutoff)) continue;
        item = { ...b };
      }

      // 智能价格核算：有原生上报优先原值；旧桶整个桶 cost=0 时全桶补价；不得对 cost>0 且部分 unpriced 用比例近似冒充精确
      let effectiveCostNano = 0;
      let effectiveEstimatedCostNano = 0;
      let effectiveUnpriced = item.unpricedTokens || 0;
      let isExplicitEstimated = false;

      if (!options.pricing) {
        effectiveCostNano = bucketEngine === "codex" ? 0 : (item.costNano || 0);
        if (bucketEngine !== "codex" && item.totalTokens > 0) {
          const rate = STANDARD_RATES[cKey];
          if (rate) {
            if (effectiveCostNano <= 0) {
              const estUsd = ((item.inputTokens || 0) * rate[0] + (item.outputTokens || 0) * rate[1] + (item.cacheReadTokens || 0) * rate[2] + (item.cacheWriteTokens || 0) * (rate[3] || 0)) / 1e6;
              effectiveCostNano = Math.round(estUsd * 1e9);
              effectiveEstimatedCostNano = effectiveCostNano;
              effectiveUnpriced = 0;
              isExplicitEstimated = true;
            }
          }
        }
      } else {
        if ((item.costNano || 0) > 0) {
          effectiveCostNano = item.costNano;
          effectiveEstimatedCostNano = 0;
          effectiveUnpriced = item.unpricedTokens || 0;
        } else if (item.totalTokens > 0) {
          const resolved = resolveRate(options.pricing, b.model, b.provider, cKey, bucketEngine);
          if (resolved && resolved.rates) {
            const rate = resolved.rates;
            // 阶梯费率按独立 Bucket 估算，不按历史跨调用累计触发 >272k 档位
            const estUsd = ((item.inputTokens || 0) * rate[0] + (item.outputTokens || 0) * rate[1] + (item.cacheReadTokens || 0) * rate[2] + (item.cacheWriteTokens || 0) * (rate[3] || 0)) / 1e6;
            effectiveCostNano = Math.round(estUsd * 1e9);
            effectiveEstimatedCostNano = effectiveCostNano;
            effectiveUnpriced = 0;
            isExplicitEstimated = true;
          } else {
            effectiveCostNano = 0;
            effectiveEstimatedCostNano = 0;
            effectiveUnpriced = item.totalTokens;
          }
        }
      }

      const isPricedFree = Boolean(isExplicitEstimated && effectiveCostNano === 0 && effectiveUnpriced === 0 && item.totalTokens > 0);

      item = {
        ...item,
        costNano: effectiveCostNano,
        estimatedCostNano: effectiveEstimatedCostNano,
        unpricedTokens: effectiveUnpriced,
        isEstimated: isExplicitEstimated,
        isExplicitFree: isPricedFree,
      };

      const matchRole = !options.role || options.role === "all" || b.role === options.role;

      // 1. 物理执行维度：必须匹配执行模型筛选与角色筛选
      if (matchExecutionCandidate && matchRole) {
        add(total, item);
        add(roles[item.role], item);
        total.estimatedCostNano = (total.estimatedCostNano || 0) + effectiveEstimatedCostNano;
        roles[item.role].estimatedCostNano = (roles[item.role].estimatedCostNano || 0) + effectiveEstimatedCostNano;
        if (isExplicitEstimated) {
          total.hasEstimated = true;
          roles[item.role].hasEstimated = true;
        }
        if (isPricedFree) {
          total.hasExplicitFree = true;
          roles[item.role].hasExplicitFree = true;
        }
        if (bucketEngine === "codex") {
          total.codexTokens = (total.codexTokens || 0) + item.totalTokens;
          roles[item.role].codexTokens = (roles[item.role].codexTokens || 0) + item.totalTokens;
        }

        if (!models.has(cKey)) {
          models.set(cKey, {
            ...empty(),
            key: cKey,
            name: c.name,
            providerList: new Set(),
            sessionIds: new Set(),
            roles: { main: empty(), subagent: empty(), system: empty() },
            dispatchedSubagents: { tokens: 0, calls: 0, messages: 0, pricingComplete: true },
            workerSubagents: { tokens: 0, calls: 0, messages: 0 },
            estimatedCostNano: 0,
          });
        }
        const m = models.get(cKey);
        add(m, item);
        add(m.roles[item.role], item);
        m.estimatedCostNano = (m.estimatedCostNano || 0) + effectiveEstimatedCostNano;
        m.roles[item.role].estimatedCostNano = (m.roles[item.role].estimatedCostNano || 0) + effectiveEstimatedCostNano;
        if (isExplicitEstimated) {
          m.hasEstimated = true;
          m.roles[item.role].hasEstimated = true;
        }
        if (isPricedFree) {
          m.hasExplicitFree = true;
          m.roles[item.role].hasExplicitFree = true;
        }
        if (bucketEngine === "codex") {
          m.codexTokens = (m.codexTokens || 0) + item.totalTokens;
          m.roles[item.role].codexTokens = (m.roles[item.role].codexTokens || 0) + item.totalTokens;
        }
        const groupId = bucketEngine === "codex" ? conversationId(ledger, item.sessionId) : item.sessionId;
        physicalSessions.add(item.sessionId);
        m.sessionIds.add(groupId);
        if (b.provider && b.provider !== "unknown") m.providerList.add(b.provider);

        if (b.role === "subagent") {
          m.workerSubagents.tokens += item.totalTokens;
          m.workerSubagents.calls += item.calls;
          m.workerSubagents.messages += item.messageCount;
          if (effectiveEstimatedCostNano > 0) {
            m.workerSubagents.estimatedCostNano = (m.workerSubagents.estimatedCostNano || 0) + effectiveEstimatedCostNano;
          }
        }

        if (!sessions.has(groupId)) {
          sessions.set(groupId, { ...(ledger.sessions?.[groupId] || {}), ...empty(), id: groupId,
            mainTokens: 0, subagentTokens: 0, subagentIds: new Set(), subtaskDetails: new Map(), estimatedCostNano: 0 });
        }
        const group = sessions.get(groupId);
        add(group, item);
        group.estimatedCostNano = (group.estimatedCostNano || 0) + effectiveEstimatedCostNano;
        if (isExplicitEstimated) group.hasEstimated = true;
        if (isPricedFree) group.hasExplicitFree = true;
        if (bucketEngine === "codex") {
          group.codexTokens = (group.codexTokens || 0) + item.totalTokens;
          if (item.role === "subagent") {
            group.subagentTokens += item.totalTokens;
            group.subagentIds.add(item.sessionId);
          } else group.mainTokens += item.totalTokens;
        }
        // These rows explain already-counted Codex physical usage. They never
        // flow back into aggregate totals, and require a validated parent link.
        if (bucketEngine === "codex" && item.role === "subagent" && groupId !== item.sessionId) {
          const detailDay = typeof b.day === "string" ? b.day : "unknown";
          const detailKey = JSON.stringify([item.sessionId, detailDay]);
          let detail = group.subtaskDetails.get(detailKey);
          if (!detail) {
            const childSession = ledger.sessions?.[item.sessionId] || {};
            detail = {
              ...empty(), sessionId: item.sessionId,
              name: childSession.name || childSession.title || item.sessionId,
              day: detailDay, codexTokens: 0, estimatedCostNano: 0,
            };
            group.subtaskDetails.set(detailKey, detail);
          }
          add(detail, item);
          detail.codexTokens += item.totalTokens;
          detail.estimatedCostNano = (detail.estimatedCostNano || 0) + effectiveEstimatedCostNano;
          if (isExplicitEstimated) detail.hasEstimated = true;
          if (isPricedFree) detail.hasExplicitFree = true;
        }
      }

      // 2. 调度归属维度：双向子代理归属，仅记录发起调用的主控模型（非加和信息，不计入物理总量）
      // controller dispatch 必须遵守执行角色筛选：role=main 时不展示来自 role=subagent 的 dispatch/savings；role=all 或 role=subagent 时可展示
      if (matchControllerCandidate && ctrlCanonical && matchRole) {
        const ctrl = ctrlCanonical;
        if (!models.has(ctrl.key)) {
          models.set(ctrl.key, {
            ...empty(),
            key: ctrl.key,
            name: ctrl.name,
            providerList: new Set(),
            sessionIds: new Set(),
            roles: { main: empty(), subagent: empty(), system: empty() },
            dispatchedSubagents: { tokens: 0, calls: 0, messages: 0, pricingComplete: true },
            workerSubagents: { tokens: 0, calls: 0, messages: 0 },
          });
        }
        const cm = models.get(ctrl.key);
        if (cm.dispatchedSubagents.pricingComplete === undefined) {
          cm.dispatchedSubagents.pricingComplete = true;
        }
        cm.dispatchedSubagents.tokens += item.totalTokens;
        cm.dispatchedSubagents.calls += item.calls;
        cm.dispatchedSubagents.messages += item.messageCount;
        if (bucketEngine === "codex") cm.dispatchedSubagents.codexTokens = (cm.dispatchedSubagents.codexTokens || 0) + item.totalTokens;

        // 子 Agent 实际费用：优先使用已按事件精确聚合的 item.costNano（item.costNano 是唯一实际费用入口）
        // 只有 unpricedTokens === 0 才算该子桶完整定价。
        // 若任何选中调度子桶未完整定价，整个 controller 的 savings 标记为 pricingComplete=false
        if (!options.pricing) {
          const mainRate = STANDARD_RATES[ctrl.key];
          const isSubPriced = bucketEngine !== "codex" && (item.unpricedTokens || 0) === 0;
          const hasHypMainCost = bucketEngine !== "codex" && Boolean(mainRate && (item.cacheWriteTokens === 0 || mainRate.length >= 4));

          if (isSubPriced && hasHypMainCost) {
            const actualSubCost = (item.costNano || 0) / 1e9;
            const mrCw = mainRate[3] || 0;
            const hypMainCost = ((item.inputTokens || 0) * mainRate[0] + (item.outputTokens || 0) * mainRate[1] + (item.cacheReadTokens || 0) * mainRate[2] + (item.cacheWriteTokens || 0) * mrCw) / 1e6;
            cm.dispatchedSubagents.actualCost = (cm.dispatchedSubagents.actualCost || 0) + actualSubCost;
            cm.dispatchedSubagents.hypotheticalCost = (cm.dispatchedSubagents.hypotheticalCost || 0) + hypMainCost;
          } else {
            cm.dispatchedSubagents.pricingComplete = false;
          }
        } else {
          const resolvedCtrl = resolveRate(options.pricing, b.controllerModel, b.controllerProvider, ctrl.key, bucketEngine);
          const mainRate = resolvedCtrl ? resolvedCtrl.rates : null;
          const isSubPriced = (item.unpricedTokens || 0) === 0 && (item.costNano > 0 || item.isExplicitFree);
          const hasHypMainCost = Boolean(mainRate && (item.cacheWriteTokens === 0 || mainRate.length >= 4));

          if (isSubPriced && hasHypMainCost) {
            const actualSubCost = (item.costNano || 0) / 1e9;
            const mrCw = mainRate[3] || 0;
            const hypMainCost = ((item.inputTokens || 0) * mainRate[0] + (item.outputTokens || 0) * mainRate[1] + (item.cacheReadTokens || 0) * mainRate[2] + (item.cacheWriteTokens || 0) * mrCw) / 1e6;
            cm.dispatchedSubagents.actualCost = (cm.dispatchedSubagents.actualCost || 0) + actualSubCost;
            cm.dispatchedSubagents.hypotheticalCost = (cm.dispatchedSubagents.hypotheticalCost || 0) + hypMainCost;
            if (bucketEngine === "codex" || item.estimatedCostNano > 0 || (resolvedCtrl && resolvedCtrl.source !== "pi-sdk") || item.isExplicitFree) {
              cm.dispatchedSubagents.isEstimated = true;
            }
          } else {
            cm.dispatchedSubagents.pricingComplete = false;
          }
        }
      }
    }

    function attachDisplayFlags(target) {
      if (!target) return;
      if (target.totalTokens > 0 && target.unpricedTokens === 0 && target.costNano === 0 && (target.hasEstimated || target.hasExplicitFree)) {
        target.isExplicitFree = true;
      }
    }

    attachDisplayFlags(total);
    for (const r of Object.values(roles)) attachDisplayFlags(r);

    const modelBreakdowns = [...models.values()].map(m => {
      attachDisplayFlags(m);
      for (const r of Object.values(m.roles)) attachDisplayFlags(r);
      const d = m.dispatchedSubagents;
      if (d) {
        if (d.calls > 0 && d.pricingComplete && d.hypotheticalCost > 0) {
          d.savedCost = Math.max(0, d.hypotheticalCost - d.actualCost);
          d.subSavedRatio = ((d.savedCost / d.hypotheticalCost) * 100).toFixed(1);
          const mainCost = (m.roles.main.costNano || 0) / 1e9;
          d.allMainTotalCost = mainCost + d.hypotheticalCost;
          d.actualTotalCost = mainCost + d.actualCost;
          d.overallSavedRatio = d.allMainTotalCost > 0 ? ((d.savedCost / d.allMainTotalCost) * 100).toFixed(1) : d.subSavedRatio;
          d.isEstimated = Boolean(d.isEstimated || m.estimatedCostNano > 0 || m.isExplicitFree);
        } else {
          d.pricingComplete = false;
          d.savedCost = 0;
          d.actualCost = 0;
          d.hypotheticalCost = 0;
          delete d.subSavedRatio;
          delete d.overallSavedRatio;
          delete d.allMainTotalCost;
          delete d.actualTotalCost;
        }
      }
      return {
        ...m,
        provider: m.providerList.size > 0 ? [...m.providerList].join(" · ") : "未记录渠道", 
        providerList: undefined,
        sessionCount: m.sessionIds.size,
        sessionIds: undefined,
        percentage: total.totalTokens ? Number(((m.totalTokens / total.totalTokens) * 100).toFixed(1)) : 0,
      };
    }).sort((a, b) => b.totalTokens - a.totalTokens);

    return {
      ...total,
      roles,
      modelBreakdowns,
      allModels: [...allModels],
      sessionCount: sessions.size,
      physicalSessionCount: physicalSessions.size,
      topSessions: [...sessions.values()].map(({ subagentIds, subtaskDetails, ...session }) => {
        attachDisplayFlags(session);
        return {
          ...session,
          subagentCount: subagentIds.size,
          subtasks: [...subtaskDetails.values()].map(st => {
            attachDisplayFlags(st);
            return st;
          }).sort((a, b) =>
            b.day.localeCompare(a.day) || b.totalTokens - a.totalTokens || a.name.localeCompare(b.name)),
        };
      }).sort((a, b) => b.totalTokens - a.totalTokens).slice(0, 10),
      timeCoverage: { excludedTokens, excludedRecords },
    };
  }

  function validate(ledger) {
    if (ledger.version !== 2 || !Array.isArray(ledger.buckets)) throw new Error("Unsupported Usage ledger schema");
    for (const b of ledger.buckets) {
      if (b.engine !== undefined && b.engine !== "pi" && b.engine !== "codex") throw new Error(`Invalid bucket engine: ${b.engine}`);
      if (!["main", "subagent", "system"].includes(b.role)) throw new Error("Invalid execution role");
      if (b.day !== "unknown") {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(b.day)) throw new Error(`Invalid day format: ${b.day}`);
        const [y, m, d] = b.day.split("-").map(Number);
        const dt = new Date(Date.UTC(y, m - 1, d));
        if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
          throw new Error(`Invalid calendar date: ${b.day}`);
        }
      }
      for (const k of fields) {
        if (!Number.isSafeInteger(b[k]) || b[k] < 0) throw new Error(`Invalid ${k}`);
      }
      if (b.totalTokens !== b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens) {
        throw new Error("Token components do not reconcile");
      }

      if (b.timeline !== null && b.timeline !== undefined) {
        if (!Array.isArray(b.timeline)) throw new Error("Timeline must be an array or null");
        const tlSum = empty();
        for (const entry of b.timeline) {
          if (!Array.isArray(entry) || entry.length < 1 + fields.length) throw new Error("Invalid timeline entry structure");
          const ts = entry[0];
          if (ts !== null) {
            if (typeof ts !== "number" || !Number.isSafeInteger(ts)) throw new Error("Invalid timeline timestamp");
            if (b.day !== "unknown" && day(ts) !== b.day) {
              throw new Error(`Timeline timestamp day mismatch: ${day(ts)} vs bucket ${b.day}`);
            }
          }
          for (let i = 0; i < fields.length; i++) {
            const v = entry[1 + i];
            const k = fields[i];
            if (!Number.isSafeInteger(v) || v < 0) throw new Error(`Invalid timeline field ${k}`);
            tlSum[k] += v;
            if (!Number.isSafeInteger(tlSum[k])) throw new Error(`Timeline integer overflow for ${k}`);
          }
          const entryTotal = entry[1 + 4]; // totalTokens
          const entryComp = entry[1 + 0] + entry[1 + 1] + entry[1 + 2] + entry[1 + 3];
          if (entryTotal !== entryComp) throw new Error("Timeline entry token components do not reconcile");
        }
        for (const k of fields) {
          if (tlSum[k] !== b[k]) {
            throw new Error(`Timeline sum mismatch for ${k}: ${tlSum[k]} vs ${b[k]}`);
          }
        }
      }
    }
    const a = aggregate(ledger);
    for (const k of fields) {
      if (!Number.isSafeInteger(a[k]) || a[k] < 0) throw new Error(`Invalid aggregated total ${k}`);
      if (a[k] !== a.modelBreakdowns.reduce((s, m) => s + m[k], 0)) throw new Error(`Model mismatch: ${k}`);
      if (a[k] !== Object.values(a.roles).reduce((s, r) => s + r[k], 0)) throw new Error(`Role mismatch: ${k}`);
      if (ledger.totals && a[k] !== ledger.totals[k]) {
        // 成本与未定价属于派生核算字段（受 STANDARD_RATES 费率基准表与智能补价规则控制）
        // 只要底层物理 token 与记录计数量完全一致，允许平滑自愈对齐快照 totals，杜绝费率基准演进导致面板报错
        if (k === "costNano" || k === "unpricedTokens") {
          const tokensMatch = ledger.totals.totalTokens === a.totalTokens &&
                              ledger.totals.inputTokens === a.inputTokens &&
                              ledger.totals.outputTokens === a.outputTokens &&
                              ledger.totals.cacheReadTokens === a.cacheReadTokens;
          if (tokensMatch) {
            ledger.totals[k] = a[k];
            continue;
          }
        }
        throw new Error(`Snapshot mismatch: ${k}`);
      }
    }
    return a;
  }

  return { fields, empty, add, day, name, canonicalModel, STANDARD_RATES, aggregate, validate, resolveRate };
});

;
/* Optional resources share one request and publish no UI ownership. */
(function (root) {
  "use strict";
  const assets = {"xlsx-engine":{"path":"/pi-web-assets/xlsx-engine-ca804c22e21dd24b.js","integrity":"sha256-yoBMIuId0ksu79m7pYMZbbCTcQew2ejVoD+cI1B/VXU=","bytes":279670},"usage-panel":{"path":"/pi-web-assets/usage-panel-64dbbe03f9754e97.js","integrity":"sha256-ZNu+A/l1TpeDZKZBw0PRfF7PmDlbb7/r4YS4XFRHGJk=","bytes":81551},"image-editor":{"path":"/pi-web-assets/image-editor-f36306f7ea9c3df6.js","integrity":"sha256-82MG9+qcPfb12GTafSoash5lvbQ4zLFr9YjfATuo82M=","bytes":54119}};
  root.__PI_OPTIONAL_ASSET_MANIFEST__ = assets;
  const chunkManifest = () =>
    (root.__PI_ENH_CHUNK_MANIFEST__ && typeof root.__PI_ENH_CHUNK_MANIFEST__ === "object")
      ? root.__PI_ENH_CHUNK_MANIFEST__
      : {};
  const getAsset = name => assets[name] || chunkManifest()[name] || null;
  const pending = new Map();
  // Hot reloads may change an optional asset while keeping the same window.
  // Reuse only an export stamped with this exact content-addressed path.
  const versions = root.__PI_OPTIONAL_LOADED_ASSETS__ instanceof Map
    ? root.__PI_OPTIONAL_LOADED_ASSETS__ : (root.__PI_OPTIONAL_LOADED_ASSETS__ = new Map());
  function isValidAssetIntegrity(asset) {
    if (!asset || typeof asset.path !== "string" || !asset.path) return false;
    if (typeof asset.integrity !== "string" || !/^sha256-[A-Za-z0-9+/=_-]+$/.test(asset.integrity)) return false;
    if (asset.sha256 !== undefined && (typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256))) return false;
    return true;
  }
  function read(name, fromLoad = false) {
    let value = null;
    if (name === "xlsx-engine" && typeof root.XLSX?.read === "function") value = root.XLSX;
    if (name === "usage-panel" && typeof root.PiUsagePanel?.render === "function") value = root.PiUsagePanel;
    if (name === "image-editor" && typeof root.PiImageEditor?.create === "function") value = root.PiImageEditor;
    if ((name === "settings-panel" || name === "secondary-ui") && root.__PI_ENH_CHUNKS__ && root.__PI_ENH_CHUNKS__[name]) {
      value = root.__PI_ENH_CHUNKS__[name];
    }
    if (!value) return null;
    const path = getAsset(name)?.path;
    if (fromLoad) versions.set(name, { path, value });
    const loaded = versions.get(name);
    return loaded?.path === path && loaded.value === value ? value : null;
  }

  root.__PI_ENH_LOAD_OPTIONAL__ = function (name) {
    const asset = getAsset(name);
    if (!asset) return Promise.reject(new Error("未知的可选组件"));
    if (!isValidAssetIntegrity(asset)) return Promise.reject(new Error("可选组件完整性校验信息无效"));
    const loaded = read(name);
    if (loaded) return Promise.resolve(loaded);
    if (pending.has(name)) return pending.get(name);
    const promise = new Promise((resolve, reject) => {
      const script = root.document.createElement("script");
      script.src = asset.path;
      script.integrity = asset.integrity;
      script.crossOrigin = "anonymous";
      script.async = true;
      script.dataset.piOptionalAsset = name;
      let timer;
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.onload = script.onerror = null;
        const value = error ? null : read(name, true);
        if (error || !value) {
          script.remove();
          reject(error || new Error("可选组件初始化失败"));
        } else {
          resolve(value);
        }
      };
      script.onload = () => finish();
      script.onerror = () => finish(new Error("可选组件加载失败，请重试"));
      timer = setTimeout(() => finish(new Error("可选组件加载超时，请重试")), 15000);
      root.document.head.appendChild(script);
    }).finally(() => pending.delete(name));
    pending.set(name, promise);
    return promise;
  };
  root.__PI_ENH_LOAD_CHUNK__ = function (name, options) {
    const maxRetries = Math.max(0, Number.isFinite(options?.retries) ? options.retries : 2);
    const baseDelayMs = Math.max(50, Number.isFinite(options?.retryDelayMs) ? options.retryDelayMs : 250);
    const attemptLoad = attempt => root.__PI_ENH_LOAD_OPTIONAL__(name).catch(error => {
      if (attempt >= maxRetries) throw error;
      return new Promise(resolve => setTimeout(resolve, baseDelayMs * (attempt + 1))).then(() => attemptLoad(attempt + 1));
    });
    return attemptLoad(0);
  };
  // A paste may arrive before this loader is ready. Honor that demand once,
  // using the same in-flight request as explicit preview/editor opens.
  if (root.__PI_IMAGE_PRELOAD_REQUESTED__) {
    root.__PI_ENH_LOAD_OPTIONAL__("image-editor").catch(() => {});
  }
})(window);

;
  // Canonical fast reader: compiled from the same tested factory, no duplicate algorithm.
  var isPluginFastActive = (function createFastPluginReader(storageGetter, metadata) {
  let lastRaw;
  let parsedModern = null;
  const read = (key) => {
    try {
      const value = storageGetter(key);
      return value === undefined ? null : value;
    } catch (_) { return null; }
  };
  return function isPluginFastActive(pluginId) {
    if (!Object.prototype.hasOwnProperty.call(metadata, pluginId)) return true;
    const info = metadata[pluginId];
    if (info.alwaysOn) return true;
    if (info.alwaysOff) return false;
    const raw = read("pi-enh-settings-v1");
    if (raw !== lastRaw) {
      lastRaw = raw;
      parsedModern = null;
      if (raw) {
        try { parsedModern = JSON.parse(raw); } catch (_) {}
      }
    }
    // 与 getEnhancementConfig() 一致：任何 truthy 解析值均 normalize(defaults)。
    const moduleConfig = parsedModern && parsedModern.modules && parsedModern.modules[info.moduleId];
    const moduleEnabled = moduleConfig && typeof moduleConfig.enabled === "boolean"
      ? moduleConfig.enabled : info.moduleDefaultEnabled;
    if (info.moduleId && !moduleEnabled) return false;
    if (parsedModern) {
      const feature = parsedModern.features && parsedModern.features[pluginId];
      return feature && typeof feature.enabled === "boolean" ? feature.enabled : info.defaultEnabled;
    }
    const legacy = read("pi-enh-plugin-" + pluginId);
    return legacy === null ? info.defaultEnabled : legacy === "true";
  };
})(function(key) {
    return typeof localStorage !== "undefined" && localStorage ? localStorage.getItem(key) : null;
  }, {"stop-fast-response":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"user-message-reconcile":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"general-settings-dashboard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"model-generation-speed":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"turn-duration":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"turn-number-indicator":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"task-tool-auto-collapse":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"tool-card-layout-stability":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"subagent-dispatch-cards":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"subagent-model-override":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"subagent-dispatch","moduleDefaultEnabled":true},"history-scroll-stability":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"session-scroll-restore":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"session-virtual-scroll":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"compaction-auto-collapse":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"pi-mail-auto-collapse":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"live-stopwatch":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"model-scope-warning":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"safety-performance","moduleDefaultEnabled":true},"quick-quote":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"selection-context","moduleDefaultEnabled":true},"settings-tab-shortcuts":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"context-menu":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"thinking-persistence":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"preference-memory","moduleDefaultEnabled":true},"enhancement-settings-archive":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"preference-memory","moduleDefaultEnabled":true},"chat-scrollbar":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"native-message-font":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"turn-usage-total":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"minimap-full-nav":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"esc-guard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"safety-performance","moduleDefaultEnabled":true},"mobile-enter-newline":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-clean-placeholder":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"ask-user-web-native":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"ask-user-experience","moduleDefaultEnabled":true},"project-status-indicator":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"background-attention","moduleDefaultEnabled":true},"session-attention-sound":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"background-attention","moduleDefaultEnabled":true},"session-attention-desktop":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"background-attention","moduleDefaultEnabled":true},"ask-user-batch-prototype":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"ask-user-experience","moduleDefaultEnabled":true},"quick-action-buttons":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"empty-send-continue":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"scroll-to-bottom":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"local-path-launcher":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"session-history-integrity":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"session-history-order-guard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"session-memory-cache":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"usage-cost-dashboard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"cross-device-session-sync":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"code-block-scan-guard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"safety-performance","moduleDefaultEnabled":true},"session-pin-archive":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-section-headers":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-model-label":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-item-compact":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-tags":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-odoo-addons":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-dblclick-rename":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"composer-draft-cache":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-file-paste":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"session-search-shortcut":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"session-search-project-folding":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"mobile-swipe-drawer":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"composer-image-zoom":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"codex-composer-layout":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-model-reasoning-pill":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"running-model-switch":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-queue-panel":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-format-toggle":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-compact-button":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-tool-preset":{"defaultEnabled":false,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-markdown-format":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"composer-modes":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"at-mention-plugins":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"composer-workflow","moduleDefaultEnabled":true},"image-dblclick-preview":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"conversation-navigation","moduleDefaultEnabled":true},"session-panel-binding":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"file-panel-overlay-guard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"client-crash-diagnostics":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"safety-performance","moduleDefaultEnabled":true},"streaming-thinking-guard":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"safety-performance","moduleDefaultEnabled":true},"notification-center":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"notification-management","moduleDefaultEnabled":true},"obsidian-markdown-viewer":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"excel-sheet-preview":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"workspace-picker-hover":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"session-batch-actions":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true},"pi-agent-update-notice":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"task-insights","moduleDefaultEnabled":true},"pi-web-plus-branding":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"local-workspace","moduleDefaultEnabled":true},"collapsed-sidebar-session-title":{"defaultEnabled":true,"alwaysOn":false,"alwaysOff":false,"moduleId":"session-sidebar","moduleDefaultEnabled":true}});
;
/**
 * Pi Web Enhancements v4.3.4:
 * 1. Session Row Context Menu (Right-click in sidebar)
 *    - Copy Session ID / Path / Prompt / CWD
 * 2. Quick Action Quote Toolbar (Select text in chat output)
 *    - Actions: [ “ 引用 | 解释 | 单测 | 排查 | 优化 ]
 *    - Formats text as Markdown quote + auto-appends targeted prompt
 * 3. Total Task Duration Breakdown Tooltip (悬浮耗时拆解气泡)
 *    - Hover on ⏱️ badge in assistant message footer
 *    - Breakdown: Thinking, Tools (with sub-tool counts), Generation/Network
 *    - Colorful segment progress bar + detail breakdown table
 * 4. Toast Notifications
 * 5. Session Scroll Position Memory & Restore (会话阅读位置记忆与恢复)
 *    - 记忆跨会话阅读位置，切换会话后自动平滑恢复至上次阅读进度
 */
(function () {
  "use strict";

  // Build policy, not mounted-handle state: legacy reads stay disabled even before hydration.
  const NATIVE_UNREAD_POLICY = true;

  // 默认语言中文智能对齐：未设置时优先使用简体中文
  function safeSetLocalStorage(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (e) {
      if (e && (e.name === "QuotaExceededError" || e.code === 22 || e.number === -2147024882)) {
        try {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && (k.startsWith("pi-enh-tmp:") || k.startsWith("draft-temp-") || k.startsWith("pi-enh-log:"))) {
              localStorage.removeItem(k);
            }
          }
          localStorage.setItem(key, value);
          return true;
        } catch (_) {}
      }
      return false;
    }
  }
  window.__PI_ENH_SAFE_SET_STORAGE__ = safeSetLocalStorage;

  try {
    if (!localStorage.getItem("pi-locale")) {
      safeSetLocalStorage("pi-locale", "zh-CN");
    }
  } catch (e) {}

  // 0. 路由自愈保护：如果用户通过直连路径 (如 /01a0bf39-...) 访问导致 404，毫秒级自动重定向到合法的 Query 模式 /?session=<id>
  try {
    if (typeof window !== "undefined" && window.location) {
      const rawPath = String(window.location.pathname || "").replace(/^\/+|\/+$/g, "");
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
        const targetSearch = new URLSearchParams(window.location.search || "");
        targetSearch.set("session", rawPath);
        const nextUrl = "/?" + targetSearch.toString();
        window.location.replace(nextUrl);
        return;
      }
    }
  } catch (e) {}

  // Safe Hot-Reloading: Clean up any previous instance before re-initializing
  if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
    try {
      window.__PI_WEB_ENHANCEMENTS_CLEANUP__();
    } catch (err) {
      console.warn("[Pi Web Enhancements] error cleaning up previous instance:", err);
    }
  }
  // 立即清除任何可能残留的孤儿 Toast 节点
  try {
    for (const t of document.querySelectorAll(".pi-enh-toast")) {
      t.remove();
    }
  } catch (e) {}

  // 本实例 lifecycle 与 ownership 标志
  let isDisposed = false;
  let hasDeferredSync = false;

  // Top-level TDZ hoisted forward declarations (< line 200)
  let pendingDecorationOperations,
    latestKnownSessionGroups,
    SESSION_RECENTS_HEADER_HEIGHT = 34,
    SESSION_NORMAL_ITEM_HEIGHT = 54,
    SESSION_TAGGED_ITEM_HEIGHT = 72,
    PERSISTENT_SESSION_CACHE_NAME,
    sessionMemoryCache,
    persistentSessionEpochs,
    baseFetch,
    originalWindowFetch,
    crossDeviceSyncChannel,
    activeMenu,
    sessionArchiveIcon,
    annotationEditor,
    quoteBar,
    quoteBarInteracting,
    projectStatusModel,
    projectStatusState,
    projectStatusCatalog,
    projectStatusDisposed,
    projectStatusLeader,
    projectStatusChannel,
    projectStatusLastPayload,
    quickActionsConfig,
    quickActionsDraftConfig,
    quickActionsDraftGeneration,
    quickActionsSyncStatus,
    isComposing,
    activeComposerPasteTextarea,
    activeZoomDialog,
    composerQueuePanel,
    activeFormattedComposer,
    isComposingInput,
    composerModesStateMap,
    pendingNewComposerMode,
    pendingComposerNavOverride,
    lastTrackedModeUrlSessionId,
    lastTrackedModeNativeDraftKey,
    syntheticUrlSessionForNewDraft,
    isSessionBatchMode,
    selectedSessionBatchIds,
    batchDeleteModal,
    durationTooltip,
    usageTooltip,
    minimapHistoryDisplayState,
    autoLoadEarlierTriggered,
    viewerFileContentCache,
    wasRunning,
    SHORTCUT_TIP_STORAGE_KEY,
    pendingShortcutNavigation,
    codeBlockScanObserver = null,
    cachedNativeOnOpenFile = null,
    sidebarObserver = null,
    sidebarObservedTarget = null,
    sidebarSyncFrameId = null,
    sidebarSyncTimerId = null,
    streamingSettleTimerId = null,
    activeTurnStartTime = null,
    activeTurnEntryId = null,
    notRunningConsecutiveTicks = 0,
    settingsDialogObserver = null,
    isPersistingShortcutsToServer = false,
    pendingPersistShortcutsTimer = null,
    initialShortcutsSyncAttempted = false,
    isForceReloading = false,
    archivedPanelSearchQuery = "",
    selectedArchivedIds = new Set(),
    lastCheckedArchivedIndex = null,
    isDateCleanPanelOpen = false,
    archivedDateCutoffValue = "",
    bridgeBaseSyncUrl = null,
    currentScriptTag = null,
    pollerIntervalId = null;

  // --- Managed Lifecycle & Zero-Leak Teardown Registry ---
  const activeCleanups = [];
  const managedTimeoutCleanups = new Map();
  let usageDashboardModal = null;

  function clearManagedTimeout(id) {
    if (id == null) return;
    try { clearTimeout(id); } catch (e) {}
    const cleanup = managedTimeoutCleanups.get(id);
    if (cleanup) {
      managedTimeoutCleanups.delete(id);
      const idx = activeCleanups.indexOf(cleanup);
      if (idx !== -1) activeCleanups.splice(idx, 1);
    }
  }

  function addManagedListener(target, type, handler, options) {
    if (isDisposed) return;
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, handler, options);
    activeCleanups.push(() => {
      try {
        target.removeEventListener(type, handler, options);
      } catch (e) {}
    });
  }

  function addManagedInterval(fn, ms) {
    if (isDisposed) return null;
    const id = setInterval(fn, ms);
    activeCleanups.push(() => {
      try { clearInterval(id); } catch (e) {}
    });
    return id;
  }

  function addManagedTimeout(fn, ms) {
    if (isDisposed) return null;
    let id;
    const cleanup = () => {
      try { clearTimeout(id); } catch (e) {}
      managedTimeoutCleanups.delete(id);
    };
    id = setTimeout(() => {
      managedTimeoutCleanups.delete(id);
      const idx = activeCleanups.indexOf(cleanup);
      if (idx !== -1) activeCleanups.splice(idx, 1);
      if (isDisposed) return;
      try {
        fn();
      } catch (err) {
        console.error("[Pi Web Enhancements] Error in managed timeout:", err);
      }
    }, ms);
    managedTimeoutCleanups.set(id, cleanup);
    activeCleanups.push(cleanup);
    return id;
  }

  let chatObserver = null;
  let observedTarget = null;
  let isMutatingInternally = false;
  let syncScheduled = false;
  let domSyncFrameId = null;
  let domSyncTimerId = null;

  function withMutationGuard(fn) {
    if (isDisposed) return;
    if (isMutatingInternally) {
      fn();
      return;
    }
    isMutatingInternally = true;
    try {
      fn();
    } finally {
      // Release in next microtask to absorb any synchronous mutation events
      Promise.resolve().then(() => {
        isMutatingInternally = false;
        if (hasDeferredSync && !isDisposed) {
          hasDeferredSync = false;
          scheduleDomSync(typeof pendingDomSyncMode === "string" ? pendingDomSyncMode : "full");
        }
      });
    }
  }

  function isLoginPage() {
    try {
      const path = window.location.pathname || "";
      if (path === "/login" || path.startsWith("/login/")) return true;
      if (document.querySelector('input[type="password"]') && !document.querySelector('textarea, [role="textbox"], .session-row')) {
        return true;
      }
    } catch (e) {}
    return false;
  }

  // Shared styles are imported once by app/layout.tsx.


  // --- Notification Preferences & History (通知偏好与历史) ---
  const NOTIFICATION_SETTINGS_STORAGE_KEY = "pi-enh-notification-settings-v1";
  const NOTIFICATION_HISTORY_STORAGE_KEY = "pi-enh-notification-history-v1";
  const NOTIFICATION_HISTORY_LIMIT = 100;
  const NOTIFICATION_CHANNELS = [
    { id: "session-title", name: "会话标题自动提炼", desc: "会话标题被 AI 自动提炼并修改时提示。", group: "日常提示", defaultEnabled: false },
    { id: "mcp", name: "MCP 工具与连接提示", desc: "MCP 工具注册、重新加载、连接失败或配置错误提示。", group: "日常提示", defaultEnabled: false },
    { id: "native-info", name: "普通信息提示", desc: "其他普通信息级别的扩展通知。", group: "日常提示", defaultEnabled: false },
    { id: "native-success", name: "成功提示", desc: "操作成功或服务完成时的成功通知。", group: "日常提示", defaultEnabled: true },
    { id: "native-warning", name: "警告提示", desc: "服务或配置告警类的警告通知。", group: "异常与安全", defaultEnabled: true },
    { id: "native-error", name: "错误提示", desc: "故障与异常类的错误提示，建议保持开启。", group: "异常与安全", defaultEnabled: true },
    { id: "security-guard", name: "安全拦截与防护", desc: "WSL、NAS、Pi Web 重启及超时看门狗等高危操作拦截提示。", group: "异常与安全", defaultEnabled: true },
    { id: "enhancement-toast", name: "网页增强操作提示", desc: "复制、归档、缓存、插件切换等网页操作的轻量提示。", group: "网页提醒", defaultEnabled: true },
    { id: "attention-sound", name: "审批提示音", desc: "后台任务等待人工处理时播放提示音。", group: "后台任务", defaultEnabled: true },
    { id: "attention-desktop", name: "桌面待处理通知", desc: "后台任务需要处理时发送浏览器/系统桌面通知。", group: "后台任务", defaultEnabled: false },
  ];
  let notificationSettings = null;

  function nativeNotificationPolicy() {
    const policy = window.__PI_NATIVE_NOTIFICATION_POLICY__;
    return policy?.version === 1 ? policy : null;
  }

  function getNotificationDefaults() {
    return Object.fromEntries(NOTIFICATION_CHANNELS.map((item) => [item.id, item.defaultEnabled]));
  }

  function readNotificationSettings() {
    const native = nativeNotificationPolicy();
    if (native && typeof native.getSettings === "function") return native.getSettings();
    if (notificationSettings) return notificationSettings;
    const defaults = getNotificationDefaults();
    try {
      const raw = localStorage.getItem(NOTIFICATION_SETTINGS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object" && parsed.schemaVersion === 1 && parsed.channels) {
        for (const item of NOTIFICATION_CHANNELS) {
          if (typeof parsed.channels[item.id] === "boolean") defaults[item.id] = parsed.channels[item.id];
        }
      }
    } catch (e) {}
    notificationSettings = defaults;
    try {
      localStorage.setItem(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: notificationSettings }));
    } catch (e) {}
    return notificationSettings;
  }

  function writeNotificationSettings() {
    try {
      localStorage.setItem(NOTIFICATION_SETTINGS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, channels: readNotificationSettings() }));
    } catch (e) {}
  }

  function getNotificationChannel(id) {
    return NOTIFICATION_CHANNELS.find((item) => item.id === id) || null;
  }

  function isNotificationEnabled(id) {
    const channel = getNotificationChannel(id);
    if (!channel) return true;
    return readNotificationSettings()[id] !== false;
  }

  function classifyNotification(message, type = "info", channel = "native") {
    const text = String(message || "");
    if (channel === "toast") return "enhancement-toast";
    if (channel === "attention-sound") return "attention-sound";
    if (channel === "attention-desktop") return "attention-desktop";
    if (/会话标题(?:已自动提炼|自动提炼)/i.test(text)) return "session-title";
    if (/\bMCP\b|Registered\s+\d+\s+tool|MCP tools|工具.*(?:注册|重新加载)|(?:注册|重新加载).*工具/i.test(text)) return "mcp";
    if (/已(?:物理)?拦截|WSL|NAS|Pi Web.*(?:杀死|重启|高危)|看门狗|超时兜底/i.test(text)) return "security-guard";
    if (type === "error") return "native-error";
    if (type === "warning") return "native-warning";
    if (type === "success") return "native-success";
    return "native-info";
  }

  function readNotificationHistory() {
    const native = nativeNotificationPolicy();
    if (native && typeof native.history === "function") return native.history();
    try {
      const parsed = JSON.parse(localStorage.getItem(NOTIFICATION_HISTORY_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) { return []; }
  }

  function writeNotificationHistory(history) {
    try { localStorage.setItem(NOTIFICATION_HISTORY_STORAGE_KEY, JSON.stringify(history.slice(0, NOTIFICATION_HISTORY_LIMIT))); } catch (e) {}
  }

  function recordNotificationEvent(message, type = "info", channel = "native", settingId = null) {
    const native = nativeNotificationPolicy();
    if (native && typeof native.record === "function") return native.record(message, type, channel, settingId);
    const resolvedId = settingId || classifyNotification(message, type, channel);
    const enabled = isNotificationEnabled(resolvedId);
    const history = readNotificationHistory();
    history.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      message: String(message || "").slice(0, 2000),
      type: String(type || "info"),
      channel: String(channel || "native"),
      settingId: resolvedId,
      suppressed: !enabled,
    });
    writeNotificationHistory(history);
    return enabled;
  }

  function isNotificationCenterEnabled() {
    try { return typeof isPluginEnabled !== "function" || isPluginEnabled("notification-center"); } catch (e) { return true; }
  }

  function getNativeNoticeType(node) {
    const bullet = node?.querySelector?.(":scope > span");
    const background = `${bullet?.style?.background || ""} ${bullet?.style?.backgroundColor || ""}`.toLowerCase();
    if (background.includes("#ef4444") || background.includes("239, 68, 68")) return "error";
    if (background.includes("#d97706") || background.includes("217, 119, 6")) return "warning";
    if (background.includes("#10b981") || background.includes("16, 185, 129")) return "success";
    return "info";
  }

  function ensureNoticeCopyButton(node) {
    if (!node || node.matches?.('[data-pi-native-notice="true"]') || node.querySelector?.("[data-pi-notice-copy]")) return;
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const rawText = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!rawText) return;

    if (textSpan) {
      textSpan.style.flex = "1 1 auto";
    }

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "notice-copy-btn";
    copyBtn.setAttribute("data-pi-notice-copy", "true");
    copyBtn.setAttribute("title", "复制内容");
    copyBtn.setAttribute("aria-label", "复制内容");
    copyBtn.style.cssText = "display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;align-self:flex-start;margin-top:14px;margin-left:4px;padding:4px 8px;gap:4px;border-radius:6px;border:1px solid color-mix(in srgb, var(--border, #3f3f46) 65%, transparent);background:rgba(255,255,255,0.06);color:var(--text-muted, #a1a1aa);font-size:12px;line-height:1;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;transition:all 0.15s ease;";
    copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';

    node.addEventListener("touchstart", () => {
      node.dataset.piTouchActive = "true";
    }, { passive: true });

    copyBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      e.preventDefault();
      const textToCopy = (textSpan ? textSpan.textContent : rawText).trim();
      copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span style="font-size:11px;color:#22c55e;">已复制</span>';
      copyBtn.style.background = "rgba(34, 197, 94, 0.15)";
      copyBtn.style.borderColor = "rgba(34, 197, 94, 0.4)";
      copyBtn.style.color = "#22c55e";
      await copyText(textToCopy, "已复制报错信息至剪贴板");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg><span style="font-size:11px;">复制</span>';
          copyBtn.style.background = "rgba(255,255,255,0.06)";
          copyBtn.style.borderColor = "color-mix(in srgb, var(--border, #3f3f46) 65%, transparent)";
          copyBtn.style.color = "var(--text-muted, #a1a1aa)";
        }
      }, 1800);
    });

    node.appendChild(copyBtn);
  }

  function processNativeNotice(node) {
    if (!node?.matches?.(".notice-shelf-item")) return;
    if (typeof isHardIgnoredNativeReactElement === "function" && isHardIgnoredNativeReactElement(node)) return;
    if (node.matches?.('[data-pi-native-notice="true"]') && nativeNotificationPolicy()) return;
    ensureNoticeCopyButton(node);
    if (node.dataset.piEnhNotificationProcessed === "true") return;
    if (!isNotificationCenterEnabled()) {
      if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
        node.removeAttribute("data-pi-enh-notification-suppressed");
      }
      return;
    }
    const textSpan = node.querySelector?.("span[tabindex]") || node.querySelector?.(":scope > span:nth-of-type(2)");
    const message = (textSpan ? textSpan.textContent : node.textContent || "").trim();
    if (!message) return;
    const type = getNativeNoticeType(node);
    const settingId = classifyNotification(message, type, "native");
    node.dataset.piEnhNotificationProcessed = "true";
    node.dataset.piEnhNotificationSetting = settingId;
    recordNotificationEvent(message, type, "native", settingId);
    const shouldSuppress = !isNotificationEnabled(settingId);
    if (shouldSuppress) {
      if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
        node.setAttribute("data-pi-enh-notification-suppressed", "true");
      }
    } else {
      if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
        node.removeAttribute("data-pi-enh-notification-suppressed");
      }
    }
  }

  function applyNotificationVisibility() {
    const centerEnabled = isNotificationCenterEnabled();
    for (const node of document.querySelectorAll(".notice-shelf-item")) {
      if (node.matches?.('[data-pi-native-notice="true"]') && nativeNotificationPolicy()) continue;
      const settingId = node.dataset.piEnhNotificationSetting || classifyNotification(node.textContent || "", getNativeNoticeType(node), "native");
      node.dataset.piEnhNotificationSetting = settingId;
      const shouldSuppress = centerEnabled && !isNotificationEnabled(settingId);
      if (shouldSuppress) {
        if (node.getAttribute("data-pi-enh-notification-suppressed") !== "true") {
          node.setAttribute("data-pi-enh-notification-suppressed", "true");
        }
      } else {
        if (node.hasAttribute("data-pi-enh-notification-suppressed")) {
          node.removeAttribute("data-pi-enh-notification-suppressed");
        }
      }
    }
    if (!isNotificationEnabled("enhancement-toast")) dismissToast?.(true);
    if (typeof syncApprovalSound === "function") syncApprovalSound();
    if (typeof syncDesktopAttention === "function") syncDesktopAttention();
  }

  function setNotificationEnabled(id, enabled) {
    if (!getNotificationChannel(id)) return;
    const native = nativeNotificationPolicy();
    if (native && typeof native.setEnabled === "function") native.setEnabled(id, Boolean(enabled));
    else {
      readNotificationSettings()[id] = Boolean(enabled);
      writeNotificationSettings();
    }
    applyNotificationVisibility();
  }

  function clearNotificationHistory() {
    const native = nativeNotificationPolicy();
    if (native && typeof native.clearHistory === "function") return native.clearHistory();
    writeNotificationHistory([]);
  }

  function scanNativeNotices(root) {
    if (root?.matches?.(".notice-shelf-item")) processNativeNotice(root);
    root?.querySelectorAll?.(".notice-shelf-item").forEach(processNativeNotice);
  }

  function initNotificationCapture() {
    scanNativeNotices(document);
    if (typeof addManagedListener === "function") {
      addManagedListener(document, "animationstart", (e) => {
        if (e.animationName === "notice-shelf-in" && e.target && e.target.classList && e.target.classList.contains("notice-shelf-item")) {
          processNativeNotice(e.target);
        }
      });
    }
  }

  window.__PI_ENH_SCAN_NATIVE_NOTICES__ = scanNativeNotices;

  window.__PI_ENH_NOTIFICATION_SETTINGS__ = {
    channels: NOTIFICATION_CHANNELS,
    get: () => ({ ...readNotificationSettings() }),
    set: (id, enabled) => setNotificationEnabled(id, enabled),
    history: () => readNotificationHistory(),
    clearHistory: clearNotificationHistory,
    classify: classifyNotification,
  };

  // --- Toast Helper ---
  let toastEl = null;
  let toastTimer = null;
  let toastRemoveTimer = null;

  function dismissToast(immediate = false) {
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }
    if (!toastEl) return;
    const el = toastEl;
    toastEl = null;
    el.classList.remove("show");
    if (immediate) {
      try { el.remove(); } catch (e) {}
    } else {
      toastRemoveTimer = setTimeout(() => {
        try { el.remove(); } catch (e) {}
      }, 220);
    }
  }

  function showToast(message, iconSvg, durationMs) {
    const settingId = arguments.length > 3 && arguments[3] ? arguments[3] : "enhancement-toast";
    if (!recordNotificationEvent(message, "info", "toast", settingId)) return;
    // 1. 清理可能遗留的历史孤儿 toast 节点
    for (const orphan of document.querySelectorAll(".pi-enh-toast")) {
      try { orphan.remove(); } catch (e) {}
    }
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
      toastTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }

    // 2. 创建全新的 toast 节点，并附带关键内联样式兜底防掉落
    toastEl = document.createElement("div");
    toastEl.className = "pi-enh-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    // 防御性内联定位：即使外部样式表被清理或延迟，也绝不掉入文档常规流（左下角）
    toastEl.style.position = "fixed";
    toastEl.style.top = "16px";
    toastEl.style.left = "50%";
    toastEl.style.zIndex = "100000";

    const msgStr = String(message || "");
    const isErrorMsg = /失败|错误|异常|超时|无法|拒绝|拦截|未通过/.test(msgStr);
    const isLoadingMsg = !isErrorMsg && !/完成|成功|已/.test(msgStr) && /正在|下载|更新中|加载中|刷新中|连接中|同步中/.test(msgStr);
    const defaultCheck = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#22c55e" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`;
    const errorIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
    const loadingIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.9s" repeatCount="indefinite"/></path></svg>`;
    const resolvedIcon = iconSvg || (isErrorMsg ? errorIcon : (isLoadingMsg ? loadingIcon : defaultCheck));
    if (isErrorMsg) toastEl.setAttribute("data-toast-level", "error");
    else if (isLoadingMsg) toastEl.setAttribute("data-toast-level", "loading");
    toastEl.innerHTML = `${resolvedIcon}<span data-pi-enh-toast-text>${message}</span><button type="button" class="pi-enh-toast-dismiss" data-pi-enh-toast-dismiss aria-label="关闭提示" title="关闭">×</button>`;
    toastEl.querySelector("[data-pi-enh-toast-dismiss]")?.addEventListener("click", () => dismissToast(false));
    document.body.appendChild(toastEl);

    // 强制触发 reflow 保证动画平滑
    void toastEl.offsetWidth;
    toastEl.classList.add("show");

    const defaultDuration = isErrorMsg ? 4200 : (isLoadingMsg ? 15000 : 2400);
    const duration = Number.isFinite(durationMs) ? Math.max(0, durationMs) : defaultDuration;
    if (toastTimer) {
      clearManagedTimeout(toastTimer);
    }
    toastTimer = addManagedTimeout(() => dismissToast(false), duration);
  }

  const QUEUE_WARN_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`;

  function showQueueSecurityWarningToast(message = "队列未改动：安全接口待维护安装，暂不能编辑、删除或提升") {
    const previousToast = toastEl;
    showToast(message, QUEUE_WARN_ICON, 3200);
    if (toastEl && toastEl !== previousToast) {
      // Keep this longer warning readable on phones without changing other toasts.
      toastEl.style.width = "max-content";
      toastEl.style.maxWidth = "calc(100vw - 32px)";
      toastEl.style.boxSizing = "border-box";
      const icon = toastEl.querySelector("svg");
      if (icon) icon.style.flexShrink = "0";
    }
  }

  // A hot-reload starts from the previous script instance. Carry its notice
  // across the script handoff so the freshly loaded helper renders it with
  // the current dismissible toast markup.
  const pendingToast = window.__PI_ENH_PENDING_TOAST__;
  if (pendingToast && pendingToast.message) {
    delete window.__PI_ENH_PENDING_TOAST__;
    showToast(pendingToast.message, pendingToast.iconSvg, pendingToast.durationMs, pendingToast.settingId);
  }

  initNotificationCapture();

  // --- Clipboard Helper ---
  async function copyText(text, successMsg) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast(successMsg);
    } catch (e) {
      showToast("复制失败: " + e.message);
    }
  }


  // SETTINGS_SIDEBAR_LAYOUT_CSS retired: shared settings layout lives in app/enhancements.css & app/settings.css.
  // ==========================================
  // 0. Enhancement Plugins Registry (网页插件注册与管理)
  // ==========================================
  const ENHANCEMENT_PLUGINS = [
    {
      id: "stop-fast-response",
      name: "停止即时响应",
      desc: "消除停止与中断指令被后台 SSE 连接准备阻塞的延迟，直通发送 abort 请求，并提供正在停止即时反馈与网络去重。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "user-message-reconcile",
      name: "用户消息状态对齐与大图去重",
      desc: "智能对齐发送含大图消息时的乐观状态与服务端 SSE 消息，消除重复追加气泡，修复 React 状态并杜绝旧轮误匹配。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "general-settings-dashboard",
      name: "常规设置双列布局与服务重启",
      desc: "将设置弹窗“常规”面板优化为现代双列卡片仪表盘布局，消除右侧大片空白，并在页面维护模块增加一键重启 Pi Web 服务功能。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "model-generation-speed",
      name: "单步端到端 Token/s",
      desc: "模型运行时实时显示供应商输出 Token/s，单步结束后保留平均速度，并在会话数据落盘后锁定精确值。", 
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "turn-duration",
      name: "任务总耗时显示",
      desc: "任务完成后在消息底部显示精确的总耗时徽章（如 ⏱️ 3分29秒），鼠标悬浮或手机点击可查看排队、模型生成与工具调用的耗时拆解。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "turn-number-indicator",
      name: "对话轮次序号",
      desc: "在每一轮用户消息下面的时间左边显示轮次序号（如 #1、#2），直观掌握对话轮次与上下文深度。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "task-tool-auto-collapse",
      name: "任务完成自动折叠工具过程",
      desc: "任务处理、等待模型及工具调用期间保持全部过程展开；仅任务完成后自动折叠本轮过程（bash、wiki 等）。最终答复保持可见，工具卡片仍可按需手动展开。", 
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "tool-card-layout-stability",
      name: "工具卡片布局稳定与全宽左对齐",
      desc: "限制所有会话中工具调用卡片在聊天列内伸缩与截断长路径，并在移动端与桌面端保持工具卡片及思考胶囊 100% 全宽撑满与文字左对齐，根除居中悬挂或向右阶梯式偏移。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "subagent-dispatch-cards",
      name: "子代理调度原生折叠卡片",
      desc: "隐藏旧式“调度子代理”正文播报，并在 Pi Web 原生 subagent 折叠卡片中补充无图标模型名；保留原生耗时、展开箭头和交互。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "subagent-model-override",
      name: "子任务模型",
      desc: "统一设置所有子 Agent profile 使用的模型；单次 Agent 调用显式指定 model 时优先。",
      category: "偏好记忆",
      defaultEnabled: true,
    },
    {
      id: "history-scroll-stability",
      name: "历史滚动位置稳定",
      desc: "自动加载早期记录并保留阅读位置；打开已完成会话后若已在底部，后续正文、图片与缓存校验加载期间持续贴底，主动上滚立即停止；支持手机阻尼下拉、慢响应和超时重试提示。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-scroll-restore",
      name: "会话切换记忆阅读位置",
      desc: "按会话保存消息锚点与阅读偏移；返回时等待内容就绪并校正延迟布局，避免自动贴底覆盖位置，主动滚动即交还控制。",
      version: "2.0.1",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-virtual-scroll",
      name: "长会话视口虚拟化渲染",
      desc: "采用现代浏览器硬件级 content-visibility 视口虚拟化技术：自动跳过视口外历史消息的排版与代码高亮，将数百轮长会话的首次渲染与切换耗时降低90%以上，彻底根除CPU主线程卡顿。",
      category: "性能优化",
      defaultEnabled: true,
    },
    {
      id: "compaction-auto-collapse",
      name: "会话压缩摘要自动折叠",
      desc: "会话历史压缩（compaction）卡片默认自动收起大段长篇摘要，仅保留一行标题横条；点击顶部栏随时展开或重新收起。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "pi-mail-auto-collapse",
      name: "协作消息自动折叠",
      desc: "跨会话协作消息长卡片默认收起为单行亲民摘要，仅呈现「协作消息 · 已收到」并支持随时展开/收起及原文复制。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "live-stopwatch",
      name: "实时执行秒表",
      desc: "任务运行中在会话内显示执行时长；标签页标题由统一状态管理，避免计时前缀闪烁。", 
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "model-scope-warning",
      name: "隐藏模型范围警告",
      desc: "隐藏输入区的模型范围警告，并在模型菜单对应选项后显示黄色提示图标；关闭插件后恢复原生警告。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "quick-quote",
      name: "划选引用与注释",
      desc: "划选对话文本后可一键引用，或保存多条带可选评论的引用注释；输入框上方实时显示 x 条注释，并在发送时作为结构化上下文附带给 Agent。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "settings-tab-shortcuts",
      name: "设置选项卡快捷入口",
      desc: "双击设置弹窗的任意选项卡，可快速将其添加到侧边栏左下角的快捷入口；再次双击可取消。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "context-menu",
      name: "会话列表右键快捷菜单",
      desc: "在左侧侧边栏会话列表上右键单击，弹出快捷菜单：复制会话 ID、文件路径、跨 Agent 接力提示词与工作目录。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "thinking-persistence",
      name: "思考深度记忆与自动恢复",
      desc: "记住当前选择的思考等级（high/medium/low/max 等），切换会话或新建会话时自动保持你的偏好。",
      category: "偏好记忆",
      defaultEnabled: true,
    },
    {
      id: "enhancement-settings-archive",
      name: "浏览器增强偏好归档",
      desc: "在支持的独立存储模式下，将本浏览器的增强插件与模块设置按独立 ClientId 安全归档至后端，防止浏览器缓存清理丢失。",
      category: "偏好记忆",
      defaultEnabled: true,
    },
    {
      id: "chat-scrollbar",
      name: "对话区域原生滚动条",
      desc: "恢复并美化右侧对话内容的原生垂直滚动条，方便直观拖拽滑块与快速定位长会话。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "native-message-font",
      name: "助手正文原生字号",
      desc: "将助手 Markdown 正文恢复为 Pi Web 原生 14px 排版；不改变消息底部的时间、Token 消耗和费用显示。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "turn-usage-total",
      name: "回合真实消耗与Token汇总",
      desc: "自动按回合（Turn）累加该轮任务中所有工具调用与模型交互产生的真实 Token 及总费用，纠正原生界面仅显示单步零头的缺陷，并支持鼠标悬浮查看明细对比。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "minimap-full-nav",
      name: "会话导航按需加载与全量序号",
      desc: "显示完整历史总轮数与绝对序号；支持按需向上加载更早历史、屏幕边缘点按/纵向拖拽快切及触屏右滑关闭；拖拽松手按最终触点落定，重新点击当前选中方块可收起导航。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "esc-guard",
      name: "ESC 键误触中止保护",
      desc: "拦截意外按下键盘 ESC 键中止正在执行的任务；任务终止仅响应页面上显式点击的“停止”按钮。",
      category: "安全防护",
      defaultEnabled: true,
    },
    {
      id: "mobile-enter-newline",
      name: "手机软键盘换行保护",
      desc: "在手机等移动设备上，软键盘点击“换行”仅插入新行而不发送消息；发送任务需显式点击屏幕上的“发送”或“引导”按钮；电脑桌面端保持原生回车发送体验。",
      category: "安全防护",
      defaultEnabled: true,
    },
    {
      id: "composer-clean-placeholder",
      name: "清空输入框提示词",
      desc: "清空主输入框中冗长繁杂的占位提示词（如‘输入 / 使用命令，输入 @ 查找文件’），去除折行干扰，优化中文字体呈现，保持输入框纯净极简。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "ask-user-web-native",
      name: "ask_user 网页原生选择器",
      desc: "原生稳定问答卡片：先选择、再确认，选项说明直接可读，背景与补充意见按需展开；关闭后使用终端兼容视图。", 
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "project-status-indicator",
      name: "跨项目会话状态提示",
      desc: "精简标签页标题，移除冗余 Pi Web 标识与跳动的计时秒数。运行中以蓝色小球 🔵 纯净指示，需要确认 🟠、错误 🔴、已完成 🟢 显示状态文字与对应颜色小球；多标签页一目了然。", 
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "session-attention-sound",
      name: "审批专属提示音",
      desc: "待确认或输入时播放三声短音，区别于完成音；同一问题只响一次，遵守声音总开关。首次需点击页面激活，可在这里试听。",
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "session-attention-desktop",
      name: "桌面待处理提醒",
      desc: "依赖跨项目状态提示。需要确认或输入时发送系统通知，点击直达任务；仅手动授权后生效，不展示问题正文。浏览器关闭或休眠时不保证送达。",
      category: "运行监控",
      defaultEnabled: false,
    },
    {
      id: "ask-user-batch-prototype",
      name: "ask_user 四题批量原型",
      desc: "仅用于预览四题批量问答的自动下一题、上一题、复杂选项说明与汇总提交；不会向 Agent 提交任何答案。",
      category: "交互增强",
      defaultEnabled: false,
    },
    {
      id: "quick-action-buttons",
      name: "AI 快捷回复",
      desc: "每轮真正结束后独立分析下一步，将原生发送按钮变成“开始实施”等预设或动态动作；点击发送对应指令，手动输入时还原，不再唤醒主会话或新增按钮。",
      category: "快捷操作",
      defaultEnabled: false,
    },
    {
      id: "empty-send-continue",
      name: "空输入一键继续",
      desc: "已有会话空闲且输入框、图片、文件和引用均为空时启用原生发送按钮；电脑或手机点击后直接发送“继续”，便于快速恢复意外中断的任务。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "scroll-to-bottom",
      name: "回到底部悬浮快捷按钮",
      desc: "向上浏览历史消息离开底部时，在输入框上方浮现类似 Codex 的向下箭头圆钮，点击一键平滑滚动到最新消息。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "local-path-launcher",
      name: "本地路径快捷唤起与直达",
      desc: "自动识别对话消息中的本地文件路径与 file:// 链接，在右侧快捷提供 📂 直接打开资源管理器与 📋 一键复制按钮。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "session-history-integrity",
      name: "会话记录实时校验",
      desc: "严格模式：每次打开会话都强制向服务器等待完整重新拉取（会带来 1~2 秒读盘等待），若追求极速秒开建议保持关闭，由“会话双层秒开缓存”处理。",
      category: "安全防护",
      defaultEnabled: false,
    },
    {
      id: "session-history-order-guard",
      name: "会话消息防回退",
      desc: "防止慢速历史请求覆盖已到达的最新流式消息，自动对齐消息版本并覆盖乱序并发旧响应。",
      category: "安全防护",
      defaultEnabled: true,
    },
    {
      id: "session-memory-cache",
      name: "会话双层秒开缓存",
      desc: "最近已访问会话优先保留在当前标签页内存（默认50个，支持15~100自由调节），并持久保存会话快照；切换、刷新或手机标签页恢复时秒开缓存，空闲时静默校验，彻底消除切会话读盘等待。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "usage-cost-dashboard",
      name: "全局用量与成本大盘",
      desc: "展示 Usage 服务端快照、角色模型拆分与费用非账单（SDK 记录），快捷键 Alt+U 随时唤起并支持一键穿透直达会话。",
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "cross-device-session-sync",
      name: "跨端与多标签页会话秒级同步",
      desc: "利用 BroadcastChannel 共享通道与服务端 sessionListVersion 版本感知：同浏览器多标签页 0ms 瞬间广播，手机/电脑多端每2秒自动比对；某一端任务完成或会话更新后，所有在线设备无需切换会话即可实现无感静默实时同步更新。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "code-block-scan-guard",
      name: "代码块免扫描保护",
      desc: "为新增的 pre/code 代码块增量添加禁止翻译与拼写检查属性，减少第三方文本扫描干扰；关闭时恢复原始属性。",
      category: "性能优化",
      defaultEnabled: true,
    },
    {
      id: "session-pin-archive",
      name: "Codex 式会话置顶与归档",
      desc: "在会话悬浮的更多菜单中置顶、标为未读或归档；置顶会话支持服务端清单跨浏览器统一读取；归档会话从主列表隐藏，可在设置中统一还原或删除；在已归档会话中布置新任务时自动唤醒恢复至列表。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-section-headers",
      name: "会话置顶与最近分组标题",
      desc: "模仿 Codex 桌面端，在左侧栏存在置顶会话时分别展示 Pinned 与 Recents 视觉分组小标题，清晰区隔置顶与常规会话。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "session-model-label",
      name: "会话模型与思考深度",
      desc: "在会话列表中显示该会话当前活动分支的模型名与思考深度；悬浮可查看完整 Provider 信息。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "session-item-compact",
      name: "会话列表紧凑与排版自适应",
      desc: "优化会话列表在手机浏览器与窄屏侧边栏的排版：手机端精简掉排不下的“多少条消息”，时间与标签强制单行防折行撑高，模型名称支持自适应省略截断，彻底避免挤压导致标题丢失与文字竖排问题。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "session-tags",
      name: "会话彩色标签与多维管理",
      desc: "支持为会话打上多维彩色标签，快速归类与检索；标签颜色自动分配与固定，支持在右键菜单或设置中自由管理。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-odoo-addons",
      name: "Odoo 插件更新状态胶囊",
      desc: "在会话项下方展示该会话更新的 Odoo 插件圆角药丸标签（最新插件显示绿点与绿色边框、历史修改显示白点与白框，纯白文字、微光发光底纹，每行一个插件）。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "session-dblclick-rename",
      name: "双击编辑会话",
      desc: "双击左侧会话列表中的任意会话即可直接进入重命名编辑输入框，按 Enter 保存，按 Escape 取消；编辑状态自动隐藏模型徽标并优化输入框宽度。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-draft-cache",
      name: "输入框草稿与图片本地记忆",
      desc: "按原生草稿 ID 隔离保存文字与图片，同一 ID 刷新后恢复；旧版缓存保留但不自动导入。原生 ID 改变时不猜测恢复。",
      category: "偏好记忆",
      defaultEnabled: true,
    },
    {
      id: "composer-file-paste",
      name: "输入框文件直接粘贴与拖放",
      desc: "支持添加、粘贴（Ctrl+V）或拖拽图片、视频与各类文件：以附件卡片显示原始文件名、类型与大小；支持视频在线播放预览，并在会话进行中与历史复盘时在用户气泡顶部呈现高颜值附件卡片，隔离上传至 .pi-uploads/<会话>，支持一键预览与下载。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-search-shortcut",
      name: "会话搜索 Ctrl+F 快捷键",
      desc: "按下 Ctrl+F (或 ⌘F) 快捷展开侧边栏会话搜索框并全选聚焦，再次按下或按 Esc 即可一键退出搜索；同时支持按 Esc 快捷关闭设置等模态弹窗。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "session-search-project-folding",
      name: "会话搜索项目与归档折叠",
      desc: "默认优先呈现本项目的匹配会话；其他项目与已归档的匹配会话默认折叠收起，清晰呈现匹配总数徽章，支持一键点击展开/收起。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "mobile-swipe-drawer",
      name: "移动端手势滑出会话、导航与文件面板",
      desc: "在手机触摸屏上，向右滑动滑出打开会话列表面板，侧边栏打开时向左滑动收起；屏幕右边缘向左滑打开会话导航，会话导航打开时向右滑收起；文件面板打开时向右滑动收起文件面板（代码块与水平滚动区域优先内部滚动不冲突）。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-image-zoom",
      name: "输入框图片放大与标注",
      desc: "点击输入框图片进入默认矩形标注；支持 Ctrl/Cmd+Z 30+ 次撤销，桌面滚轮与手机双指上下滑实时调节屏幕可见边框/画笔粗细。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "codex-composer-layout",
      name: "Cursor 风格紧凑输入框",
      desc: "编辑区与底栏统一网格，发送按键采用 Cursor 纯色圆形向上箭头 (↑)，模型居左、操作居右；停止按钮图标化，适配手机窄屏。", 
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-model-reasoning-pill",
      name: "模型与思考一体胶囊",
      desc: "将底栏的模型名称、思考深度与下拉箭头整合为 Cursor/Codex 风格的连贯圆角立体胶囊，保留各自原生选择菜单与切换行为。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "running-model-switch",
      name: "任务运行中切换后续模型",
      desc: "任务执行期间保持模型选择器可用；切换后的模型由 Pi 原生 set_model 通道保存，并用于后续排队消息，不中断当前正在生成的回复。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-queue-panel",
      name: "Cursor 风格外置消息队列",
      desc: "排队消息独立显示在输入框上方，每条末尾提供转为引导的箭头。单条操作需服务端原子队列接口；旧后端保持安全禁用，不会清空再重发。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-format-toggle",
      name: "显示格式化切换按钮",
      desc: "默认隐藏底栏的格式化/纯文本按钮，仅在需要时开启；不影响 Markdown 粘贴渲染和 Ctrl/Cmd+M 快捷键。",
      category: "显示增强",
      defaultEnabled: false,
    },
    {
      id: "composer-compact-button",
      name: "显示压缩上下文按钮",
      desc: "控制输入框底栏是否显示“压缩上下文”快捷按钮；默认隐藏以保持底栏清爽，可在需要压缩大长文上下文时开启。",
      category: "显示增强",
      defaultEnabled: false,
    },
    {
      id: "composer-tool-preset",
      name: "显示工具预设选择按钮",
      desc: "控制输入框底栏是否显示工具预设（如 default）切换按钮；默认隐藏，可在需要切换内置工具集时开启。",
      category: "显示增强",
      defaultEnabled: false,
    },
    {
      id: "composer-markdown-format",
      name: "输入框粘贴保持格式与 Markdown 渲染",
      desc: "参考 Codex 体验：从其他位置复制富文本粘贴时无损保留粗体、行内代码、代码块与列表等格式并转为标准 Markdown；输入框内实时将 Markdown 语法渲染为带格式的内容显示，提升长文与提示词阅读舒适度，支持就地编辑与纯文本视图一键切换。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "composer-modes",
      name: "主输入框模式（目标/计划）",
      desc: "Codex 风格目标与计划模式切换，接通后端只读计划与目标注入扩展，提供专属加号菜单、底栏指示器与快捷键",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "at-mention-plugins",
      name: "@ 提及聚焦插件与目标",
      desc: "输入 @ 时优先唤起插件功能（如 Chrome use）、工作流目标与计划的快捷补全菜单，彻底停用无用的文件扫描。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "image-dblclick-preview",
      name: "图片双击弹窗预览",
      desc: "双击右侧文件预览、对话消息及页面中的任意图片，即可以全屏弹窗打开；支持滚轮缩放、拖拽平移、标注与全屏查看，复用图片查看器能力。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-panel-binding",
      name: "右侧面板会话绑定与状态记忆",
      desc: "右侧文件面板与当前会话深度绑定；切换会话时自动恢复该会话的面板开闭状态，避免上个会话打开的面板在其他会话中残留干扰。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "file-panel-overlay-guard",
      name: "右侧预览窗口防遮挡与层级守护",
      desc: "当打开右侧文件/预览窗口时，确保预览窗口位于最顶层，底部输入框与工具栏自动沉降在下层，彻底杜绝底部元素遮挡预览内容。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "client-crash-diagnostics",
      name: "客户端异常取证",
      desc: "只在本标签页保留最近 20 条异常堆栈，刷新后仍可导出；不上传内容、不拦截错误、不自动刷新。",
      category: "安全防护",
      defaultEnabled: true,
    },
    {
      id: "streaming-thinking-guard",
      name: "流式思考聚合与防刷屏守卫",
      desc: "借鉴 Codex CLI 单例思考模型：当模型深度推理产生大量细碎空思考块（如 💡...）时，自动将其聚合为一个动态单例指示器并折叠多余空节点，防止数千个空灯泡刷屏及移动端 DOM 爆炸卡顿。",
      category: "安全防护",
      defaultEnabled: true,
    },
    {
      id: "notification-center",
      name: "通知管理与历史",
      desc: "按通知来源和级别控制站内提示、提示音及桌面通知，并保留最近通知历史供随时查看。",
      category: "偏好记忆",
      defaultEnabled: true,
    },
    {
      id: "obsidian-markdown-viewer",
      name: "Obsidian 笔记与 Markdown 预览增强",
      desc: "打通群晖 NAS 与外部知识库路径读取权限，解决右侧面板 Access denied 问题；打开 Markdown 文件时默认呈现格式化预览，并提供便捷的源码/预览切换开关。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "excel-sheet-preview",
      name: "Excel 表格在线预览",
      desc: "在右侧文件面板中直接交互式预览 Excel（.xlsx / .xls / .csv）工作簿，支持多工作表标签切换、冻结表头、行列标尺与单元格搜索。",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "workspace-picker-hover",
      name: "工作区菜单悬停高亮",
      desc: "为侧边栏工作区/项目下拉菜单中的所有选项（历史路径、使用默认目录、自定义路径）添加平滑悬停与点击交互反馈，防止视觉上产生卡顿感。",
      category: "交互增强",
      defaultEnabled: true,
    },
    {
      id: "session-batch-actions",
      name: "会话批量管理与删除",
      desc: "支持在左侧会话列表进行鼠标多选、Shift 范围连续选择、全选并一键批量彻底删除会话。",
      category: "快捷操作",
      defaultEnabled: true,
    },
    {
      id: "pi-agent-update-notice",
      name: "Pi Agent 更新提示",
      desc: "实时检测上游官方 Pi Coding Agent (https://github.com/earendil-works/pi) 的版本发布。当有新版本时，在新建会话页面与设置面板中以轻量徽章形式醒目提示，并提供直达 Release 链接。",
      category: "运行监控",
      defaultEnabled: true,
    },
    {
      id: "pi-web-plus-branding",
      name: "Pi Web Plus 品牌装饰",
      desc: "控制侧边栏与界面的附加紧凑头距、字体和间距等品牌装饰样式；原生「π+ Pi Web Plus」自有基础品牌标识始终保持生效。",
      version: "1.0.0",
      category: "显示增强",
      defaultEnabled: true,
    },
    {
      id: "collapsed-sidebar-session-title",
      name: "收起列表底栏会话标题",
      desc: "当会话列表侧边栏收起时，在输入框左下方状态条显示当前会话标题矩形胶囊背景，点击可快速唤出侧边栏。",
      category: "显示增强",
      defaultEnabled: true,
      builtin: true,
    },
  ];

  const ENHANCEMENT_SUITE_VERSION = window.__PI_WEB_STANDALONE_VERSION__ || "1.0.5";
  const ENHANCEMENT_SETTINGS_SCHEMA_VERSION = 1;
  const ENHANCEMENT_SETTINGS_STORAGE_KEY = "pi-enh-settings-v1";
  const ENHANCEMENT_PLUGIN_SETTINGS = {
    "minimap-full-nav": {
      initialTurns: { type: "number", defaultValue: 5, min: 1, max: 50, legacyKey: "pi-enh-minimap-initial-turns" },
      stepTurns: { type: "number", defaultValue: 5, min: 1, max: 50, legacyKey: "pi-enh-minimap-step-turns" },
    },
    "session-pin-archive": {
      retentionDays: { type: "select", defaultValue: 60, options: [7, 30, 60, 90, 180, 0], legacyKey: "pi-enh-archive-retention-days" },
      autoRestoreOnPrompt: { type: "select", defaultValue: 1, options: [1, 0], legacyKey: "pi-enh-archive-auto-restore-on-prompt" },
    },
    "session-memory-cache": {
      maxSessions: { type: "range", defaultValue: 50, min: 15, max: 100, step: 5, legacyKey: "pi-enh-session-cache-max-sessions" },
      maxSessionsMobile: { type: "range", defaultValue: 15, min: 5, max: 30, step: 5, legacyKey: "pi-enh-session-cache-max-sessions-mobile" },
    },
    "mobile-swipe-drawer": {
      swipeDistance: { type: "range", defaultValue: 30, min: 10, max: 120, step: 5, legacyKey: "pi-enh-swipe-distance" },
    },
    "mobile-enter-newline": {
      deviceMode: { type: "select", defaultValue: "auto", options: ["auto", "desktop", "mobile"], legacyKey: "pi-enh-mobile-enter-device-mode" },
    },
    "codex-composer-layout": {
      maxRows: { type: "range", defaultValue: 4, min: 2, max: 16, step: 1, legacyKey: "pi-enh-composer-max-rows" },
    },
  };
  const ENHANCEMENT_MODULES = [
    { id: "task-insights", name: "任务运行信息", desc: "集中管理任务耗时、速度和回合用量信息。", category: "运行监控", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["model-generation-speed", "turn-duration", "turn-number-indicator", "live-stopwatch", "turn-usage-total", "usage-cost-dashboard", "pi-agent-update-notice"] },
    { id: "conversation-navigation", name: "对话阅读与导航", desc: "管理过程折叠、工具卡片布局、滚动稳定、会话导航和回到底部工具。", category: "交互增强", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["user-message-reconcile", "task-tool-auto-collapse", "tool-card-layout-stability", "subagent-dispatch-cards", "history-scroll-stability", "session-scroll-restore", "session-virtual-scroll", "compaction-auto-collapse", "pi-mail-auto-collapse", "chat-scrollbar", "native-message-font", "minimap-full-nav", "scroll-to-bottom", "image-dblclick-preview"] },
    { id: "subagent-dispatch", name: "子 Agent 调度", desc: "管理全部子任务统一使用的服务端模型；实际模型由服务端动态读取。", category: "偏好记忆", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["subagent-model-override"] },
    { id: "selection-context", name: "划选引用与上下文", desc: "管理文本划选引用、注释与发送上下文。", category: "交互增强", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["quick-quote"] },
    { id: "session-sidebar", name: "会话列表增强", desc: "管理会话列表的快捷菜单、归档、标签、布局、颜色、快捷入口和搜索。", category: "交互增强", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["context-menu", "session-pin-archive", "session-section-headers", "session-model-label", "session-item-compact", "session-tags", "session-odoo-addons", "session-dblclick-rename", "session-search-shortcut", "session-search-project-folding", "session-batch-actions", "settings-tab-shortcuts", "mobile-swipe-drawer", "collapsed-sidebar-session-title"] },
    { id: "composer-workflow", name: "输入与附件增强", desc: "管理编辑器快捷操作、草稿、附件和移动端输入保护。", category: "交互增强", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["stop-fast-response", "quick-action-buttons", "empty-send-continue", "composer-draft-cache", "composer-file-paste", "composer-image-zoom", "mobile-enter-newline", "composer-clean-placeholder", "codex-composer-layout", "composer-model-reasoning-pill", "composer-queue-panel", "running-model-switch", "composer-markdown-format", "composer-format-toggle", "composer-compact-button", "composer-tool-preset", "composer-modes", "at-mention-plugins"] },
    { id: "ask-user-experience", name: "ask_user 交互", desc: "管理网页原生问答选择器与批量原型预览。", category: "交互增强", version: "1.1.1", defaultEnabled: true,
      builtin: true, features: ["ask-user-web-native", "ask-user-batch-prototype"] },
    { id: "background-attention", name: "后台会话提醒", desc: "管理跨项目状态、提示音与桌面通知。", category: "运行监控", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["project-status-indicator", "session-attention-sound", "session-attention-desktop"] },
    { id: "notification-management", name: "通知管理", desc: "管理所有站内通知、网页操作提示、提示音与桌面提醒，并查看通知历史。", category: "偏好记忆", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["notification-center"] },
    { id: "safety-performance", name: "安全与性能保护", desc: "管理误触保护、模型警告可见性和代码块扫描保护。", category: "安全防护", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["model-scope-warning", "esc-guard", "code-block-scan-guard", "streaming-thinking-guard", "client-crash-diagnostics"] },
    { id: "local-workspace", name: "本地工作区工具", desc: "管理本地路径直达和会话缓存。", category: "快捷操作", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["local-path-launcher", "obsidian-markdown-viewer", "excel-sheet-preview", "session-memory-cache", "session-history-integrity", "session-history-order-guard", "cross-device-session-sync", "session-panel-binding", "file-panel-overlay-guard", "general-settings-dashboard", "workspace-picker-hover", "pi-web-plus-branding"] },
    { id: "preference-memory", name: "偏好记忆", desc: "管理思考深度的跨会话记忆与浏览器增强设置归档。", category: "偏好记忆", version: "1.0.0", defaultEnabled: true,
      builtin: true, features: ["thinking-persistence", "enhancement-settings-archive"] },
  ];
  const ENHANCEMENT_MODULE_SETTINGS = {
    "safety-performance": [
      { kind: "action", action: "download-crash-diagnostics", label: "导出客户端异常记录（仅本地）" },
    ],
    "subagent-dispatch": [
      { kind: "subagent-model", featureId: "subagent-model-override", key: "subagentModel", label: "子任务模型", description: "覆盖 worker、scout 等所有 profile 自带的模型；单次 Agent 调用显式传入 model 时仍优先。" },
    ],
    "composer-workflow": [
      { kind: "setting", featureId: "codex-composer-layout", key: "maxRows", label: "输入框默认自适应行数", unit: "行" },
      { kind: "setting", featureId: "mobile-enter-newline", key: "deviceMode", label: "回车设备模式" },
    ],
    "conversation-navigation": [
      { kind: "setting", featureId: "minimap-full-nav", key: "initialTurns", label: "初始显示", unit: "轮" },
      { kind: "setting", featureId: "minimap-full-nav", key: "stepTurns", label: "每次加载", unit: "轮" },
    ],
    "session-sidebar": [
      { kind: "setting", featureId: "session-pin-archive", key: "retentionDays", label: "归档保留期限", unit: "天" },
      { kind: "setting", featureId: "session-pin-archive", key: "autoRestoreOnPrompt", label: "新任务自动唤醒会话" },
      { kind: "setting", featureId: "mobile-swipe-drawer", key: "swipeDistance", label: "触发滑动距离", unit: "px" },
      { kind: "action", action: "sync-pinned-manifest", label: "重新读取统一置顶配置（自动刷新页面）" },
    ],
    "background-attention": [
      { kind: "action", action: "request-desktop-notification", label: "手动授权浏览器通知" },
    ],
    "local-workspace": [
      { kind: "setting", featureId: "session-memory-cache", key: "maxSessions", label: "内存缓存上限", unit: "个会话" },
      { kind: "action", action: "clear-session-cache", label: "清空会话缓存" },
    ],
  };
  for (const module of ENHANCEMENT_MODULES) module.settings = ENHANCEMENT_MODULE_SETTINGS[module.id] || [];
  let initialRawEnhancementStorage = null;
  let initialParsedEnhancementConfig = null;
  let hasStoredEnhancementConfigInitially = false;
  try {
    if (typeof localStorage !== "undefined" && localStorage) {
      initialRawEnhancementStorage = localStorage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY);
      if (initialRawEnhancementStorage) {
        hasStoredEnhancementConfigInitially = true;
        try {
          initialParsedEnhancementConfig = JSON.parse(initialRawEnhancementStorage);
        } catch (e) {}
      }
    }
  } catch (e) {}

  let enhancementConfig = null;

  function readEnhancementStorage(key) {
    try {
      if (typeof localStorage !== "undefined") {
        if (typeof localStorage.getItem === "function") return localStorage.getItem(key);
        if (typeof localStorage === "object" && localStorage !== null && key in localStorage) return localStorage[key];
      }
      return null;
    } catch (e) { return null; }
  }

  function writeEnhancementConfig() {
    let prevRaw = null;
    try {
      if (typeof localStorage !== "undefined" && localStorage) {
        prevRaw = localStorage.getItem(ENHANCEMENT_SETTINGS_STORAGE_KEY);
      }
    } catch (e) {}

    try {
      localStorage.setItem(ENHANCEMENT_SETTINGS_STORAGE_KEY, JSON.stringify(enhancementConfig));
    } catch (e) {}

    const nextRaw = JSON.stringify(enhancementConfig);
    if (hasStoredEnhancementConfigInitially && prevRaw !== nextRaw) {
      if (typeof queuePreferencesSnapshotIfNeeded === "function") {
        queuePreferencesSnapshotIfNeeded();
      }
    }
  }

  function getPluginSettingDefinition(featureId, key) {
    return ENHANCEMENT_PLUGIN_SETTINGS[featureId]?.[key] || null;
  }

  function normalizePluginSetting(definition, value) {
    if (!definition) return undefined;
    if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return definition.defaultValue;
    if (definition.type === "number" || definition.type === "range") {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return definition.defaultValue;
      const clamped = Math.min(definition.max, Math.max(definition.min, Math.round(numeric)));
      if (definition.step && definition.step > 1) {
        return Math.round(clamped / definition.step) * definition.step;
      }
      return clamped;
    }
    if (definition.type === "select") {
      const numeric = Number(value);
      return definition.options.includes(numeric) ? numeric : definition.defaultValue;
    }
    return value === undefined ? definition.defaultValue : value;
  }

  function createDefaultEnhancementConfig(includeLegacyPreferences) {
    const config = {
      schemaVersion: ENHANCEMENT_SETTINGS_SCHEMA_VERSION,
      suiteVersion: ENHANCEMENT_SUITE_VERSION,
      modules: {},
      features: {},
      settings: {},
    };
    for (const module of ENHANCEMENT_MODULES) {
      config.modules[module.id] = { enabled: module.defaultEnabled };
    }
    for (const plugin of ENHANCEMENT_PLUGINS) {
      const legacyValue = includeLegacyPreferences ? readEnhancementStorage(`pi-enh-plugin-${plugin.id}`) : null;
      config.features[plugin.id] = { enabled: legacyValue === null ? plugin.defaultEnabled : legacyValue === "true" };
    }
    for (const [featureId, definitions] of Object.entries(ENHANCEMENT_PLUGIN_SETTINGS)) {
      config.settings[featureId] = {};
      for (const [key, definition] of Object.entries(definitions)) {
        const legacyValue = includeLegacyPreferences && definition.legacyKey ? readEnhancementStorage(definition.legacyKey) : null;
        config.settings[featureId][key] = normalizePluginSetting(definition, legacyValue === null ? definition.defaultValue : legacyValue);
      }
    }
    return config;
  }

  function normalizeEnhancementConfig(raw) {
    const config = createDefaultEnhancementConfig(false);
    if (!raw || typeof raw !== "object") return config;

    // 保全异构/未知 schema 原始配置
    if (raw.schemaVersion !== ENHANCEMENT_SETTINGS_SCHEMA_VERSION) {
      config._unsupportedSchemaVersion = raw.schemaVersion;
      config._rawUnsupportedConfig = raw;
    }

    // 保全未知 modules
    if (raw.modules && typeof raw.modules === "object" && !Array.isArray(raw.modules)) {
      for (const [k, v] of Object.entries(raw.modules)) {
        if (!config.modules[k]) config.modules[k] = typeof v === "object" && v ? { ...v } : v;
      }
    }
    for (const module of ENHANCEMENT_MODULES) {
      const enabled = raw.modules?.[module.id]?.enabled;
      if (typeof enabled === "boolean") config.modules[module.id].enabled = enabled;
    }

    // 保全未知 features
    if (raw.features && typeof raw.features === "object" && !Array.isArray(raw.features)) {
      for (const [k, v] of Object.entries(raw.features)) {
        if (!config.features[k]) config.features[k] = typeof v === "object" && v ? { ...v } : v;
      }
    }
    for (const plugin of ENHANCEMENT_PLUGINS) {
      const enabled = raw.features?.[plugin.id]?.enabled;
      if (typeof enabled === "boolean") config.features[plugin.id].enabled = enabled;
    }

    // 保全未知 settings
    if (raw.settings && typeof raw.settings === "object" && !Array.isArray(raw.settings)) {
      for (const [featId, sMap] of Object.entries(raw.settings)) {
        if (!config.settings[featId]) {
          config.settings[featId] = typeof sMap === "object" && sMap ? { ...sMap } : sMap;
        } else if (typeof sMap === "object" && sMap && !Array.isArray(sMap)) {
          for (const [k, v] of Object.entries(sMap)) {
            if (config.settings[featId][k] === undefined) {
              config.settings[featId][k] = v;
            }
          }
        }
      }
    }
    for (const [featureId, definitions] of Object.entries(ENHANCEMENT_PLUGIN_SETTINGS)) {
      if (!config.settings[featureId]) config.settings[featureId] = {};
      for (const [key, definition] of Object.entries(definitions)) {
        config.settings[featureId][key] = normalizePluginSetting(definition, raw.settings?.[featureId]?.[key]);
      }
    }

    // 保全顶层未知属性
    for (const [k, v] of Object.entries(raw)) {
      if (!(k in config) && k !== "schemaVersion" && k !== "modules" && k !== "features" && k !== "settings") {
        config[k] = v;
      }
    }

    return config;
  }

  function getEnhancementConfig() {
    if (enhancementConfig) return enhancementConfig;
    const stored = readEnhancementStorage(ENHANCEMENT_SETTINGS_STORAGE_KEY);
    let parsed = null;
    if (stored) {
      hasStoredEnhancementConfigInitially = true;
      try { parsed = JSON.parse(stored); } catch (e) {}
    }
    if (parsed) {
      enhancementConfig = normalizeEnhancementConfig(parsed);
      // 只读获取已有配置时绝不自动 writeEnhancementConfig() 覆盖原始 storage，杜绝默默丢弃未知字段
    } else {
      // Reading defaults (or malformed saved JSON) must not overwrite user storage.
      enhancementConfig = createDefaultEnhancementConfig(true);
    }
    return enhancementConfig;
  }

  function getPluginSetting(featureId, key) {
    const definition = getPluginSettingDefinition(featureId, key);
    if (!definition) return undefined;
    return getEnhancementConfig().settings[featureId]?.[key] ?? definition.defaultValue;
  }

  function setPluginSetting(featureId, key, value) {
    const definition = getPluginSettingDefinition(featureId, key);
    if (!definition) return undefined;
    const normalized = normalizePluginSetting(definition, value);
    hasStoredEnhancementConfigInitially = true;
    const config = getEnhancementConfig();
    config.settings[featureId] ||= {};
    config.settings[featureId][key] = normalized;
    config.suiteVersion = ENHANCEMENT_SUITE_VERSION;
    if (definition.legacyKey) {
      try { localStorage.setItem(definition.legacyKey, String(normalized)); } catch (e) {}
    }
    writeEnhancementConfig();
    if (featureId === "minimap-full-nav") {
      if (key === "initialTurns") minimapHistoryDisplayState.clear();
      syncMinimapEnhancements();
    } else if (featureId === "session-memory-cache" && key === "maxSessions") {
      window.__PI_ENH_ENFORCE_CACHE_LRU__?.();
    }
    syncEnhancementPanelControls();
    return normalized;
  }

  function getEnhancementModule(moduleId) {
    return ENHANCEMENT_MODULES.find((module) => module.id === moduleId) || null;
  }

  function getModuleForPlugin(featureId) {
    return ENHANCEMENT_MODULES.find((module) => module.features.includes(featureId)) || null;
  }

  function isModuleEnabled(moduleId) {
    const module = getEnhancementModule(moduleId);
    if (!module) return true;
    const enabled = getEnhancementConfig().modules[moduleId]?.enabled;
    return typeof enabled === "boolean" ? enabled : module.defaultEnabled;
  }

  function setModuleEnabled(moduleId, enabled) {
    const module = getEnhancementModule(moduleId);
    if (!module) return;
    const previous = new Map(module.features.map(id => [id, isPluginEnabled(id)]));
    hasStoredEnhancementConfigInitially = true;
    const config = getEnhancementConfig();
    config.modules[moduleId] ||= {};
    config.modules[moduleId].enabled = Boolean(enabled);
    config.suiteVersion = ENHANCEMENT_SUITE_VERSION;
    writeEnhancementConfig();
    for (const featureId of module.features) {
      const next = isPluginEnabled(featureId);
      if (next !== previous.get(featureId)) onPluginStateChanged(featureId, next);
    }
    syncEnhancementPanelControls();
  }

  function isPluginSelected(id) {
    return getEnhancementConfig().features[id]?.enabled === true;
  }

  function getModuleState(moduleId) {
    const module = getEnhancementModule(moduleId);
    if (!module) return null;
    const selected = module.features.filter(isPluginSelected).length;
    const active = isModuleEnabled(moduleId) ? selected : 0;
    const total = module.features.length;
    const state = active === 0 ? "off" : active === total ? "on" : "partial";
    return { state, active, selected, total };
  }

  function toggleModuleFromPanel(moduleId) {
    const module = getEnhancementModule(moduleId);
    const state = getModuleState(moduleId);
    if (!module || !state) return;
    if (state.active > 0) { setModuleEnabled(moduleId, false); return; }
    // All children explicitly off: enable only safe defaults, never opt-in previews/permissions.
    if (state.selected === 0) {
      for (const id of module.features) {
        const plugin = ENHANCEMENT_PLUGINS.find(p => p.id === id);
        if (plugin?.defaultEnabled) setPluginEnabled(id, true);
      }
    }
    setModuleEnabled(moduleId, true);
  }

  function resetEnhancementSettings() {
    hasStoredEnhancementConfigInitially = true;
    const previous = new Map(ENHANCEMENT_PLUGINS.map(p => [p.id, isPluginEnabled(p.id)]));
    const defaults = createDefaultEnhancementConfig(false);
    Object.assign(getEnhancementConfig(), defaults);
    writeEnhancementConfig();
    for (const plugin of ENHANCEMENT_PLUGINS) {
      try { localStorage.setItem(`pi-enh-plugin-${plugin.id}`, String(plugin.defaultEnabled)); } catch (e) {}
      const next = isPluginEnabled(plugin.id);
      if (next !== previous.get(plugin.id)) onPluginStateChanged(plugin.id, next);
    }
    for (const [id, definitions] of Object.entries(ENHANCEMENT_PLUGIN_SETTINGS)) {
      for (const [key, definition] of Object.entries(definitions)) setPluginSetting(id, key, definition.defaultValue);
    }
    try { localStorage.removeItem(SHORTCUT_TIP_STORAGE_KEY); } catch (e) {}
    syncEnhancementPanelControls();
  }

  function isPluginEnabled(id) {
    const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === id);
    if (!plugin) return true;
    if (plugin.builtin) return true;
    const module = getModuleForPlugin(id);
    if (module && !isModuleEnabled(module.id)) return false;
    const enabled = getEnhancementConfig().features[id]?.enabled;
    return typeof enabled === "boolean" ? enabled : plugin.defaultEnabled;
  }

  function setPluginEnabled(id, enabled) {
    const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === id);
    if (!plugin) return;
    const previous = isPluginEnabled(id);
    hasStoredEnhancementConfigInitially = true;
    const config = getEnhancementConfig();
    config.features[id] ||= {};
    config.features[id].enabled = Boolean(enabled);
    config.suiteVersion = ENHANCEMENT_SUITE_VERSION;
    try { localStorage.setItem(`pi-enh-plugin-${id}`, enabled ? "true" : "false"); } catch (e) {}
    writeEnhancementConfig();
    const next = isPluginEnabled(id);
    if (next !== previous) onPluginStateChanged(id, next);
    syncEnhancementPanelControls();
    if (typeof window !== "undefined" && window.__PI_WEB_SETTINGS_NATIVE__ && typeof window.__PI_WEB_SETTINGS_NATIVE__.notifyPreferencesChanged === "function") {
      try {
        window.__PI_WEB_SETTINGS_NATIVE__.notifyPreferencesChanged();
      } catch (e) {}
    }
  }

  function onPluginStateChanged(id, enabled) {
    if (["stop-fast-response", "turn-number-indicator", "ask-user-web-native", "codex-composer-layout", "composer-model-reasoning-pill", "composer-modes"].includes(id)) {
      window.dispatchEvent(new Event("pi-native-composer-preferences-change"));
    } else if (id === "excel-sheet-preview") {
      window.dispatchEvent(new CustomEvent("pi:excel-sheet-preview-preferences-change", { detail: { enabled } }));
    }
    getSidebarMetadataEngine()?.runPluginStateChanged?.(id, enabled, {
      isPluginEnabled, syncBottomShortcutsBar, applyNotificationVisibility, initNotificationCapture, syncModelScopeWarnings,
      syncAllDurationBadges, syncAllModelSpeedBadges, syncToolCardLayoutStability, syncSubagentDispatchCards,
      syncTaskToolCollapseActiveState, syncAllTaskToolAutoCollapse, removeOrphanProcessBars, syncHistoryScrollStability,
      cleanupHistoryScrollStability, syncSessionScrollTracking, syncSessionVirtualScroll, syncWorkspacePickerHover,
      syncCompactionActiveState, syncCompactionCards, removeCompactionEnhancements, hideUsageTooltip, syncAllUsageBadges,
      setProjectStatusMonitoring, removeProjectStatusIndicators, syncProjectStatusIndicators, disposeApprovalSound,
      unlockApprovalSound, disposeDesktopAttention, removeQuickActionButtons, syncQuickActionButtons, syncScrollbarPlugin,
      syncNativeMessageFont, syncMinimapEnhancements,
      removeLocalPathLauncher, syncLocalPathLauncher, clearSessionCaches, syncCrossDeviceSessionSync,
      clearHistorySyncWarning, clearSessionHistoryOrderState, startCodeBlockScanGuard, stopCodeBlockScanGuard,
      syncStreamingThinkingGuard, removeSessionSectionHeaders, reconcileUnreadSessions, syncManifestPinnedEntries,
      syncManifestArchivedEntries, syncSessionSectionHeaders, requestSessionListRefresh, stopSessionModelRequests,
      removeSessionItemCompact, syncSessionItemCompact, removeSessionColorEffects, syncSessionColorEffects,
      closeSessionTagsPopover, syncSessionTags, stopComposerDraftCache, restoreComposerDraftIfNeeded,
      removeComposerFilePaste, syncComposerFilePaste, removeComposerImageZoom, syncComposerImageZoom,
      removeComposerCleanPlaceholder, syncComposerCleanPlaceholder, syncComposerQueuePanel, removeComposerQueuePanel,
      syncComposerMarkdownFormat, syncComposerToolButtons, restoreRunningModelSwitch, syncRunningModelSwitch,
      removeComposerMarkdownFormat, handleComposerModesDisabled, syncComposerModes, syncAtMentionPluginsPluginState,
      removeImageDblClickPreview, syncImageDblClickPreview, setSessionBatchMode, removeAnnotationUi,
      cancelActiveScrollRestore: typeof cancelActiveScrollRestore === "function" ? cancelActiveScrollRestore : undefined,
      syncPiMailActiveState: typeof syncPiMailActiveState === "function" ? syncPiMailActiveState : undefined,
      syncPiMailCards: typeof syncPiMailCards === "function" ? syncPiMailCards : undefined,
      removePiMailEnhancements: typeof removePiMailEnhancements === "function" ? removePiMailEnhancements : undefined,
      cancelQuickQuoteIfInFlight: () => { if (composerSubmissionInFlight?.snapshot) cancelComposerNativeSubmission(); },
      hideQuoteBar: typeof hideQuoteBar === "function" ? hideQuoteBar : undefined,
      syncAnnotationComposer: typeof syncAnnotationComposer === "function" ? syncAnnotationComposer : undefined,
      closeMenu: typeof closeMenu === "function" ? closeMenu : undefined,
      removeScrollBottomButton: typeof removeScrollBottomButton === "function" ? removeScrollBottomButton : undefined,
      syncScrollBottomButton: typeof syncScrollBottomButton === "function" ? syncScrollBottomButton : undefined,
      clearDomSessionSnapshots: typeof clearDomSessionSnapshots === "function" ? clearDomSessionSnapshots : undefined,
      refreshSessionOdooAddonsManifest: typeof refreshSessionOdooAddonsManifest === "function" ? refreshSessionOdooAddonsManifest : undefined,
      queuePreferencesSnapshotIfNeeded: typeof queuePreferencesSnapshotIfNeeded === "function" ? queuePreferencesSnapshotIfNeeded : undefined,
      markHasStoredEnhancementConfigInitially: () => { hasStoredEnhancementConfigInitially = true; },
      onQuickActionsEnabledChange: (val) => {
        quickActionsDraftConfig = { ...quickActionsDraftConfig, enabled: val };
        quickActionsDraftGeneration += 1;
        if (["dirty", "error"].includes(quickActionsSyncStatus)) persistQuickActionsDraft();
        if (window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) setQuickActionsConfig({ ...quickActionsConfig, enabled: val }, "test");
        else void saveQuickActionsConfig({ ...quickActionsConfig, enabled: val });
      },
    });
  }
  const MODEL_SCOPE_WARNING_MARKER = "data-pi-enh-model-scope-warning";
  const MODEL_SCOPE_WARNING_ORIGINAL_DISPLAY = "data-pi-enh-model-scope-warning-display";
  const MODEL_SCOPE_WARNING_ICON_SELECTOR = ".pi-enh-model-scope-warning-icon";
  function getSidebarMetadataEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_SIDEBAR_METADATA_ENGINE__ : null;
  }
  /* @pi-chunk:secondary-ui:start */
  function clearModelScopeWarningVisibility() {
    getSidebarMetadataEngine()?.clearModelScopeWarningVisibility?.();
  }
  function syncModelScopeWarnings() {
    getSidebarMetadataEngine()?.syncModelScopeWarnings?.({ isPluginEnabled });
  }
  /* @pi-chunk:secondary-ui:end */
  window.__PI_ENH_SYNC_MODEL_SCOPE_WARNINGS__ = syncModelScopeWarnings;
  window.__PI_ENH_PLUGINS__ = ENHANCEMENT_PLUGINS;
  window.__PI_ENH_MODULES__ = ENHANCEMENT_MODULES;
  window.__PI_ENH_SUITE_VERSION__ = ENHANCEMENT_SUITE_VERSION;
  window.__PI_ENH_IS_MODULE_ENABLED__ = isModuleEnabled;
  window.__PI_ENH_SET_MODULE__ = setModuleEnabled;
  window.__PI_ENH_GET_MODULE_STATE__ = getModuleState;
  window.__PI_ENH_RESET_SETTINGS__ = resetEnhancementSettings;
  window.__PI_ENH_CRASH_DIAGNOSTICS__?.setEnabled(isPluginEnabled("client-crash-diagnostics"));
  window.__PI_ENH_IS_PLUGIN_ENABLED__ = isPluginEnabled;
  window.dispatchEvent(new Event("pi:compaction-preferences-change"));
  window.dispatchEvent(new Event("pi:composer-image-zoom-preferences-change"));
  window.dispatchEvent(new CustomEvent("pi:thinking-persistence-change", { detail: { enabled: isPluginEnabled("thinking-persistence") } }));
  window.dispatchEvent(new CustomEvent("pi:composer-file-paste-preferences-change", {
    detail: { enabled: isPluginEnabled("composer-file-paste") },
  }));
  window.__PI_ENH_SET_PLUGIN__ = setPluginEnabled;
  window.__PI_ENH_GET_PLUGIN_SETTING__ = getPluginSetting;
  window.__PI_ENH_SET_PLUGIN_SETTING__ = setPluginSetting;
  window.__PI_ENH_CONFIG__ = getEnhancementConfig();

  // ==========================================
  // 用户消息状态对齐与大图去重 (User Message Reconcile)
  // ==========================================

  function reconcileUserMessage(prevMessages, serverMsg, options = {}) {
    const fallback = typeof options.fallback === "function"
      ? options.fallback
      : () => [...(Array.isArray(prevMessages) ? prevMessages : []), serverMsg];
    if (!isPluginEnabled("user-message-reconcile")) return fallback();
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_USER_RECONCILE__ : null;
    if (bridge && typeof bridge.reconcileUserMessage === "function") {
      return bridge.reconcileUserMessage(prevMessages, serverMsg, options);
    }
    if (!Array.isArray(prevMessages) || prevMessages.length === 0) return [serverMsg];
    return fallback();
  }
  window.__PI_ENH_RECONCILE_USER_MESSAGE__ = reconcileUserMessage;

  // ==========================================
  // 0.1 Codex-style Session Pin & Archive (会话置顶与归档状态)
  // ==========================================
  const PINNED_SESSION_STORAGE_KEY = "pi-enh-session-pinned";
  const ARCHIVED_SESSION_STORAGE_KEY = "pi-enh-session-archived";
  const RECENTLY_RESTORED_ARCHIVED_KEY = "pi-enh-recently-restored-archived-v1";

  function getRecentlyRestoredArchivedIds() { return getSidebarMetadataEngine()?.getRecentlyRestoredArchivedIds?.() || new Set(); }
  function markSessionAsRecentlyRestored(sessionId) { getSidebarMetadataEngine()?.markSessionAsRecentlyRestored?.(sessionId); }
  function unmarkSessionAsRecentlyRestored(sessionId) { getSidebarMetadataEngine()?.unmarkSessionAsRecentlyRestored?.(sessionId); }
  function isSessionRecentlyArchived(sessionId) { return Boolean(getSidebarMetadataEngine()?.isSessionRecentlyArchived?.(sessionId)); }
  function markSessionAsRecentlyArchived(sessionId) { getSidebarMetadataEngine()?.markSessionAsRecentlyArchived?.(sessionId); }
  function unmarkSessionAsRecentlyArchived(sessionId) { getSidebarMetadataEngine()?.unmarkSessionAsRecentlyArchived?.(sessionId); }
  // Initialise deletion state before publishing the model store: subscribers can
  // synchronously request metadata from the store-ready event.
  const pendingDeletedSessionIds = window.__PI_ENH_PENDING_DELETED_SESSION_IDS__ instanceof Set
    ? window.__PI_ENH_PENDING_DELETED_SESSION_IDS__
    : new Set();
  window.__PI_ENH_PENDING_DELETED_SESSION_IDS__ = pendingDeletedSessionIds;
  const confirmedDeletedSessionIds = window.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__ instanceof Map
    ? window.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__
    : new Map();
  window.__PI_ENH_CONFIRMED_DELETED_SESSION_IDS__ = confirmedDeletedSessionIds;

  const SESSION_MODEL_STORAGE_KEY = "pi-enh-session-model-meta-v1";
  const knownSessionTitles = new Map();
  const knownSessionsMap = new Map();
  const SESSION_MODEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
  const sessionModelMetadata = new Map();
  const sessionModelRequests = new Set();
  const sessionModelControllers = new Map();
  const sessionModelRevisions = new Map();
  const pendingModelMetadataQueue = [];
  let activeModelMetadataWorkers = 0;

  function isDraftSessionModelId(sessionId) {
    return typeof sessionId === "string" && sessionId.startsWith("new:");
  }

  function loadPersistedSessionModelMetadata() {
    try {
      const raw = localStorage.getItem(SESSION_MODEL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return;
      for (const [sId, item] of Object.entries(parsed)) {
        if (!sId || isDraftSessionModelId(sId) || !item || typeof item !== "object" || typeof item.modelId !== "string" || !item.modelId) continue;
        const updatedAt = Number(item.updatedAt) || 0;
        sessionModelMetadata.set(sId, {
          provider: typeof item.provider === "string" ? item.provider : "",
          modelId: item.modelId,
          thinkingLevel: typeof item.thinkingLevel === "string" ? item.thinkingLevel : "off",
          expiresAt: updatedAt + SESSION_MODEL_CACHE_TTL_MS,
          updatedAt,
        });
      }
    } catch (e) {}
  }
  loadPersistedSessionModelMetadata();

  function persistSessionModelMetadata() {
    try {
      const validEntries = [];
      for (const [sId, meta] of sessionModelMetadata.entries()) {
        if (!sId || isDraftSessionModelId(sId) || !meta?.modelId) continue;
        validEntries.push({
          id: sId,
          provider: meta.provider || "",
          modelId: meta.modelId || "",
          thinkingLevel: meta.thinkingLevel || "off",
          updatedAt: meta.updatedAt || Date.now(),
        });
      }
      validEntries.sort((a, b) => b.updatedAt - a.updatedAt);
      const trimmed = validEntries.slice(0, 200);
      const toStore = {};
      for (const item of trimmed) {
        toStore[item.id] = {
          provider: item.provider,
          modelId: item.modelId,
          thinkingLevel: item.thinkingLevel,
          updatedAt: item.updatedAt,
        };
      }
      localStorage.setItem(SESSION_MODEL_STORAGE_KEY, JSON.stringify(toStore));
    } catch (e) {}
  }

  function recordSessionModelMetadataFromPayload(sessionId, payload) {
    if (!sessionId || isDraftSessionModelId(sessionId) || typeof payload?.context?.model?.modelId !== "string" || !payload.context.model.modelId || !isPluginEnabled("session-model-label")) return;
    const m = payload.context.model;
    const now = Date.now();
    sessionModelMetadata.set(sessionId, {
      provider: typeof m.provider === "string" ? m.provider : "",
      modelId: m.modelId,
      thinkingLevel: typeof payload.context.thinkingLevel === "string" ? payload.context.thinkingLevel : "off",
      expiresAt: now + SESSION_MODEL_CACHE_TTL_MS,
      updatedAt: now,
    });
    sessionModelRevisions.set(sessionId, (sessionModelRevisions.get(sessionId) || 0) + 1);
    persistSessionModelMetadata();
    publishSessionModelMetadata(sessionId);
  }

  function publishSessionModelMetadata(sessionId) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("pi:session-model-metadata-change", { detail: { sessionId } }));
    }
  }

  function findSessionMessageCountElement(row) {
    if (!row?.querySelectorAll) return null;
    const elements = Array.from(row.querySelectorAll("*"));
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      const text = elements[index].textContent || "";
      if (/^\s*[\d,.]+\s*(?:条消息|messages?|msgs?)\s*$/i.test(text)) {
        const el = elements[index];
        el.classList.add("pi-enh-session-msg-count");
        if (!el.hasAttribute("title") && text.trim()) {
          el.setAttribute("title", text.trim());
        }
        return el;
      }
    }
    return null;
  }

  function removeSessionItemCompact() {
    document.documentElement?.classList?.remove("pi-enh-session-compact-active");
  }

  function syncSessionItemCompact() {
    if (!isPluginEnabled("session-item-compact")) {
      removeSessionItemCompact();
      return;
    }
    document.documentElement?.classList?.add("pi-enh-session-compact-active");

    const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
    document.documentElement?.classList?.toggle("pi-enh-mobile", !!isMobile);

    const rows = document.querySelectorAll(".pi-enh-session-row-host");
    for (const row of rows) {
      if (row.hasAttribute("data-pi-native-session-menu-owner")) continue;
      findSessionMessageCountElement(row);

      const contentHost = row.querySelector("div[style*='flex: 1'], div[style*='flex:1']") || row.firstElementChild;
      if (contentHost && contentHost.children && contentHost.children.length >= 2) {
        const titleDiv = contentHost.children[0];
        const metaDiv = contentHost.children[1];
        if (titleDiv && !titleDiv.classList.contains("pi-enh-session-title")) {
          titleDiv.classList.add("pi-enh-session-title");
        }
        if (metaDiv && !metaDiv.classList.contains("pi-enh-session-meta")) {
          metaDiv.classList.add("pi-enh-session-meta");
        }
        if (metaDiv && metaDiv.firstElementChild && !metaDiv.firstElementChild.classList.contains("pi-enh-session-time")) {
          metaDiv.firstElementChild.classList.add("pi-enh-session-time");
        }
      }
    }
  }

  // Model metadata remains owned by this cache/queue; React owns its row DOM.
  async function fetchSessionModelMetadata(sessionId) {
    if (!sessionId || isDraftSessionModelId(sessionId) || isSessionDeleted(sessionId) || sessionModelRequests.has(sessionId)) return;
    const revision = sessionModelRevisions.get(sessionId) || 0;
    const controller = new AbortController();
    sessionModelRequests.add(sessionId);
    sessionModelControllers.set(sessionId, controller);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?deferThinking=1&deferMedia=1&tail=1`, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (!response?.ok) throw new Error("session metadata unavailable");
      const payload = await response.json();
      if (isDisposed || controller.signal.aborted || !isPluginEnabled("session-model-label") || (sessionModelRevisions.get(sessionId) || 0) !== revision) return;
      const model = payload?.context?.model;
      const now = Date.now();
      sessionModelMetadata.set(sessionId, {
        provider: typeof model?.provider === "string" ? model.provider : "",
        modelId: typeof model?.modelId === "string" ? model.modelId : "",
        thinkingLevel: typeof payload?.context?.thinkingLevel === "string" ? payload.context.thinkingLevel : "off",
        expiresAt: now + SESSION_MODEL_CACHE_TTL_MS,
        updatedAt: now,
      });
      if (model?.modelId) persistSessionModelMetadata();
      publishSessionModelMetadata(sessionId);
    } catch (_) {
      if (isDisposed || controller.signal.aborted || !isPluginEnabled("session-model-label") || (sessionModelRevisions.get(sessionId) || 0) !== revision) return;
      const previous = sessionModelMetadata.get(sessionId);
      const now = Date.now();
      sessionModelMetadata.set(sessionId, {
        provider: previous?.provider || "", modelId: previous?.modelId || "",
        thinkingLevel: previous?.thinkingLevel || "off", expiresAt: now + 5000,
        updatedAt: previous?.updatedAt || now,
      });
      publishSessionModelMetadata(sessionId);
      // Subscribers that remain mounted may request again at the existing 5s backoff;
      // when the row unmounts this notification cannot trigger a fetch.
      addManagedTimeout(() => publishSessionModelMetadata(sessionId), 5000);
    } finally {
      sessionModelRequests.delete(sessionId);
      if (sessionModelControllers.get(sessionId) === controller) sessionModelControllers.delete(sessionId);
      if (controller.signal.aborted && !isDisposed && isPluginEnabled("session-model-label")) publishSessionModelMetadata(sessionId);
    }
  }

  function stopSessionModelRequests() {
    pendingModelMetadataQueue.length = 0;
    for (const controller of sessionModelControllers.values()) controller.abort();
  }

  function enqueueSessionModelMetadata(sessionId) {
    if (!sessionId || isDraftSessionModelId(sessionId) || sessionModelRequests.has(sessionId)) return;
    if (!pendingModelMetadataQueue.includes(sessionId)) pendingModelMetadataQueue.push(sessionId);
    pumpSessionModelMetadataQueue();
  }

  function pumpSessionModelMetadataQueue() {
    if (activeModelMetadataWorkers >= 1 || pendingModelMetadataQueue.length === 0) return;
    activeModelMetadataWorkers++;
    setTimeout(async () => {
      try {
        while (pendingModelMetadataQueue.length > 0 && !isDisposed && isPluginEnabled("session-model-label")) {
          if (typeof inFlightSessionDetailRequests !== "undefined" && inFlightSessionDetailRequests.size > 0) {
            await new Promise((r) => setTimeout(r, 250));
            continue;
          }
          const sid = pendingModelMetadataQueue.shift();
          if (!sid || isSessionDeleted(sid)) continue;
          const existing = sessionModelMetadata.get(sid);
          if (existing && existing.expiresAt > Date.now()) continue;
          await fetchSessionModelMetadata(sid);
          await new Promise((r) => setTimeout(r, 80));
        }
      } finally {
        activeModelMetadataWorkers = Math.max(0, activeModelMetadataWorkers - 1);
      }
    }, 600);
  }

  const sessionModelStore = {
    get: (id) => (!id || isDraftSessionModelId(id) ? null : sessionModelMetadata.get(id) || null),
    request: (id) => {
      if (!id || isDraftSessionModelId(id) || isDisposed || isSessionDeleted(id) || !isPluginEnabled("session-model-label")) return;
      // Codex detail reads can decompress a complete historical rollout. A
      // sidebar label must not start that work for every unopened session;
      // metadata observed while opening a session still populates the cache.
      if (id.startsWith("codex:")) return;
      const item = sessionModelMetadata.get(id);
      if (!item || item.expiresAt <= Date.now()) enqueueSessionModelMetadata(id);
    },
  };
  if (typeof window !== "undefined") {
    window.__PI_ENH_SESSION_MODEL_STORE__ = sessionModelStore;
    window.dispatchEvent(new Event("pi:session-model-store-ready"));
    addManagedListener(window, "storage", (event) => {
      if (event.key !== SESSION_MODEL_STORAGE_KEY || !event.newValue) return;
      try {
        const incoming = JSON.parse(event.newValue);
        for (const [id, item] of Object.entries(incoming || {})) {
          const updatedAt = Number(item?.updatedAt) || 0;
          if (!id || typeof item?.modelId !== "string" || !item.modelId || updatedAt <= (sessionModelMetadata.get(id)?.updatedAt || 0)) continue;
          sessionModelRevisions.set(id, (sessionModelRevisions.get(id) || 0) + 1);
          sessionModelMetadata.set(id, { provider: typeof item.provider === "string" ? item.provider : "", modelId: item.modelId,
            thinkingLevel: typeof item.thinkingLevel === "string" ? item.thinkingLevel : "off", updatedAt, expiresAt: updatedAt + SESSION_MODEL_CACHE_TTL_MS });
          publishSessionModelMetadata(id);
        }
      } catch (_) {}
    });
    activeCleanups.push(() => {
      stopSessionModelRequests();
      if (window.__PI_ENH_SESSION_MODEL_STORE__ === sessionModelStore) delete window.__PI_ENH_SESSION_MODEL_STORE__;
      window.dispatchEvent(new Event("pi:session-model-store-ready"));
    });
  }

  const SESSION_COLOR_STORAGE_KEY = "pi-enh-session-colors-v1";
  const SESSION_COLORS_REVISION_KEY = "pi-enh-session-colors-rev";
  const SESSION_COLOR_PRESETS = [
    { id: "blue", name: "蓝色", value: "#60a5fa" },
    { id: "green", name: "绿色", value: "#34d399" },
    { id: "yellow", name: "黄色", value: "#fbbf24" },
    { id: "orange", name: "橙色", value: "#fb923c" },
    { id: "red", name: "红色", value: "#fb7185" },
    { id: "purple", name: "紫色", value: "#a78bfa" },
  ];
  const SESSION_COLOR_IDS = new Set(SESSION_COLOR_PRESETS.map((preset) => preset.id));

  function getLocalSessionColorsRevision() {
    try {
      return Number(localStorage.getItem(SESSION_COLORS_REVISION_KEY)) || 0;
    } catch (e) {
      return 0;
    }
  }

  function setLocalSessionColorsRevision(rev) {
    try {
      localStorage.setItem(SESSION_COLORS_REVISION_KEY, String(rev));
    } catch (e) {}
  }

  let modelsConfigLock = Promise.resolve();
  function runWithModelsConfigLock(task) {
    const nextLock = modelsConfigLock.then(() => task(), () => task());
    modelsConfigLock = nextLock.catch(() => {});
    return nextLock;
  }

  async function fetchModelsConfigBounded(url, options = {}, timeoutMs = 15000) {
    const engine = getSidebarMetadataEngine();
    if (engine?.fetchModelsConfigBounded) {
      return engine.fetchModelsConfigBounded(url, options, timeoutMs, {
        isDisposed: () => isDisposed,
        getBaseFetch: () => (baseFetch || originalWindowFetch),
      });
    }
    const activeFetch = baseFetch || originalWindowFetch || (typeof window !== "undefined" && window.fetch ? window.fetch : fetch);
    const resp = await activeFetch(url, options);
    const json = (options?.readJson !== false && resp && (resp.ok || resp.status === 200)) ? await resp.json() : null;
    return { resp, json };
  }
  // ==========================================
  // 会话背景颜色与标签持久化纯操作与状态管理 (Session Decorations Safety Engine)
  // ==========================================
  const DECORATION_OP_PREFIX = "pi-enh-decoration-op-v2:";
  const DURABLE_STATE_REVISION_KEY = "pi-enh-durable-state-rev";
  function getDecorationsBridge() {
    return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_DECORATIONS__ : null;
  }
  function getDecorationsEnv() {
    return {
      pendingOperations: pendingDecorationOperations,
      sessionColorIds: SESSION_COLOR_IDS,
      enhancementSettingsStorageKey: ENHANCEMENT_SETTINGS_STORAGE_KEY,
      hasStoredEnhancementConfigInitially: () => hasStoredEnhancementConfigInitially,
      isDisposed: () => isDisposed,
      isPluginEnabled,
      showToast: typeof showToast === "function" ? showToast : undefined,
      readSessionTagsDefinitions,
      writeSessionTagsDefinitions,
      readSessionTagMappings,
      writeSessionTagMappings,
      syncSessionTags,
      replayPendingDecorationOperations,
      readSessionColors,
      writeSessionColors,
      syncSessionColorEffects,
      getLocalSessionColorsRevision,
      setLocalSessionColorsRevision,
      setLocalSessionTagsRevision,
      runWithModelsConfigLock,
      fetchModelsConfigBounded,
      syncDurableState,
    };
  }
  function notifySaveWarning(message = "尚未可靠保存，请勿关闭页面") {
    const b = getDecorationsBridge();
    if (b?.notifySaveWarning) return b.notifySaveWarning(message, typeof showToast === "function" ? showToast : undefined);
    try { console.warn("[pi-enh] " + message); } catch {}
  }
  function resetDurableRetry() { getDecorationsBridge()?.resetDurableRetry?.(); }
  function scheduleDurableStateRetry() { getDecorationsBridge()?.scheduleDurableStateRetry?.(getDecorationsEnv()); }
  function isValidDurablePostResponse(result, sentOpIds) {
    const b = getDecorationsBridge();
    if (b?.isValidDurablePostResponse) return b.isValidDurablePostResponse(result, sentOpIds);
    return Boolean(result && result.ok === true && result.storageVersion === 1 && Number.isInteger(result.revision) && result.revision > 0 && result.state && Array.isArray(result.acknowledgedOpIds));
  }
  function isDurableStateEnabled() {
    return typeof window !== "undefined" && Boolean(window) && window.__PI_ENH_NATIVE_STATE_API__ === true;
  }
  function getDurableStateBaseUrl() { return "/api"; }
  function getDurableStateInstanceParam() {
    try { return window.location?.port === "30142" ? "30142" : "30141"; } catch { return "30141"; }
  }
  function getLocalDurableStateRevision() {
    try { return Number(localStorage.getItem(DURABLE_STATE_REVISION_KEY)) || 0; } catch { return 0; }
  }
  function generateDecorationOpUuid() {
    const b = getDecorationsBridge();
    if (b?.generateDecorationOpUuid) return b.generateDecorationOpUuid();
    try { if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID(); } catch {}
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
  function setLocalDurableStateRevision(rev) {
    try { localStorage.setItem(DURABLE_STATE_REVISION_KEY, String(rev)); } catch {}
  }
  function collectPreferenceSnapshotValues() {
    return getDecorationsBridge()?.collectPreferenceSnapshotValues?.(ENHANCEMENT_SETTINGS_STORAGE_KEY) ?? {};
  }
  function queuePreferencesSnapshotIfNeeded(snapshotValues = null) {
    getDecorationsBridge()?.queuePreferencesSnapshotIfNeeded?.(getDecorationsEnv(), snapshotValues);
  }
  function restorePendingDecorationOperationsFromStorage() {
    getDecorationsBridge()?.restorePendingDecorationOperationsFromStorage?.(getDecorationsEnv());
  }
  function applyDurableStateToLocal(state) {
    getDecorationsBridge()?.applyDurableStateToLocal?.(state, getDecorationsEnv());
  }

  let activeDurableStateSyncPromise = null;
  async function syncDurableState(force = false) {
    if (isDisposed) return Promise.resolve();
    if (activeDurableStateSyncPromise) return activeDurableStateSyncPromise;
    activeDurableStateSyncPromise = (async () => {
      try {
        const isNative = window.__PI_ENH_NATIVE_STATE_API__ === true;
        const endpoint = isNative
          ? `${getDurableStateBaseUrl()}/enhancement-state`
          : `${getDurableStateBaseUrl()}/enhancement-state?instance=${getDurableStateInstanceParam()}`;
        let res, data;
        const initial = isNative ? window.__PI_ENH_INITIAL_DURABLE_STATE__ : null;
        if (isNative) delete window.__PI_ENH_INITIAL_DURABLE_STATE__;
        if (!force && initial) {
          data = await Promise.resolve(initial);
          res = { ok: data?.ok === true };
        } else {
          try {
            const fetchRes = await fetchModelsConfigBounded(endpoint, {
              method: "GET",
              credentials: "include",
              cache: "no-store",
              readJson: true,
            }, 15000);
            res = fetchRes?.resp;
            data = fetchRes?.json;
          } catch (netErr) {
            console.warn("[pi-enh] 独立状态服务读取离线或失败，保留本地缓存:", netErr?.message);
            return;
          }
        }

        if (!res?.ok || !isValidDurablePostResponse({ ...data, acknowledgedOpIds: [] }, [])) {
          console.warn("[pi-enh] 独立状态服务返回异常或格式错误:", res?.status);
          return;
        }

        const remoteRevision = Number(data.revision) || 0;
        const localDurableRev = getLocalDurableStateRevision();
        const currentLocalDefs = readSessionTagsDefinitions();
        const currentLocalMappings = readSessionTagMappings();
        const isLocalEmpty = currentLocalDefs.length === 0 && Object.keys(currentLocalMappings).length === 0;

        // 契约规则 5：即使 force 也拒绝低于当前 durableRev 响应；晚到 GET 绝不覆盖已 ack 的 POST
        if (localDurableRev > 0 && remoteRevision < localDurableRev) {
          console.warn(`[pi-enh] 远端 revision (${remoteRevision}) 低于本地当前 revision (${localDurableRev})，即使 force 也拒绝回退覆盖本地状态`);
          return;
        }

        const shouldApply = (localDurableRev === 0 && isLocalEmpty) || (remoteRevision >= localDurableRev);
        if (!shouldApply) return;

        const backupResult = saveSessionTagsBackupSnapshotIfNeeded(
          currentLocalDefs,
          currentLocalMappings,
          localDurableRev,
          data.state.sessionTagsDefinitions,
          data.state.sessionTagMappings
        );
        if (backupResult && backupResult.needed && !backupResult.ok) {
          console.error("[pi-enh] 本地标签快照备份写入失败，放弃覆盖本地状态:", backupResult.error);
          return;
        }

        applyDurableStateToLocal(data.state);

        if (remoteRevision > 0) {
          setLocalDurableStateRevision(remoteRevision);
        }

        try { window.dispatchEvent(new CustomEvent("pi-enh-session-tags-change")); } catch (_) {}
      } catch (e) {
        console.error("[pi-enh] 独立状态同步异常:", e);
      } finally {
        activeDurableStateSyncPromise = null;
      }
    })();
    return activeDurableStateSyncPromise;
  }

  let decorationOpSequence = 0;
  let pendingPersistDecorationsTimer = null;
  let pendingPersistDecorationsResolvers = [];
  pendingDecorationOperations = [];
  function recordDecorationOperation(op) {
    const b = getDecorationsBridge();
    if (b?.recordDecorationOperation) return b.recordDecorationOperation(op, getDecorationsEnv());
    const opId = `${Date.now()}-${++decorationOpSequence}`;
    const record = { ...op, opId, timestamp: Date.now() };
    pendingDecorationOperations.push(record);
    return record;
  }
  function applyDecorationOperations(baseConfig, operations) {
    return getDecorationsBridge()?.applyDecorationOperations?.(baseConfig, operations, SESSION_COLOR_IDS)
      ?? { updatedConfig: baseConfig, hasColorChanges: false, hasTagChanges: false, tagIdRemap: new Map() };
  }
  function applyLocalTagRemap(remap) { getDecorationsBridge()?.applyLocalTagRemap?.(remap, getDecorationsEnv()); }
  async function persistDecorationsToServer() {
    if (isDisposed) return false;
    if (pendingDecorationOperations.length === 0) return true;
    const b = getDecorationsBridge();
    if (b?.persistDecorationsToServer) return b.persistDecorationsToServer(getDecorationsEnv());
    return false;
  }
  async function persistSessionColorsToServer() { return persistDecorationsToServer(); }
  function syncManifestSessionColors(force = false) {
    if (isDurableStateEnabled()) return syncDurableState(force);
    return getDecorationsBridge()?.syncManifestSessionColors?.(force, getDecorationsEnv()) ?? Promise.resolve();
  }
  function readSessionColors() {
    try {
      const stored = JSON.parse(localStorage.getItem(SESSION_COLOR_STORAGE_KEY) || "{}");
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
      return Object.fromEntries(Object.entries(stored).filter(([sId, c]) => sId && SESSION_COLOR_IDS.has(c)));
    } catch { return {}; }
  }
  function writeSessionColors(colors) {
    try { localStorage.setItem(SESSION_COLOR_STORAGE_KEY, JSON.stringify(colors)); } catch { notifySaveWarning(); }
  }
  function removeSessionColorEffects() {
    for (const row of document.querySelectorAll("[data-pi-enh-session-color]")) row.removeAttribute("data-pi-enh-session-color");
  }
  function syncSessionColorEffects() { removeSessionColorEffects(); }
  function setSessionColor() { return false; }
  function clearSessionColor() { return false; }
  window.__PI_ENH_SET_SESSION_COLOR__ = setSessionColor;
  window.__PI_ENH_CLEAR_SESSION_COLOR__ = clearSessionColor;
  window.__PI_ENH_SYNC_MANIFEST_SESSION_COLORS__ = syncManifestSessionColors;
  window.__PI_ENH_PERSIST_SESSION_COLORS_TO_SERVER__ = persistSessionColorsToServer;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pi-enh-native-decorations-ready", () => {
      if (isDisposed) return;
      restorePendingDecorationOperationsFromStorage();
      if (isDurableStateEnabled() && pendingDecorationOperations.length > 0) void persistDecorationsToServer();
    }, { once: true });
  }

  // ==========================================
  // 会话多维彩色标签 (Session Tags & Multi-dimensional Management)
  // ==========================================
  const SESSION_TAGS_STORAGE_KEY = "pi-enh-session-tags-definitions-v1";
  const SESSION_TAG_MAPPING_STORAGE_KEY = "pi-enh-session-tags-mapping-v1";
  const SESSION_TAGS_REVISION_KEY = "pi-enh-session-tags-rev";

  function getLocalSessionTagsRevision() {
    try {
      return Number(localStorage.getItem(SESSION_TAGS_REVISION_KEY)) || 0;
    } catch (e) {
      return 0;
    }
  }

  function setLocalSessionTagsRevision(rev) {
    try {
      localStorage.setItem(SESSION_TAGS_REVISION_KEY, String(rev));
    } catch (e) {}
  }

  function getSidebarMetadataEngineDeps() {
    return {
      isDisposed: () => isDisposed,
      isLoginPage: () => (typeof isLoginPage === "function" ? isLoginPage() : false),
      isPluginEnabled,
      getBaseFetch: () => (baseFetch || originalWindowFetch),
      getCrossDeviceSyncChannel: () => (typeof crossDeviceSyncChannel !== "undefined" ? crossDeviceSyncChannel : null),
      runWithModelsConfigLock,
      isDurableStateEnabled,
      syncDurableState,
      persistDecorationsToServer,
      applyDecorationOperations,
      applyLocalTagRemap,
      getPendingDecorationOperations: () => pendingDecorationOperations,
      recordDecorationOperation,
      readSessionTagsDefinitions,
      writeSessionTagsDefinitions,
      readSessionTagMappings,
      writeSessionTagMappings,
      getLocalSessionTagsRevision,
      setLocalSessionTagsRevision,
      getLocalDurableStateRevision,
      syncSessionTags,
      readStoredSessionIds,
      getPinnedStorageKey: () => PINNED_SESSION_STORAGE_KEY,
      getTagMappingStorageKey: () => SESSION_TAG_MAPPING_STORAGE_KEY,
      getTagDefsStorageKey: () => SESSION_TAGS_STORAGE_KEY,
      getLatestKnownSessionGroups: () => latestKnownSessionGroups,
      activeCleanups,
    };
  }
  function saveSessionTagsBackupSnapshotIfNeeded(localDefs, localMappings, localRev, remoteDefs, remoteMappings) {
    return getSidebarMetadataEngine()?.saveSessionTagsBackupSnapshotIfNeeded?.(localDefs, localMappings, localRev, remoteDefs, remoteMappings) || { needed: false, ok: true };
  }
  function replayPendingDecorationOperations(baseDefs, baseMappings, operations) {
    return getSidebarMetadataEngine()?.replayPendingDecorationOperations?.(baseDefs, baseMappings, operations, getSidebarMetadataEngineDeps()) || { defs: baseDefs, mappings: baseMappings };
  }
  async function persistSessionTagsToServer() {
    return getSidebarMetadataEngine()?.persistSessionTagsToServer?.(getSidebarMetadataEngineDeps()) ?? false;
  }
  function syncManifestSessionTags(force = false) {
    const engine = getSidebarMetadataEngine();
    if (engine?.syncManifestSessionTags) return engine.syncManifestSessionTags(force, getSidebarMetadataEngineDeps());
    return Promise.resolve();
  }
  const DEFAULT_TAG_PALETTE = [
    { name: "天蓝", color: "#38bdf8", bg: "rgba(56, 189, 248, 0.16)", border: "rgba(56, 189, 248, 0.35)" },
    { name: "翠绿", color: "#34d399", bg: "rgba(52, 211, 153, 0.16)", border: "rgba(52, 211, 153, 0.35)" },
    { name: "珊瑚橙", color: "#fb923c", bg: "rgba(251, 146, 60, 0.16)", border: "rgba(251, 146, 60, 0.35)" },
    { name: "玫红", color: "#f472b6", bg: "rgba(244, 114, 182, 0.16)", border: "rgba(244, 114, 182, 0.35)" },
    { name: "紫罗兰", color: "#a78bfa", bg: "rgba(167, 139, 250, 0.16)", border: "rgba(167, 139, 250, 0.35)" },
    { name: "青碧", color: "#2dd4bf", bg: "rgba(45, 212, 191, 0.16)", border: "rgba(45, 212, 191, 0.35)" },
    { name: "琥珀黄", color: "#facc15", bg: "rgba(250, 204, 21, 0.16)", border: "rgba(250, 204, 21, 0.35)" },
    { name: "朱红", color: "#fb7185", bg: "rgba(251, 113, 133, 0.16)", border: "rgba(251, 113, 133, 0.35)" },
    { name: "靛蓝", color: "#818cf8", bg: "rgba(129, 140, 248, 0.16)", border: "rgba(129, 140, 248, 0.35)" },
    { name: "薄荷绿", color: "#4ade80", bg: "rgba(74, 222, 128, 0.16)", border: "rgba(74, 222, 128, 0.35)" },
    { name: "洋红", color: "#e879f9", bg: "rgba(232, 121, 249, 0.16)", border: "rgba(232, 121, 249, 0.35)" },
    { name: "石墨灰", color: "#9ca3af", bg: "rgba(156, 163, 175, 0.16)", border: "rgba(156, 163, 175, 0.35)" },
  ];

  function getTagPaletteItem(colorHex) {
    const hex = (colorHex || "").toLowerCase();
    const found = DEFAULT_TAG_PALETTE.find((item) => item.color.toLowerCase() === hex);
    if (found) return found;
    return {
      name: "自定义",
      color: colorHex || "#9ca3af",
      bg: "rgba(156, 163, 175, 0.16)",
      border: "rgba(156, 163, 175, 0.35)",
    };
  }

  function readSessionTagsDefinitions() {
    try {
      const raw = localStorage.getItem(SESSION_TAGS_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((t) => t && typeof t === "object" && t.id && t.name);
    } catch (e) {
      return [];
    }
  }

  function writeSessionTagsDefinitions(tags) {
    try {
      localStorage.setItem(SESSION_TAGS_STORAGE_KEY, JSON.stringify(tags || []));
    } catch (e) {
      console.error("[pi-enh] 写入本地标签定义失败:", e);
      notifySaveWarning("尚未可靠保存，请勿关闭页面");
    }
  }

  function readSessionTagMappings() {
    try {
      const raw = localStorage.getItem(SESSION_TAG_MAPPING_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      return parsed;
    } catch (e) {
      return {};
    }
  }

  function writeSessionTagMappings(mapping) {
    try {
      localStorage.setItem(SESSION_TAG_MAPPING_STORAGE_KEY, JSON.stringify(mapping || {}));
    } catch (e) {
      console.error("[pi-enh] 写入本地标签映射失败:", e);
      notifySaveWarning("尚未可靠保存，请勿关闭页面");
    }
  }

  function getRecommendedTagColor(existingTags) { return getSidebarMetadataEngine()?.getRecommendedTagColor?.(existingTags, getSidebarMetadataEngineDeps()) || DEFAULT_TAG_PALETTE[0]; }
  function createSessionTag(name, color = null) { return getSidebarMetadataEngine()?.createSessionTag?.(name, color, getSidebarMetadataEngineDeps()) || null; }
  function updateSessionTag(tagId, updates) { return Boolean(getSidebarMetadataEngine()?.updateSessionTag?.(tagId, updates, getSidebarMetadataEngineDeps())); }
  function deleteSessionTag(tagId) { return Boolean(getSidebarMetadataEngine()?.deleteSessionTag?.(tagId, getSidebarMetadataEngineDeps())); }
  function getSessionTagIds(sessionId) { return getSidebarMetadataEngine()?.getSessionTagIds?.(sessionId, getSidebarMetadataEngineDeps()) || []; }
  function getSessionTags(sessionId) {
    if (!sessionId || !isPluginEnabled("session-tags")) return [];
    const validTags = readSessionTagsDefinitions();
    const validMap = new Map(validTags.map((t) => [t.id, t]));
    return getSessionTagIds(sessionId).map((id) => validMap.get(id)).filter(Boolean);
  }
  function toggleSessionTag(sessionId, tagId) { return Boolean(getSidebarMetadataEngine()?.toggleSessionTag?.(sessionId, tagId, getSidebarMetadataEngineDeps())); }
  function addSessionTag(sessionId, tagId) { return Boolean(getSidebarMetadataEngine()?.addSessionTag?.(sessionId, tagId, getSidebarMetadataEngineDeps())); }
  function clearSessionTags(sessionId) { return Boolean(getSidebarMetadataEngine()?.clearSessionTags?.(sessionId, getSidebarMetadataEngineDeps())); }
  // Existing tag-data ABI: notify the native list, never mutate its React nodes or coordinates.
  function syncSessionTags() {
    try { if (typeof invalidateSearchCache === "function") invalidateSearchCache(); } catch (_) {}
    try { window.dispatchEvent(new Event("pi:session-tag-filter-change")); } catch (_) {}
    try {
      if (typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
        window.__PI_ENH_RERENDER_SESSIONS__();
        return;
      }
    } catch (_) {}
    requestSessionListRefresh(false, true);
  }

  addManagedListener(window, "storage", (event) => {
    if (event.key === null || event.key === SESSION_TAGS_STORAGE_KEY || event.key === SESSION_TAG_MAPPING_STORAGE_KEY) {
      syncSessionTags();
    }
  });

  let activeSessionTagsPopover = null;
  let activeSessionTagsCleanup = null;
  let activeSessionTagsTriggerItem = null;

  /* @pi-chunk:secondary-ui:start */
  function closeSessionTagsPopover(alsoCloseMenu = false) {
    if (activeSessionTagsCleanup) {
      activeSessionTagsCleanup();
      activeSessionTagsCleanup = null;
    }
    if (activeSessionTagsPopover) {
      activeSessionTagsPopover.remove();
      activeSessionTagsPopover = null;
    }
    if (activeSessionTagsTriggerItem) {
      activeSessionTagsTriggerItem.classList.remove("is-submenu-open");
      if (activeSessionTagsTriggerItem._openSubmenuTimer) {
        clearTimeout(activeSessionTagsTriggerItem._openSubmenuTimer);
        activeSessionTagsTriggerItem._openSubmenuTimer = null;
      }
      if (activeSessionTagsTriggerItem._closeSubmenuTimer) {
        clearTimeout(activeSessionTagsTriggerItem._closeSubmenuTimer);
        activeSessionTagsTriggerItem._closeSubmenuTimer = null;
      }
      activeSessionTagsTriggerItem = null;
    }
    if (activeMenu) {
      const activeItem = activeMenu.querySelector('.pi-enh-menu-item[data-action="open-session-tags"]');
      if (activeItem) activeItem.classList.remove("is-submenu-open");
    }
    try { window.__PI_ENH_CLOSE_NATIVE_SESSION_TAGS_POPOVER__?.(alsoCloseMenu); } catch {}
    if (alsoCloseMenu) {
      closeMenu();
    }
  }

  function openSessionTagsPopover(sessionId, triggerItem, event, triggerRect) {
    closeSessionTagsPopover(false);
    if (!sessionId || !isPluginEnabled("session-tags")) return;
    const openNative = typeof window !== "undefined" ? window.__PI_ENH_OPEN_NATIVE_SESSION_TAGS_POPOVER__ : null;
    if (typeof openNative !== "function") return;
    activeSessionTagsTriggerItem = triggerItem || null;
    openNative({
      sessionId,
      triggerItem: triggerItem || null,
      clientX: event?.clientX,
      clientY: event?.clientY,
      triggerRect: triggerRect || null,
      readDefinitions: readSessionTagsDefinitions,
      getSessionTagIds,
      getRecommendedColor: getRecommendedTagColor,
      toggleSessionTag,
      createSessionTag,
      clearSessionTags,
      openManageTags: () => triggerShortcutNavigation("tags"),
      showToast: (msg) => { if (typeof showToast === "function") showToast(msg); },
      closeMenu: () => { if (typeof closeMenu === "function") closeMenu(); },
      onSyncTriggerClass: (item, open) => {
        if (!item) return;
        if (open) item.classList?.add?.("is-submenu-open");
        else item.classList?.remove?.("is-submenu-open");
      },
    });
  }

  // Tags settings UI is natively owned by components/settings/TagsSettingsPanel.tsx.

  /* @pi-chunk:secondary-ui:end */
  window.__PI_ENH_GET_SESSION_TAGS__ = getSessionTags;
  window.__PI_ENH_READ_SESSION_TAGS__ = readSessionTagsDefinitions;
  window.__PI_ENH_WRITE_SESSION_TAGS__ = writeSessionTagsDefinitions;
  window.__PI_ENH_READ_SESSION_TAG_MAPPINGS__ = readSessionTagMappings;
  window.__PI_ENH_WRITE_SESSION_TAG_MAPPINGS__ = writeSessionTagMappings;
  window.__PI_ENH_CREATE_SESSION_TAG__ = createSessionTag;
  window.__PI_ENH_UPDATE_SESSION_TAG__ = updateSessionTag;
  window.__PI_ENH_DELETE_SESSION_TAG__ = deleteSessionTag;
  window.__PI_ENH_TOGGLE_SESSION_TAG__ = toggleSessionTag;
  window.__PI_ENH_ADD_SESSION_TAG__ = addSessionTag;
  window.__PI_ENH_CLEAR_SESSION_TAGS__ = clearSessionTags;
  window.__PI_ENH_SYNC_SESSION_TAGS__ = syncSessionTags;
  window.__PI_ENH_SYNC_MANIFEST_SESSION_TAGS__ = syncManifestSessionTags;
  window.__PI_ENH_PERSIST_SESSION_TAGS_TO_SERVER__ = persistSessionTagsToServer;
  window.__PI_ENH_PERSIST_DECORATIONS_TO_SERVER__ = persistDecorationsToServer;
  window.__PI_ENH_OPEN_SESSION_TAGS_POPOVER__ = openSessionTagsPopover;
  window.__PI_ENH_CLOSE_SESSION_TAGS_POPOVER__ = closeSessionTagsPopover;
  window.__PI_ENH_DEFAULT_TAG_PALETTE__ = DEFAULT_TAG_PALETTE;

  restorePendingDecorationOperationsFromStorage();
  // All queue/config declarations now exist: archive the real pre-normalization preferences.
  if (isDurableStateEnabled()) {
    const initialPreferences = collectPreferenceSnapshotValues();
    if (initialRawEnhancementStorage !== null) initialPreferences[ENHANCEMENT_SETTINGS_STORAGE_KEY] = initialRawEnhancementStorage;
    if (Object.keys(initialPreferences).length > 0) {
      hasStoredEnhancementConfigInitially = true;
      queuePreferencesSnapshotIfNeeded(initialPreferences);
    }
  }
  if (isDurableStateEnabled() && pendingDecorationOperations.length > 0) {
    void persistDecorationsToServer();
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const handleDurableStateOnline = () => {
      if (isDisposed) return;
      if (!isDurableStateEnabled()) return; // 禁用模式绝不回放旧队列
      if (pendingDecorationOperations.length > 0) {
        resetDurableRetry();
        void persistDecorationsToServer();
      }
    };
    window.addEventListener("online", handleDurableStateOnline);

    const handleStorageOutboxEvent = (e) => {
      if (isDisposed || !isDurableStateEnabled()) return;
      if (e && e.key && e.key.startsWith(DECORATION_OP_PREFIX)) {
        restorePendingDecorationOperationsFromStorage();
        if (pendingDecorationOperations.length > 0) {
          scheduleDurableStateRetry();
        }
      }
    };
    window.addEventListener("storage", handleStorageOutboxEvent);

    activeCleanups.push(() => {
      try { window.removeEventListener("online", handleDurableStateOnline); } catch (e) {}
      try { window.removeEventListener("storage", handleStorageOutboxEvent); } catch (e) {}
      resetDurableRetry();
      pendingPersistDecorationsResolvers.splice(0).forEach(resolve => resolve(false));
      if (pendingPersistDecorationsTimer) {
        clearTimeout(pendingPersistDecorationsTimer);
        pendingPersistDecorationsTimer = null;
      }
    });
  }

  // ==========================================
  // Odoo 插件更新状态胶囊 (Odoo Addon Update Badges)
  // 纯白外框、圆形胶囊、纯白字体、底纹发光质感，仅显示技术名称（无中文），每行一个插件
  // ==========================================
  // 会话归属由服务器记录器确定；不再从聊天 DOM / 浏览器旧缓存猜测。
  try {
    localStorage.removeItem("pi-enh-session-odoo-addons-v1");
    localStorage.removeItem("pi-enh-session-odoo-addons-v2");
  } catch (e) {}
  const SESSION_ODOO_ADDON_BASE_MARGIN = 4;
  const SESSION_ODOO_ADDON_ROW_HEIGHT = 24;
  function getSessionOdooAddonsExtraHeight(addonsCount) {
    if (!addonsCount || addonsCount <= 0) return 0;
    return SESSION_ODOO_ADDON_BASE_MARGIN + addonsCount * SESSION_ODOO_ADDON_ROW_HEIGHT;
  }
  function isLatestSessionForOdooAddon(sessionId, technical, manifest = window.__PI_ENH_ODOO_ADDONS_MANIFEST__) {
    if (typeof sessionId !== "string" || !sessionId.trim()) return false;
    if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) return false;
    const latestSid = manifest?.latestByAddon?.[technical]?.sessionId;
    return typeof latestSid === "string" && latestSid.trim() !== "" && latestSid.trim() === sessionId.trim();
  }
  function isConfirmedOdooAddonStatus(status) {
    if (typeof status !== "string") return false;
    const s = status.trim();
    if (!s || /未安装|uninstalled|not\s+installed|需人工审核|待讨论|未成功|部署失败|升级失败|failed|未改动|未改|未更新|未升级|无变动|无变化|未变动|unchanged|兼容但未改|保持兼容[，,\s]+未改|兼容[，,\s]+无变动/i.test(s)) return false;
    if (/已更新|已升级|已部署|已发布|已修改|updated|upgraded/i.test(s)) return true;
    const hasCompat = /保持兼容|已保持兼容|兼容|compatible/i.test(s);
    const hasVer = /(?:\d+\.)+\d+.*?(?:->|→|至|=>).*?(?:\d+\.)+\d+/i.test(s) || /v?\d+(?:\.\d+)+.*?(?:->|→|至|=>).*?v?\d+(?:\.\d+)+/i.test(s);
    return hasCompat && hasVer;
  }
  function normalizeSessionOdooAddonItems(items, sessionId = "", manifest = window.__PI_ENH_ODOO_ADDONS_MANIFEST__) {
    if (!Array.isArray(items)) return [];
    const unique = new Map();
    for (const item of items) {
      const technical = typeof item === "string" ? item : item?.technical;
      if (typeof technical !== "string" || !/^[a-z][a-z0-9_]*$/.test(technical)) continue;
      const status = typeof item?.status === "string" ? item.status : "";
      if (!isConfirmedOdooAddonStatus(status)) continue;
      const normalizedItem = { technical, status };
      if (item?.updatedAt) normalizedItem.updatedAt = item.updatedAt;
      if (item?.name) normalizedItem.name = item.name;
      const isLatest = sessionId ? isLatestSessionForOdooAddon(sessionId, technical, manifest) : false;
      const tone = isLatest ? "latest" : (/兼容|compat/i.test(status) ? "compat" : (/待|需|warn|fail/i.test(status) ? "warning" : "default"));
      Object.defineProperties(normalizedItem, {
        isLatest: { value: isLatest, enumerable: false, configurable: true, writable: true },
        tone: { value: tone, enumerable: false, configurable: true, writable: true },
      });
      unique.set(technical, normalizedItem);
    }
    return [...unique.values()];
  }
  function getSessionOdooAddons(sessionId) { return getSidebarMetadataEngine()?.getSessionOdooAddons?.(sessionId, isPluginEnabled) || []; }
  function cancelSessionOdooAddonsRefresh() { getSidebarMetadataEngine()?.cancelSessionOdooAddonsRefresh?.(); }
  async function refreshSessionOdooAddonsManifest(options = {}) {
    const result = await (getSidebarMetadataEngine()?.refreshSessionOdooAddonsManifest?.(options, getSidebarMetadataEngineDeps()) || Promise.resolve({ updated: false, changed: false, skipped: true }));
    const contentChanged = Boolean(result?.changed);
    const versionChanged = Boolean(result?.versionChanged);
    if (contentChanged || versionChanged) { try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {} }
    return result;
  }
  function setupSessionOdooAddonsAutoRefresh() {
    const engine = getSidebarMetadataEngine();
    if (engine?.setupSessionOdooAddonsAutoRefresh) return engine.setupSessionOdooAddonsAutoRefresh(getSidebarMetadataEngineDeps());
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-sidebar-metadata-ready", () => {
        getSidebarMetadataEngine()?.setupSessionOdooAddonsAutoRefresh?.(getSidebarMetadataEngineDeps());
      }, { once: true });
    }
    return () => {};
  }
  setupSessionOdooAddonsAutoRefresh();
  window.__PI_ENH_GET_SESSION_ODOO_ADDONS__ = getSessionOdooAddons;
  // 旧的客户端写入口作废：只有带明确 session ID 的记录器可写持久清单。
  delete window.__PI_ENH_SET_SESSION_ODOO_ADDONS__;
  delete window.__PI_ENH_SYNC_SESSION_ODOO_ADDONS__;
  window.__PI_ENH_REFRESH_SESSION_ODOO_ADDONS_MANIFEST__ = refreshSessionOdooAddonsManifest;
  window.__PI_ENH_CANCEL_SESSION_ODOO_ADDONS_REFRESH__ = cancelSessionOdooAddonsRefresh;

  function computeSessionTitle(session) {
    if (!session) return "";
    if (session.name) return session.name;
    let firstMsg = session.firstMessage || "";
    const skillMatch = firstMsg.match(/^<skill name="([^"\n]+)" location="([^"\n]+)">\nReferences are relative to [^\n]+\.\n\n([\s\S]*)\n<\/skill>(?:\n\n([\s\S]+))?$/);
    if (skillMatch) {
      firstMsg = skillMatch[4] ? `/skill:${skillMatch[1]} ${skillMatch[4]}` : `/skill:${skillMatch[1]}`;
    }
    return firstMsg.slice(0, 50) || (session.id ? session.id.slice(0, 12) : "未命名会话");
  }

  function extractSessionTitleFromRow(row, fallbackId) {
    if (!row) return fallbackId ? fallbackId.slice(0, 12) : "";
    const titleDiv = row.querySelector("div[title]");
    const divTitle = titleDiv?.getAttribute("title")?.trim();
    if (divTitle && divTitle !== fallbackId) return divTitle;

    const spanText = titleDiv?.querySelector("span")?.textContent?.trim();
    if (spanText && spanText !== fallbackId) return spanText;

    const anySpan = row.querySelector("span");
    const text = anySpan?.textContent?.trim();
    if (text && text !== fallbackId) return text;

    return fallbackId ? fallbackId.slice(0, 12) : "";
  }

  const ARCHIVED_REVISION_STORAGE_KEY = "pi-enh-session-archived-rev";

  function getLocalArchivedRevision() {
    return Number(archiveStateCache?.revision) || 0;
  }

  async function setLocalArchivedRevision(rev, expectedGeneration) {
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked || state.operations.length || state.generation !== expectedGeneration) {
        return { ok: false, changed: false };
      }
      state.revision = Number.isSafeInteger(rev) && rev >= 0 ? rev : state.revision;
      return { ok: true, changed: true, value: true };
    });
    return Boolean(result?.ok);
  }

  function normalizeArchivedEntry(item) {
    if (!item) return null;
    if (typeof item === "string") {
      const id = item.trim();
      if (!id) return null;
      const cached = knownSessionTitles?.get(id);
      return { id, name: cached || id, cwd: "", archivedAt: Date.now() };
    }
    if (typeof item === "object" && item.id) {
      const id = String(item.id).trim();
      if (!id) return null;
      const cached = knownSessionTitles?.get(id);
      const resolvedName = (item.name && item.name !== id) ? item.name : (cached || item.name || id);
      return {
        id,
        name: resolvedName,
        cwd: typeof item.cwd === "string" ? item.cwd : "",
        archivedAt: typeof item.archivedAt === "number" && !isNaN(item.archivedAt) && item.archivedAt > 0 ? item.archivedAt : Date.now(),
      };
    }
    return null;
  }

  function mergeSingleArchivedEntry(base, incoming) {
    if (!base) return incoming;
    if (!incoming) return base;

    let bestName = base.name || "";
    const incName = incoming.name || "";
    const isBaseGeneric = !bestName || bestName === base.id || bestName === base.id.slice(0, 12);
    const isIncGeneric = !incName || incName === incoming.id || incName === incoming.id.slice(0, 12);

    if (isBaseGeneric && !isIncGeneric) {
      bestName = incName;
    } else if (!isBaseGeneric && !isIncGeneric) {
      if (incName.length > bestName.length) bestName = incName;
    }

    const bestCwd = base.cwd ? base.cwd : (incoming.cwd || "");

    let bestArchivedAt = base.archivedAt;
    const incArchivedAt = incoming.archivedAt;
    if (typeof incArchivedAt === "number" && !isNaN(incArchivedAt) && incArchivedAt > 0) {
      if (typeof bestArchivedAt !== "number" || isNaN(bestArchivedAt) || bestArchivedAt <= 0) {
        bestArchivedAt = incArchivedAt;
      } else {
        bestArchivedAt = Math.min(bestArchivedAt, incArchivedAt);
      }
    } else if (typeof bestArchivedAt !== "number" || isNaN(bestArchivedAt) || bestArchivedAt <= 0) {
      bestArchivedAt = Date.now();
    }

    return {
      id: base.id,
      name: bestName || base.id.slice(0, 12),
      cwd: bestCwd,
      archivedAt: bestArchivedAt,
    };
  }

  const ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY = "pi-enh-session-archived-base-v1";
  const ARCHIVED_PENDING_INTENTS_STORAGE_KEY = "pi-enh-session-archived-intents-v1";
  const ARCHIVE_STATE_DB_NAME = "pi-enh-archive-state-v1";
  const ARCHIVE_STATE_DB_VERSION = 1;
  const ARCHIVE_STATE_STORE = "state";
  const ARCHIVE_STATE_KEY = "archive";
  const ARCHIVE_STATE_CHANNEL_NAME = "pi-enh-archive-state-v1";
  let archiveStateDbPromise = null;
  let archiveStateChannel = null;
  let archiveStateCache = null;
  let archivedLocalWriteSeq = 0;

  function emptyArchiveState() {
    return {
      key: ARCHIVE_STATE_KEY,
      schemaVersion: 1,
      generation: 0,
      sequence: 0,
      snapshot: { exists: false, entries: [] },
      base: null,
      revision: 0,
      operations: [],
      legacy: { blocked: false, source: null, changed: null },
    };
  }

  function readLegacyArchiveRaw() {
    const result = {};
    let readFailed = false;
    for (const key of [ARCHIVED_SESSION_STORAGE_KEY, ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY, ARCHIVED_REVISION_STORAGE_KEY, ARCHIVED_PENDING_INTENTS_STORAGE_KEY]) {
      try { result[key] = localStorage.getItem(key); }
      catch (e) { result[key] = null; readFailed = true; }
    }
    result.__readFailed = readFailed;
    return result;
  }

  function migrateLegacyArchiveState() {
    const rawBefore = readLegacyArchiveRaw();
    const state = emptyArchiveState();
    state.legacy.source = { ...rawBefore };
    let blocked = Boolean(rawBefore.__readFailed);

    if (rawBefore[ARCHIVED_SESSION_STORAGE_KEY] !== null) {
      try {
        const parsed = JSON.parse(rawBefore[ARCHIVED_SESSION_STORAGE_KEY]);
        if (!Array.isArray(parsed)) throw new Error("invalid snapshot");
        const entries = parsed.map(normalizeArchivedEntry);
        if (entries.some((entry) => !entry) || new Set(entries.map((entry) => entry.id)).size !== entries.length) {
          throw new Error("invalid snapshot entries");
        }
        state.snapshot = { exists: true, entries };
      } catch (e) {
        blocked = true;
        state.snapshot = { exists: true, entries: [] };
      }
    }

    if (rawBefore[ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY] !== null) {
      try {
        const parsed = JSON.parse(rawBefore[ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY]);
        if (!parsed || !Array.isArray(parsed.entries) || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0) {
          throw new Error("invalid base");
        }
        const entries = parsed.entries.map(normalizeArchivedEntry);
        if (entries.some((entry) => !entry) || new Set(entries.map((entry) => entry.id)).size !== entries.length) {
          throw new Error("invalid base entries");
        }
        state.base = { entries, revision: parsed.revision };
      } catch (e) {
        blocked = true;
      }
    }

    const localRevision = Number(rawBefore[ARCHIVED_REVISION_STORAGE_KEY]);
    if (Number.isSafeInteger(localRevision) && localRevision >= 0) state.revision = localRevision;

    const pendingRaw = rawBefore[ARCHIVED_PENDING_INTENTS_STORAGE_KEY];
    if (pendingRaw !== null) {
      try {
        const parsed = JSON.parse(pendingRaw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
          || !parsed.operations || typeof parsed.operations !== "object" || Array.isArray(parsed.operations)) {
          throw new Error("invalid pending intents");
        }
        state.sequence = Number.isSafeInteger(parsed.sequence) && parsed.sequence >= 0 ? parsed.sequence : 0;
        for (const [sessionId, value] of Object.entries(parsed.operations)) {
          if (!sessionId || !value || typeof value !== "object"
            || !["archive", "restore"].includes(value.action)) throw new Error("invalid pending operation");
          const entry = value.entry ? normalizeArchivedEntry({ ...value.entry, id: sessionId }) : null;
          if (value.action === "archive" && !entry) throw new Error("invalid pending archive entry");
          const nextSequence = Math.max(state.sequence, Number.isSafeInteger(value.version) ? value.version : 0) + 1;
          state.sequence = nextSequence;
          state.operations.push({
            operationId: "archive-intent-" + nextSequence,
            id: sessionId,
            sessionId,
            action: value.action,
            entry,
            version: nextSequence,
            outcome: "unknown",
            updatedAt: Number(value.updatedAt) || Date.now(),
            legacy: true,
          });
        }
      } catch (e) {
        blocked = true;
      }
    }

    state.legacy.blocked = blocked;
    const rawAfter = readLegacyArchiveRaw();
    if (JSON.stringify(rawAfter) !== JSON.stringify(rawBefore)) {
      state.legacy.blocked = true;
      state.legacy.changed = { ...rawAfter };
    }
    return state;
  }

  function normalizeArchiveState(value) {
    if (!value || typeof value !== "object" || value.key !== ARCHIVE_STATE_KEY
      || value.schemaVersion !== 1 || !Number.isSafeInteger(value.generation) || value.generation < 0
      || !Number.isSafeInteger(value.sequence) || value.sequence < 0
      || !value.snapshot || typeof value.snapshot !== "object" || typeof value.snapshot.exists !== "boolean"
      || !Array.isArray(value.snapshot.entries) || !Array.isArray(value.operations)
      || !value.legacy || typeof value.legacy !== "object") return null;
    const snapshotEntries = value.snapshot.entries.map(normalizeArchivedEntry);
    if (snapshotEntries.some((entry) => !entry) || new Set(snapshotEntries.map((entry) => entry.id)).size !== snapshotEntries.length) return null;
    let base = null;
    if (value.base !== null) {
      if (!value.base || typeof value.base !== "object" || !Array.isArray(value.base.entries)
        || !Number.isSafeInteger(value.base.revision) || value.base.revision < 0) return null;
      const baseEntries = value.base.entries.map(normalizeArchivedEntry);
      if (baseEntries.some((entry) => !entry) || new Set(baseEntries.map((entry) => entry.id)).size !== baseEntries.length) return null;
      base = { entries: baseEntries, revision: value.base.revision };
    }
    const operations = [];
    const operationIds = new Set();
    const sessionIds = new Set();
    for (const raw of value.operations) {
      if (!raw || typeof raw !== "object" || typeof raw.operationId !== "string" || !raw.operationId
        || typeof raw.sessionId !== "string" || !raw.sessionId || !["archive", "restore"].includes(raw.action)
        || !Number.isSafeInteger(raw.version) || raw.version <= 0 || raw.version > value.sequence
        || raw.operationId !== "archive-intent-" + raw.version
        || !["not-submitted", "unknown", "observed-match", "verified"].includes(raw.outcome)
        || operationIds.has(raw.operationId) || sessionIds.has(raw.sessionId)) return null;
      const entry = raw.entry ? normalizeArchivedEntry({ ...raw.entry, id: raw.sessionId }) : null;
      if (raw.action === "archive" && !entry) return null;
      operationIds.add(raw.operationId);
      sessionIds.add(raw.sessionId);
      operations.push({ ...raw, id: raw.sessionId, entry, updatedAt: Number(raw.updatedAt) || 0 });
    }
    return {
      key: ARCHIVE_STATE_KEY,
      schemaVersion: 1,
      generation: value.generation,
      sequence: value.sequence,
      snapshot: { exists: Boolean(value.snapshot.exists), entries: snapshotEntries },
      base,
      revision: Number.isSafeInteger(value.revision) && value.revision >= 0 ? value.revision : 0,
      operations,
      legacy: {
        blocked: Boolean(value.legacy.blocked),
        source: value.legacy.source && typeof value.legacy.source === "object" ? value.legacy.source : null,
        changed: value.legacy.changed && typeof value.legacy.changed === "object" ? value.legacy.changed : null,
      },
    };
  }

  function openArchiveStateDatabase() {
    if (archiveStateDbPromise) return archiveStateDbPromise;
    archiveStateDbPromise = new Promise((resolve, reject) => {
      if (typeof window === "undefined" || !window.indexedDB) {
        reject(new Error("当前环境无法使用 IndexedDB，归档操作已禁用"));
        return;
      }
      let settled = false;
      const request = window.indexedDB.open(ARCHIVE_STATE_DB_NAME, ARCHIVE_STATE_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ARCHIVE_STATE_STORE)) {
          db.createObjectStore(ARCHIVE_STATE_STORE, { keyPath: "key" });
        }
      };
      request.onblocked = () => {
        if (!settled) {
          settled = true;
          reject(new Error("归档状态数据库正在升级，操作已禁用"));
        }
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close();
          return;
        }
        settled = true;
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => {
        if (!settled) {
          settled = true;
          reject(request.error || new Error("无法打开归档状态数据库"));
        }
      };
    });
    archiveStateDbPromise.catch((error) => {
      archiveStateCache = null;
      window.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
        ready: false, available: false, blocked: true, reason: error?.message || "无法读取归档状态",
      };
    });
    return archiveStateDbPromise;
  }

  function publishArchiveState(state, broadcast = true) {
    const previousGeneration = archiveStateCache?.generation;
    const previousStatus = window.__PI_ENH_ARCHIVE_STATE_STATUS__;
    const changed = !archiveStateCache || JSON.stringify(archiveStateCache) !== JSON.stringify(state)
      || !previousStatus?.ready || !previousStatus?.available || previousStatus.blocked !== Boolean(state.legacy.blocked);
    archiveStateCache = state;
    archivedLocalWriteSeq = state.generation;
    window.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
      ready: true,
      available: true,
      blocked: state.legacy.blocked,
      reason: state.legacy.blocked ? "检测到未验证的旧归档数据或旧标签写入" : "",
      generation: state.generation,
      pendingCount: state.operations.length,
    };
    if (broadcast) {
      try { archiveStateChannel?.postMessage({ type: "changed" }); } catch (e) {}
    }
    if (changed) {
      try {
        if (typeof CustomEvent === "function") {
          window.dispatchEvent(new CustomEvent("pi-enh:archive-state-changed"));
        }
      } catch (e) {}
    }
    if (previousGeneration !== state.generation) {
      try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
    }
  }

  function transactArchiveState(mutator) {
    return openArchiveStateDatabase().then((db) => new Promise((resolve, reject) => {
      let transaction;
      try { transaction = db.transaction(ARCHIVE_STATE_STORE, "readwrite"); }
      catch (error) { reject(error); return; }
      const store = transaction.objectStore(ARCHIVE_STATE_STORE);
      const request = store.get(ARCHIVE_STATE_KEY);
      let result = { ok: false, error: "归档状态事务未完成" };
      let nextState = null;
      let writeState = false;
      let transactionError = null;
      transaction.oncomplete = () => {
        if (transactionError) {
          reject(transactionError);
          return;
        }
        if (nextState) publishArchiveState(nextState, writeState);
        resolve({ ...result, state: nextState });
      };
      transaction.onerror = () => {
        transactionError = transaction.error || new Error("归档状态写入失败");
      };
      transaction.onabort = () => {
        reject(transactionError || transaction.error || new Error("归档状态事务已中止"));
      };
      request.onerror = () => {
        transactionError = request.error || new Error("无法读取归档状态");
        try { transaction.abort(); } catch (e) {}
      };
      request.onsuccess = () => {
        const wasMissing = request.result === undefined;
        const current = wasMissing ? migrateLegacyArchiveState() : normalizeArchiveState(request.result);
        if (!current) {
          transactionError = new Error("归档状态格式无效，原始数据已保留且操作已禁用");
          try { transaction.abort(); } catch (e) {}
          return;
        }
        const draft = JSON.parse(JSON.stringify(current));
        if (!current.legacy.blocked) {
          const observedLegacy = readLegacyArchiveRaw();
          if (!current.legacy.source || JSON.stringify(observedLegacy) !== JSON.stringify(current.legacy.source)) {
            draft.legacy.blocked = true;
            draft.legacy.changed = { ...(draft.legacy.changed || {}), ...observedLegacy };
            draft.generation = current.generation + 1;
            nextState = draft;
            writeState = true;
            result = { ok: true, changed: true, value: null };
            try { store.put(draft); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch (e) {}
            }
            return;
          }
        }
        let decision;
        try { decision = mutator(draft, current) || { ok: true, changed: false, value: null }; }
        catch (error) {
          transactionError = error;
          try { transaction.abort(); } catch (e) {}
          return;
        }
        if (decision.error) {
          result = { ok: false, error: decision.error };
          writeState = wasMissing || Boolean(decision.changed);
          if (decision.changed) {
            draft.generation = current.generation + 1;
            nextState = draft;
            try { store.put(draft); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch (e) {}
            }
          } else if (wasMissing) {
            nextState = current;
            try { store.put(current); }
            catch (error) {
              transactionError = error;
              try { transaction.abort(); } catch (e) {}
            }
          } else {
            nextState = current;
          }
          return;
        }
        result = decision;
        writeState = wasMissing || Boolean(decision.changed);
        if (writeState) {
          draft.generation = current.generation + 1;
          nextState = draft;
          try { store.put(draft); }
          catch (error) {
            transactionError = error;
            try { transaction.abort(); } catch (e) {}
          }
        } else {
          nextState = current;
        }
      };
    }));
  }

  async function readArchiveStateFresh() {
    try {
      let result = await transactArchiveState(() => ({ ok: true, changed: false, value: null }));
      if (!result.ok || !result.state) return { invalid: true, error: result.error || "归档状态无法读取" };
      let state = result.state;
      if (!state.legacy.blocked && state.legacy.source
        && JSON.stringify(readLegacyArchiveRaw()) !== JSON.stringify(state.legacy.source)) {
        const changedRaw = readLegacyArchiveRaw();
        await mutateArchiveState((draft) => {
          draft.legacy.blocked = true;
          draft.legacy.changed = { ...(draft.legacy.changed || {}), ...changedRaw };
          return { ok: true, changed: true, value: true };
        });
        result = await transactArchiveState(() => ({ ok: true, changed: false, value: null }));
        if (!result.ok || !result.state) return { invalid: true, error: result.error || "归档状态无法读取" };
        state = result.state;
      }
      return { invalid: false, ...state };
    } catch (error) {
      window.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
        ready: false, available: false, blocked: true, reason: error?.message || "归档状态无法读取",
      };
      return { invalid: true, error: error?.message || "归档状态无法读取" };
    }
  }

  async function mutateArchiveState(mutator) {
    try {
      return await transactArchiveState((draft, current) => mutator(draft, current));
    } catch (error) {
      window.__PI_ENH_ARCHIVE_STATE_STATUS__ = {
        ready: false, available: false, blocked: true, reason: error?.message || "归档状态无法写入",
      };
      return { ok: false, error: error?.message || "归档状态无法写入" };
    }
  }

  async function refreshArchiveStateCache() {
    const state = await readArchiveStateFresh();
    if (state.invalid) {
      archiveStateCache = null;
      return false;
    }
    return true;
  }

  if (typeof window !== "undefined") {
    try {
      if (typeof BroadcastChannel === "function") {
        archiveStateChannel = new BroadcastChannel(ARCHIVE_STATE_CHANNEL_NAME);
        archiveStateChannel.onmessage = () => { void refreshArchiveStateCache(); };
      }
    } catch (e) {}
    window.addEventListener?.("focus", () => { void refreshArchiveStateCache(); });
    window.addEventListener?.("storage", (event) => {
      if (![ARCHIVED_SESSION_STORAGE_KEY, ARCHIVED_BASE_SNAPSHOT_STORAGE_KEY, ARCHIVED_REVISION_STORAGE_KEY, ARCHIVED_PENDING_INTENTS_STORAGE_KEY].includes(event.key)) return;
      void mutateArchiveState((state) => {
        state.legacy.blocked = true;
        state.legacy.changed = { ...(state.legacy.changed || {}), [event.key]: event.newValue };
        return { ok: true, changed: true, value: true };
      });
    });
    if (typeof document !== "undefined") {
      document.addEventListener?.("visibilitychange", () => {
        if (document.visibilityState === "visible") void refreshArchiveStateCache();
      });
    }
  }

  function readRawStoredArchivedState() {
    if (!archiveStateCache) return { exists: false, invalid: true, entries: [] };
    return {
      exists: Boolean(archiveStateCache.snapshot.exists),
      invalid: false,
      entries: archiveStateCache.snapshot.entries.slice(),
      generation: archiveStateCache.generation,
    };
  }

  async function writeStoredArchivedEntries(entries, expectedGeneration) {
    if (!Array.isArray(entries) || !Number.isSafeInteger(expectedGeneration)) return false;
    const normalized = entries.map(normalizeArchivedEntry);
    if (normalized.some((entry) => !entry) || new Set(normalized.map((entry) => entry.id)).size !== normalized.length) return false;
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked || state.operations.length || state.generation !== expectedGeneration) {
        return { ok: false, changed: false };
      }
      state.snapshot = { exists: true, entries: normalized };
      return { ok: true, changed: true, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  function getPendingArchiveIntents() {
    return archiveStateCache
      ? archiveStateCache.operations.slice().sort((a, b) => a.version - b.version)
      : [];
  }

  async function beginPendingArchiveIntents(specs, expectedGeneration) {
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对；未发送操作" };
      if (!Number.isSafeInteger(expectedGeneration) || state.generation !== expectedGeneration) {
        return { ok: false, error: "归档状态已更新，请重新确认操作" };
      }
      if (state.operations.length) return { ok: false, error: "已有待确认归档操作；请先只读核对，未发送新操作" };
      const versions = new Map();
      for (const spec of specs) {
        const entry = normalizeArchivedEntry(spec.entry);
        if (spec.action === "archive" && !entry) return { ok: false, error: "无法保留本地归档意图" };
        const version = ++state.sequence;
        const operationId = "archive-intent-" + version;
        state.operations.push({
          operationId,
          id: spec.id,
          sessionId: spec.id,
          action: spec.action,
          entry,
          version,
          outcome: "not-submitted",
          updatedAt: Date.now(),
        });
        versions.set(spec.id, operationId);
      }
      return { ok: true, changed: true, value: versions };
    });
    if (!result?.ok) throw new Error(result?.error || "无法原子保存归档意图；未发送操作");
    return { versions: result.value, state: result.state };
  }

  async function setPendingArchiveOutcome(versions, outcome) {
    const allowed = ["not-submitted", "unknown", "observed-match", "verified"];
    if (!allowed.includes(outcome)) return false;
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对" };
      const operations = new Map(state.operations.map((operation) => [operation.sessionId, operation]));
      for (const [sessionId, operationId] of versions) {
        if (operations.get(sessionId)?.operationId !== operationId) return { ok: false, error: "归档操作身份不匹配" };
      }
      for (const [sessionId, operationId] of versions) {
        const operation = operations.get(sessionId);
        operation.outcome = outcome;
        operation.updatedAt = Date.now();
      }
      return { ok: true, changed: versions.size > 0, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  async function clearPendingArchiveIntents(versions) {
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，需人工核对" };
      const operations = new Map(state.operations.map((operation) => [operation.sessionId, operation]));
      for (const [sessionId, operationId] of versions) {
        const operation = operations.get(sessionId);
        if (operation?.operationId !== operationId || operation.outcome !== "verified") {
          return { ok: false, error: "服务端操作未确认，保留本地意图" };
        }
      }
      state.operations = state.operations.filter((operation) => ![...versions.values()].includes(operation.operationId));
      return { ok: true, changed: versions.size > 0, value: true };
    });
    return Boolean(result?.ok && result.value);
  }

  function hasPendingArchiveIntent(sessionId, action) {
    const operation = archiveStateCache?.operations.find((item) => item.sessionId === sessionId);
    return Boolean(operation && (!action || operation.action === action));
  }

  function applyPendingArchiveIntents(entries) {
    // Pending operations are not confirmed state: keep the last confirmed
    // archive snapshot visible until the server readback commits the change.
    return entries.slice();
  }

  function readStoredArchivedEntries() {
    const raw = readRawStoredArchivedState();
    if (raw.invalid) return [];
    const restoredIds = getRecentlyRestoredArchivedIds();
    const pendingRestores = new Set((archiveStateCache?.operations || [])
      .filter((operation) => operation.action === "restore")
      .map((operation) => operation.sessionId));
    const baseEntries = raw.entries.filter((entry) => !restoredIds.has(entry.id) || pendingRestores.has(entry.id));
    return applyPendingArchiveIntents(baseEntries);
  }

  async function commitArchiveSnapshotAndBase(expectedGeneration, entries, baseEntries, revision, clearOperations = null) {
    const normalizedEntries = entries.map(normalizeArchivedEntry);
    const normalizedBase = baseEntries.map(normalizeArchivedEntry);
    if (normalizedEntries.some((entry) => !entry) || normalizedBase.some((entry) => !entry)
      || new Set(normalizedEntries.map((entry) => entry.id)).size !== normalizedEntries.length
      || new Set(normalizedBase.map((entry) => entry.id)).size !== normalizedBase.length
      || !Number.isSafeInteger(revision) || revision < 0 || !Number.isSafeInteger(expectedGeneration)) {
      return { ok: false, error: "归档状态格式无效，保留原意图" };
    }
    const result = await mutateArchiveState((state) => {
      if (state.legacy.blocked) return { ok: false, error: "旧归档数据发生变化，保留本地和服务端状态" };
      if (state.generation !== expectedGeneration) return { ok: false, error: "本地归档状态已更新，保留两侧状态" };
      if (clearOperations) {
        const current = new Map(state.operations.map((operation) => [operation.sessionId, operation]));
        for (const [sessionId, operationId] of clearOperations) {
          const operation = current.get(sessionId);
          if (operation?.operationId !== operationId
            || !["not-submitted", "unknown"].includes(operation.outcome)) {
            return { ok: false, error: "归档意图身份或状态发生变化，保留本地和服务端状态" };
          }
        }
        if (state.operations.length !== clearOperations.size) {
          return { ok: false, error: "存在其他待确认意图，保留本地和服务端状态" };
        }
        state.operations = [];
      } else if (state.operations.length) {
        return { ok: false, error: "存在待确认操作，未覆盖本地归档状态" };
      }
      state.snapshot = { exists: true, entries: normalizedEntries };
      state.base = { entries: normalizedBase, revision };
      state.revision = revision;
      return { ok: true, changed: true, value: true };
    });
    return { ok: Boolean(result?.ok && result.value), error: result?.error, state: result?.state };
  }

  function getArchiveIntentStoreStatus() {
    const status = window.__PI_ENH_ARCHIVE_STATE_STATUS__ || {};
    return {
      ...status,
      ready: Boolean(archiveStateCache),
      available: Boolean(archiveStateCache),
      blocked: !archiveStateCache || Boolean(archiveStateCache.legacy.blocked),
      pendingCount: archiveStateCache?.operations.length || 0,
      operations: archiveStateCache?.operations.slice() || [],
      generation: archiveStateCache?.generation ?? null,
    };
  }

  window.__PI_ENH_GET_PENDING_ARCHIVE_INTENTS__ = getPendingArchiveIntents;
  window.__PI_ENH_HAS_PENDING_ARCHIVE_INTENT__ = hasPendingArchiveIntent;
  window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__ = getArchiveIntentStoreStatus;
  window.__PI_ENH_REFRESH_ARCHIVE_STATE__ = refreshArchiveStateCache;
  window.__PI_ENH_READ_ARCHIVE_STATE__ = readArchiveStateFresh;
  window.__PI_ENH_WRITE_ARCHIVED_ENTRIES__ = writeStoredArchivedEntries;

  void refreshArchiveStateCache();

  function archiveRecordId(record) {
    return typeof record === "string" ? record : record?.id;
  }

  function archiveCanonical(value) {
    if (Array.isArray(value)) return value.map(archiveCanonical);
    if (value && typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value).sort()) out[key] = archiveCanonical(value[key]);
      return out;
    }
    return value;
  }

  function archiveRecordEqual(left, right) {
    return JSON.stringify(archiveCanonical(left ?? null)) === JSON.stringify(archiveCanonical(right ?? null));
  }

  function archiveEntryMap(entries) {
    const map = new Map();
    for (const raw of entries) {
      const entry = normalizeArchivedEntry(raw);
      if (!entry || map.has(entry.id)) return null;
      map.set(entry.id, entry);
    }
    return map;
  }

  function reconcileArchiveSnapshots(baseEntries, localEntries, remoteEntries) {
    const local = archiveEntryMap(localEntries);
    const remote = archiveEntryMap(remoteEntries);
    if (!local || !remote) return { status: "unverified", local: localEntries, remote: remoteEntries };
    if (baseEntries === null) {
      const same = local.size === remote.size && [...local].every(([id, entry]) => archiveRecordEqual(entry, remote.get(id) || null));
      return same
        ? { status: "clean", entries: [...remote.values()], pending: [] }
        : { status: "unverified", local: localEntries, remote: remoteEntries };
    }
    const base = archiveEntryMap(baseEntries);
    if (!base) return { status: "unverified", local: localEntries, remote: remoteEntries };
    const ids = new Set([...base.keys(), ...local.keys(), ...remote.keys()]);
    const conflicts = [];
    const pending = [];
    for (const id of ids) {
      const original = base.get(id) || null;
      const desired = local.get(id) || null;
      const latest = remote.get(id) || null;
      if (archiveRecordEqual(original, desired) || archiveRecordEqual(desired, latest)) continue;
      if (!archiveRecordEqual(original, latest)) {
        conflicts.push(id);
        continue;
      }
      pending.push({ id, expected: latest, desired });
    }
    if (conflicts.length) return { status: "conflict", conflicts, local: localEntries, remote: remoteEntries };
    const merged = new Map(remote);
    for (const operation of pending) {
      if (operation.desired === null) merged.delete(operation.id);
      else merged.set(operation.id, operation.desired);
    }
    return { status: pending.length ? "pending" : "clean", entries: [...merged.values()], pending };
  }

  window.__PI_ENH_GET_PENDING_ARCHIVE_INTENTS__ = getPendingArchiveIntents;
  window.__PI_ENH_HAS_PENDING_ARCHIVE_INTENT__ = hasPendingArchiveIntent;

  function isValidArchiveRecord(record) {
    if (typeof record === "string") return Boolean(record) && record.length <= 512 && record.trim() === record;
    return Boolean(record && typeof record === "object" && !Array.isArray(record)
      && typeof record.id === "string" && Boolean(record.id) && record.id.length <= 512 && record.id.trim() === record.id);
  }

  async function readArchiveServerSnapshot() {
    const activeFetch = typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) throw new Error("当前环境无法读取服务端归档状态");
    let response;
    try {
      response = await activeFetch("/api/models-config", { cache: "no-store" });
    } catch (e) {
      throw new Error("无法读取服务端归档状态");
    }
    if (!response?.ok) throw new Error("服务端归档状态读取失败（HTTP " + (response?.status || "未知") + "）");
    let config;
    try {
      config = await response.json();
    } catch (e) {
      throw new Error("服务端归档状态格式无效");
    }
    if (!config || typeof config !== "object" || Array.isArray(config)
      || !config.providers || typeof config.providers !== "object" || Array.isArray(config.providers)
      || (config.archivedSessions !== undefined && !Array.isArray(config.archivedSessions))) {
      throw new Error("服务端归档状态格式无效");
    }
    const rawEntries = config.archivedSessions || [];
    const ids = rawEntries.map(archiveRecordId);
    if (!rawEntries.every(isValidArchiveRecord) || new Set(ids).size !== ids.length) {
      throw new Error("服务端归档状态格式无效");
    }
    const revision = config.archivedRevision === undefined ? 0 : config.archivedRevision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("服务端归档版本无效");
    return { rawEntries, entries: rawEntries.map(normalizeArchivedEntry).filter(Boolean), revision };
  }

  async function postArchiveOperations(operations) {
    if (!operations.length) return;
    const activeFetch = typeof window !== "undefined" && typeof window.fetch === "function"
      ? window.fetch.bind(window)
      : (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) throw new Error("当前环境无法提交归档操作");
    let response;
    try {
      response = await activeFetch("/api/archive-operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operations }),
      });
    } catch (e) {
      throw new Error("归档操作结果待确认");
    }
    if (!response?.ok) {
      // HTTP 状态可能由代理或上游生成；没有 API 明确的“未写入”回执时，一律保留为未知。
      const error = new Error(response?.status === 503 ? "归档服务响应待核对" : "归档操作结果待确认");
      error.archiveOutcome = "unknown";
      throw error;
    }
    let receipt;
    try {
      receipt = await response.json();
    } catch (e) {
      throw new Error("归档操作结果待确认");
    }
    if (!receipt || receipt.ok !== true) throw new Error("归档操作结果待确认");
  }

  function setArchiveSyncStatus(status, details = {}) {
    window.__PI_ENH_ARCHIVE_SYNC_STATUS__ = { status, ...details, at: Date.now() };
  }

  function refreshArchiveIntentView() {
    window.__PI_ENH_ARCHIVED_MANIFEST__ = readStoredArchivedEntries();
    try {
      if (typeof requestSessionListRefresh === "function") requestSessionListRefresh(false, true);
      if (typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") window.__PI_ENH_RERENDER_SESSIONS__();
      const panel = document.querySelector(".pi-enh-archived-panel");
      const nav = document.querySelector(".settings-section-tabs");
      if (panel && panel.style.display !== "none" && typeof renderArchivedPanel === "function") renderArchivedPanel(panel, nav);
    } catch (e) {}
  }

  function archiveOperationStateMatches(action, id, entries) {
    const exists = entries.some((entry) => archiveRecordId(entry) === id);
    return action === "archive" ? exists : !exists;
  }

  function buildArchiveOperations(specs, snapshot) {
    const records = new Map(snapshot.rawEntries.map((entry) => [archiveRecordId(entry), entry]));
    const operations = [];
    for (const spec of specs) {
      const expected = records.get(spec.id) ?? null;
      if (spec.action === "archive") {
        if (expected !== null) continue;
        operations.push({ id: spec.id, expected: null, desired: spec.entry });
      } else if (expected !== null) {
        operations.push({ id: spec.id, expected, desired: null });
      }
    }
    return operations;
  }

  async function performArchiveIntentMutation(inputSpecs) {
    if (!Array.isArray(inputSpecs) || inputSpecs.length === 0 || inputSpecs.length > 500) {
      return { ok: false, count: 0, error: "请选择有效的会话" };
    }
    const seen = new Set();
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) {
      return { ok: false, count: 0, pending: true, error: state.error || "归档状态无法核实，操作已禁用" };
    }
    if (state.operations.length) {
      const checked = await retryPendingArchiveIntents();
      return {
        ...checked,
        ok: false,
        pending: true,
        error: checked.error || "已有待确认操作；仅执行只读核对，未发送新操作",
      };
    }

    const specs = [];
    for (const raw of inputSpecs) {
      if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 512 || raw.id.trim() !== raw.id
        || !["archive", "restore"].includes(raw.action) || seen.has(raw.id)) {
        return { ok: false, count: 0, error: "请选择有效的会话" };
      }
      seen.add(raw.id);
      const local = state.snapshot.entries.find((entry) => entry.id === raw.id);
      const entry = normalizeArchivedEntry(raw.entry || local);
      if (raw.action === "archive" && !entry) return { ok: false, count: 0, error: "无法保留本地归档意图" };
      specs.push({ id: raw.id, action: raw.action, entry });
    }

    let versions;
    let begun;
    try {
      begun = await beginPendingArchiveIntents(specs, state.generation);
      versions = begun.versions;
    } catch (error) {
      return { ok: false, count: specs.length, pending: false, error: error?.message || "无法原子保存归档意图；未发送操作" };
    }

    refreshArchiveIntentView();
    setArchiveSyncStatus("pending", { ids: specs.map((spec) => spec.id) });

    let submissionStarted = false;
    try {
      const before = await readArchiveServerSnapshot();
      const afterBegin = await readArchiveStateFresh();
      if (afterBegin.invalid || afterBegin.legacy.blocked
        || specs.some((spec) => afterBegin.operations.find((item) => item.sessionId === spec.id)?.operationId !== versions.get(spec.id))) {
        throw new Error("归档意图身份或持久状态发生变化");
      }

      const operations = buildArchiveOperations(specs, before);
      if (operations.length) {
        if (!await setPendingArchiveOutcome(versions, "unknown")) {
          throw new Error("无法原子保存待确认状态，未发送操作");
        }
        submissionStarted = true;
        await postArchiveOperations(operations);
      }

      const after = operations.length ? await readArchiveServerSnapshot() : before;
      if (!specs.every((spec) => archiveOperationStateMatches(spec.action, spec.id, after.rawEntries))) {
        throw new Error("服务端尚未确认归档状态");
      }

      const stateBeforeCommit = await readArchiveStateFresh();
      if (stateBeforeCommit.invalid || stateBeforeCommit.legacy.blocked) {
        throw new Error("归档状态无法核实；本地意图保留");
      }
      const nextEntries = stateBeforeCommit.snapshot.entries.slice();
      for (const spec of specs) {
        if (spec.action === "restore") {
          const index = nextEntries.findIndex((entry) => entry.id === spec.id);
          if (index >= 0) nextEntries.splice(index, 1);
        } else {
          const confirmed = after.entries.find((entry) => entry.id === spec.id) || spec.entry;
          const index = nextEntries.findIndex((entry) => entry.id === spec.id);
          if (index >= 0) nextEntries[index] = mergeSingleArchivedEntry(nextEntries[index], confirmed);
          else nextEntries.unshift(confirmed);
        }
      }
      const committed = await commitArchiveSnapshotAndBase(
        stateBeforeCommit.generation,
        nextEntries,
        after.entries,
        after.revision,
        versions,
      );
      if (!committed.ok) throw new Error(committed.error || "服务端已确认，但本地事务未提交；意图仍保留");

      for (const spec of specs) {
        if (spec.action === "archive") {
          unmarkSessionAsRecentlyRestored(spec.id);
          markSessionAsRecentlyArchived(spec.id);
        } else {
          markSessionAsRecentlyRestored(spec.id);
          unmarkSessionAsRecentlyArchived(spec.id);
        }
      }
      hasPendingArchivedPush = false;
      window.__PI_ENH_ARCHIVED_MANIFEST__ = readStoredArchivedEntries();
      delete window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__;
      setArchiveSyncStatus("clean", { revision: after.revision });
      refreshArchiveIntentView();
      return { ok: true, count: specs.length, revision: after.revision };
    } catch (error) {
      const outcome = !submissionStarted || error?.archiveOutcome === "not-submitted" ? "not-submitted" : "unknown";
      await setPendingArchiveOutcome(versions, outcome);
      const message = error?.message || "归档操作结果待确认";
      setArchiveSyncStatus(message.includes("冲突") ? "conflict" : "unverified", { ids: specs.map((spec) => spec.id), outcome });
      refreshArchiveIntentView();
      return {
        ok: false,
        count: specs.length,
        pending: true,
        error: message + "；本地意图已保留，不会自动重放",
      };
    }
  }

  async function archiveSessions(sessionEntries) {
    if (!Array.isArray(sessionEntries) || sessionEntries.length === 0 || sessionEntries.length > 500) {
      return { ok: false, count: 0, error: "请选择有效的会话" };
    }
    const seen = new Set();
    const specs = [];
    for (const raw of sessionEntries) {
      if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 512
        || raw.id.trim() !== raw.id || seen.has(raw.id)) {
        return { ok: false, count: sessionEntries.length, error: "请选择有效的会话" };
      }
      const entry = normalizeArchivedEntry(raw);
      if (!entry || entry.id !== raw.id) {
        return { ok: false, count: sessionEntries.length, error: "所选会话信息无效，未发送归档操作" };
      }
      seen.add(raw.id);
      specs.push({ id: raw.id, action: "archive", entry });
    }
    return performArchiveIntentMutation(specs);
  }

  window.__PI_ENH_ARCHIVE_SESSIONS__ = archiveSessions;

  async function retryPendingArchiveIntents() {
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) {
      return { ok: false, count: 0, error: state.error || "归档状态无法核实，未发送操作" };
    }
    const operations = state.operations.slice();
    if (!operations.length) {
      return { ok: false, count: 0, checked: false, error: "当前没有待确认操作" };
    }
    try {
      const current = await readArchiveServerSnapshot();
      let matchedCount = 0;
      const matched = new Map();
      for (const operation of operations) {
        if (archiveOperationStateMatches(operation.action, operation.sessionId, current.rawEntries)) {
          matchedCount++;
          matched.set(operation.sessionId, operation.operationId);
        }
      }
      if (matched.size) await setPendingArchiveOutcome(matched, "observed-match");
      window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__ = current.entries;
      setArchiveSyncStatus(matchedCount === operations.length ? "pending-verified" : "conflict", {
        checkedAtRevision: current.revision,
        ids: operations.map((operation) => operation.sessionId),
        matchedIds: [...matched.keys()],
        readOnly: true,
      });
      return {
        ok: false,
        count: operations.length,
        pending: true,
        checked: true,
        matchedCount,
        revision: current.revision,
        error: matchedCount === operations.length
          ? "服务端当前状态与待确认意图一致，但无法据此归因原操作；意图保留且未重发"
          : "服务端状态与本地意图冲突；双方状态均保留，未发送操作",
      };
    } catch (error) {
      return {
        ok: false,
        count: operations.length,
        pending: true,
        checked: false,
        error: "无法读取服务端状态；原本地意图已保留，未发送操作",
      };
    }
  }

  async function reissueNotSubmittedArchiveIntents() {
    const result = await retryPendingArchiveIntents();
    return {
      ...result,
      ok: false,
      pending: true,
      error: "已执行只读核对；旧待确认意图仍保留。当前状态存储无法安全区分原意图与新提交，本入口不会重新发送",
    };
  }

  window.__PI_ENH_RETRY_PENDING_ARCHIVE_INTENTS__ = retryPendingArchiveIntents;
  window.__PI_ENH_REISSUE_NOT_SUBMITTED_ARCHIVE_INTENTS__ = reissueNotSubmittedArchiveIntents;

  async function archiveFenceCapability(sessionId, archivedAt) {
    if (typeof sessionId !== "string" || !sessionId || typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) return false;
    try {
      const url = "/api/archive-intent-fence?id=" + encodeURIComponent(sessionId) + "&archivedAt=" + encodeURIComponent(String(archivedAt));
      const response = await window.fetch(url, { cache: "no-store" });
      if (!response?.ok) return false;
      return (await response.json())?.available === true;
    } catch (_) { return false; }
  }
  window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__ = archiveFenceCapability;

  // Fence this exact legacy archive submission before acknowledging its unknown outcome.
  // The server must run the fence-aware archive route for every incoming request.
  async function fencePendingArchiveIntent(sessionId, operationId) {
    const state = await readArchiveStateFresh();
    if (state.invalid || state.legacy.blocked) return { ok: false, error: "归档状态无法核实，意图已保留" };
    const operation = state.operations.find((item) => item.sessionId === sessionId && item.operationId === operationId);
    const archivedAt = operation?.entry?.archivedAt;
    if (!operation || operation.legacy || operation.action !== "archive" || operation.outcome !== "unknown"
      || typeof archivedAt !== "number" || !Number.isFinite(archivedAt) || archivedAt <= 0) {
      return { ok: false, error: "归档意图身份或状态已变化，原意图已保留" };
    }
    let receipt;
    try {
      const response = await window.fetch("/api/archive-intent-fence", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: sessionId, archivedAt }),
      });
      if (!response?.ok) throw new Error("fence not confirmed");
      receipt = await response.json();
      if (receipt?.ok !== true || receipt.id !== sessionId || receipt.archivedAt !== archivedAt
        || !Number.isSafeInteger(receipt.revision) || receipt.revision < 0
        || (receipt.current !== null && (!isValidArchiveRecord(receipt.current) || archiveRecordId(receipt.current) !== sessionId))) {
        throw new Error("invalid fence receipt");
      }
    } catch (_) {
      return { ok: false, error: "无法确认服务端栅栏；归档意图已保留" };
    }
    if (receipt.current !== null) {
      return { ok: false, error: "服务端当前已归档；栅栏已保存，本地意图和快照继续保留" };
    }
    const result = await mutateArchiveState((draft) => {
      const item = draft.operations.find((candidate) => candidate.sessionId === sessionId && candidate.operationId === operationId);
      if (draft.legacy.blocked || draft.generation !== state.generation || !item
        || item.action !== "archive" || item.outcome !== "unknown" || item.entry?.archivedAt !== archivedAt) {
        return { ok: false, error: "本地归档状态已变化，意图已保留" };
      }
      draft.operations = draft.operations.filter((candidate) => candidate !== item);
      return { ok: true, changed: true, value: true };
    });
    if (!result?.ok || !result.value) return { ok: false, error: result?.error || "本地意图未解除" };
    refreshArchiveIntentView();
    return { ok: true, current: receipt.current, revision: receipt.revision };
  }

  window.__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__ = fencePendingArchiveIntent;

  let pendingPersistArchivedTimer = null;
  let pendingPersistArchivedResolvers = [];
  let latestArchivedEntriesToPersist = null;
  let hasPendingArchivedPush = false;
  let archivedPersistSeq = 0;
  function getArchiveStateEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_ARCHIVE_STATE_ENGINE__ : null;
  }
  function getArchiveStateEngineDeps() {
    return {
      isDisposed: () => isDisposed,
      isLoginPage: () => (typeof isLoginPage === "function" ? isLoginPage() : false),
      isPluginEnabled,
      getPluginSetting,
      setPluginSetting,
      knownSessionsMap,
      knownSessionTitles,
      computeSessionTitle,
      readArchiveStateFresh,
      writeStoredArchivedEntries,
      readStoredArchivedEntries,
      commitArchiveSnapshotAndBase,
      readArchiveServerSnapshot,
      reconcileArchiveSnapshots,
      normalizeArchivedEntry,
      archiveEntryMap,
      archiveRecordEqual,
      setArchiveSyncStatus,
      refreshArchiveIntentView,
      performArchiveIntentMutation,
      getLocalArchivedRevision,
      setLocalArchivedRevision,
      readStoredSessionIds,
      writeStoredSessionIds,
      getPinnedStorageKey: () => PINNED_SESSION_STORAGE_KEY,
      getArchivedStorageKey: () => ARCHIVED_SESSION_STORAGE_KEY,
      getCrossDeviceSyncChannel: () => (typeof crossDeviceSyncChannel !== "undefined" ? crossDeviceSyncChannel : null),
      runWithModelsConfigLock,
      fetchModelsConfigBounded,
      requestSessionListRefresh,
      reconcileUnreadSessions,
      isSessionRecentlyArchived,
      getLatestKnownSessionGroups: () => latestKnownSessionGroups,
      processSessionGroups,
      syncSessionSectionHeaders,
      renderArchivedPanel,
      showToast,
      sessionArchiveIcon,
    };
  }
  function persistArchivedSessionsToServer(entriesToPersist, customRevision, immediate = false, automatic = false) {
    return getArchiveStateEngine()?.persistArchivedSessionsToServer?.(entriesToPersist, customRevision, immediate, automatic, getArchiveStateEngineDeps()) || Promise.resolve(false);
  }
  function syncArchivedTitles() {
    return getArchiveStateEngine()?.syncArchivedTitles?.(getArchiveStateEngineDeps()) || Promise.resolve();
  }
  function syncManifestArchivedEntries(force = false) {
    return getArchiveStateEngine()?.syncManifestArchivedEntries?.(force, getArchiveStateEngineDeps()) || Promise.resolve();
  }
  window.__PI_ENH_SYNC_ARCHIVED_TITLES__ = syncArchivedTitles;
  window.__PI_ENH_SYNC_MANIFEST_ARCHIVED__ = syncManifestArchivedEntries;
  window.__PI_ENH_PERSIST_ARCHIVED_TO_SERVER__ = persistArchivedSessionsToServer;
  window.__PI_ENH_GET_LOCAL_ARCHIVED_REVISION__ = getLocalArchivedRevision;
  window.__PI_ENH_SET_LOCAL_ARCHIVED_REVISION__ = setLocalArchivedRevision;

  function getLocalPinnedRevision() { return getArchiveStateEngine()?.getLocalPinnedRevision?.() || 0; }
  function setLocalPinnedRevision(rev) { getArchiveStateEngine()?.setLocalPinnedRevision?.(rev); }
  function readManifestPinnedIds() { return getArchiveStateEngine()?.readManifestPinnedIds?.() || []; }
  function persistPinnedSessionsToServer(pinnedIdsSet) {
    return getArchiveStateEngine()?.persistPinnedSessionsToServer?.(pinnedIdsSet, getArchiveStateEngineDeps()) || Promise.resolve(false);
  }
  function syncManifestPinnedEntries(force = false) {
    return getArchiveStateEngine()?.syncManifestPinnedEntries?.(force, getArchiveStateEngineDeps()) || Promise.resolve();
  }
  window.__PI_ENH_SYNC_MANIFEST_PINNED__ = syncManifestPinnedEntries;
  window.__PI_ENH_PERSIST_PINNED_TO_SERVER__ = persistPinnedSessionsToServer;

  function readStoredSessionIds(storageKey) {
    if (storageKey === ARCHIVED_SESSION_STORAGE_KEY) {
      return new Set(readStoredArchivedEntries().map((e) => e.id));
    }
    let localParsed = [];
    let hasLocalRecord = false;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw !== null) {
        hasLocalRecord = true;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) localParsed = parsed.filter((id) => typeof id === "string" && id);
      }
    } catch (e) {}

    if (storageKey === PINNED_SESSION_STORAGE_KEY) {
      // 若本地从未保存过置顶数据，以统一清单初始化；若已有本地记录，严格以本地状态为准
      if (!hasLocalRecord) {
        const manifestIds = readManifestPinnedIds();
        if (manifestIds.length > 0) {
          return new Set(manifestIds);
        }
      }
    }
    return new Set(localParsed);
  }

  function writeStoredSessionIds(storageKey, ids) {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...ids]));
    } catch (e) {}
  }

  // 已确认删除的 ID 只在短暂同步窗口内隐藏；失败时必须显式恢复。
  function isSessionDeleted(sessionId) {
    if (!sessionId) return false;
    if (pendingDeletedSessionIds.has(sessionId)) return true;
    const expiresAt = confirmedDeletedSessionIds.get(sessionId);
    if (expiresAt) {
      if (Date.now() < expiresAt) return true;
      confirmedDeletedSessionIds.delete(sessionId);
    }
    return false;
  }

  function markSessionAsDeleted(sessionId, retentionMs = 60000) {
    if (!sessionId) return;
    pendingDeletedSessionIds.add(sessionId);
    confirmedDeletedSessionIds.set(sessionId, Date.now() + retentionMs);
    // Drop queued metadata work and cancel in-flight reads before the server deletes the file.
    for (let i = pendingModelMetadataQueue.length - 1; i >= 0; i--) {
      if (pendingModelMetadataQueue[i] === sessionId) pendingModelMetadataQueue.splice(i, 1);
    }
    sessionModelControllers.get(sessionId)?.abort();
    try {
      if (typeof window !== "undefined" && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
        window.__PI_ENH_RERENDER_SESSIONS__();
      }
    } catch (e) {}
  }

  function markSessionDeleteConfirmed(sessionId, retentionMs = 60000) {
    if (!sessionId) return;
    pendingDeletedSessionIds.delete(sessionId);
    confirmedDeletedSessionIds.set(sessionId, Date.now() + retentionMs);
  }

  function restoreSessionDeleteState(sessionId) {
    if (!sessionId) return;
    pendingDeletedSessionIds.delete(sessionId);
    confirmedDeletedSessionIds.delete(sessionId);
    publishSessionModelMetadata(sessionId);
    try {
      if (typeof window !== "undefined" && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") {
        window.__PI_ENH_RERENDER_SESSIONS__();
      }
    } catch (e) {}
  }

  function cleanupDeletedSessionEverywhere(sessionId) {
    if (!sessionId) return;
    try { sessionMemoryCache.delete(sessionId); } catch (e) {}
    try { void invalidatePersistentSession(sessionId); } catch (e) {}
    try { knownSessionsMap.delete(sessionId); } catch (e) {}
    try { knownSessionTitles.delete(sessionId); } catch (e) {}
    try { persistentSessionEpochs.delete(sessionId); } catch (e) {}
    try { markSessionRunning(sessionId, false); } catch (e) {}
    try {
      const pinnedIds = readStoredSessionIds(PINNED_SESSION_STORAGE_KEY);
      if (pinnedIds.has(sessionId)) {
        pinnedIds.delete(sessionId);
        writeStoredSessionIds(PINNED_SESSION_STORAGE_KEY, pinnedIds);
        if (Array.isArray(window.__PI_ENH_PINNED_MANIFEST__)) {
          window.__PI_ENH_PINNED_MANIFEST__ = window.__PI_ENH_PINNED_MANIFEST__.filter((e) => (typeof e === "string" ? e !== sessionId : e?.id !== sessionId));
        }
        void persistPinnedSessionsToServer(pinnedIds);
      }
      // A deleted native Codex session must not be restored by the Pi archive cleanup.
      if (!sessionId.startsWith("codex:")) {
        void restoreArchivedSession(sessionId).then((result) => {
          if (!result?.ok) console.error("[pi-enh] 删除会话后的归档还原未确认:", result?.error || "状态待确认");
        });
      }
      try { clearSessionTags(sessionId); } catch (e) {}
      try {
        const uIds = readUnreadSessionIds();
        if (uIds.has(sessionId)) {
          uIds.delete(sessionId);
          writeUnreadSessionIds(uIds);
          if (typeof window !== "undefined" && typeof window.__PI_ENH_SET_UNREAD_SESSION__ === "function") {
            window.__PI_ENH_SET_UNREAD_SESSION__(sessionId, false);
          }
        }
      } catch (e) {}
    } catch (e) {}
  }

  latestKnownSessionGroups = [];
  let activeSessionFilterTagId = "all";
  let microtaskSidebarSyncPending = false;

  function getSearchTagFilterState() {
    const tags = readSessionTagsDefinitions().filter((tag) => typeof tag.id === "string" && typeof tag.name === "string").map((tag) => {
      const color = typeof tag.color === "string" ? tag.color : "";
      const palette = getTagPaletteItem(color);
      return { id: tag.id, name: tag.name, color: palette.color, bg: palette.bg, border: palette.border };
    });
    return { enabled: isPluginEnabled("session-tags"), activeTagId: activeSessionFilterTagId, tags, mappings: readSessionTagMappings() };
  }

  function setSearchTagFilter(id) {
    if (!isPluginEnabled("session-tags") || typeof id !== "string") return;
    if (id !== "all" && !readSessionTagsDefinitions().some((tag) => tag.id === id)) return;
    const next = id === "all" || id === activeSessionFilterTagId ? "all" : id;
    if (next === activeSessionFilterTagId) return;
    activeSessionFilterTagId = next;
    syncSessionTags();
  }

  function scheduleImmediateSidebarRowsSync() {
    if (microtaskSidebarSyncPending) return;
    microtaskSidebarSyncPending = true;
    queueMicrotask(() => {
      microtaskSidebarSyncPending = false;
      if (isDisposed) return;
      if (typeof syncSidebarRowsImmediate === "function") {
        syncSidebarRowsImmediate();
      } else if (typeof syncSessionSectionHeaders === "function") {
        syncSessionSectionHeaders();
      }
    });
  }

  function processSessionGroups(groups) {
    if (!Array.isArray(groups)) return groups;
    const isPinArchiveEnabled = isPluginEnabled("session-pin-archive");
    const pinnedIds = isPinArchiveEnabled ? readStoredSessionIds(PINNED_SESSION_STORAGE_KEY) : new Set();
    const archivedIds = isPinArchiveEnabled ? readStoredSessionIds(ARCHIVED_SESSION_STORAGE_KEY) : new Set();

    const filtered = [];
    const presentRootIds = new Set();
    const tagMappings = (isPluginEnabled("session-tags") && activeSessionFilterTagId !== "all") ? readSessionTagMappings() : null;

    for (const group of groups) {
      const rootId = group?.root?.id;
      if (!rootId) continue;
      if (group.root) {
        const prev = knownSessionsMap.get(rootId);
        if (!prev || !prev.modified || (group.root.modified && group.root.modified > prev.modified)) {
          knownSessionsMap.set(rootId, group.root);
          knownSessionTitles.set(rootId, computeSessionTitle(group.root));
        } else if (!knownSessionTitles.has(rootId)) {
          knownSessionTitles.set(rootId, computeSessionTitle(group.root));
        }
      }
      if (archivedIds.has(rootId) || isSessionDeleted(rootId)) {
        continue;
      }
      // 标签快速过滤：若选中了某个特定标签，仅保留拥有该标签的会话
      if (tagMappings && activeSessionFilterTagId !== "all") {
        const tIds = tagMappings[rootId];
        if (!Array.isArray(tIds) || !tIds.includes(activeSessionFilterTagId)) {
          continue;
        }
      }
      if (Array.isArray(group.subagents) && group.subagents.length > 0) {
        group.subagents = group.subagents.filter((sub) => sub?.id && !isSessionDeleted(sub.id));
      }
      filtered.push(group);
      presentRootIds.add(rootId);
    }

    const isGroupPinned = (group) => {
      const root = group && group.root;
      if (!root || !root.id) return false;
      if (root.id.startsWith("codex:") || typeof root.pinned === "boolean") {
        return root.pinned === true;
      }
      return pinnedIds.has(root.id);
    };

    // 置顶排序：仅对当前项目/工作区原生存活的会话按置顶状态排在最前，
    // 严格按所属项目隔离，严禁将其他项目的置顶会话跨工作区注入当前列表
    const result = !isPinArchiveEnabled
      ? filtered
      : filtered.sort((left, right) => Number(isGroupPinned(right)) - Number(isGroupPinned(left)));

    latestKnownSessionGroups = result;
    scheduleImmediateSidebarRowsSync();
    return result;
  }

  // ==========================================
  // 会话置顶与最近分组小标题 (Session Section Headers)
  // ==========================================
  const SESSION_PINNED_HEADER_HEIGHT = 28;
  SESSION_RECENTS_HEADER_HEIGHT = 34;
  SESSION_NORMAL_ITEM_HEIGHT = 54;
  SESSION_TAGGED_ITEM_HEIGHT = 72;
  const SESSION_TAG_ROW_EXTRA = 18; // 72 - 54

  // 虚拟列表布局快照与前缀高度缓存 (单次布局批次 O(N+K)，零 TTL 强一致性)
  function ensureSessionLayoutSnapshot(groups) {
    return getSidebarMetadataEngine()?.ensureSessionLayoutSnapshot?.(groups, getSidebarMetadataEngineDeps()) || null;
  }
  function getSessionItemHeight(sessionId) {
    return getSidebarMetadataEngine()?.getSessionItemHeight?.(sessionId, getSidebarMetadataEngineDeps()) || SESSION_NORMAL_ITEM_HEIGHT;
  }
  function getSessionSectionLayout(groups) {
    if (!Array.isArray(groups) || groups.length === 0) {
      return {
        pinnedCount: 0,
        pinnedHeaderHeight: SESSION_PINNED_HEADER_HEIGHT,
        recentsTop: null,
        recentsHeaderHeight: SESSION_RECENTS_HEADER_HEIGHT,
      };
    }
    const snapshot = ensureSessionLayoutSnapshot(groups);
    const pinnedCount = snapshot?.pinnedCount || 0;
    return {
      pinnedCount,
      pinnedHeaderHeight: SESSION_PINNED_HEADER_HEIGHT,
      recentsTop: pinnedCount > 0 && pinnedCount < groups.length ? snapshot.recentsHeaderTop : null,
      recentsHeaderHeight: SESSION_RECENTS_HEADER_HEIGHT,
    };
  }

  function getPinnedSessionCount(groups) {
    return getSessionSectionLayout(groups).pinnedCount;
  }

  function getSessionHeadersHeight(groups) {
    if (!Array.isArray(groups) || groups.length === 0) return 0;
    const snapshot = ensureSessionLayoutSnapshot(groups);
    return snapshot ? snapshot.headersHeight : 0;
  }

  function getPinnedSessionCount(groups) { return getSessionSectionLayout(groups).pinnedCount; }
  function getSessionHeadersHeight(groups) {
    if (!Array.isArray(groups) || groups.length === 0) return 0;
    const snapshot = ensureSessionLayoutSnapshot(groups);
    return snapshot ? snapshot.headersHeight : 0;
  }
  function getSessionItemTop(index, groups) {
    const engine = getSidebarMetadataEngine();
    if (engine?.getSessionItemTop) return engine.getSessionItemTop(index, groups, getSidebarMetadataEngineDeps(), getPinnedSessionCount);
    return 54 * index;
  }
  function getSessionHeaders(r, groups) {
    return getSidebarMetadataEngine()?.getSessionHeaders?.(r, groups, getSessionSectionLayout) || [];
  }
  function resolveVirtualContainerSessionGroups(entries) {
    return getSidebarMetadataEngine()?.resolveVirtualContainerSessionGroups?.(entries, latestKnownSessionGroups) || null;
  }
  function removeSessionSectionHeaders(targetContainer = null) {
    if (typeof document === "undefined") return;
    const scope = targetContainer && typeof targetContainer.querySelectorAll === "function" ? targetContainer : document;
    const fallbackNodes = scope.querySelectorAll('.pi-enh-session-section-header[data-pi-enh-fallback="true"]');
    if (!fallbackNodes || fallbackNodes.length === 0) return;
    const doRemove = () => {
      for (const node of fallbackNodes) {
        if (typeof node.closest === "function" && node.closest("[data-pi-native-session-list-root='true']")) continue;
        if (targetContainer && node.parentElement !== targetContainer) continue;
        node.remove();
      }
    };
    if (typeof withMutationGuard === "function") {
      withMutationGuard(doRemove);
    } else {
      doRemove();
    }
  }

  function applySessionSectionHeaderStyle(el, section, topPx) {
    if (!el || !el.style) return;
    const isPinned = section === "pinned";
    const expectedHeight = (isPinned ? SESSION_PINNED_HEADER_HEIGHT : SESSION_RECENTS_HEADER_HEIGHT) + "px";
    const expectedTop = isPinned ? "0px" : topPx;
    const expectedAlign = isPinned ? "center" : "flex-end";
    const expectedText = isPinned ? "Pinned" : "Recents";

    if (el.style.position !== "absolute") el.style.position = "absolute";
    if (el.style.top !== expectedTop) el.style.top = expectedTop;
    if (el.style.left !== "0px") el.style.left = "0px";
    if (el.style.right !== "0px") el.style.right = "0px";
    if (el.style.height !== expectedHeight) el.style.height = expectedHeight;
    if (el.style.display !== "flex") el.style.display = "flex";
    if (el.style.alignItems !== expectedAlign) el.style.alignItems = expectedAlign;
    if (el.style.paddingLeft !== "14px") el.style.paddingLeft = "14px";
    if (el.style.paddingRight !== "8px") el.style.paddingRight = "8px";
    if (!isPinned && el.style.paddingBottom !== "5px") el.style.paddingBottom = "5px";
    if (el.style.fontSize !== "12px") el.style.fontSize = "12px";
    if (el.style.fontWeight !== "500") el.style.fontWeight = "500";
    if (el.style.color !== "var(--text, #f4f4f5)") el.style.color = "var(--text, #f4f4f5)";
    if (el.style.userSelect !== "none") el.style.userSelect = "none";
    if (el.style.pointerEvents !== "none") el.style.pointerEvents = "none";
    if (el.style.letterSpacing !== "0.01em") el.style.letterSpacing = "0.01em";
    if (el.textContent !== expectedText) el.textContent = expectedText;
  }

  function syncSessionSectionHeaders() {
    if (isDisposed || typeof document === "undefined") return;

    if (!Array.isArray(latestKnownSessionGroups) || !latestKnownSessionGroups.length) {
      if (Array.isArray(window.__PI_ENH_EARLY_SESSION_GROUPS__) && window.__PI_ENH_EARLY_SESSION_GROUPS__.length > 0) {
        processSessionGroups(window.__PI_ENH_EARLY_SESSION_GROUPS__);
      }
    }

    const rows = document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]");
    if (!rows || rows.length === 0) {
      removeSessionSectionHeaders();
      return;
    }

    const containerMap = new Map();
    for (const row of rows) {
      const sid = row.getAttribute("data-pi-enh-session-id") || row.dataset?.piEnhSessionId;
      if (!sid) continue;
      const wrapper = row.parentElement;
      if (!wrapper || wrapper.tagName !== "DIV" || wrapper.style.position !== "absolute") continue;
      const container = wrapper.parentElement;
      if (!container || container.tagName !== "DIV" || container.style.position !== "relative") continue;
      if (typeof container.closest === "function" && container.closest(".settings-dialog-backdrop, [role='dialog']")) continue;
      let list = containerMap.get(container);
      if (!list) {
        list = [];
        containerMap.set(container, list);
      }
      list.push({ row, wrapper, sid });
    }

    if (containerMap.size === 0) {
      removeSessionSectionHeaders();
      return;
    }

    const headersFeatureActive = isPluginEnabled("session-pin-archive") && isPluginEnabled("session-section-headers");

    const syncDom = () => {
      const activePinnedContainers = new Set();

      for (const [container, entries] of containerMap.entries()) {
        if (container.getAttribute("data-pi-native-session-list-root") === "true") continue;
        const childHeaders = Array.from(container.children).filter(
          (el) => el.classList && el.classList.contains("pi-enh-session-section-header")
        );
        const nativeHeaders = childHeaders.filter(
          (el) => el.getAttribute("data-pi-enh-fallback") !== "true"
        );
        const fallbackHeaders = childHeaders.filter(
          (el) => el.getAttribute("data-pi-enh-fallback") === "true"
        );

        if (nativeHeaders.length > 0) {
          for (const fh of fallbackHeaders) fh.remove();
          continue;
        }

        const resolved = headersFeatureActive
          ? resolveVirtualContainerSessionGroups(entries)
          : null;

        if (!resolved) {
          for (const fh of fallbackHeaders) fh.remove();
          continue;
        }

        const groups = resolved.groups;
        const pinnedCount = getPinnedSessionCount(groups);
        const total = groups.length;

        if (pinnedCount <= 0) {
          for (const fh of fallbackHeaders) fh.remove();
          continue;
        }

        activePinnedContainers.add(container);

        const pinnedCandidates = fallbackHeaders.filter(
          (el) => el.classList.contains("pi-enh-session-section-pinned") || el.getAttribute("data-pi-enh-section") === "pinned"
        );
        let pinnedEl = pinnedCandidates[0] || null;
        for (let i = 1; i < pinnedCandidates.length; i++) {
          pinnedCandidates[i].remove();
        }
        if (!pinnedEl) {
          pinnedEl = document.createElement("div");
          pinnedEl.className = "pi-enh-session-section-header pi-enh-session-section-pinned";
          pinnedEl.setAttribute("data-pi-enh-section", "pinned");
          pinnedEl.setAttribute("data-pi-enh-fallback", "true");
        }
        applySessionSectionHeaderStyle(pinnedEl, "pinned", "0px");
        if (pinnedEl.parentElement !== container) {
          container.insertBefore(pinnedEl, container.firstChild);
        }

        const recentsCandidates = fallbackHeaders.filter(
          (el) => el.classList.contains("pi-enh-session-section-recents") || el.getAttribute("data-pi-enh-section") === "recents"
        );
        let recentsEl = recentsCandidates[0] || null;
        for (let i = 1; i < recentsCandidates.length; i++) {
          recentsCandidates[i].remove();
        }

        const { recentsTop } = getSessionSectionLayout(groups);
        if (recentsTop !== null && pinnedCount < total) {
          const recentsTopPx = recentsTop + "px";
          if (!recentsEl) {
            recentsEl = document.createElement("div");
            recentsEl.className = "pi-enh-session-section-header pi-enh-session-section-recents";
            recentsEl.setAttribute("data-pi-enh-section", "recents");
            recentsEl.setAttribute("data-pi-enh-fallback", "true");
          }
          applySessionSectionHeaderStyle(recentsEl, "recents", recentsTopPx);
          if (recentsEl.parentElement !== container) {
            container.insertBefore(recentsEl, pinnedEl.nextSibling);
          }
        } else if (recentsEl) {
          recentsEl.remove();
          recentsEl = null;
        }

        for (const fh of fallbackHeaders) {
          if (fh !== pinnedEl && fh !== recentsEl && fh.parentElement === container) {
            fh.remove();
          }
        }
      }

      for (const stray of document.querySelectorAll('.pi-enh-session-section-header[data-pi-enh-fallback="true"]')) {
        if (!stray.parentElement || !activePinnedContainers.has(stray.parentElement)) {
          stray.remove();
        }
      }
    };

    if (typeof withMutationGuard === "function") {
      withMutationGuard(syncDom);
    } else {
      syncDom();
    }
  }

  if (Array.isArray(activeCleanups)) {
    activeCleanups.push(() => {
      removeSessionSectionHeaders();
    });
  }

  window.__PI_ENH_GET_SESSION_HEADERS_HEIGHT__ = getSessionHeadersHeight;
  window.__PI_ENH_GET_SESSION_HEADERS__ = getSessionHeaders;
  window.__PI_ENH_GET_SESSION_SECTION_LAYOUT__ = getSessionSectionLayout;
  window.__PI_ENH_GET_SESSION_ITEM_TOP__ = getSessionItemTop;
  window.__PI_ENH_GET_SESSION_ITEM_HEIGHT__ = getSessionItemHeight;
  window.__PI_ENH_GET_PINNED_SESSION_COUNT__ = getPinnedSessionCount;
  window.__PI_ENH_SYNC_SESSION_SECTION_HEADERS__ = syncSessionSectionHeaders;
  window.__PI_ENH_REMOVE_SESSION_SECTION_HEADERS__ = removeSessionSectionHeaders;

  function toggleSessionPin(sessionId) {
    return Boolean(getArchiveStateEngine()?.toggleSessionPin?.(sessionId, getArchiveStateEngineDeps()));
  }
  async function archiveSession(sessionId, meta = {}) {
    return (await getArchiveStateEngine()?.archiveSession?.(sessionId, meta, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function restoreArchivedSessions(sessionIds) {
    return (await getArchiveStateEngine()?.restoreArchivedSessions?.(sessionIds, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function restoreArchivedSession(sessionId) {
    return (await getArchiveStateEngine()?.restoreArchivedSession?.(sessionId, getArchiveStateEngineDeps())) || { ok: false, count: 0, error: "归档引擎未就绪" };
  }
  async function handleSessionWakeupIfArchived(sessionId) {
    return Boolean(await getArchiveStateEngine()?.handleSessionWakeupIfArchived?.(sessionId, getArchiveStateEngineDeps()));
  }
  function getArchiveRetentionDays() {
    return getArchiveStateEngine()?.getArchiveRetentionDays?.(getArchiveStateEngineDeps()) ?? 60;
  }
  function setArchiveRetentionDays(days) {
    return getArchiveStateEngine()?.setArchiveRetentionDays?.(days, getArchiveStateEngineDeps());
  }
  async function purgeExpiredArchives() {
    return (await getArchiveStateEngine()?.purgeExpiredArchives?.(getArchiveStateEngineDeps())) || 0;
  }
  function getSessionProjectKey(session) {
    return String(session?.projectKey || session?.projectRoot || session?.cwd || "other")
      .trim()
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  function isSessionInCurrentProject(session, currentProjectKey) {
    if (!currentProjectKey) return true;
    const sessionKey = getSessionProjectStatusKey(session);
    if (!sessionKey) return false;
    if (sessionKey === currentProjectKey) return true;
    if (sessionKey.startsWith(currentProjectKey + "\\")) return true;
    return false;
  }

  function processSearchResults(results) {
    if (!Array.isArray(results) || results.length === 0) {
      return results;
    }
    const isFoldingEnabled = isPluginEnabled("session-search-project-folding");
    const isArchivePluginEnabled = isPluginEnabled("session-pin-archive");
    const archivedIds = isArchivePluginEnabled ? readStoredSessionIds(ARCHIVED_SESSION_STORAGE_KEY) : new Set();
    const currentProjectKey = getCurrentProjectStatusKey();
    const classifications = results.map((item) => {
      const sessionId = item.session?.id;
      if (sessionId && archivedIds.has(sessionId)) return { group: "archived" };
      if (isFoldingEnabled && currentProjectKey && !isSessionInCurrentProject(item.session, currentProjectKey)) {
        const projectKey = getSessionProjectKey(item.session);
        return { group: "other", projectKey, projectTitle: item.session?.projectRoot || item.session?.cwd || "其他项目" };
      }
      return { group: "current" };
    });
    const otherSearchCount = classifications.filter((value) => value.group === "other").length;
    const firstOtherIndex = classifications.findIndex((value) => value.group === "other");
    const firstProjectIndexes = new Map();
    const projectCounts = new Map();
    classifications.forEach((value, index) => {
      if (value.group !== "other") return;
      projectCounts.set(value.projectKey, (projectCounts.get(value.projectKey) || 0) + 1);
      if (!firstProjectIndexes.has(value.projectKey)) firstProjectIndexes.set(value.projectKey, index);
    });

    // Keep the API's single global recency order. Group fields only annotate
    // existing rows so fold/archive controls never move results across groups.
    return results.map((item, index) => {
      const value = classifications[index];
      if (value.group === "archived") {
        return { ...item, isArchived: true, searchGroup: "archived" };
      }
      if (value.group === "other") {
        const isFirstInProject = firstProjectIndexes.get(value.projectKey) === index;
        return { ...item, isArchived: false, isOtherProject: true, searchGroup: "other",
          searchProjectKey: value.projectKey, searchProjectTitle: value.projectTitle,
          isFirstOther: index === firstOtherIndex, ...(index === firstOtherIndex ? { otherSearchCount } : {}),
          isFirstInProject, ...(isFirstInProject ? { projectSearchCount: projectCounts.get(value.projectKey), projectTitle: value.projectTitle, projectKey: value.projectKey } : {}) };
      }
      return { ...item, isArchived: false, isCurrentProject: true, searchGroup: "current" };
    });
  }

  async function deleteArchivedSession(sessionId) {
    if (!sessionId) return false;
    const path = "/api/sessions/" + encodeURIComponent(sessionId);
    // Use the same guarded command as a single DELETE observed by the cache.
    const receipt = await executeSessionDelete.call(window, sessionId, path, { method: "DELETE" }, baseFetch || originalWindowFetch);
    if (receipt.state !== "confirmed") throw receipt.error;

    try {
      const currentId = (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null) ||
        (typeof window !== "undefined" && window.location ? new URLSearchParams(window.location.search).get("session") : null);
      const notifyNativeDeletion = typeof window !== "undefined" ? window.__PI_ENH_SESSION_DELETED__ : null;
      if (typeof notifyNativeDeletion === "function") {
        notifyNativeDeletion(sessionId);
      }
      if (currentId === sessionId && typeof window !== "undefined" && window.location) {
        const url = new URL(window.location.href);
        if (url.searchParams.get("session") === sessionId) {
          url.searchParams.delete("session");
          window.history.replaceState(null, "", url.pathname + (url.search ? url.search : ""));
        }
      }
      requestSessionListRefresh(false, true);
    } catch (e) {}

    return true;
  }

  function getComposerMaxRows() {
    const val = getPluginSetting("codex-composer-layout", "maxRows");
    if (typeof val === "number" && val >= 2 && val <= 30) return val;
    try {
      const legacy = localStorage.getItem("pi-enh-composer-max-rows");
      if (legacy) {
        const n = parseInt(legacy, 10);
        if (n >= 2 && n <= 30) return n;
      }
    } catch (_) {}
    return 4; // 默认 4 行（原为 8 行）
  }

  function setComposerMaxRows(rows) {
    const n = Math.max(2, Math.min(20, Math.round(Number(rows) || 4)));
    setPluginSetting("codex-composer-layout", "maxRows", n);
    try { localStorage.setItem("pi-enh-composer-max-rows", String(n)); } catch (_) {}
    try { window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: n } })); } catch (_) {}
    return n;
  }

  window.__PI_ENH_GET_COMPOSER_MAX_ROWS__ = getComposerMaxRows;
  window.__PI_ENH_SET_COMPOSER_MAX_ROWS__ = setComposerMaxRows;
  window.__PI_ENH_PROCESS_SESSION_GROUPS__ = processSessionGroups;
  window.__PI_ENH_TOGGLE_SESSION_PIN__ = toggleSessionPin;
  window.__PI_ENH_ARCHIVE_SESSION__ = archiveSession;
  window.__PI_ENH_RESTORE_ARCHIVED_SESSION__ = restoreArchivedSession;
  window.__PI_ENH_RESTORE_ARCHIVED_SESSIONS__ = restoreArchivedSessions;
  window.__PI_ENH_UNMARK_RECENTLY_RESTORED__ = unmarkSessionAsRecentlyRestored;
  window.__PI_ENH_IS_SESSION_RECENTLY_ARCHIVED__ = isSessionRecentlyArchived;
  window.__PI_ENH_MARK_SESSION_RECENTLY_ARCHIVED__ = markSessionAsRecentlyArchived;
  window.__PI_ENH_UNMARK_SESSION_RECENTLY_ARCHIVED__ = unmarkSessionAsRecentlyArchived;
  window.__PI_ENH_GET_RECENTLY_RESTORED__ = getRecentlyRestoredArchivedIds;
  window.__PI_ENH_DELETE_ARCHIVED_SESSION__ = deleteArchivedSession;
  window.__PI_ENH_HANDLE_SESSION_WAKEUP_IF_ARCHIVED__ = handleSessionWakeupIfArchived;
  function isArchiveAutoRestoreOnPromptEnabled() { return getArchiveStateEngine()?.isArchiveAutoRestoreOnPromptEnabled?.(getArchiveStateEngineDeps()) ?? (getPluginSetting("session-pin-archive", "autoRestoreOnPrompt") === 1); }
  window.__PI_ENH_IS_ARCHIVE_AUTO_RESTORE_ENABLED__ = isArchiveAutoRestoreOnPromptEnabled;
  // Read-only view of the archive store; React classifies its own search rows.
  window.__PI_ENH_GET_SEARCH_ARCHIVE_SNAPSHOT__ = () => ({
    enabled: isPluginEnabled("session-pin-archive"),
    ready: Boolean(archiveStateCache),
    blocked: !archiveStateCache || Boolean(archiveStateCache.legacy.blocked),
    generation: archiveStateCache?.generation ?? null,
    ids: isPluginEnabled("session-pin-archive") ? [...readStoredSessionIds(ARCHIVED_SESSION_STORAGE_KEY)] : [],
  });
  window.__PI_ENH_PROCESS_SEARCH_RESULTS__ = processSearchResults;
  window.__PI_ENH_GET_SEARCH_TAG_FILTER__ = getSearchTagFilterState;
  window.__PI_ENH_SET_SEARCH_TAG_FILTER__ = setSearchTagFilter;
  activeCleanups.push(() => {
    delete window.__PI_ENH_GET_SEARCH_TAG_FILTER__;
    delete window.__PI_ENH_SET_SEARCH_TAG_FILTER__;
  });
  window.dispatchEvent(new Event("pi:session-tag-filter-change"));
  window.__PI_ENH_GET_ARCHIVE_RETENTION_DAYS__ = getArchiveRetentionDays;
  window.__PI_ENH_SET_ARCHIVE_RETENTION_DAYS__ = setArchiveRetentionDays;
  window.__PI_ENH_PURGE_EXPIRED_ARCHIVES__ = purgeExpiredArchives;

  // ==========================================
  // 0.2 Session Memory Cache (会话内存秒开与长会话优化)
  // ==========================================
  function getSessionMemoryCacheLimit() {
    const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
    if (isMobile) {
      const mobileVal = getPluginSetting("session-memory-cache", "maxSessionsMobile");
      if (typeof mobileVal === "number") return mobileVal;
      return 30; // 手机端提升至30个会话，闪存占用极低，充分保障常用会话常驻本地
    }
    return getPluginSetting("session-memory-cache", "maxSessions") ?? 100;
  }
  function setSessionMemoryCacheLimit(limit) {
    const isMobile = typeof isMobileEnvironment === "function" && isMobileEnvironment();
    if (isMobile) {
      return setPluginSetting("session-memory-cache", "maxSessionsMobile", limit);
    }
    return setPluginSetting("session-memory-cache", "maxSessions", limit);
  }
  // v1 可能将 tail=80 的截断结果误标为 tail=1000；隔离旧快照，避免升级后继续秒开残缺历史。
  PERSISTENT_SESSION_CACHE_NAME = "pi-enh-session-cache-v2";
  const PERSISTENT_SESSION_MANIFEST_KEY = "pi-enh-session-cache-manifest-v2";
  sessionMemoryCache = new Map();
  const inFlightSessionDetailRequests = new Map();
  const dormantSessionEventSources = new Map();
  // Only native reloads owned by the reconciliation engine inherit this cancellation scope.
  const sessionHistoryReloadSignals = new Map();
  persistentSessionEpochs = new Map();
  let persistentCacheEpoch = 0;
  let persistentCacheTask = Promise.resolve();
  function queuePersistentCacheTask(task) { persistentCacheTask = persistentCacheTask.then(task, task); return persistentCacheTask; }
  let persistentSessionManifest = loadPersistentSessionManifest();
  function scheduleTerminalSyncCheck(sessionId, options) {
    if (typeof scheduleTerminalSessionReconcile === "function") {
      return scheduleTerminalSessionReconcile(sessionId, options);
    }
    return window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__?.(sessionId, options);
  }
  baseFetch = typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null;
  originalWindowFetch = baseFetch;

  function clearSessionMemoryCache() {
    sessionMemoryCache.clear();
  }

  function getSessionCacheEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_SESSION_CACHE_ENGINE__ : null;
  }
  function getHistoryOrderEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_HISTORY_ORDER_ENGINE__ : null;
  }
  function getHistoryOrderEngineDeps() {
    return {
      isPluginEnabled,
      getActiveSessionId,
      getCurrentSessionId,
      getSessionMemoryCache: () => sessionMemoryCache,
      getBaseFetch: () => (baseFetch || originalWindowFetch),
      extractSessionIdFromUrl,
      isPrimaryHistoryRequest,
      isRequestAborted,
      showHistorySyncWarning,
      clearHistorySyncWarning,
      scheduleTerminalSyncCheck: typeof scheduleTerminalSyncCheck === "function" ? scheduleTerminalSyncCheck : undefined,
      cachedSessionFetch,
      createCachedResponse,
      findCompatibleSessionDetail,
      isSnapshotComplete,
      readPersistentSessionDetail,
    };
  }
  function getSessionCacheEngineDeps() {
    return {
      isDisposed: () => isDisposed,
      isPluginEnabled,
      getBaseFetch: () => baseFetch,
      getOriginalWindowFetch: () => originalWindowFetch,
      getActiveSessionId,
      getCurrentSessionId,
      getSessionMemoryCache: () => sessionMemoryCache,
      getSessionMemoryCacheLimit,
      getKnownSessionsMap: () => knownSessionsMap,
      getKnownSessionTitles: () => knownSessionTitles,
      getPersistentSessionCacheName: () => PERSISTENT_SESSION_CACHE_NAME,
      getPersistentSessionManifestKey: () => PERSISTENT_SESSION_MANIFEST_KEY,
      getPersistentSessionManifest: () => persistentSessionManifest,
      setPersistentSessionManifest: (m) => { persistentSessionManifest = m; },
      getPersistentCacheEpoch: () => persistentCacheEpoch,
      incrementPersistentCacheEpoch: () => { persistentCacheEpoch += 1; return persistentCacheEpoch; },
      getPersistentSessionEpochs: () => persistentSessionEpochs,
      queuePersistentCacheTask,
      isChatSessionRunning: typeof isChatSessionRunning === "function" ? isChatSessionRunning : undefined,
      isSessionUnread: typeof isSessionUnread === "function" ? isSessionUnread : undefined,
      isSessionDeleted,
      computeSessionTitle,
      extractSessionIdFromUrl,
      isPrimaryHistoryRequest,
      isRequestAborted,
      showHistorySyncWarning,
      clearHistorySyncWarning,
      scheduleTerminalSyncCheck,
      cachedSessionFetch,
      createCachedResponse,
      safeNativeFetch,
      getProjectStatusState: () => (typeof projectStatusState !== "undefined" ? projectStatusState : undefined),
      getProjectStatusModel: () => (typeof projectStatusModel !== "undefined" ? projectStatusModel : undefined),
      getProjectStatusCatalog: () => (typeof projectStatusCatalog !== "undefined" ? projectStatusCatalog : undefined),
      clearTerminalReconcileTimers: (sid) => { if (typeof clearTerminalReconcileTimers === "function") clearTerminalReconcileTimers(sid); },
      showToast: typeof showToast === "function" ? showToast : undefined,
      sessionArchiveIcon: typeof sessionArchiveIcon !== "undefined" ? sessionArchiveIcon : null,
      getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
      getLastKnownSessionListPayload: () => lastKnownSessionListPayload,
      handleEnhancedSessionSearch,
      getPendingNewComposerMode: () => (typeof pendingNewComposerMode !== "undefined" ? pendingNewComposerMode : null),
      setPendingNewComposerMode: (v) => { pendingNewComposerMode = v; },
      requestSwitchComposerMode,
      showQueueSecurityWarningToast: typeof showQueueSecurityWarningToast === "function" ? showQueueSecurityWarningToast : undefined,
      getCurrentProjectStatusKey: typeof getCurrentProjectStatusKey === "function" ? getCurrentProjectStatusKey : undefined,
      recordSessionModelMetadataFromPayload: typeof recordSessionModelMetadataFromPayload === "function" ? recordSessionModelMetadataFromPayload : undefined,
      handleSessionWakeupIfArchived: typeof handleSessionWakeupIfArchived === "function" ? handleSessionWakeupIfArchived : undefined,
      requestProjectStatusRefresh: typeof requestProjectStatusRefresh === "function" ? requestProjectStatusRefresh : undefined,
      recordCapturedSubmissionAttachment: typeof recordCapturedSubmissionAttachment === "function" ? recordCapturedSubmissionAttachment : undefined,
      deduplicateHistoryPage: typeof deduplicateHistoryPage === "function" ? deduplicateHistoryPage : undefined,
      armHistoryScrollRestore: typeof armHistoryScrollRestore === "function" ? armHistoryScrollRestore : undefined,
      handleModelSpeedStreamEvent: typeof handleModelSpeedStreamEvent === "function" ? handleModelSpeedStreamEvent : undefined,
      recordSessionTurnBaseline: typeof recordSessionTurnBaseline === "function" ? recordSessionTurnBaseline : undefined,
      recordSessionTurnMessageEnd: typeof recordSessionTurnMessageEnd === "function" ? recordSessionTurnMessageEnd : undefined,
      broadcastSessionUpdate: typeof broadcastSessionUpdate === "function" ? broadcastSessionUpdate : undefined,
      scheduleTerminalSessionReconcile: typeof scheduleTerminalSessionReconcile === "function" ? scheduleTerminalSessionReconcile : undefined,
      verifySessionStreamSettled: typeof verifySessionStreamSettled === "function" ? verifySessionStreamSettled : undefined,
      resolveAskUserToolResult: typeof resolveAskUserToolResult === "function" ? resolveAskUserToolResult : undefined,
      prepareStopRuntimeForPrompt,
      getPendingStopRuntimePreparations: () => pendingStopRuntimePreparations,
    };
  }
  function canUsePersistentSessionCache() { return typeof window !== "undefined" && (Boolean(window.caches?.open) || Boolean(window.indexedDB?.open)); }
  function enforceSessionCacheLRU() { getSessionCacheEngine()?.enforceSessionCacheLRU?.(getSessionCacheEngineDeps()); }
  function loadPersistentSessionManifest() {
    try { const p = JSON.parse(localStorage.getItem(PERSISTENT_SESSION_MANIFEST_KEY) || "{}"); return p && typeof p === "object" && !Array.isArray(p) ? p : {}; } catch { return {}; }
  }
  function getPersistentCacheKey(urlStr) { return getSessionCacheEngine()?.getPersistentCacheKey?.(urlStr) || String(urlStr || ""); }
  function isPersistableSessionUrl(urlStr) { return Boolean(getSessionCacheEngine()?.isPersistableSessionUrl?.(urlStr)); }
  const isPrimarySessionDetailUrl = isPersistableSessionUrl;
  function getSessionRequestPath(urlStr) { return getSessionCacheEngine()?.getSessionRequestPath?.(urlStr) || String(urlStr || "").split(/[?#]/)[0]; }
  function getUrlTailParam(urlStr) { return getSessionCacheEngine()?.getUrlTailParam?.(urlStr) ?? null; }
  function isSimpleCoalesceableGet(input, init) { return Boolean(getSessionCacheEngine()?.isSimpleCoalesceableGet?.(input, init)); }
  function isWarmSessionSnapshotUrl(urlStr) { return getSessionCacheEngine()?.isWarmSessionSnapshotUrl?.(urlStr) ?? true; }
  function isSnapshotComplete(data) { return Boolean(data && typeof data === "object" && Array.isArray(data?.context?.messages)); }
  function isSessionCacheStale(sessionId, entry, urlStr, candidate) { return getSessionCacheEngine()?.isSessionCacheStale?.(sessionId, entry, urlStr, candidate, getSessionCacheEngineDeps()) ?? true; }
  function withSessionCacheTimestamp(data, ts = Date.now()) { return (!data || typeof data !== "object" || Array.isArray(data)) ? data : { ...data, _cachedAt: ts }; }
  function getTerminalReconcileBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_TERMINAL_RECONCILE__ : null; }
  function getNativeSyncHelpersBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_SYNC_HELPERS__ : null; }
  function hasSessionDataChanged(oldData, newData) { return getNativeSyncHelpersBridge()?.hasSessionDataChanged?.(oldData, newData) ?? ((oldData?.snapshotRevision || null) !== (newData?.snapshotRevision || null)); }
  function getSessionSyncAnchorFingerprint(message) { return getNativeSyncHelpersBridge()?.getSessionSyncAnchorFingerprint?.(message) ?? null; }
  function buildSessionSyncAnchors(data) { return getNativeSyncHelpersBridge()?.buildSessionSyncAnchors?.(data) ?? []; }
  function buildEnhancementSyncUrl(urlStr, baseRevision, anchors) { return getNativeSyncHelpersBridge()?.buildEnhancementSyncUrl?.(urlStr, baseRevision, anchors) ?? String(urlStr || ""); }
  function reconcileEnhancementSyncPayload(baseData, payload) { return getNativeSyncHelpersBridge()?.reconcileEnhancementSyncPayload?.(baseData, payload) || { action: "legacy", data: payload }; }
  function findCompatibleSessionDetail(entry, urlStr) { return getSessionCacheEngine()?.findCompatibleSessionDetail?.(entry, urlStr) ?? entry?.detailRequests?.get(urlStr) ?? null; }
  function persistSessionDetail(sessionId, urlStr, data) { return getSessionCacheEngine()?.persistSessionDetail?.(sessionId, urlStr, data, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function readPersistentSessionDetail(sessionId, urlStr) { return getSessionCacheEngine()?.readPersistentSessionDetail?.(sessionId, urlStr, getSessionCacheEngineDeps()) || Promise.resolve(null); }
  function invalidatePersistentSession(sessionId) { return getSessionCacheEngine()?.invalidatePersistentSession?.(sessionId, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function clearSessionCaches() { return getSessionCacheEngine()?.clearSessionCaches?.(getSessionCacheEngineDeps()) || Promise.resolve(); }
  function scheduleSessionRevalidation(task, options = {}) { return getSessionCacheEngine()?.scheduleSessionRevalidation?.(task, options, () => isDisposed) ?? null; }
  function commitSessionDetailSnapshot(sessionId, entry, urlStr, stampedData, now = Date.now()) { getSessionCacheEngine()?.commitSessionDetailSnapshot?.(sessionId, entry, urlStr, stampedData, now, getSessionCacheEngineDeps()); }
  function markSessionNeedsIncrementalSync(sessionId) {
    const entry = sessionId ? sessionMemoryCache.get(sessionId) : null;
    if (entry) { entry.needsFreshSync = true; entry._lastRevalidatedAt = 0; entry._skipNextRevalidationUntil = 0; }
  }
  function getActiveSessionId() { try { return new URLSearchParams(window.location.search).get("session"); } catch { return null; } }

  function getSessionCacheStats() {
    let totalDetails = 0;
    let totalImmutable = 0;
    const detailKeys = [];
    for (const entry of sessionMemoryCache.values()) {
      totalDetails += entry.detailRequests.size;
      totalImmutable += entry.immutableAssets.size;
      detailKeys.push(...Array.from(entry.detailRequests.keys()));
    }
    return {
      enabled: isPluginEnabled("session-memory-cache"),
      count: sessionMemoryCache.size,
      detailCount: totalDetails,
      immutableCount: totalImmutable,
      sessionIds: Array.from(sessionMemoryCache.keys()),
      detailKeys,
      persistentCount: Object.keys(persistentSessionManifest).length,
      persistentSessionIds: Object.keys(persistentSessionManifest),
    };
  }

  function getOrCreateSessionEntry(sessionId) {
    return getSessionCacheEngine()?.getOrCreateSessionEntry?.(sessionId, getSessionCacheEngineDeps()) || { sessionId, detailRequests: new Map(), state: null, immutableAssets: new Map(), lastAccessed: Date.now(), isRunning: false, needsFreshSync: false, hasPendingAttention: false, completedAt: null, isSettled: false, settledAt: null, runGeneration: 0, settledGeneration: 0 };
  }
  function isSessionProtectedFromEviction(sessionId, entry) { return Boolean(getSessionCacheEngine()?.isSessionProtectedFromEviction?.(sessionId, entry, getSessionCacheEngineDeps())); }
  function preloadCompletedSession(sessionId, immediate = false) { return getSessionCacheEngine()?.preloadCompletedSession?.(sessionId, immediate, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function getSessionPreloadPriority(sessionId) { return getSessionCacheEngine()?.getSessionPreloadPriority?.(sessionId, getSessionCacheEngineDeps()) ?? 0; }
  function schedulePrioritySessionPreloads() { getSessionCacheEngine()?.schedulePrioritySessionPreloads?.(getSessionCacheEngineDeps()); }
  function isSessionTerminallySettled(sessionId) { return Boolean(sessionId && sessionMemoryCache.get(sessionId)?.isSettled); }
  function markSessionSettled(sessionId) { getSessionCacheEngine()?.markSessionSettled?.(sessionId, getSessionCacheEngineDeps()); }
  function markSessionRunning(sessionId, running, options = {}) { getSessionCacheEngine()?.markSessionRunning?.(sessionId, running, options, getSessionCacheEngineDeps()); }
  function invalidateSessionCache(sessionId) { return getSessionCacheEngine()?.invalidateSessionCache?.(sessionId, getSessionCacheEngineDeps()) || Promise.resolve(); }
  function createCachedResponse(data, originalHeaders = {}, cacheSource = "HIT") {
    const engine = getSessionCacheEngine();
    if (engine?.createCachedResponse) return engine.createCachedResponse(data, originalHeaders, cacheSource);
    return new Response(JSON.stringify(data), { status: 200, statusText: "OK", headers: { "Content-Type": "application/json; charset=utf-8", "X-Pi-Enh-Cache": cacheSource } });
  }
  function extractSessionIdFromUrl(urlStr) {
    if (!urlStr) return null;
    const match = urlStr.match(/\/api\/(?:sessions|agent)\/([^/?#]+)/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    if (["search", "export", "running", "new", "bash-output", "lease"].includes(id)) return null;
    return id;
  }

  if (typeof window !== "undefined") window.__PI_ENH_ENFORCE_CACHE_LRU__ = () => { const eng = getSessionCacheEngine(); if (!eng) return; const d = getSessionCacheEngineDeps(); eng.enforceSessionCacheLRU?.(d); void eng.enforcePersistentSessionLRU?.(d); };
  const activeSingleSessionDeletes = new Set();

  function sessionDeleteFailure(state, detail = "", status, code) {
    const label = state === "rejected" ? "删除失败，会话已保留。" : "删除结果未确认，会话已保留。";
    const reason = typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 600) : "";
    const safeCode = typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(code) ? code : "";
    const context = status ? ` HTTP ${status}${safeCode ? ` [${safeCode}]` : ""}` : "";
    const error = new Error(label + context + (reason ? " " + reason : ""));
    if (status) error.status = status;
    if (safeCode) error.code = safeCode;
    return { state, error };
  }

  async function classifySessionDeleteReceipt(sessionId, target, response) {
    if (response?.url !== target || response.redirected !== false ||
        response.headers?.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return sessionDeleteFailure("unknown");
    }
    let body;
    try { body = await response.clone().json(); }
    catch { return sessionDeleteFailure("unknown"); }

    // DELETE /api/sessions/[id] returns {ok:true}; only Pi may carry auditWarning.
    if (response.status === 200 && response.ok && body?.ok === true &&
        Object.keys(body).every(key => key === "ok" ||
          (key === "auditWarning" && !sessionId.startsWith("codex:") && typeof body.auditWarning === "string"))) {
      return { state: "confirmed" };
    }

    // The route forwards error text, without the dispatched flag. A 409 can
    // mean either refusal or uncertainty. Recognize the known pre-dispatch messages only.
    const detail = typeof body?.error === "string" ? body.error : body?.message;
    const rejected = !response.ok && typeof detail === "string" && detail.trim() && (
      [400, 401, 403, 405].includes(response.status) ||
      (response.status === 409 && [
        "暂未能锁定完整子会话范围，永久删除未发送；可先归档。",
        "Synthetic capability not confirmed; deletion not sent",
        "此 Codex 连接已暂停访问以防止意外执行；本次请求未发送。请勿重试结果未确认的操作。",
        "Codex 安全暂停配置无效，已阻止发送请求。",
      ].includes(detail))
    );
    return sessionDeleteFailure(rejected ? "rejected" : "unknown", detail, response.status, body?.code);
  }

  async function executeSessionDelete(sessionId, input, init, transport) {
    const path = "/api/sessions/" + encodeURIComponent(sessionId);
    const target = window.location.origin + path;
    if (activeSingleSessionDeletes.has(sessionId)) {
      return sessionDeleteFailure("unknown", "该会话仍在等待删除回执，未重复发送。");
    }
    activeSingleSessionDeletes.add(sessionId);
    try {
      try {
        await ensureSessionIngestedBeforeDelete(sessionId);
      } catch (cause) {
        return sessionDeleteFailure("rejected", "请求未发送。" + (cause?.message || ""));
      }
      if (!transport) return sessionDeleteFailure("rejected", "传输不可用，请求未发送。");
      let response;
      try { response = await transport.call(this, input, { ...init, redirect: "error" }); }
      catch (cause) { return sessionDeleteFailure("unknown", cause?.message); }
      const outcome = await classifySessionDeleteReceipt(sessionId, target, response);
      if (outcome.state === "confirmed") applyConfirmedSessionDelete(sessionId);
      return { ...outcome, response };
    } finally {
      activeSingleSessionDeletes.delete(sessionId);
    }
  }

  function applyConfirmedSessionDelete(deletedId) {
    markSessionAsDeleted(deletedId);
    markSessionDeleteConfirmed(deletedId);
    cleanupDeletedSessionEverywhere(deletedId);
    Promise.resolve().then(() => {
      cleanupSessionUploadedFiles(deletedId);
      try {
        localStorage.removeItem(`pi-enh-scroll:${deletedId}`);
        localStorage.removeItem(`pi-enh-draft:${deletedId}`);
      } catch (_) {}
    }).catch(() => {});
  }

  let historySyncWarningTimer = null;

  function clearHistorySyncWarning() {
    if (historySyncWarningTimer) {
      if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
        window.clearTimeout(historySyncWarningTimer);
      } else {
        try { clearTimeout(historySyncWarningTimer); } catch (e) {}
      }
      historySyncWarningTimer = null;
    }
    document.querySelector('[data-pi-enh-history-sync-warning]')?.remove();
  }

  function showHistorySyncWarning(sessionId) {
    if (!isPluginEnabled('session-history-integrity') || getActiveSessionId() !== sessionId) return;
    clearHistorySyncWarning();
    const warning = document.createElement('div');
    warning.setAttribute('data-pi-enh-history-sync-warning', sessionId);
    warning.setAttribute('role', 'alert');
    warning.textContent = '会话记录同步失败：当前显示可能不完整。请重新切入此会话重试，不要重复发送任务。';
    warning.style.cssText = 'position:fixed;top:48px;left:50%;transform:translateX(-50%);z-index:10000;pointer-events:auto;max-width:92vw;padding:10px 34px 10px 14px;border:1px solid rgba(217,119,6,0.85);border-radius:10px;background:rgba(24,24,27,0.96);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);box-shadow:0 8px 24px rgba(0,0,0,0.4);color:var(--text,#fafafa);font-size:13px;line-height:1.4;box-sizing:border-box;';

    const closeBtn = document.createElement('button');
    closeBtn.setAttribute('type', 'button');
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'position:absolute;right:8px;top:50%;transform:translateY(-50%);background:none;border:none;color:rgba(250,250,250,0.6);font-size:14px;cursor:pointer;padding:4px 6px;line-height:1;border-radius:4px;';
    closeBtn.onclick = (e) => {
      if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
      clearHistorySyncWarning();
    };
    warning.appendChild(closeBtn);

    document.body.appendChild(warning);

    // 移动端防霸屏：真实浏览器环境下 6 秒后自动渐隐清除
    if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
      historySyncWarningTimer = window.setTimeout(() => {
        clearHistorySyncWarning();
      }, 6000);
    }
  }

  function isPrimaryHistoryRequest(url) {
    if (!url) return false;
    const urlStr = typeof url === 'string' ? url : url?.url || '';
    if (/[?&]metricsOnly=/.test(urlStr)) return false;
    // 原生 sync=1 或 tree=summary 的前台会话同步请求始终认定为主会话请求
    if (/[?&]sync=1(?:&|$)/.test(urlStr) || /[?&]tree=summary(?:&|$)/.test(urlStr)) return true;
    // 排除小 tail 且不带 before 翻页的辅助探测请求（如模型角标 tail=1、状态扫描 tail=24、ask_user 扫描 tail=40 等）
    const tailMatch = urlStr.match(/[?&]tail=(\d+)/);
    if (tailMatch) {
      const tailVal = parseInt(tailMatch[1], 10);
      if (tailVal < 50 && !urlStr.includes('before=')) return false;
    }
    return true;
  }

  function isRequestAborted(error, init, input) {
    if (error?.name === 'AbortError' || error?.name === 'CanceledError') return true;
    if (init?.signal?.aborted || input?.signal?.aborted) return true;
    const msg = String(error?.message || '').toLowerCase();
    if (msg.includes('aborted') || msg.includes('canceled') || msg.includes('cancelled')) return true;
    return false;
  }

  /* @pi-chunk:secondary-ui:start */
  // 仅认可逐文件扫描水位；全局 generatedAt 不是会话已入账证明。
  function isSessionIngested(sessionId, sessionMeta = knownSessionsMap.get(sessionId)) {
    if (!sessionId) return false;
    const ledger = window.__PI_ENH_USAGE_LEDGER__;
    try { window.PiUsageLedger.validate(ledger); } catch (_) { return false; }
    const seal = ledger.sessions?.[sessionId]?.ingestion;
    return seal?.source === "nas" && seal.complete === true &&
      Object.prototype.hasOwnProperty.call(seal, "lastEntryId") &&
      !!sessionMeta && Object.prototype.hasOwnProperty.call(sessionMeta, "leafId") &&
      seal.lastEntryId === sessionMeta.leafId && Number.isSafeInteger(seal.size) &&
      seal.size >= 0 && !seal.pendingToolCalls && !seal.pendingSubagentCalls;
  }

  // 客户端失败关闭保护，不是服务端删除事务：绕过浏览器或检查后并发写入仍需后端原子协议。
  async function ensureSessionIngestedBeforeDelete(sessionId) {
    if (!sessionId) throw new Error("缺少会话 ID，已阻止删除");
    if (sessionId.startsWith("codex:")) {
      const reconcileRootPins = [{"id": "codex:cc_37529c08-012b-4c0a-89f7-41bde3893dbf:01a1d606-2c77-76c0-8d70-1de40dfc90f7", "storeIdentity": "new-reconcile-owner-710062c9-e4d2-4037-a3e0-92470030e360", "registrySha": "06ae9d1c833a8ceffc942459165076eedc767c75637ce215e8b060b6a47f55cc"}, {"id": "codex:cc_a58a0e81-825c-4ff3-b6c3-798a670a902e:01a1d606-3e49-7822-8e06-e29dac01a290", "storeIdentity": "new-reconcile-owner-0a595fa7-da8a-4147-8c7a-f4372c84f966", "registrySha": "346895f1949bbd83bb980ab49119983187ae03b1d903c4751d8ed5cccdfca096"}, {"id": "codex:cc_e6da3648-8dd1-4fe8-a8d3-dd473abe9ebb:01a1d64d-89e2-73e0-8871-fcd4fe1b5162", "storeIdentity": "new-restore-ui-owner-10934db8-4721-4895-b1bd-92e6f26e987b", "registrySha": "8ae4f5a300adf2853f084e31b3c6efa9c4f78e8ec6a8a9ee2cf301808a341577"}, {"id": "codex:cc_923bf574-161f-4998-b999-275484382fb8:01a1d64d-acf4-7b03-af4c-be933d2d7b16", "storeIdentity": "new-restore-ui-owner-ae65af88-f1cb-4cdd-b548-4f10e3a44495", "registrySha": "f2bdf3fbf1573fc955389906ce6ce617e0cf6c8cfb9cf182d78af10b2fc95f36"}];
      const reconcileRootPin = reconcileRootPins.find(pin => pin.id === sessionId);
      if (window.location.port === "30140" && reconcileRootPin) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const cap = response.ok ? await response.json() : null;
        if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === reconcileRootPin.storeIdentity && cap.registrySha === reconcileRootPin.registrySha) return true;
        throw new Error("Synthetic deletion capability not confirmed");
      }
      const rustRoots = new Set(["codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-420f-7e83-b562-a937abfbf8cb", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-4d25-7132-91cb-ba1bdefbbcba", "codex:cc_529ff7d5-1417-424f-aa27-b7ecbd7a3938:01a1d5b3-58fb-79a3-993c-d911c5e131ca"]);
      if (window.location.port === "30140" && rustRoots.has(sessionId)) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const cap = response.ok ? await response.json() : null;
        if (cap?.allowed === true && cap.sessionId === sessionId && cap.scope === "synthetic_cooperative_only" && cap.storeIdentity === "awp-http-owner-859c8792-ae8b-4a46-8a98-d078501b4065" && cap.registrySha === "d5901d4c2a5e2ad6897643b08826e8b8f1753c67fa24580a23986707081c2294") return true;
        throw new Error("Synthetic capability not confirmed; deletion not sent");
      }
      const fixtures = new Set([
        "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-8cea-75a2-b911-cb6acd9c7bd5",
        "codex:cc_e9d2aa03-d7b7-4630-9d59-70df243f2901:01a1d51d-a864-7db2-b495-02ae810cfed6",
      ]);
      if (window.location.port === "30140" && fixtures.has(sessionId)) {
        const nativeFetch = baseFetch || originalWindowFetch;
        if (!nativeFetch) throw new Error("Synthetic delete capability unavailable");
        const response = await nativeFetch("/api/sessions/" + encodeURIComponent(sessionId) + "/delete-capability", {cache:"no-store", signal:AbortSignal.timeout(5000)});
        const capability = response.ok ? await response.json() : null;
        if (capability?.allowed === true && capability.scope === "synthetic_fixture" && capability.sessionId === sessionId) return true;
        throw new Error("Synthetic delete capability changed; deletion not sent");
      }
      const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
      if (!new RegExp("^codex:(?:cc_" + uuid + ":)?" + uuid + "$").test(sessionId)) throw new Error("会话标识无效，删除已取消");
      // Retired Codex statistics must not gate ordinary deletion. Reserved QA roots
      // still require their exact capability; backend owns identity/ACL/activity checks.
      if (reconcileRootPin || rustRoots.has(sessionId) || fixtures.has(sessionId)) {
        throw new Error("Synthetic deletion capability not confirmed");
      }
      return true;
    }
    // 关键环境隔离：30142 同事端容器不属于 30141 全局用量账本扫描域，跳过封存门禁直接放行真实删除
    if (typeof window !== "undefined" && window.location && window.location.port === "30142") {
      return true;
    }
    const activeFetch = baseFetch || originalWindowFetch;
    if (!activeFetch) throw new Error("无法核验用量入账，已阻止删除");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 40000);
    const request = async (url, init = {}) => {
      const response = await activeFetch(url, { ...init, cache: "no-store", signal: controller.signal });
      if (!response?.ok) throw new Error(`入账核验 HTTP ${response?.status || "失败"}`);
      return response.json();
    };
    const freshMeta = async () => {
      const listing = await request(`/api/sessions?engine=pi&force=1&usageGuard=${Date.now()}`);
      if (!Array.isArray(listing.sessions) || !Array.isArray(listing.runningSessionIds)) {
        throw new Error("无法确认会话或运行状态，已阻止删除");
      }
      if (listing.runningSessionIds.includes(sessionId)) {
        throw new Error("会话仍在运行，待用量回传后再删除");
      }
      const meta = listing.sessions.find(s => s.id === sessionId);
      if (!meta) throw new Error("无法取得最新会话版本，已阻止删除");
      const detail = await request(`/api/sessions/${encodeURIComponent(sessionId)}?tail=1&usageGuard=${Date.now()}`);
      if (detail.sessionId !== sessionId || !(typeof detail.leafId === "string" || detail.leafId === null)) {
        throw new Error("无法取得原生会话末条记录，已阻止删除");
      }
      return {
        ...meta,
        leafId: detail.leafId,
        usageDeleteGuard: typeof detail.usageDeleteGuard === "number" ? detail.usageDeleteGuard : 0,
      };
    };
    try {
      let meta = await freshMeta();
      if (meta.usageDeleteGuard >= 1) {
        knownSessionsMap.set(sessionId, meta);
        return true;
      }
      if (!isSessionIngested(sessionId, meta)) {
        const refreshHost = (typeof window !== "undefined" && window.location?.hostname) ? window.location.hostname : "127.0.0.1";
        let result;
        try {
          result = await request(`http://${refreshHost}:30149/usage/refresh`, { method: "POST" });
        } catch (fetchErr) {
          if (refreshHost !== "127.0.0.1") {
            result = await request("http://127.0.0.1:30149/usage/refresh", { method: "POST" });
          } else {
            throw fetchErr;
          }
        }
        if (result.ok !== true) throw new Error("服务端入账失败，已阻止删除");
        await window.__PI_ENH_LOAD_OPTIONAL__("usage-panel");
        if (!window.PiUsagePanel?.fetchSnapshotOnce) throw new Error("用量模块不可用，已阻止删除");
        await window.PiUsagePanel.fetchSnapshotOnce(controller.signal);
        meta = await freshMeta();
        if (!isSessionIngested(sessionId, meta)) {
          throw new Error("会话仍有未入账用量、未结束工具或版本变化，已阻止删除");
        }
      }
      knownSessionsMap.set(sessionId, meta);
      return true;
    } catch (error) {
      throw new Error(`未完成用量封存，删除已取消：${error.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 会话消息防回退守卫 (session-history-order-guard)
  // 解决慢速历史请求覆盖已到达的最新流式消息，以及并发请求乱序覆盖问题
  // ==========================================
  const SESSION_HISTORY_ORDER_STATES = new Map();
  let lastKnownSessionListPayload = { sessionListVersion: 0, runningSessionIds: [], completionNotificationSuppressedSessionIds: [] };
  function clearSessionHistoryOrderState(sessionId) { getHistoryOrderEngine()?.clearSessionHistoryOrderState?.(sessionId); }
  activeCleanups.push(() => clearSessionHistoryOrderState());
  function getOrCreateHistoryOrderState(sessionId) { return getHistoryOrderEngine()?.getOrCreateHistoryOrderState?.(sessionId) ?? null; }
  function handleSessionHistoryOrderStreamEvent(sessionId, data) { getHistoryOrderEngine()?.handleSessionHistoryOrderStreamEvent?.(sessionId, data, getHistoryOrderEngineDeps()); }
  function handleSessionHistoryOrderAction(sessionId, actionType) { getHistoryOrderEngine()?.handleSessionHistoryOrderAction?.(sessionId, actionType, getHistoryOrderEngineDeps()); }
  function shouldProtectSessionHistoryOrder(url, sessionId) { return Boolean(getHistoryOrderEngine()?.shouldProtectSessionHistoryOrder?.(url, sessionId, getHistoryOrderEngineDeps())); }
  function isMessagesUpToDateWithWatermark(messages, watermark, entryIds) { return getHistoryOrderEngine()?.isMessagesUpToDateWithWatermark?.(messages, watermark, entryIds) ?? true; }
  function extractNormalizedHistoryKey(url) { return getHistoryOrderEngine()?.extractNormalizedHistoryKey?.(url) || { key: String(url || ""), pathname: "", tail: 1000, search: "" }; }
  async function wrapSessionHistoryOrderGuard(input, init, url, sessionId, fetchInitial) {
    const eng = getHistoryOrderEngine();
    return eng?.wrapSessionHistoryOrderGuard ? eng.wrapSessionHistoryOrderGuard(input, init, url, sessionId, fetchInitial, getHistoryOrderEngineDeps()) : fetchInitial();
  }
  activeCleanups.push(clearHistorySyncWarning);
  const SESSION_SEARCH_CACHE = new Map();
  let sessionSearchCacheGeneration = 0;
  const SEARCH_CACHE_MAX_SIZE = 120;
  const SEARCH_CACHE_TTL = 300000; // 5 分钟有效

  function getSearchCacheKey(query, tagId) {
    return `${(query || "").trim().toLowerCase()}::${tagId || "all"}`;
  }

  function getFromSearchCache(key) {
    const entry = SESSION_SEARCH_CACHE.get(key);
    if (!entry) return null;
    if (Date.now() - entry.timestamp > SEARCH_CACHE_TTL) {
      SESSION_SEARCH_CACHE.delete(key);
      return null;
    }
    return entry.data;
  }

  function setToSearchCache(key, data) {
    if (!key || !data) return;
    if (SESSION_SEARCH_CACHE.size >= SEARCH_CACHE_MAX_SIZE) {
      const oldestKey = SESSION_SEARCH_CACHE.keys().next().value;
      if (oldestKey) SESSION_SEARCH_CACHE.delete(oldestKey);
    }
    SESSION_SEARCH_CACHE.set(key, {
      timestamp: Date.now(),
      data,
    });
  }

  function isSearchDataIncomplete(data) {
    return data?.truncated === true || (Array.isArray(data?.coverage?.reasons) && data.coverage.reasons.length > 0);
  }

  function getSearchCoverage(data) {
    if (data?.coverage && typeof data.coverage === "object") return data.coverage;
    return data?.truncated === true ? { reasons: ["history_or_source_incomplete"] } : null;
  }

  function addSearchCoverageReason(data, reason) {
    const coverage = getSearchCoverage(data) || {};
    const reasons = new Set(Array.isArray(coverage.reasons) ? coverage.reasons : []);
    reasons.add(reason);
    return { ...coverage, reasons: [...reasons] };
  }

  function invalidateSearchCache() {
    sessionSearchCacheGeneration++;
    SESSION_SEARCH_CACHE.clear();
  }

  function findNarrowableParentCache(query, tagId = activeSessionFilterTagId) {
    const qClean = (query || "").trim().toLowerCase();
    if (!qClean) return null;

    // 1. 尝试找前缀词缓存：例如当前是 "解耦"，检查是否已有 "解" 的完整缓存
    for (const [cacheKey, entry] of SESSION_SEARCH_CACHE.entries()) {
      const [cachedQ, cachedTag] = cacheKey.split("::");
      if (cachedTag !== (tagId || "all")) continue;
      if (cachedQ && cachedQ.length < qClean.length && qClean.startsWith(cachedQ)) {
        if (entry && entry.data && !isSearchDataIncomplete(entry.data) && Array.isArray(entry.data.results)) {
          return { parentQuery: cachedQ, data: entry.data };
        }
      }
    }

    // 2. 尝试找多词主前缀：例如当前是 "解耦 优化"，检查是否已有 "解耦" 的缓存
    const keywords = qClean.split(/\s+/).filter(Boolean);
    if (keywords.length > 1) {
      for (const kw of keywords) {
        const key = getSearchCacheKey(kw, tagId);
        const entry = SESSION_SEARCH_CACHE.get(key);
        if (entry && entry.data && Array.isArray(entry.data.results)) {
          return { parentQuery: kw, data: entry.data };
        }
      }
    }

    return null;
  }

  let isSearchWarming = false;
  /* @pi-chunk:secondary-ui:start */
  function prewarmSessionSearchIndex() {
    return getSessionCacheEngine()?.prewarmSessionSearchIndex?.({
      ...getSessionCacheEngineDeps(),
      getKnownSessionTitles: () => knownSessionTitles,
      computeSessionTitle,
    }) || Promise.resolve();
  }

  // 页面空闲与用户悬停时毫秒级自动预热
  if (typeof window !== "undefined") {
    setTimeout(prewarmSessionSearchIndex, 1200);
    window.addEventListener("pointerdown", () => prewarmSessionSearchIndex(), { once: true, passive: true });
  }

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 模型设置与配置极速内存秒开缓存 (Models Fast SWR Cache)
  // 解决模型标签页点击打开慢、网络往返等待与界面空白抖动问题
  // ==========================================
  const modelsFastMemoryCache = new Map(); // cacheKey -> { data, headers, timestamp }
  function safeNativeFetch(input, init) {
    const realFetch = originalWindowFetch || baseFetch || (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null);
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));
    return realFetch.apply(typeof window !== "undefined" ? window : globalThis, [input, init]);
  }
  function isModelsFastCacheUrl(url) { return Boolean(getSessionCacheEngine()?.isModelsFastCacheUrl?.(url)); }
  function invalidateModelsFastCache(urlPattern) { getSessionCacheEngine()?.invalidateModelsFastCache?.(urlPattern); }
  function preloadModelsFastCache(customCwd) { return getSessionCacheEngine()?.preloadModelsFastCache?.(customCwd, getSessionCacheEngineDeps()) || Promise.resolve(); }
  if (typeof window !== "undefined") {
    window.__PI_ENH_PRELOAD_MODELS_CACHE__ = preloadModelsFastCache;
    window.__PI_ENH_INVALIDATE_MODELS_CACHE__ = invalidateModelsFastCache;
  }
  /* @pi-chunk:secondary-ui:start */
  let activeSearchAbortController = null;

  async function handleEnhancedSessionSearch(input, init, requestUrl) {
    const realFetch = originalWindowFetch || baseFetch || (typeof fetch === "function" ? fetch : null);
    if (!realFetch) return Promise.reject(new Error("fetch unavailable"));

    let query = "";
    try {
      const parsedUrl = new URL(requestUrl, typeof window !== "undefined" ? window.location.href : "http://localhost");
      query = (parsedUrl.searchParams.get("q") || "").trim();
    } catch (e) {}

    if (!query) {
      return realFetch(input, init);
    }

    // 1. 优先命中 0ms 闪电 LRU 缓存
    const searchTagId = isPluginEnabled("session-tags") ? (activeSessionFilterTagId || "all") : "all";
    const tagMappings = searchTagId === "all" ? null : readSessionTagMappings();
    const cacheGeneration = sessionSearchCacheGeneration;
    const cacheKey = getSearchCacheKey(query, searchTagId);
    const cachedData = getFromSearchCache(cacheKey);
    if (cachedData) {
      scheduleSearchResultsHighlight();
      return createCachedResponse(cachedData, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_CACHE");
    }

    const keywords = query.split(/\s+/).map((k) => k.trim()).filter(Boolean);

    // 1.1 前缀或多词子集内存收窄匹配 (0ms 瞬发响应)
    const narrowableParent = findNarrowableParentCache(query, searchTagId);
    if (narrowableParent) {
      const parentResults = narrowableParent.data.results || [];
      const filtered = [];

      for (const item of parentResults) {
        const fullSnippet = ((item.before || "") + " " + (item.match || "") + " " + (item.after || "")).toLowerCase();
        const sid = item.session?.id;
        const sess = sid ? knownSessionsMap.get(sid) : null;
        const sessMeta = ((sess?.name || "") + " " + (sess?.firstMessage || "") + " " + (sess?.id || "")).toLowerCase();
        const combined = fullSnippet + " " + sessMeta;

        const matchesAll = keywords.every((kw) => combined.includes(kw.toLowerCase()));
        if (matchesAll) {
          filtered.push(item);
        }
      }

      if (filtered.length > 0) {
        const narrowedJson = {
          results: filtered,
          // Filtering a snippet/first-message cache cannot prove that every
          // occurrence of the narrower query was represented in the parent set.
          truncated: true,
          coverage: addSearchCoverageReason(narrowableParent.data, "history_or_source_incomplete"),
        };
        if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, narrowedJson);
        scheduleSearchResultsHighlight();
        return createCachedResponse(narrowedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH_NARROWED");
      }
    }

    // 2. 中断旧的过期网络请求，释放通道与服务端 I/O
    if (activeSearchAbortController) {
      try { activeSearchAbortController.abort(); } catch (e) {}
    }
    activeSearchAbortController = new AbortController();
    const currentAbortSignal = activeSearchAbortController.signal;

    // 3. 内存索引预热保证
    if (knownSessionsMap.size === 0) {
      await prewarmSessionSearchIndex();
    }

    let nativeResults = [];
    let isTruncated = false;
    let searchCoverage = null;

    // 4. 多关键词智能优化：单关键词直接请求；多关键词以最长关键词为主特征检索，避免多次打满全盘扫描
    if (keywords.length <= 1) {
      try {
        const fetchInit = { ...init, signal: currentAbortSignal };
        const realResp = await realFetch(input, fetchInit);
        if (!realResp || !realResp.ok) return realResp;
        const rawJson = await realResp.json();
        nativeResults = Array.isArray(rawJson?.results) ? rawJson.results : [];
        isTruncated = isSearchDataIncomplete(rawJson);
        searchCoverage = getSearchCoverage(rawJson);
      } catch (e) {
        if (currentAbortSignal.aborted) return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        return realFetch(input, init);
      }
    } else {
      // 选取长度最长的主关键词优先检索，大幅减少重型全盘扫描请求
      const primaryKeyword = keywords.reduce((a, b) => (b.length > a.length ? b : a), keywords[0]);
      const secondaryKeywords = keywords.filter((k) => k !== primaryKeyword);

      try {
        const subUrl = new URL(requestUrl, typeof window !== "undefined" ? window.location.href : "http://localhost");
        subUrl.searchParams.set("q", primaryKeyword);
        const fetchInit = { ...init, signal: currentAbortSignal };
        const realResp = await realFetch(subUrl.toString(), fetchInit);

        if (realResp && realResp.ok) {
          const rawJson = await realResp.json();
          const primaryList = Array.isArray(rawJson?.results) ? rawJson.results : [];
          if (isSearchDataIncomplete(rawJson)) isTruncated = true;
          searchCoverage = getSearchCoverage(rawJson);

          // 在客户端对次要关键词进行毫秒级 AND 过滤与片段拼接
          for (const item of primaryList) {
            const fullSnippet = ((item.before || "") + " " + (item.match || "") + " " + (item.after || "")).toLowerCase();
            const sid = item.session?.id;
            const sess = sid ? knownSessionsMap.get(sid) : null;
            const sessMeta = ((sess?.name || "") + " " + (sess?.firstMessage || "") + " " + (sess?.id || "")).toLowerCase();
            const combined = fullSnippet + " " + sessMeta;

            const matchesAllSecondary = secondaryKeywords.every((sk) => combined.includes(sk.toLowerCase()));
            if (matchesAllSecondary) {
              nativeResults.push(item);
            }
          }
        } else {
          isTruncated = true;
          searchCoverage = { reasons: ["history_or_source_incomplete"] };
        }
      } catch (e) {
        if (currentAbortSignal.aborted) return new Response(JSON.stringify({ results: [], truncated: true, coverage: { reasons: ["history_or_source_incomplete"] } }), { status: 200 });
        nativeResults = [];
        isTruncated = true;
        searchCoverage = { reasons: ["history_or_source_incomplete"] };
      }
    }

    if (keywords.length > 1) {
      // The multi-keyword path checks secondary terms only in the primary
      // result snippet and known title/first-message metadata. It can miss terms
      // spread across other messages, so never publish it as a complete scan.
      isTruncated = true;
      searchCoverage = addSearchCoverageReason(
        searchCoverage ? { coverage: searchCoverage, truncated: isTruncated } : null,
        "history_or_source_incomplete",
      );
    }

    const seenSessionIds = new Set(nativeResults.map((r) => r.session?.id).filter(Boolean));
    const titleMatches = [];

    // 本地标题/首条消息多关键词 AND 匹配
    for (const [id, s] of knownSessionsMap.entries()) {
      if (seenSessionIds.has(id)) continue;
      const name = (s.name || "").trim();
      const firstMsg = (s.firstMessage || "").trim();
      const idStr = (s.id || "").trim();
      const fullText = (name + " " + firstMsg + " " + idStr).toLowerCase();

      const matchesAll = keywords.every((kw) => fullText.includes(kw.toLowerCase()));
      if (!matchesAll) continue;

      const primaryKw = keywords[0].toLowerCase();
      let matchText = name;
      let matchIdx = name.toLowerCase().indexOf(primaryKw);
      if (matchIdx === -1 && firstMsg.toLowerCase().includes(primaryKw)) {
        matchText = firstMsg;
        matchIdx = firstMsg.toLowerCase().indexOf(primaryKw);
      } else if (matchIdx === -1 && idStr.toLowerCase().includes(primaryKw)) {
        matchText = idStr;
        matchIdx = idStr.toLowerCase().indexOf(primaryKw);
      }
      if (matchIdx === -1) {
        matchText = name || firstMsg || idStr;
        matchIdx = 0;
      }

      const before = matchText.slice(Math.max(0, matchIdx - 40), matchIdx);
      const match = matchText.slice(matchIdx, matchIdx + keywords[0].length);
      const after = matchText.slice(matchIdx + keywords[0].length, matchIdx + keywords[0].length + 40);
      titleMatches.push({
        session: s,
        before: (matchIdx > 40 ? "..." : "") + before,
        match: match,
        after: after + (matchIdx + keywords[0].length + 40 < matchText.length ? "..." : ""),
        isTitleMatch: true,
      });
      seenSessionIds.add(id);
    }

    let mergedResults = [...titleMatches, ...nativeResults];

    // 结合标签过滤：若选中了具体标签，严格过滤出满足该标签的会话
    if (tagMappings) {
      mergedResults = mergedResults.filter((r) => {
        const sid = r.session?.id;
        return sid && Array.isArray(tagMappings[sid]) && tagMappings[sid].includes(searchTagId);
      });
    }

    const mergedJson = {
      results: mergedResults,
      truncated: isTruncated,
      ...(searchCoverage ? { coverage: searchCoverage } : {}),
    };

    // 保存至 LRU 高性能缓存
    if (cacheGeneration === sessionSearchCacheGeneration) setToSearchCache(cacheKey, mergedJson);

    // 触发搜索关键词全量高亮与导航
    scheduleSearchResultsHighlight();

    return createCachedResponse(mergedJson, new Headers({ "Content-Type": "application/json" }), "ENHANCED_SEARCH");
  }

  // ==========================================
  // 搜索关键词高亮与多片段方向键定位
  // ==========================================
  let highlightSearchDebounceTimer = null;
  function scheduleSearchResultsHighlight() {
    if (highlightSearchDebounceTimer) clearTimeout(highlightSearchDebounceTimer);
    highlightSearchDebounceTimer = setTimeout(() => {
      filterSearchResultsByTag();
      highlightSearchResultsKeywords();
    }, 40);
  }

  function filterSearchResultsByTag() {
    const resultButtons = document.querySelectorAll("button[data-search-session-id]");
    if (resultButtons.length === 0) return;

    const mappings = readSessionTagMappings();
    let visibleCount = 0;

    for (const btn of resultButtons) {
      if (btn.hasAttribute("data-pi-native-search-result")) continue;
      const sid = btn.getAttribute("data-search-session-id");
      if (!sid) continue;

      let shouldShow = true;
      if (isPluginEnabled("session-tags") && activeSessionFilterTagId && activeSessionFilterTagId !== "all") {
        const tagIds = mappings[sid];
        shouldShow = Array.isArray(tagIds) && tagIds.includes(activeSessionFilterTagId);
      }

      if (shouldShow) {
        btn.style.display = "";
        visibleCount++;
      } else {
        btn.style.display = "none";
      }
    }
  }

  let activeSearchFocusedCard = null;

  function renderSearchHighlight(rawText, regex) {
    const text = String(rawText ?? "");
    if (!text) return "";
    const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
    const matcher = new RegExp(regex.source, flags);
    let out = "";
    let lastIndex = 0;
    let match;
    while ((match = matcher.exec(text)) !== null) {
      if (match[0].length === 0) {
        matcher.lastIndex += 1;
        continue;
      }
      if (match.index > lastIndex) {
        out += escapeHtml(text.slice(lastIndex, match.index));
      }
      out += `<mark class="pi-enh-search-highlight">${escapeHtml(match[0])}</mark>`;
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      out += escapeHtml(text.slice(lastIndex));
    }
    return out;
  }

  function searchHighlightMatches(element, expectedHtml) {
    if (!element) return false;
    if (!element.querySelector?.(".is-focused-mark")) {
      return element.innerHTML === expectedHtml;
    }
    const clone = element.cloneNode(true);
    for (const mark of clone.querySelectorAll(".is-focused-mark")) {
      mark.classList.remove("is-focused-mark");
    }
    return clone.innerHTML === expectedHtml;
  }

  function highlightSearchResultsKeywords() {
    const searchInput = getSessionSearchInput();
    const rawQuery = (searchInput?.value || "").trim();
    const keywords = rawQuery.split(/\s+/).map((k) => k.trim()).filter(Boolean);
    if (keywords.length === 0) return;

    const resultCards = document.querySelectorAll("button[data-search-session-id]");
    if (resultCards.length === 0) return;

    const regexPattern = keywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const regex = new RegExp(`(${regexPattern})`, "gi");

    for (const card of resultCards) {
      if (card.hasAttribute("data-pi-native-search-result")) continue;
      // 1. 标题关键词高亮
      const titleSpan = card.querySelector("span.truncate") || card.firstElementChild;
      if (titleSpan && titleSpan.tagName === "SPAN" && !titleSpan.hasAttribute("data-pi-native-search-title")) {
        const rawTitle = titleSpan.getAttribute("data-pi-enh-raw-title") || titleSpan.textContent;
        if (!titleSpan.hasAttribute("data-pi-enh-raw-title")) {
          titleSpan.setAttribute("data-pi-enh-raw-title", rawTitle);
        }
        regex.lastIndex = 0;
        if (regex.test(rawTitle)) {
          const nextTitleHtml = renderSearchHighlight(rawTitle, regex);
          if (!searchHighlightMatches(titleSpan, nextTitleHtml)) {
            titleSpan.innerHTML = nextTitleHtml;
          }
        }
      }

      // 2. 正文匹配片段关键词多词高亮
      const snippetSpan = card.querySelector("span.wrap-anywhere") || card.lastElementChild;
      if (snippetSpan && snippetSpan.tagName === "SPAN") {
        const rawSnippet = snippetSpan.getAttribute("data-pi-enh-raw-snippet") || snippetSpan.textContent;
        if (!snippetSpan.hasAttribute("data-pi-enh-raw-snippet")) {
          snippetSpan.setAttribute("data-pi-enh-raw-snippet", rawSnippet);
        }
        regex.lastIndex = 0;
        if (regex.test(rawSnippet)) {
          const nextSnippetHtml = renderSearchHighlight(rawSnippet, regex);
          if (!searchHighlightMatches(snippetSpan, nextSnippetHtml)) {
            snippetSpan.innerHTML = nextSnippetHtml;
          }
        }
      }

      // 3. 多关键词匹配片段键盘 ↑ / ↓ 方向键定位导航器 (Snippet Navigator)
      const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
      let nav = card.querySelector(".pi-enh-search-snippet-nav");

      if (marks.length > 1) {
        if (!nav) {
          nav = document.createElement("span");
          nav.className = "pi-enh-search-snippet-nav";
          nav.setAttribute("title", "使用键盘 ↑/↓ 键或点击切换定位匹配片段");
          nav.innerHTML = `
            <button type="button" class="pi-enh-snip-btn" data-snip-action="prev" title="上一处 (↑)">▲</button>
            <span class="pi-enh-snip-counter">1/${marks.length}</span>
            <button type="button" class="pi-enh-snip-btn" data-snip-action="next" title="下一处 (↓)">▼</button>
          `;
          const headerRow = card.querySelector("span.mt-1.flex") || card.children[1] || card.firstElementChild;
          if (headerRow) {
            headerRow.appendChild(nav);
          } else {
            card.appendChild(nav);
          }
        } else {
          const counter = nav.querySelector(".pi-enh-snip-counter");
          if (counter && !counter.textContent.endsWith(`/${marks.length}`)) {
            counter.textContent = `1/${marks.length}`;
          }
        }

        if (!card.__piEnhNavBound) {
          card.__piEnhNavBound = true;
          card.addEventListener("mouseenter", () => {
            activeSearchFocusedCard = card;
          });
          card.addEventListener("mouseleave", () => {
            if (activeSearchFocusedCard === card) {
              activeSearchFocusedCard = null;
            }
            card.querySelectorAll("mark.is-focused-mark").forEach((m) => m.classList.remove("is-focused-mark"));
          });

          card.addEventListener("click", (e) => {
            const btn = e.target.closest(".pi-enh-snip-btn");
            if (!btn) return;
            e.preventDefault();
            e.stopPropagation();
            const action = btn.getAttribute("data-snip-action");
            navigateCardSnippets(card, action === "prev" ? -1 : 1);
          });
        }
      } else if (nav) {
        nav.remove();
      }
    }
  }

  function navigateCardSnippets(card, direction = 1) {
    if (!card) return;
    const marks = Array.from(card.querySelectorAll("mark.pi-enh-search-highlight"));
    if (marks.length <= 1) return;

    let curIdx = marks.findIndex((m) => m.classList.contains("is-focused-mark"));
    if (curIdx === -1) curIdx = 0;
    marks[curIdx]?.classList.remove("is-focused-mark");

    const nextIdx = (curIdx + direction + marks.length) % marks.length;
    const targetMark = marks[nextIdx];
    if (targetMark) {
      targetMark.classList.add("is-focused-mark");
      targetMark.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }

    const counter = card.querySelector(".pi-enh-snip-counter");
    if (counter) {
      counter.textContent = `${nextIdx + 1}/${marks.length}`;
    }
  }

  addManagedListener(window, "keydown", (e) => {
    const target = e.target;
    if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
    if (target?.closest?.("[data-pi-native-search-row]")) return;
    const card = target?.closest?.("[data-search-session-id]") || activeSearchFocusedCard;
    if (!card) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const marks = card.querySelectorAll("mark.pi-enh-search-highlight");
      if (marks.length <= 1) return;
      e.preventDefault();
      e.stopPropagation();
      navigateCardSnippets(card, e.key === "ArrowDown" ? 1 : -1);
    }
  }, true);

  function syncSessionSearchTagFilterBar() {
    const nativeHost = document.querySelector("[data-pi-native-tag-filter-host]");
    if (nativeHost) {
      for (const bar of document.querySelectorAll(".pi-enh-session-tag-filter-bar")) {
        if (!nativeHost.contains(bar)) bar.remove();
      }
      return;
    }
    if (!isPluginEnabled("session-tags")) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    const allTags = readSessionTagsDefinitions();
    if (allTags.length === 0) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    const input = getSessionSearchInput();
    const isSearchOpen = !!input && input.isConnected && input.offsetParent !== null;
    const isFiltered = activeSessionFilterTagId && activeSessionFilterTagId !== "all";

    // 核心规则：搜索框打开中始终显示；搜索框关闭中仅当设置了标签过滤时显示，若是“全部”则绝不显示
    const shouldShow = isSearchOpen || isFiltered;

    if (!shouldShow) {
      document.querySelector(".pi-enh-session-tag-filter-bar")?.remove();
      return;
    }

    // 锚点定位：搜索中挂在 input 后；非搜索时挂在工作区选择栏后
    let anchor = null;
    if (isSearchOpen) {
      anchor = input;
    } else {
      const sidebar = document.querySelector(".sidebar-container") || document.querySelector("aside");
      if (sidebar) {
        const projectBtn = sidebar.querySelector("button[title*='选择项目'], button[aria-label*='选择项目'], button:has([title*='/'])");
        if (projectBtn?.parentElement) {
          anchor = projectBtn.parentElement;
        } else {
          anchor = sidebar.firstElementChild?.firstElementChild || sidebar.firstElementChild;
        }
      }
    }

    if (!anchor) return;

    let filterBar = document.querySelector(".pi-enh-session-tag-filter-bar");
    if (!filterBar) {
      filterBar = document.createElement("div");
      filterBar.className = "pi-enh-session-tag-filter-bar";
    }

    if (filterBar.previousElementSibling !== anchor) {
      anchor.after(filterBar);
    }

    const pillsHtml = [
      `<button type="button" class="pi-enh-tag-filter-pill${activeSessionFilterTagId === "all" ? " is-active" : ""}" data-tag-filter-id="all">全部</button>`,
      ...allTags.map((tag) => {
        const isActive = activeSessionFilterTagId === tag.id;
        const palette = getTagPaletteItem(tag.color);
        return `<button type="button" class="pi-enh-tag-filter-pill${isActive ? " is-active" : ""}" data-tag-filter-id="${tag.id}" style="--filter-pill-bg:${palette.bg};--filter-pill-border:${palette.border};--filter-pill-color:${palette.color};">
          <span class="pi-enh-tag-dot" style="background:${tag.color};"></span>
          <span>${escapeHtml(tag.name)}</span>
        </button>`;
      }),
    ].join("");

    if (filterBar.innerHTML !== pillsHtml) {
      filterBar.innerHTML = pillsHtml;
    }

    if (!filterBar.__piEnhBound) {
      filterBar.__piEnhBound = true;
      filterBar.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-tag-filter-id]");
        if (!btn) return;
        const targetId = btn.getAttribute("data-tag-filter-id");
        setSearchTagFilter(targetId);

        syncSessionSearchTagFilterBar();
        filterSearchResultsByTag();

        const searchInp = getSessionSearchInput();
        if (searchInp && searchInp.isConnected && searchInp.value.trim()) {
          searchInp.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          requestSessionListRefresh(false, true);
        }
      });
    }
  }

  // 搜索框 0 延迟实时同步开闭监听器（仅在原生 host 尚未挂载前生效，自动收拢至侧边栏并按 rAF 合并）
  let searchInputObserver = null;
  let searchInputObservedTarget = null;
  let searchInputSyncFrameId = null;
  function initSearchInputObserver() {
    if (searchInputObserver || typeof MutationObserver === "undefined" || document.querySelector("[data-pi-native-tag-filter-host]")) return;
    const cancelPendingFrame = () => {
      if (searchInputSyncFrameId !== null && typeof cancelAnimationFrame === "function") {
        try { cancelAnimationFrame(searchInputSyncFrameId); } catch (e) {}
      }
      searchInputSyncFrameId = null;
    };
    const observer = new MutationObserver((mutations) => {
      if (document.querySelector("[data-pi-native-tag-filter-host]")) { if (typeof searchInputSyncFrameId !== "undefined") cancelPendingFrame(); observer.disconnect(); searchInputObserver = null; return; }
      if (typeof isMutatingInternally !== "undefined" && isMutatingInternally) return;
      if (searchInputObservedTarget === document.body || searchInputObservedTarget === document.documentElement) {
        const sidebar = document.querySelector(".sidebar-container");
        if (sidebar && sidebar !== searchInputObservedTarget) {
          try {
            observer.disconnect();
            observer.observe(sidebar, { childList: true, subtree: true });
            searchInputObservedTarget = sidebar;
          } catch (e) {}
        }
      }
      let hasElementChange = false;
      for (let i = 0; i < (mutations ? mutations.length : 0); i++) {
        const m = mutations[i];
        if (m.type !== "childList") continue;
        if ((m.addedNodes && m.addedNodes.length > 0) || (m.removedNodes && m.removedNodes.length > 0)) {
          for (let j = 0; j < (m.addedNodes ? m.addedNodes.length : 0); j++) {
            if (m.addedNodes[j].nodeType === 1) { hasElementChange = true; break; }
          }
          if (!hasElementChange) {
            for (let j = 0; j < (m.removedNodes ? m.removedNodes.length : 0); j++) {
              if (m.removedNodes[j].nodeType === 1) { hasElementChange = true; break; }
            }
          }
        }
        if (hasElementChange) break;
      }
      if (!hasElementChange) return;

      const run = () => {
        searchInputSyncFrameId = null;
        if (isDisposed) return;
        syncSessionSearchTagFilterBar();
        if (document.querySelector("[data-pi-native-tag-filter-host]")) {
          cancelPendingFrame();
          observer.disconnect();
          searchInputObserver = null;
          searchInputObservedTarget = null;
        }
      };
      if (typeof requestAnimationFrame === "function") {
        if (searchInputSyncFrameId === null) {
          searchInputSyncFrameId = requestAnimationFrame(run);
        }
      } else {
        run();
      }
    });

    try {
      const target = document.querySelector(".sidebar-container") || document.body;
      searchInputObservedTarget = target;
      observer.observe(target, { childList: true, subtree: true });
      searchInputObserver = observer;
      activeCleanups.push(() => {
        cancelPendingFrame();
        observer.disconnect();
        searchInputObserver = null;
        searchInputObservedTarget = null;
      });
    } catch (e) {}
  }

  addManagedListener(document, "click", (e) => {
    const btn = e.target?.closest?.('button[aria-controls="session-search-input"], button[title*="搜索对话"], button[aria-label*="搜索对话"], button[title*="Search conversations"]');
    if (btn) {
      prewarmSessionSearchIndex();
      setTimeout(() => syncSessionSearchTagFilterBar(), 0);
    }

  }, true);

  addManagedListener(document, "mouseover", (e) => {
    const btn = e.target?.closest?.('button[aria-controls="session-search-input"], button[title*="搜索对话"], button[aria-label*="搜索对话"], button[title*="Search conversations"]');
    if (btn) prewarmSessionSearchIndex();
  }, { passive: true });

  initSearchInputObserver();

  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // stop-fast-response (停止即时响应) 插件核心实现
  // ==========================================
  const AGENT_ABORT_COMMAND_TYPES = new Set([
    "abort",
    "abort_bash",
    "abort_compaction",
    "abort_retry"
  ]);

  const pendingStopRequests = new Map();
  const pendingStopRuntimePreparations = new Map();

  async function prepareStopRuntimeForPrompt(target, input, init) {
    if (target?.sessionId?.startsWith?.("codex:")) return;
    const entry = { cancelled: false };
    let entries = pendingStopRuntimePreparations.get(target.sessionId);
    if (!entries) pendingStopRuntimePreparations.set(target.sessionId, entries = new Set());
    entries.add(entry);
    const signal = init?.signal || input?.signal;
    const checkCancelled = () => {
      if (entry.cancelled || signal?.aborted) throw new DOMException("消息已在启动前停止", "AbortError");
    };
    try {
      checkCancelled();
      const activeFetch = baseFetch || originalWindowFetch;
      if (!activeFetch) return;
      const headers = new Headers(init?.headers || input?.headers);
      headers.set("Content-Type", "application/json");
      const call = (type) => activeFetch.call(window, target.urlStr, {
        method: "POST", headers, credentials: init?.credentials || input?.credentials || "same-origin",
        signal, body: JSON.stringify({ type })
      });
      const response = await call("get_state");
      checkCancelled();
      if (!response.ok) return;
      const result = await response.json();
      const state = result?.data || result;
      checkCancelled();
      // Never reload a running session or consume its user queue. Fresh SDK
      // resources are loaded only at the existing idle command boundary.
      if (state?.isStreaming || state?.isPromptRunning || state?.isBashRunning || state?.isCompacting) return;
      if (state?.model?.provider === "codex" || state?.executionEngine === "codex") return;
      if (state?.stopRuntimeVersion === "1.0.0" && ["1.0.0", "not-applicable"].includes(state?.subagentCancellationVersion)) return;
      const reload = await call("reload");
      checkCancelled();
      if (!reload.ok) throw new Error("停止保护更新失败，消息未启动");
    } finally {
      entries.delete(entry);
      if (!entries.size) pendingStopRuntimePreparations.delete(target.sessionId);
    }
  }

  // 记录每个 DOM 按钮最初的属性以及当前持有反馈的 token 集合
  // 使用 WeakMap 避免持有已销毁 DOM 的引用引起内存泄漏
  const buttonOriginalAttrs = new WeakMap();
  const buttonFeedbackHolders = new WeakMap();
  // 记录每个 token 关联的 DOM 按钮，用于精确按 own entry / sid 还原与隔离
  const tokenFeedbackMap = new Map();
  const sessionActiveTokens = new Map();

  function ensureStopFastResponseStyle() { getSessionCacheEngine()?.ensureStopFastResponseStyle?.(); }
  function removeStopFastResponseStyle() { getSessionCacheEngine()?.removeStopFastResponseStyle?.(); }
  function clearStopFeedback(sessionId, token) { getSessionCacheEngine()?.clearStopFeedback?.(sessionId, token); }
  if (typeof isPluginEnabled === "function" ? isPluginEnabled("stop-fast-response") : true) ensureStopFastResponseStyle();
  if (typeof window !== "undefined") {
    window.__PI_ENH_CLEAR_STOP_FEEDBACK__ = clearStopFeedback;
    window.__PI_ENH_ENSURE_STOP_STYLE__ = ensureStopFastResponseStyle;
    window.__PI_ENH_REMOVE_STOP_STYLE__ = removeStopFastResponseStyle;
  }
  if (typeof activeCleanups !== "undefined" && Array.isArray(activeCleanups)) {
    activeCleanups.push(() => {
      for (const entries of pendingStopRuntimePreparations.values()) for (const entry of entries) entry.cancelled = true;
      pendingStopRuntimePreparations.clear();
      clearStopFeedback();
      removeStopFastResponseStyle();
      if (typeof window !== "undefined") {
        delete window.__PI_ENH_CLEAR_STOP_FEEDBACK__;
        delete window.__PI_ENH_ENSURE_STOP_STYLE__;
        delete window.__PI_ENH_REMOVE_STOP_STYLE__;
      }
    });
  }
  function isSameOriginExactAgentPost(input, init) { return getSessionCacheEngine()?.isSameOriginExactAgentPost?.(input, init) ?? null; }
  function peekAgentAbortTypeSync(input, init) { return getSessionCacheEngine()?.peekAgentAbortTypeSync?.(input, init) ?? null; }
  function resolveAgentAbortType(input, init) { return getSessionCacheEngine()?.resolveAgentAbortType?.(input, init) || Promise.resolve(null); }
  function dispatchDirectStopFetch(targetInfo, abortType, input, init) {
    const engine = getSessionCacheEngine();
    if (engine?.dispatchDirectStopFetch) return engine.dispatchDirectStopFetch(this, targetInfo, abortType, input, init, getSessionCacheEngineDeps());
    return safeNativeFetch(input, init);
  }
  async function interceptedFetch(input, init) {
    if (isPluginEnabled("stop-fast-response")) {
      const agentTarget = isSameOriginExactAgentPost(input, init);
      if (agentTarget) {
        const syncAbortType = peekAgentAbortTypeSync(input, init);
        if (syncAbortType) {
          return dispatchDirectStopFetch.call(this, agentTarget, syncAbortType, input, init);
        }
        let commandType = null;
        if (typeof init?.body === "string") {
          try { commandType = JSON.parse(init.body)?.type; } catch (_) {}
        }
        if (commandType === "prompt" && !agentTarget?.sessionId?.startsWith?.("codex:")) {
          await prepareStopRuntimeForPrompt(agentTarget, input, init);
        }
        const asyncAbortType = await resolveAgentAbortType(input, init);
        if (asyncAbortType) {
          return dispatchDirectStopFetch.call(this, agentTarget, asyncAbortType, input, init);
        }
      }
    }

    const url = typeof input === "string" ? input : input?.url || "";
    const request = beginHistoryPageRequest(url, input, init);
    try {
      const response = await interceptedFetchCore.call(this, input, request?.init || init);
      await request?.finish(response);
      return response;
    } catch (error) {
      await request?.finish(null, error);
      throw error;
    }
  }

  async function interceptedFetchCore(input, init) {
    const engine = getSessionCacheEngine();
    if (!engine?.interceptedFetchPre || !engine?.interceptedFetchPost) {
      return safeNativeFetch(input, init);
    }
    const pre = await engine.interceptedFetchPre(this, input, init, getSessionCacheEngineDeps(), getHistoryOrderEngineDeps());
    if (pre.earlyResponse) return pre.earlyResponse;
    let response = pre.response;
    const { requestUrl, requestMethod } = pre;
    // Keep native GET/poll state authoritative, including changes from another browser.
    if (!window.__PI_NATIVE_COMPOSER_MODE_STORE__ && response?.ok && requestMethod === "GET" && /\/api\/agent\/[^/?#]+(?:[?#]|$)/.test(requestUrl)) {
      const state = await response.clone().json().catch(() => null);
      const parsedMode = parseExtensionStatus(state?.state, "composer-modes");
      if (parsedMode?.version === 1 && ["normal", "plan", "goal"].includes(parsedMode.mode)) {
        composerModesStateMap.set(extractSessionIdFromUrl(requestUrl), parsedMode);
      }
    }
    // 捕获会话列表以维护全量会话索引、剔除已删除会话并提供新鲜度感知
    return engine.interceptedFetchPost(response, pre, getSessionCacheEngineDeps());
  }
  function isAgentGetToolsRequest(input, init, method, urlStr, targetSessionId) {
    return getSessionCacheEngine()?.isAgentGetToolsRequest?.(input, init, method, urlStr, targetSessionId) || Promise.resolve(false);
  }
  function readSessionRunningState(payload) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return null;
    }
    if (payload.error) {
      return null;
    }
    const unwrapped = (payload.data && typeof payload.data === "object" && !Array.isArray(payload.data))
      ? payload.data
      : payload;
    if (unwrapped.error) {
      return null;
    }

    // 1. 优先 nested state 明确布尔 isStreaming / isPromptRunning / isBashRunning 的 OR
    // /api/sessions/:id/state 接口规范：rpc?.isAlive() 返回 { running: true, state: await rpc.send(get_state) }
    // 此时顶层 running: true 仅代表 RPC 进程存活，不能作为任务正在运行的依据；
    // 当 state 内明确提供布尔字段时，全 false 表示 idle，即便外层 running: true
    const stateObj = unwrapped.state;
    if (stateObj && typeof stateObj === "object" && !Array.isArray(stateObj)) {
      const isStreamingBool = typeof stateObj.isStreaming === "boolean";
      const isPromptBool = typeof stateObj.isPromptRunning === "boolean";
      const isBashBool = typeof stateObj.isBashRunning === "boolean";
      const isCompactingBool = typeof stateObj.isCompacting === "boolean";

      if (isStreamingBool || isPromptBool || isBashBool || isCompactingBool) {
        return Boolean(
          (isStreamingBool && stateObj.isStreaming) ||
          (isPromptBool && stateObj.isPromptRunning) ||
          (isBashBool && stateObj.isBashRunning) ||
          (isCompactingBool && stateObj.isCompacting)
        );
      }
    }

    // 2. 支持 agent GET 顶层明确任务布尔状态字段 (isStreaming / isPromptRunning / isBashRunning / isCompacting)
    const topStreamingBool = typeof unwrapped.isStreaming === "boolean";
    const topPromptBool = typeof unwrapped.isPromptRunning === "boolean";
    const topBashBool = typeof unwrapped.isBashRunning === "boolean";
    const topCompactingBool = typeof unwrapped.isCompacting === "boolean";
    if (topStreamingBool || topPromptBool || topBashBool || topCompactingBool) {
      return Boolean(
        (topStreamingBool && unwrapped.isStreaming) ||
        (topPromptBool && unwrapped.isPromptRunning) ||
        (topBashBool && unwrapped.isBashRunning) ||
        (topCompactingBool && unwrapped.isCompacting)
      );
    }

    // 3. 只有外层 running: false 可作为未连/未运行证据；running: true 单独不当任务运行，字段缺失或 error 返回 null
    if (typeof unwrapped.running === "boolean") {
      if (unwrapped.running === false) {
        return false;
      }
      return null;
    }

    return null;
  }


  function hasAuthoritativeContextState(payload) {
    if (!payload || typeof payload !== "object") return false;
    if (payload.runtimeAlive === false) return true;
    return Boolean(payload.state && typeof payload.state === "object"
      && Object.prototype.hasOwnProperty.call(payload.state, "contextUsage"));
  }

  async function cachedSessionFetch(input, init) {
    const activeFetch = baseFetch || originalWindowFetch || (typeof fetch === "function" ? fetch : null);
    if (!activeFetch) return Promise.reject(new Error("fetch unavailable"));

    const method = (
      (init && typeof init.method === "string" ? init.method : null) ||
      (input && typeof input === "object" && typeof input.method === "string" ? input.method : null) ||
      "GET"
    ).toUpperCase();
    const urlStr = typeof input === "string" ? input : input?.url ? input.url : String(input);
    // Native state owners need a current response for run/stop reconciliation.
    // Keep the old cache available to legacy callers, but do not substitute an
    // idle snapshot for an explicitly identified native state read.
    if (method === "GET") {
      try {
        const headers = new Headers(init?.headers || input?.headers);
        const base = (typeof window !== "undefined" && window.location?.href) || "http://localhost";
        const parsed = new URL(urlStr, base);
        if (headers.get("X-Pi-Native-State") === "1" && parsed.origin === new URL(base).origin
            && /^\/api\/(?:agent\/[^/]+|sessions\/[^/]+\/state)\/?$/.test(parsed.pathname)) {
          return activeFetch(input, init);
        }
        // The native thinking component owns retry and in-flight caching.
        if (headers.get("X-Pi-Native-Thinking") === "1" && parsed.origin === new URL(base).origin
            && /^\/api\/sessions\/[^/]+\/entries\/[^/]+\/thinking\/?$/.test(parsed.pathname)) {
          return activeFetch(input, init);
        }
      } catch (_) { /* A malformed request follows the existing path. */ }
    }
    // HEAD is a read-only validator, never an Agent command or cache mutation.
    if (method === "HEAD") return activeFetch(input, init);
    // Native versioned envelopes own their exact baseline; directly return activeFetch without caching or rewriting.
    if (method === "GET" && /\/api\/sessions\/[^/?#]+\?(?:[^#]*&)?sync=1(?=[&#]|$)/.test(urlStr)) {
      return activeFetch(input, init);
    }

    // 场景 0: 拦截外部文件/UNC路径请求，由本地桥接服务兜底读取，彻底解决 Access denied
    if (method === "GET" && urlStr.includes("/api/files/")) {
      const fileResp = await handleObsidianFileFetch(input, init, urlStr, activeFetch);
      if (fileResp) return fileResp;
    }

    if (method === "DELETE") {
      const sessionId = extractSessionIdFromUrl(urlStr);
      if (sessionId) {
        const path = "/api/sessions/" + encodeURIComponent(sessionId);
        if (urlStr === path || urlStr === window.location.origin + path) {
          const result = await executeSessionDelete.call(this, sessionId, input, init, activeFetch);
          if (!result.response) throw result.error;
          return result.response;
        }
        // A nested route has its own response contract; retain its original preflight.
        await ensureSessionIngestedBeforeDelete(sessionId);
      }
      return activeFetch.apply(this, arguments);
    }
    if (!isPluginEnabled("session-memory-cache")) return activeFetch.apply(this, arguments);

    // An explicit no-store request requires a fresh response, including state.
    if (method === "GET" && (init?.cache ?? input?.cache) === "no-store" && !isPrimarySessionDetailUrl(urlStr)) {
      return activeFetch.apply(this, arguments);
    }

    if (method !== "GET") {
      const targetSessionId = extractSessionIdFromUrl(urlStr);
      if (targetSessionId) {
        // 仅精确针对 POST /api/agent/:id 的已核验只读命令与中止/停止命令豁免失效与升级，保留透传不缓存工具响应
        const isReadOnlyGetTools = await isAgentGetToolsRequest(input, init, method, urlStr, targetSessionId);
        const isAbortCmd = (typeof isPluginEnabled === "function" ? isPluginEnabled("stop-fast-response") : true)
          ? await resolveAgentAbortType(input, init)
          : null;
        if (!isReadOnlyGetTools && !isAbortCmd) {
          const lazyEs = dormantSessionEventSources.get(targetSessionId);
          if (lazyEs && typeof lazyEs.upgradeToReal === "function") {
            try { await lazyEs.upgradeToReal(); } catch (_) {}
          }
          markSessionRunning(targetSessionId, true, { skipPreload: true, explicit: true });
          void invalidateSessionCache(targetSessionId);
        }
      }
      return activeFetch.apply(this, arguments);
    }

    const sessionId = extractSessionIdFromUrl(urlStr);

    if (!sessionId) {
      return activeFetch.apply(this, arguments);
    }

    const entry = getOrCreateSessionEntry(sessionId);

    // 场景 0: 仅裸 /api/agent/:id 是状态请求。回执、收件箱、交互
    // 以及子路径不能复用空闲状态缓存，否则未知送达永远无法核对。
    if (urlStr.includes("/api/agent/")) {
      let isExactAgentState = false;
      try {
        const base = (typeof window !== "undefined" && window.location?.href) || "http://localhost";
        const parsed = new URL(urlStr, base);
        isExactAgentState = parsed.origin === new URL(base).origin && /^\/api\/agent\/[^/]+$/.test(parsed.pathname) && !parsed.search;
      } catch (_) {}
      if (!isExactAgentState) return activeFetch(input, init);
      // Agent state is authoritative; a cached session-state snapshot or
      // fabricated idle result cannot represent this endpoint.
      const reqGeneration = entry.runGeneration;
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          clone.json().then(data => {
            if (reqGeneration !== entry.runGeneration) return;
            const runningState = readSessionRunningState(data);
            if (runningState === true) {
              markSessionRunning(sessionId, true);
            } else if (runningState === false) {
              markSessionRunning(sessionId, false, { settled: true });
            }
          }).catch(() => {});
        } catch (e) {}
      }
      return realResp;
    }

    // 场景 1: 不可变条目资源缓存（思考过程 / 媒体图片）
    const isThinkingOrMedia = urlStr.includes("/thinking") || urlStr.includes("/tool-result-image");
    if (isThinkingOrMedia) {
      const cached = entry.immutableAssets.get(urlStr);
      if (cached) {
        return createCachedResponse(cached.data);
      }
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          const json = await clone.json();
          entry.immutableAssets.set(urlStr, { data: json, timestamp: Date.now() });
        } catch (e) {}
      }
      return realResp;
    }

    // 场景 2: 会话状态请求 (/api/sessions/:id/state)
    const isStateRequest = urlStr.endsWith("/state") || urlStr.includes("/state?");
    if (isStateRequest) {
      if (
        isPluginEnabled("session-memory-cache") &&
        knownSessionsMap.has(sessionId) &&
        !entry.isRunning &&
        !entry.hasPendingAgentEnd &&
        !(typeof isChatSessionRunning === "function" && isChatSessionRunning(sessionId)) &&
        hasAuthoritativeContextState(entry.state?.data)
      ) {
        return createCachedResponse(entry.state.data, {}, "IDLE_STATE");
      }
      const reqGeneration = entry.runGeneration;
      const realResp = await activeFetch(input, { ...init, cache: "no-store" });
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : realResp;
          const json = await clone.json();
          if (reqGeneration === entry.runGeneration) {
            const runningState = readSessionRunningState(json);
            if (typeof runningState === "boolean") {
              entry.state = { data: json, timestamp: Date.now(), isRunning: runningState };
              if (runningState) {
                markSessionRunning(sessionId, true);
              } else {
                markSessionRunning(sessionId, false, { settled: true });
              }
            } else {
              // 仅在读到明确布尔运行态时采信；字段缺失、error 或未知 running:true 不能凭空标完成
              entry.state = { data: json, timestamp: Date.now() };
            }
          }
        } catch (e) {}
      }
      return realResp;
    }

    // metricsOnly 请求直接透传 activeFetch 响应，绝不破坏性投影剥离 model/content/stopReason/details，保证权威统计元数据完整
    if (/[?&]metricsOnly=1(?:&|$)/.test(urlStr)) {
      return activeFetch(input, { ...init, cache: "no-store" });
    }

    // 场景 3: 主会话详情与翻页上下文 (/api/sessions/:id 和 /context)
    // 关键规范：当会话缓存插件被禁用时，绝对不拦截原生会话详情与 context 请求，100% 透传原生网络行为
    if (!isPluginEnabled("session-memory-cache")) {
      return activeFetch.apply(this, arguments);
    }

    // 关键不变量：原生可见会话请求 tail=1000 不得截成 tail=80 后用原 URL 冒充完整快照；只后台预热允许 80
    // 原生页面发起的可见请求无论是否为当前激活会话，均严格保留原始 URL 与 tail 参数，确保尾长一致与快照权威完整
    const effectiveUrl = urlStr;
    const fetchInput = input;

    const isHistoricalPage = /[?&]before=/.test(urlStr);
    const bypassCache = Boolean(entry.forceBypassCache && !isHistoricalPage);

    const cachedDetail = !bypassCache ? findCompatibleSessionDetail(entry, urlStr) : null;
    const persistentDetail = !bypassCache && !cachedDetail && canUsePersistentSessionCache() && isPersistableSessionUrl(urlStr)
      ? await readPersistentSessionDetail(sessionId, urlStr)
      : null;
    const persistedTs = Number(persistentDetail?._cachedAt) > 0 ? Number(persistentDetail._cachedAt) : 0;
    const candidate = !bypassCache
      ? (cachedDetail || (persistentDetail ? { data: persistentDetail, timestamp: persistedTs, isPersistent: true } : null))
      : null;

    // ========================================================
    // 纯粹坚定的 Local-First 架构（用户要求：先从本地缓存读取秒开，再去后台核对指纹）
    // 只要本地存在完整有效的候选快照（内存或 PersistentStorage CacheStorage/IndexedDB）：
    // 1. 0 毫秒立即返回本地快照给 React 上屏渲染，杜绝任何白屏或 loading 等待；
    // 2. 将版本比对与增量同步 100% 移至后台静默执行 (Stale-While-Revalidate + Tail Sync)！
    // ========================================================
    if (candidate && candidate.data && isSnapshotComplete(candidate.data)) {
      entry.lastAccessed = Date.now();
      if (candidate.isPersistent) {
        commitSessionDetailSnapshot(sessionId, entry, urlStr, candidate.data, candidate.timestamp || 0);
        enforceSessionCacheLRU();
      }
      if (candidate.data) {
        recordSessionModelMetadataFromPayload(sessionId, candidate.data);
      }
      if (!isHistoricalPage && isWarmSessionSnapshotUrl(urlStr)) {
        const nowForReval = Date.now();
        const activeSidForReval = getActiveSessionId() || getCurrentSessionId();
        const isUrgentSync = Boolean(
          entry.needsFreshSync ||
          entry.hasPendingAgentEnd ||
          candidate.isPersistent ||
          isSessionCacheStale(sessionId, entry, urlStr, candidate)
        );
        const isSuppressedBySkipWindow = !isUrgentSync && Boolean(
          entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil
        );
        const isWithinCooldown = !isUrgentSync && Boolean(
          !candidate.isPersistent && nowForReval - (entry._lastRevalidatedAt || candidate.timestamp || 0) < 3000
        );

        if (entry._revalidating) {
          if (isUrgentSync) {
            entry._revalidationQueued = true;
          }
        } else if (isSuppressedBySkipWindow || isWithinCooldown) {
          if (entry._skipNextRevalidationUntil && nowForReval < entry._skipNextRevalidationUntil) {
            entry._skipNextRevalidationUntil = 0;
          }
        } else {
          entry._skipNextRevalidationUntil = 0;
          entry._revalidating = true;
          entry._revalidationQueued = false;
          const capturedPersistentCacheEpoch = persistentCacheEpoch;
          const capturedSessionEpoch = persistentSessionEpochs.get(sessionId) || 0;
          const capturedRevalEpoch = entry._revalidationEpoch || 0;
          const capturedEntry = entry;

          const isRevalidationValid = () => {
            if (isDisposed) return false;
            if (persistentCacheEpoch !== capturedPersistentCacheEpoch) return false;
            if ((persistentSessionEpochs.get(sessionId) || 0) !== capturedSessionEpoch) return false;
            if (sessionMemoryCache.get(sessionId) !== capturedEntry) return false;
            if (capturedEntry.forceBypassCache) return false;
            if ((capturedEntry._revalidationEpoch || 0) !== capturedRevalEpoch) return false;
            return true;
          };

          const runBackgroundRevalidation = async () => {
            try {
              if (!isRevalidationValid()) return;
              const currentSlot = findCompatibleSessionDetail(capturedEntry, urlStr) || capturedEntry.detailRequests.get(urlStr);
              const baseSnapshot = (currentSlot?.data && isSnapshotComplete(currentSlot.data)) ? currentSlot.data : candidate.data;
              const bgInit = { ...init, cache: "no-store" };
              const baseRev = typeof baseSnapshot?.snapshotRevision === "string" && baseSnapshot.snapshotRevision
                ? baseSnapshot.snapshotRevision
                : null;
              const anchors = buildSessionSyncAnchors(baseSnapshot);
              const revalInput = (baseRev || anchors.length)
                ? buildEnhancementSyncUrl(effectiveUrl, baseRev, anchors)
                : fetchInput;
              const bgResp = await activeFetch(revalInput, bgInit);
              if (!isRevalidationValid()) return;
              if (bgResp && (bgResp.ok || bgResp.status === 200)) {
                const rawJson = await bgResp.json();
                if (!isRevalidationValid()) return;
                let reconciled = reconcileEnhancementSyncPayload(baseSnapshot, rawJson);
                if (reconciled.action === "invalid_delta") {
                  const fallbackResp = await activeFetch(fetchInput, bgInit);
                  if (!isRevalidationValid()) return;
                  if (!fallbackResp || (!fallbackResp.ok && fallbackResp.status !== 200)) return;
                  const fallbackJson = await fallbackResp.json();
                  if (!isRevalidationValid()) return;
                  reconciled = reconcileEnhancementSyncPayload(baseSnapshot, fallbackJson);
                }
                if (reconciled.action === "unchanged") {
                  const doneNow = Date.now();
                  capturedEntry._lastRevalidatedAt = doneNow;
                  if (!capturedEntry.hasPendingAgentEnd) {
                    capturedEntry.needsFreshSync = false;
                  }
                  const unchangedBase = reconciled.data || baseSnapshot;
                  if (unchangedBase) {
                    const stampedUnchanged = withSessionCacheTimestamp(unchangedBase, doneNow);
                    commitSessionDetailSnapshot(sessionId, capturedEntry, urlStr, stampedUnchanged, doneNow);
                    void persistSessionDetail(sessionId, urlStr, stampedUnchanged);
                  }
                  return;
                }
                if (reconciled.action === "delta" || reconciled.action === "reset" || reconciled.action === "legacy") {
                  let freshData = reconciled.data;
                  const candidateMsgs = baseSnapshot?.context?.messages || [];
                  const freshMsgs = freshData?.context?.messages;
                  const isFreshEmpty = candidateMsgs.length > 0 && (!Array.isArray(freshMsgs) || freshMsgs.length === 0);
                  if (!freshData || isFreshEmpty || !isSnapshotComplete(freshData)) {
                    return;
                  }
                  const isExplicitDelta = reconciled.action === "delta" && (
                    Number(rawJson?.keepCount) < candidateMsgs.length ||
                    Number(rawJson?.dropCount) > 0 ||
                    (Array.isArray(rawJson?.tailMessages) && rawJson.tailMessages.length > 0)
                  );
                  const hasDiff = isExplicitDelta || hasSessionDataChanged(baseSnapshot, freshData);
                  if (!hasDiff && !freshData.snapshotRevision && baseSnapshot?.snapshotRevision) {
                    freshData = { ...freshData, snapshotRevision: baseSnapshot.snapshotRevision };
                  }
                  const now = Date.now();
                  capturedEntry._lastRevalidatedAt = now;
                  if (!capturedEntry.hasPendingAgentEnd) {
                    capturedEntry.needsFreshSync = false;
                  }
                  const stampedFresh = withSessionCacheTimestamp(freshData, now);
                  commitSessionDetailSnapshot(sessionId, capturedEntry, urlStr, stampedFresh, now);
                  recordSessionModelMetadataFromPayload(sessionId, stampedFresh);
                  capturedEntry.lastAccessed = now;
                  void persistSessionDetail(sessionId, urlStr, stampedFresh);
                  const currentActiveSid = getActiveSessionId() || getCurrentSessionId();
                  if (hasDiff && currentActiveSid === sessionId) {
                    entry._skipNextRevalidationUntil = Date.now() + 2000;
                    try {
                      if (typeof window.__PI_ENH_RELOAD_SPECIFIC_SESSION__ === "function") {
                        window.__PI_ENH_RELOAD_SPECIFIC_SESSION__(sessionId, false);
                      } else if (typeof window.__PI_WEB_RELOAD_SESSION__ === "function") {
                        window.__PI_WEB_RELOAD_SESSION__(sessionId, false, true);
                      } else if (typeof window.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") {
                        window.__PI_ENH_RELOAD_CURRENT_SESSION__(false);
                      }
                    } catch (e) {}
                  }
                }
              }
            } catch (err) {}
            finally {
              if (capturedEntry._revalidationQueued && isRevalidationValid()) {
                capturedEntry._revalidationQueued = false;
                scheduleSessionRevalidation(runBackgroundRevalidation, { immediate: true });
              } else {
                capturedEntry._revalidating = false;
                capturedEntry._revalidationQueued = false;
              }
            }
          };

          scheduleSessionRevalidation(runBackgroundRevalidation, {
            immediate: isUrgentSync || activeSidForReval === sessionId,
          });
        }
      }
      return createCachedResponse(candidate.data, {}, candidate.isPersistent ? "PERSISTENT" : "HIT");
    }

    // 仅在本地完全没有候选快照（全新冷会话）或用户显式要求强制绕过缓存时，才走以下网络拉取
    const isSimpleGet = isSimpleCoalesceableGet(input, init);
    const explicitCachePolicy = (init && typeof init.cache === "string") ? init.cache : "default";
    const coalesceKey = JSON.stringify([urlStr, explicitCachePolicy]);
    const canCoalesceCold = !bypassCache && !isHistoricalPage && isWarmSessionSnapshotUrl(urlStr) && !urlStr.includes("/context") && isSimpleGet;
    if (canCoalesceCold && inFlightSessionDetailRequests.has(coalesceKey)) {
      try {
        const sharedJson = await inFlightSessionDetailRequests.get(coalesceKey);
        if (sharedJson) return createCachedResponse(sharedJson, {}, "COALESCED");
      } catch (_) {}
    }
    const liveInit = { ...init, cache: "no-store" };
    let resolveColdFlight = null;
    let coldFlightPromise = null;
    if (canCoalesceCold) {
      coldFlightPromise = new Promise((r) => { resolveColdFlight = r; });
      inFlightSessionDetailRequests.set(coalesceKey, coldFlightPromise);
    }
    let realResp = null;
    try {
      realResp = await activeFetch(fetchInput, liveInit);
      if (realResp && (realResp.ok || realResp.status === 200)) {
        try {
          const clone = typeof realResp.clone === "function" ? realResp.clone() : null;
          if (clone) {
            const rawJson = await clone.json();
            const json = rawJson;
            const oldData = entry.detailRequests.get(urlStr)?.data;
            const oldMsgs = oldData?.context?.messages;
            const newMsgs = json?.context?.messages;
            const isFreshEmpty = Array.isArray(oldMsgs) && oldMsgs.length > 0 && Array.isArray(newMsgs) && newMsgs.length === 0;
            if (!isFreshEmpty && isSnapshotComplete(json)) {
              const now = Date.now();
              const stampedJson = withSessionCacheTimestamp(json, now);
              entry.forceBypassCache = false;
              if (!entry.hasPendingAgentEnd) {
                entry.needsFreshSync = false;
              }
              commitSessionDetailSnapshot(sessionId, entry, urlStr, stampedJson, now);
              entry._lastRevalidatedAt = now;
              recordSessionModelMetadataFromPayload(sessionId, stampedJson);
              entry.lastAccessed = now;
              enforceSessionCacheLRU();
              void persistSessionDetail(sessionId, urlStr, stampedJson);
              if (resolveColdFlight) { resolveColdFlight(stampedJson); resolveColdFlight = null; }
              return createCachedResponse(stampedJson, realResp.headers, "LIVE_WINDOW");
            }
          }
        } catch (e) {}
      }
    } finally {
      entry.forceBypassCache = false;
      if (resolveColdFlight) resolveColdFlight(null);
      if (canCoalesceCold && inFlightSessionDetailRequests.get(coalesceKey) === coldFlightPromise) {
        inFlightSessionDetailRequests.delete(coalesceKey);
      }
    }

    return realResp;
  }

  function navigateSessionWithoutRsc(nextUrl) {
    if (!isPluginEnabled("session-memory-cache")) return false;
    try {
      const urlStr = typeof nextUrl === "string" ? nextUrl : nextUrl?.id ? `?session=${encodeURIComponent(nextUrl.id)}` : String(nextUrl || "");
      const finalUrl = urlStr && !urlStr.startsWith("?") && !urlStr.startsWith("/") ? `?session=${encodeURIComponent(urlStr)}` : urlStr;
      window.history.replaceState(window.history.state || null, "", finalUrl);
      return true;
    } catch (e) {
      return false;
    }
  }

  if (typeof window !== "undefined") {
    window.fetch = interceptedFetch;
    window.__PI_ENH_IS_SESSION_INGESTED__ = isSessionIngested;
    window.__PI_ENH_ENSURE_SESSION_INGESTED__ = ensureSessionIngestedBeforeDelete;
    window.__PI_ENH_CLEAR_SESSION_CACHE__ = clearSessionCaches;
    window.__PI_ENH_INVALIDATE_SESSION_CACHE__ = invalidateSessionCache;
    window.__PI_ENH_MARK_SESSION_RUNNING__ = markSessionRunning;
    window.__PI_ENH_IS_SESSION_TERMINALLY_SETTLED__ = isSessionTerminallySettled;
    window.__PI_ENH_MARK_SESSION_SETTLED__ = markSessionSettled;
    window.__PI_ENH_GET_SESSION_CACHE_STATS__ = getSessionCacheStats;
    window.__PI_ENH_GET_SESSION_CACHE_LIMIT__ = getSessionMemoryCacheLimit;
    window.__PI_ENH_SET_SESSION_CACHE_LIMIT__ = setSessionMemoryCacheLimit;
    window.__PI_ENH_PRELOAD_COMPLETED_SESSION__ = preloadCompletedSession;
    window.__PI_ENH_IS_SESSION_PROTECTED__ = isSessionProtectedFromEviction;
    window.__PI_ENH_SESSION_MEMORY_NAV__ = navigateSessionWithoutRsc;
    window.__PI_ENH_SET_BASE_FETCH__ = (fn) => { baseFetch = fn; };
    window.__PI_ENH_KNOWN_SESSIONS__ = knownSessionsMap;
    window.__PI_ENH_INSPECT_SESSION_CACHE_ENTRY__ = (sessionId) => sessionMemoryCache.get(sessionId);
    window.__PI_ENH_SCHEDULE_PRIORITY_PRELOAD__ = schedulePrioritySessionPreloads;
    window.__PI_ENH_GET_SESSION_PRELOAD_PRIORITY__ = getSessionPreloadPriority;

    function reloadSpecificSession(sessionId, notify = true) {
      return Boolean(getSessionCacheEngine()?.reloadSpecificSession?.(sessionId, notify, getSessionCacheEngineDeps()));
    }
    function reloadCurrentSession(notify = true) {
      const sessionId = getActiveSessionId() || getCurrentSessionId();
      if (sessionId) return reloadSpecificSession(sessionId, notify);
      if (typeof window.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__ === "function") {
        try { return window.__PI_WEB_NATIVE_RELOAD_CURRENT_SESSION__(Boolean(notify)); } catch {}
      }
      return false;
    }
    window.__PI_ENH_RELOAD_CURRENT_SESSION__ = reloadCurrentSession;
    window.__PI_ENH_RELOAD_SPECIFIC_SESSION__ = reloadSpecificSession;

    const terminalReconcileState = {
      activeTerminalReconcileTimers: new Map(),
      sessionReconcileGenerations: new Map(),
      terminalReconcileControllers: new Map(),
      foregroundReconcileSessions: new Set(),
      terminalReconcileStatus: new Map(),
      sequence: 0,
      sessionTurnBaselines: new Map(),
      sessionExpectedTurnSignatures: new Map(),
    };
    const sessionTurnBaselines = terminalReconcileState.sessionTurnBaselines;
    const sessionExpectedTurnSignatures = terminalReconcileState.sessionExpectedTurnSignatures;
    function getTerminalReconcileDeps() {
      return {
        isDisposed: () => isDisposed,
        isPluginEnabled,
        getCurrentSessionId,
        getActiveSessionId,
        getChatScrollContainer,
        getSessionEntry: (id) => sessionMemoryCache?.get(id),
        getOrCreateSessionEntry,
        findCompatibleSessionDetail,
        isSnapshotComplete,
        isSessionCacheStale,
        withSessionCacheTimestamp,
        commitSessionDetailSnapshot,
        persistSessionDetail,
        showHistorySyncWarning,
        clearHistorySyncWarning,
        reloadCurrentSession,
        getSessionHistoryReloadSignals: () => sessionHistoryReloadSignals,
        getFetch: () => baseFetch || originalWindowFetch || (typeof window !== "undefined" && typeof window.fetch === "function" ? window.fetch : null),
        readSessionRunningState,
        markSessionSettled,
        markSessionRunning,
        broadcastSessionUpdate,
        schedulePrioritySessionPreloads: typeof schedulePrioritySessionPreloads === "function" ? schedulePrioritySessionPreloads : undefined,
      };
    }
    function recordSessionTurnBaseline(sessionId) {
      getTerminalReconcileBridge()?.recordSessionTurnBaseline?.(sessionId, terminalReconcileState, {
        getChatScrollContainer,
        getSessionEntry: (id) => sessionMemoryCache?.get(id),
      });
    }
    function recordSessionTurnMessageEnd(sessionId, data) {
      getTerminalReconcileBridge()?.recordSessionTurnMessageEnd?.(sessionId, data, terminalReconcileState);
    }
    function clearTerminalReconcileTimers(sessionId) {
      const b = getTerminalReconcileBridge();
      if (b?.clearTerminalReconcileTimers) return b.clearTerminalReconcileTimers(sessionId, terminalReconcileState);
      if (sessionId) {
        const t = terminalReconcileState.activeTerminalReconcileTimers.get(sessionId);
        if (t) clearTimeout(t);
        terminalReconcileState.activeTerminalReconcileTimers.delete(sessionId);
        terminalReconcileState.sessionReconcileGenerations.delete(sessionId);
        sessionTurnBaselines.delete(sessionId);
        sessionExpectedTurnSignatures.delete(sessionId);
      } else {
        for (const t of terminalReconcileState.activeTerminalReconcileTimers.values()) clearTimeout(t);
        terminalReconcileState.activeTerminalReconcileTimers.clear();
        terminalReconcileState.sessionReconcileGenerations.clear();
        sessionTurnBaselines.clear();
        sessionExpectedTurnSignatures.clear();
      }
    }
    function parseAuthoritativeTerminalInfo(data) {
      return getTerminalReconcileBridge()?.parseAuthoritativeTerminalInfo?.(data, isSnapshotComplete) ?? null;
    }
    function evaluateTerminalSessionStatus(domState, serverInfo, options = {}) {
      return getTerminalReconcileBridge()?.evaluateTerminalSessionStatus?.(domState, serverInfo, options) ?? { action: "retry", reason: "bridge_pending" };
    }
    function isSessionReconcileActive() {
      return !isDisposed && (isPluginEnabled("session-history-integrity") || isPluginEnabled("session-memory-cache"));
    }
    function scheduleTerminalSessionReconcile(sessionId, options = {}) {
      getTerminalReconcileBridge()?.scheduleTerminalSessionReconcile?.(sessionId, options, terminalReconcileState, getTerminalReconcileDeps());
    }
    function verifySessionStreamSettled(sessionId, eventType) {
      getTerminalReconcileBridge()?.verifySessionStreamSettled?.(sessionId, eventType, terminalReconcileState, getTerminalReconcileDeps());
    }
    window.__PI_ENH_TERMINAL_SYNC_STATUS__ = (sessionId, debug = false) => {
      const status = terminalReconcileState.terminalReconcileStatus.get(sessionId) || null;
      return !debug ? status : { ...status,
        generation: terminalReconcileState.sessionReconcileGenerations.get(sessionId),
        timer: terminalReconcileState.activeTerminalReconcileTimers.has(sessionId),
        request: terminalReconcileState.terminalReconcileControllers.has(sessionId),
        enabled: isSessionReconcileActive(), disposed: isDisposed, activeSession: getActiveSessionId() || getCurrentSessionId() };
    };
    activeCleanups.push(() => {
      clearTerminalReconcileTimers();
      terminalReconcileState.terminalReconcileStatus.clear();
      delete window.__PI_ENH_TERMINAL_SYNC_STATUS__;
      delete window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__;
    });
    window.__PI_ENH_SCHEDULE_TERMINAL_SYNC__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_CLEAR_TERMINAL_RECONCILE_TIMERS__ = clearTerminalReconcileTimers;
    window.__PI_ENH_RECONCILE_TERMINAL_SESSION__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_TERMINAL_SYNC_CHECK__ = scheduleTerminalSessionReconcile;
    window.__PI_ENH_EVALUATE_TERMINAL_SESSION_STATUS__ = evaluateTerminalSessionStatus;
    window.__PI_ENH_RECORD_TURN_BASELINE__ = recordSessionTurnBaseline;
    window.__PI_ENH_RECORD_TURN_MESSAGE_END__ = recordSessionTurnMessageEnd;
    window.__PI_ENH_SESSION_TURN_BASELINES__ = sessionTurnBaselines;
    window.__PI_ENH_EXPECTED_TURN_SIGNATURES__ = sessionExpectedTurnSignatures;

    function handleSessionStreamEvent(sId, data) {
      getSessionCacheEngine()?.handleSessionStreamEvent?.(sId, data, getSessionCacheEngineDeps());
    }
    window.__PI_ENH_HANDLE_SESSION_STREAM_EVENT__ = handleSessionStreamEvent;

    // 全局 EventSource 联动，精准捕获会话生命周期（避免任何旧缓存抹除新消息）
    const OriginalEventSource = window.EventSource;
    if (typeof OriginalEventSource === "function" && !window.__PI_ENH_EVENT_SOURCE_WRAPPED__) {
      window.__PI_ENH_EVENT_SOURCE_WRAPPED__ = true;
      const managedEventSources = new Map();
      const EnhancedEventSource = function(url, options) {
        const urlStr = String(url || "");
        const sId = extractSessionIdFromUrl(urlStr);
        if (
          sId &&
          !sId.startsWith("codex:") &&
          urlStr.includes("/events") &&
          urlStr.includes("/api/agent/") &&
          isPluginEnabled("session-memory-cache") &&
          knownSessionsMap.has(sId) &&
          !sessionMemoryCache.get(sId)?.isRunning &&
          !(typeof isChatSessionRunning === "function" && isChatSessionRunning(sId))
        ) {
          // 休眠历史会话惰性 SSE 代理：浏览历史会话时不向服务端发起 /events 触发 startRpcSession 冷启动阻塞；
          // 当用户在该会话发送消息（POST /api/agent/:id）时自动升级连接真实 OriginalEventSource。
          const listeners = new Map();
          let realEs = null;
          let upgradePromise = null;
          const lazyEs = {
            url: urlStr,
            readyState: 1,
            onopen: null,
            onmessage: null,
            onerror: null,
            addEventListener(type, fn) {
              if (typeof fn !== "function") return;
              if (!listeners.has(type)) listeners.set(type, new Set());
              listeners.get(type).add(fn);
              if (realEs) realEs.addEventListener(type, fn);
            },
            removeEventListener(type, fn) {
              listeners.get(type)?.delete(fn);
              if (realEs) realEs.removeEventListener(type, fn);
            },
            close() {
              this.readyState = 2;
              if (dormantSessionEventSources.get(sId) === this) dormantSessionEventSources.delete(sId);
              if (realEs) {
                try { realEs.close(); } catch (_) {}
                realEs = null;
              }
            },
            upgradeToReal() {
              if (this.readyState === 2) return Promise.resolve(null);
              if (upgradePromise) return upgradePromise;
              upgradePromise = new Promise((resolve) => {
                try {
                  if (dormantSessionEventSources.get(sId) === this) dormantSessionEventSources.delete(sId);
                  realEs = new OriginalEventSource(url, options);
                  let settled = false;
                  const finish = () => { if (!settled) { settled = true; clearTimeout(t); resolve(realEs); } };
                  const t = setTimeout(finish, 3000);
                  for (const [type, set] of listeners.entries()) {
                    for (const fn of set) realEs.addEventListener(type, fn);
                  }
                  realEs.onopen = (ev) => { if (typeof this.onopen === "function") this.onopen(ev); };
                  realEs.onerror = (ev) => { finish(); if (typeof this.onerror === "function") this.onerror(ev); };
                  realEs.onmessage = (ev) => {
                    try {
                      const d = JSON.parse(ev.data);
                      handleSessionStreamEvent(sId, d);
                      if (d?.type === "connected") finish();
                    } catch (_) {}
                    if (typeof this.onmessage === "function") this.onmessage(ev);
                  };
                } catch (_) {
                  resolve(null);
                }
              });
              return upgradePromise;
            },
          };
          dormantSessionEventSources.set(sId, lazyEs);
          setTimeout(() => {
            if (lazyEs.readyState === 2 || realEs) return;
            const syntheticEvent = { data: JSON.stringify({ type: "connected", sessionId: sId, isStreaming: false }) };
            if (typeof lazyEs.onmessage === "function") {
              try { lazyEs.onmessage(syntheticEvent); } catch (_) {}
            }
            const msgListeners = listeners.get("message");
            if (msgListeners) {
              for (const fn of msgListeners) {
                try { fn(syntheticEvent); } catch (_) {}
              }
            }
          }, 0);
          return lazyEs;
        }
        const es = new OriginalEventSource(url, options);
        try {
          if (sId && urlStr.includes("/events")) {
            const messageHandler = (event) => {
              try {
                const data = JSON.parse(event.data);
                handleSessionStreamEvent(sId, data);
              } catch (e) {}
            };
            es.addEventListener("message", messageHandler);
            managedEventSources.set(es, messageHandler);
          }
        } catch (e) {}
        return es;
      };
      EnhancedEventSource.prototype = OriginalEventSource.prototype;
      for (const prop of Object.getOwnPropertyNames(OriginalEventSource)) {
        if (!(prop in EnhancedEventSource)) {
          try { EnhancedEventSource[prop] = OriginalEventSource[prop]; } catch (e) {}
        }
      }
      window.EventSource = EnhancedEventSource;
      activeCleanups.push(() => {
        clearTerminalReconcileTimers();
        for (const [eventSource, messageHandler] of managedEventSources) {
          try { eventSource.removeEventListener("message", messageHandler); } catch (e) {}
          // 严禁调用 eventSource.close()！该连接属于原生应用，强行关闭会导致客户端抛出 Connection closed 致命崩溃
        }
        managedEventSources.clear();
        if (typeof window !== "undefined" && window.EventSource === EnhancedEventSource) {
          window.EventSource = OriginalEventSource;
          delete window.__PI_ENH_EVENT_SOURCE_WRAPPED__;
        }
      });
    }

    // 侧边栏会话项悬停智能预热（Hover Preload）：在用户鼠标移入 80ms 后预拉取元数据与首屏上下文，
    // 彻底消除点击切换会话时的读盘等待，实现 0ms 纯瞬开。
    let hoverPreloadTimer = null;
    let lastHoveredPreloadId = null;

    addManagedListener(document, "mouseover", (event) => {
      if (!isPluginEnabled("session-memory-cache")) return;
      const target = event.target;
      const row = target?.closest?.(".pi-enh-session-row-host[data-pi-enh-session-id], [data-session-id]");
      const sessionId = row?.getAttribute?.("data-pi-enh-session-id") || row?.getAttribute?.("data-session-id");
      if (!sessionId || sessionId === getCurrentSessionId() || sessionId === lastHoveredPreloadId) return;

      lastHoveredPreloadId = sessionId;
      if (hoverPreloadTimer) clearTimeout(hoverPreloadTimer);
      hoverPreloadTimer = setTimeout(() => {
        if (
          lastHoveredPreloadId === sessionId &&
          sessionId !== getCurrentSessionId() &&
          sessionId !== getActiveSessionId() &&
          isPluginEnabled("session-memory-cache")
        ) {
          void preloadCompletedSession(sessionId, true);
        }
      }, 80);
    }, { passive: true });

    function isSessionActionControlTarget(target) {
      return Boolean(getSessionCacheEngine()?.isSessionActionControlTarget?.(target));
    }
    window.__PI_ENH_IS_SESSION_ACTION_CONTROL__ = isSessionActionControlTarget;

    addManagedListener(document, "click", (event) => {
      if (!isPluginEnabled("session-memory-cache") || isSessionActionControlTarget(event.target)) return;
      const row = event.target?.closest?.("[data-pi-enh-session-id], [data-session-id]");
      const id = row?.getAttribute("data-pi-enh-session-id") || row?.getAttribute("data-session-id");
      if (!id || id === getCurrentSessionId()) return;
      window.__PI_WEB_SESSION_PRELOAD__?.preload?.(id, {
        priority: "foreground", score: 2000, cachePriority: "active",
      });
    }, { capture: true, passive: true });
  }

  /* @pi-chunk:secondary-ui:start */
  crossDeviceSyncChannel = null;
  const crossDeviceSyncState = { lastAutoReloadTime: 0, lastRemotePinnedCheckTime: 0 };
  function getCrossDeviceSyncDeps() {
    return {
      getChannel: () => crossDeviceSyncChannel,
      setChannel: (ch) => { crossDeviceSyncChannel = ch; },
      isPluginEnabled,
      writeStoredSessionIds,
      pinnedStorageKey: PINNED_SESSION_STORAGE_KEY,
      setLocalPinnedRevision,
      requestSessionListRefresh,
      reconcileUnreadSessions,
      getLocalArchivedRevision,
      setLocalArchivedRevision,
      getRecentlyRestoredArchivedIds: () => typeof recentlyRestoredArchivedSessionIds !== "undefined" ? recentlyRestoredArchivedSessionIds : undefined,
      writeStoredArchivedEntries,
      renderArchivedPanel,
      setStoredQuickShortcuts: typeof setStoredQuickShortcuts === "function" ? setStoredQuickShortcuts : undefined,
      setLocalShortcutsRevision: typeof setLocalShortcutsRevision === "function" ? setLocalShortcutsRevision : undefined,
      syncBottomShortcutsBar: typeof syncBottomShortcutsBar === "function" ? syncBottomShortcutsBar : undefined,
      syncTabShortcutsInSettings: typeof syncTabShortcutsInSettings === "function" ? syncTabShortcutsInSettings : undefined,
      nativeUnreadPolicy: NATIVE_UNREAD_POLICY,
      markSessionNeedsIncrementalSync,
      getActiveSessionId,
      getCurrentSessionId,
      isChatSessionRunning: typeof isChatSessionRunning === "function" ? isChatSessionRunning : undefined,
      scheduleTerminalSyncCheck: typeof scheduleTerminalSyncCheck === "function" ? scheduleTerminalSyncCheck : undefined,
      syncManifestPinnedEntries: typeof syncManifestPinnedEntries === "function" ? syncManifestPinnedEntries : undefined,
      syncManifestQuickShortcuts: typeof syncManifestQuickShortcuts === "function" ? syncManifestQuickShortcuts : undefined,
      syncManifestArchivedEntries: typeof syncManifestArchivedEntries === "function" ? syncManifestArchivedEntries : undefined,
      syncManifestSessionColors: typeof syncManifestSessionColors === "function" ? syncManifestSessionColors : undefined,
      syncManifestSessionTags: typeof syncManifestSessionTags === "function" ? syncManifestSessionTags : undefined,
      syncManifestReadWatermarks: typeof syncManifestReadWatermarks === "function" ? syncManifestReadWatermarks : undefined,
      getKnownSessionsMap: () => knownSessionsMap,
      getKnownSessionTitles: () => knownSessionTitles,
      computeSessionTitle,
    };
  }
  function initCrossDeviceSessionSync() {
    getTerminalReconcileBridge()?.initCrossDeviceSessionSync?.(crossDeviceSyncState, getCrossDeviceSyncDeps());
  }
  function broadcastSessionUpdate(sessionId, modified, source = "local") {
    getTerminalReconcileBridge()?.broadcastSessionUpdate?.(sessionId, modified, source, getCrossDeviceSyncDeps());
  }
  function handleRemoteSessionUpdate(sessionId, modified, source) {
    getTerminalReconcileBridge()?.handleRemoteSessionUpdate?.(sessionId, modified, source, crossDeviceSyncState, getCrossDeviceSyncDeps());
  }
  function notifySessionCatalogFreshness(sessions) {
    const b = getTerminalReconcileBridge();
    if (b?.notifySessionCatalogFreshness) return b.notifySessionCatalogFreshness(sessions, crossDeviceSyncState, getCrossDeviceSyncDeps());
    if (!Array.isArray(sessions)) return;
    for (const s of sessions) {
      if (!s?.id) continue;
      knownSessionsMap.set(s.id, s);
      knownSessionTitles.set(s.id, computeSessionTitle(s));
    }
  }
  function syncCrossDeviceSessionSync(enabled) {
    const b = getTerminalReconcileBridge();
    if (b?.syncCrossDeviceSessionSync) return b.syncCrossDeviceSessionSync(enabled, crossDeviceSyncState, getCrossDeviceSyncDeps());
    if (!enabled) { try { crossDeviceSyncChannel?.close(); } catch (e) {} crossDeviceSyncChannel = null; }
  }
  addManagedListener(window, "pi-enh-terminal-reconcile-ready", () => { initCrossDeviceSessionSync(); });

  initCrossDeviceSessionSync();
  if (typeof syncManifestReadWatermarks === "function") {
    void syncManifestReadWatermarks(false);
  }

  if (typeof window !== "undefined") {
    window.__PI_ENH_NOTIFY_SESSION_CATALOG__ = notifySessionCatalogFreshness;
    window.__PI_ENH_BROADCAST_SESSION_UPDATE__ = broadcastSessionUpdate;
    window.__PI_ENH_SYNC_CROSS_DEVICE_SYNC__ = syncCrossDeviceSessionSync;
    window.__PI_ENH_CLEAR_STOP_FEEDBACK__ = clearStopFeedback;
  }

  // 安全清理历史遗留的多端协同 DOM 节点（若存在）
  try {
    document.querySelector(".pi-enh-presence-badge")?.remove();
    document.querySelector(".pi-enh-presence-popover")?.remove();
  } catch (e) {}

  // 页面首屏就绪后，平滑延迟 800ms 触发一次高优会话（running/completed/ask_user）优先级预加载
  if (typeof window !== "undefined") {
    setTimeout(() => {
      if (typeof schedulePrioritySessionPreloads === "function") {
        schedulePrioritySessionPreloads();
      }
    }, 800);
  }

  activeCleanups.push(() => {
    if (typeof window !== "undefined" && window.fetch === interceptedFetch) {
      window.fetch = originalWindowFetch;
    }
    clearSessionMemoryCache();
    syncCrossDeviceSessionSync(false);
  });




  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 1. Session Row Context Menu (右键会话菜单)
  // ==========================================
  activeMenu = null;

  function closeMenu() {
    if (activeSessionTagsPopover) closeSessionTagsPopover(false);
    if (activeMenu) {
      const confirmItem = activeMenu._deleteConfirmItem;
      if (confirmItem?._confirmTimer) { clearTimeout(confirmItem._confirmTimer); confirmItem._confirmTimer = null; }
      activeMenu.remove();
      activeMenu = null;
    }
  }
  window.__PI_ENH_SET_ACTIVE_MENU__ = (m) => { activeMenu = m; };
  window.__PI_ENH_CLOSE_MENU__ = closeMenu;

  const sessionPinIcon = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"></path><path d="M8 3h8"></path><path d="M9 3v5l-3 4v2h12v-2l-3-4V3"></path></svg>`;
  sessionArchiveIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"></path><path d="M1 3h22v5H1z"></path><path d="M10 12h4"></path></svg>`;
  const sessionDeleteIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>`;
  const sessionUnreadIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="3.5" fill="currentColor"></circle></svg>`;
  const sessionReadIcon = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="m9 12 2 2 4-4"></path></svg>`;

  var UNREAD_SESSION_STORAGE_KEY = "pi-web:unread-session-ids";
  var SESSION_READ_WATERMARKS_STORAGE_KEY = "pi-enh:session-read-watermarks-v1";
  function getWatermarksBridge() { return typeof window !== "undefined" ? window.__PI_ENH_NATIVE_WATERMARKS__ : null; }
  function isNativeUnreadOwner() { return Boolean((typeof NATIVE_UNREAD_POLICY !== "undefined" && NATIVE_UNREAD_POLICY) || (typeof window !== "undefined" && window.__PI_ENH_NATIVE_UNREAD_OWNER__)); }

  function readSessionReadWatermarks() {
    try {
      const bridge = getWatermarksBridge();
      if (typeof bridge?.readSessionReadWatermarks === "function") return bridge.readSessionReadWatermarks();
      const parsed = JSON.parse(localStorage.getItem(SESSION_READ_WATERMARKS_STORAGE_KEY) || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }

  function getSessionMetaForWatermark(sessionId, statusEntry = null) {
    if (!sessionId) return null;
    const cat = typeof projectStatusCatalog !== "undefined" ? projectStatusCatalog?.get(sessionId) : null;
    const known = typeof knownSessionsMap !== "undefined" ? knownSessionsMap?.get(sessionId) : null;
    const s = Number(known?.messageCount) > Number(cat?.messageCount ?? -1) ? known : (cat || known);
    const entry = statusEntry || projectStatusModel?.entry?.(sessionId) || null;
    return {
      id: sessionId, runId: String(entry?.runId || s?.runId || ""), messageCount: Number(s?.messageCount ?? 0),
      isSubagent: s?.relation?.kind === "subagent" || entry?.isSubagent,
      running: entry?.execution === "running" || Boolean(s?.isRunning) || Boolean(typeof projectStatusLastPayload !== "undefined" && projectStatusLastPayload?.runningSessionIds?.includes(sessionId)),
    };
  }

  function buildWatermarksEnvAdapter() {
    return {
      isPluginEnabled: (id) => typeof isPluginEnabled !== "function" || isPluginEnabled(id),
      isDisposed: () => typeof isDisposed !== "undefined" && Boolean(isDisposed),
      runWithLock: typeof runWithModelsConfigLock === "function" ? runWithModelsConfigLock : undefined,
      onCompletedRead: (sId) => markProjectCompletionRead?.(sId),
      onSynced: () => syncProjectStatusIndicators?.(),
      getPinnedPatch: (currentConfig) => {
        if (typeof readStoredSessionIds !== "function" || typeof PINNED_SESSION_STORAGE_KEY === "undefined") return null;
        const localPinnedRev = typeof getLocalPinnedRevision === "function" ? getLocalPinnedRevision() : 0;
        const serverPinnedRev = Number(currentConfig?.pinnedRevision) || 0;
        if (localPinnedRev < serverPinnedRev) return null;
        return {
          pinnedSessions: Array.from(readStoredSessionIds(PINNED_SESSION_STORAGE_KEY)).map((id) => ({
            id, name: (typeof knownSessionTitles !== "undefined" && knownSessionTitles.get(id)) || "", pinnedAt: Date.now(),
          })),
          pinnedRevision: Math.max(localPinnedRev, serverPinnedRev),
        };
      },
    };
  }

  function recordSessionReadWatermark(sessionId, meta = null) {
    if (!sessionId) return false;
    const hasLoaded = (typeof knownSessionsMap !== "undefined" && knownSessionsMap.has(sessionId)) || (typeof projectStatusCatalog !== "undefined" && projectStatusCatalog.has(sessionId));
    const changed = Boolean(getWatermarksBridge()?.recordSessionReadWatermark?.(sessionId, meta || getSessionMetaForWatermark(sessionId), hasLoaded));
    if (changed) void persistReadWatermarksToServer();
    return changed;
  }
  function recordSessionManualUnread(sessionId) { if (sessionId) getWatermarksBridge()?.recordSessionManualUnread?.(sessionId); }

  function readUnreadSessionIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(UNREAD_SESSION_STORAGE_KEY) || "[]");
      return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : []);
    } catch { return new Set(); }
  }
  function writeUnreadSessionIds(ids) {
    try {
      const arr = Array.from(ids);
      if (arr.length === 0) localStorage.removeItem(UNREAD_SESSION_STORAGE_KEY);
      else localStorage.setItem(UNREAD_SESSION_STORAGE_KEY, JSON.stringify(arr));
    } catch {}
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
  }
  function isSessionUnread(sessionId) {
    if (!sessionId) return false;
    if (typeof window !== "undefined" && typeof window.__PI_ENH_IS_SESSION_UNREAD__ === "function") {
      try {
        const nativeUnread = Boolean(window.__PI_ENH_IS_SESSION_UNREAD__(sessionId));
        if (isNativeUnreadOwner()) return nativeUnread;
        if (nativeUnread) return true;
      } catch {}
    }
    if (readUnreadSessionIds().has(sessionId)) return true;
    try { if (projectStatusModel?.entry?.(sessionId)?.unread) return true; } catch {}
    return false;
  }
  function markSessionAsRead(sessionId, explicit = false) { if (isNativeUnreadOwner()) return; }
  function toggleSessionUnread(sessionId, forceState) {
    if (!sessionId) return false;
    const currentUnread = isSessionUnread(sessionId);
    if (isNativeUnreadOwner() && window.__PI_ENH_UNREAD_READY__?.() !== true) return currentUnread;
    const targetState = typeof forceState === "boolean" ? forceState : !currentUnread;
    if (isNativeUnreadOwner()) {
      if (targetState) { recordSessionManualUnread(sessionId); markProjectCompletionUnread?.(sessionId); }
      else { recordSessionReadWatermark(sessionId); markProjectCompletionRead?.(sessionId); }
      try { window.__PI_ENH_SET_UNREAD_SESSION__?.(sessionId, targetState, true); } catch {}
      if (!targetState) void persistReadWatermarksToServer();
    }
    return targetState;
  }
  function reconcileUnreadSessions() { if (isNativeUnreadOwner()) return; }
  function installStorageUnreadWatchdog() {}
  installStorageUnreadWatchdog();

  function persistReadWatermarksToServer() {
    const fn = getWatermarksBridge()?.persistReadWatermarksToServer;
    return typeof fn === "function" ? fn(buildWatermarksEnvAdapter()) : Promise.resolve(false);
  }
  function syncManifestReadWatermarks(force = false) {
    const fn = getWatermarksBridge()?.syncManifestReadWatermarks;
    return typeof fn === "function" ? fn(force, buildWatermarksEnvAdapter()) : Promise.resolve();
  }

  window.__PI_ENH_MARK_SESSION_AS_READ__ = markSessionAsRead;
  window.__PI_ENH_TOGGLE_SESSION_UNREAD__ = toggleSessionUnread;
  window.__PI_ENH_RECONCILE_UNREAD_SESSIONS__ = reconcileUnreadSessions;
  window.__PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__ = syncManifestReadWatermarks;
  window.__PI_ENH_PERSIST_READ_WATERMARKS__ = persistReadWatermarksToServer;
  window.__PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__ = installStorageUnreadWatchdog;

  function getSessionRowById(sessionId) {
    for (const row of document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")) {
      if (row.getAttribute("data-pi-enh-session-id") === sessionId) return row;
    }
    return null;
  }
  function requestSessionListRefresh(showLoading = false, force = true) {
    try { if (typeof invalidateSearchCache === "function") invalidateSearchCache(); window.__PI_ENH_REFRESH_SESSIONS__?.(showLoading, force); } catch {}
  }

  async function restoreSearchResult(sessionId) {
    let result;
    try { result = await restoreArchivedSession(sessionId); }
    catch (error) { result = { ok: false, error: error?.message || "还原结果待确认；本地操作意图已保留" }; }
    requestSessionListRefresh();
    if (!result?.ok) showToast(result?.error || "还原未确认；本地操作意图已保留", sessionArchiveIcon, 6500);
    else showToast("已确认还原会话", sessionArchiveIcon);
    return result;
  }
  window.__PI_ENH_RESTORE_SEARCH_RESULT__ = restoreSearchResult;

  function beginFastSessionDelete(sessionId) {
    if (!sessionId) return Promise.resolve(false);
    const inFlightDeletes = (typeof window !== "undefined" && window.__PI_ENH_FAST_SESSION_DELETE_IDS__ instanceof Set)
      ? window.__PI_ENH_FAST_SESSION_DELETE_IDS__ : ((typeof window !== "undefined" && (window.__PI_ENH_FAST_SESSION_DELETE_IDS__ = new Set())) || new Set());
    if (inFlightDeletes.has(sessionId)) return Promise.resolve(false);
    inFlightDeletes.add(sessionId);
    showToast("正在等待删除结果…", sessionDeleteIcon);
    return (async () => {
      try { await deleteArchivedSession(sessionId); showToast("已删除会话", sessionDeleteIcon); return true; }
      catch (err) { showToast(escapeHtml(err?.message || "删除结果未确认，会话已保留。"), sessionDeleteIcon); throw err; }
      finally { inFlightDeletes.delete(sessionId); }
    })();
  }
  window.__PI_ENH_BEGIN_FAST_SESSION_DELETE__ = beginFastSessionDelete;

  function triggerSessionInlineRename(sessionId) {
    const row = getSessionRowById(sessionId);
    return row ? !row.dispatchEvent(new CustomEvent("pi-web:session-row-rename", { cancelable: true })) : false;
  }
  window.__PI_ENH_TRIGGER_SESSION_INLINE_RENAME__ = triggerSessionInlineRename;

  async function handleSessionPinArchiveAction(sessionId, action) {
    if (action === "pin") {
      const pinned = toggleSessionPin(sessionId); reconcileUnreadSessions(); requestSessionListRefresh();
      showToast(pinned ? "已置顶会话" : "已取消置顶会话", sessionPinIcon); return;
    }
    if (action === "toggle-unread" || action === "unread") {
      const unread = toggleSessionUnread(sessionId);
      showToast(unread ? "已标为未读" : "已标为已读", unread ? sessionUnreadIcon : sessionReadIcon); return;
    }
    if (action === "archive") {
      const archiveFn = typeof archiveSession === "function" ? archiveSession : window.__PI_ENH_ARCHIVE_SESSION__;
      let result = null;
      try { result = archiveFn ? await archiveFn(sessionId, { name: extractSessionTitleFromRow(getSessionRowById(sessionId), sessionId) }) : null; }
      catch (error) { result = { ok: false, error: error?.message || "归档结果待确认；本地操作意图已保留" }; }
      reconcileUnreadSessions(); requestSessionListRefresh(false, true);
      if (!result?.ok) { showToast(result?.error || "归档未确认；本地操作意图已保留", sessionArchiveIcon, 6500); return; }
      try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch {}
      showToast("已确认归档会话，可在“设置 → 已归档”中还原", sessionArchiveIcon, 4200);
      try {
        const currentSid = (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null)
          || (typeof getActiveSessionId === "function" ? getActiveSessionId() : null) || getSessionIdFromCurrentUrl();
        if (currentSid === sessionId) setTimeout(() => {
          try {
            const remaining = Array.from(document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")).filter((r) => r.getAttribute("data-pi-enh-session-id") !== sessionId);
            if (remaining.length > 0) remaining[0].click();
            else { const nb = document.querySelector('button[aria-label="新建会话"], button[aria-label="New Session"], .pi-native-sidebar-header-actions button'); if (nb && !nb.disabled) nb.click(); }
          } catch {}
        }, 50);
      } catch {}
      return;
    }
    if (action === "rename") { closeMenu(); triggerSessionInlineRename(sessionId); return; }
    if (action === "reload") { closeMenu(); window.__PI_ENH_RELOAD_SPECIFIC_SESSION__?.(sessionId, true); return; }
    if (action === "delete") return beginFastSessionDelete(sessionId);
  }

  window.__PI_ENH_GET_SESSION_ROW_STATE__ = (sessionId) => ({
    pinned: readStoredSessionIds(PINNED_SESSION_STORAGE_KEY).has(sessionId), unread: isSessionUnread(sessionId), color: readSessionColors()[sessionId] || "",
  });
  window.__PI_ENH_SESSION_ROW_COMMAND__ = (sessionId, action) => {
    if (typeof sessionId !== "string" || !sessionId) throw new Error("无效的会话");
    if (!["pin", "toggle-unread", "rename", "reload", "archive", "delete"].includes(action)) throw new Error("不支持的会话操作");
    if (action === "pin" && sessionId.startsWith("codex:")) {
      if (typeof window.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__ !== "function") throw new Error("原生置顶操作暂不可用");
      return window.__PI_ENH_TOGGLE_NATIVE_SESSION_PIN__(sessionId);
    }
    return handleSessionPinArchiveAction(sessionId, action);
  };
  activeCleanups.push(() => {
    for (const k of [
      "__PI_ENH_MARK_SESSION_AS_READ__", "__PI_ENH_TOGGLE_SESSION_UNREAD__", "__PI_ENH_RECONCILE_UNREAD_SESSIONS__",
      "__PI_ENH_SYNC_MANIFEST_READ_WATERMARKS__", "__PI_ENH_PERSIST_READ_WATERMARKS__", "__PI_ENH_INSTALL_STORAGE_UNREAD_WATCHDOG__",
      "__PI_ENH_RESTORE_SEARCH_RESULT__", "__PI_ENH_GET_SESSION_ROW_STATE__", "__PI_ENH_SESSION_ROW_COMMAND__",
    ]) delete window[k];
  });

  function syncSearchResultsArchivedDecoration() {}

  const closeMenuIfOutside = (e) => {
    if (activeMenu && !activeMenu.contains(e.target) && !(activeSessionTagsPopover && activeSessionTagsPopover.contains(e.target))) closeMenu();
  };
  addManagedListener(document, "click", closeMenuIfOutside);
  addManagedListener(document, "pointerdown", closeMenuIfOutside, { capture: true, passive: true });
  addManagedListener(window, "scroll", () => { if (activeMenu) closeMenu(); }, { capture: true, passive: true });
  addManagedListener(window, "blur", closeMenu);

  function handleGlobalEscapeKey(e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Escape" && e.keyCode !== 27) return;
    if (document.querySelector(".settings-dialog-backdrop") || document.querySelector('[data-pi-native-session-menu="true"]')) return;
    const stopEsc = (ev, immediate = true) => { ev.preventDefault?.(); ev.stopPropagation?.(); if (immediate) ev.stopImmediatePropagation?.(); };

    const zoomDialog = (typeof activeZoomDialog !== "undefined" && activeZoomDialog?.open)
      ? activeZoomDialog : document.querySelector("dialog.image-preview-dialog[open], dialog.pi-enh-image-zoom-dialog[open]");
    if (zoomDialog) {
      stopEsc(e);
      if (typeof zoomDialog.__piEnhHandleEscape === "function") { zoomDialog.__piEnhHandleEscape(); return; }
      const closeBtn = zoomDialog.querySelector(".image-preview-close, button[aria-label*='关闭'], button[title*='关闭']");
      if (typeof closeBtn?.click === "function") { closeBtn.click(); return; }
      if (typeof zoomDialog.__piEnhCleanup === "function") { zoomDialog.__piEnhCleanup(); return; }
      if (typeof closeComposerImageZoomModal === "function") { closeComposerImageZoomModal(); return; }
      try { zoomDialog.close?.(); } catch {}
      try { zoomDialog.remove?.(); } catch {}
      return;
    }
    if (usageDashboardModal) { stopEsc(e, false); closeUsageDashboard(); return; }
    if (isSessionBatchMode && isPluginEnabled("session-batch-actions")) { stopEsc(e); setSessionBatchMode(false); return; }
    if (annotationEditor || (typeof window !== "undefined" && window.__PI_ENH_ANNOTATIONS__?.hasOpenEditor?.())) { stopEsc(e); closeAnnotationEditor(); return; }

    let overlayClosed = false;
    if (activeSessionTagsPopover) { closeSessionTagsPopover(false); overlayClosed = true; }
    else if (activeMenu) { closeMenu(); overlayClosed = true; }
    if (closeNativeQuoteSelectionToolbar()) overlayClosed = true;
    const hadTooltips = Boolean(durationTooltip?.parentNode || usageTooltip?.parentNode || document.querySelector(".pi-enh-tooltip, .pi-enh-duration-tooltip, .pi-enh-usage-tooltip"));
    hideAllTooltips();
    if (hadTooltips) overlayClosed = true;
    if (overlayClosed) { stopEsc(e); return; }

    if (isPluginEnabled("session-search-shortcut")) {
      const inSearch = (el) => Boolean(el && (el.id === "session-search-input" || el.closest?.("#session-search-input")));
      if ((typeof isSessionSearchOpen === "function" && isSessionSearchOpen()) || inSearch(document.activeElement) || inSearch(e.target)) {
        const btn = typeof getSessionSearchButton === "function" ? getSessionSearchButton() : null;
        if (btn) {
          stopEsc(e); btn.click();
          try { (typeof getSessionSearchInput === "function" ? getSessionSearchInput() : null)?.blur(); } catch {}
          const composer = Array.from(document.querySelectorAll(".pi-enh-formatted-composer, .chat-input-textarea, textarea.chat-input, textarea"))
            .find((el) => el.offsetWidth > 0 && el.offsetHeight > 0 && getComputedStyle(el).visibility !== "hidden");
          if (composer) { try { composer.focus(); } catch {} }
          return;
        }
      }
    }

    if (isPluginEnabled("esc-guard")) {
      const target = e.target;
      const isInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      const nativeTextarea = document.querySelector?.("textarea.chat-input-textarea");
      const formattedComposer = target?.closest?.(".pi-enh-formatted-composer");
      const hostOf = (el) => el?.closest?.("[data-pi-native-composer-host]") || el?.closest?.(".pi-enh-cursor-composer, fieldset");
      const isMainComposer = target === nativeTextarea || Boolean(formattedComposer && hostOf(nativeTextarea) && hostOf(formattedComposer) === hostOf(nativeTextarea));
      const isImeEscape = Boolean(e.isComposing || e.keyCode === 229 || (typeof isComposingInput !== "undefined" && isComposingInput));
      const completionOwnsEscape = isMainComposer && !isImeEscape && typeof isComposerCompletionKey === "function" && isComposerCompletionKey(e, nativeTextarea);
      const hasRunningTask = Boolean(typeof isLiveRunning === "function" ? isLiveRunning() : findActiveStopButton());
      if (hasRunningTask && !isImeEscape && !completionOwnsEscape && (isMainComposer || !isInput)) { e.preventDefault(); e.stopPropagation(); }
    }
  }
  addManagedListener(document, "keydown", handleGlobalEscapeKey, true);
  window.__PI_ENH_HANDLE_GLOBAL_ESCAPE_KEY__ = handleGlobalEscapeKey;

  function handleGlobalShortcuts(e) {
    if (document.querySelector('[data-pi-native-session-menu="true"]') || !e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "r" || e.key === "R" || e.code === "KeyR") {
      if (getCurrentSessionId() && typeof window.__PI_ENH_RELOAD_CURRENT_SESSION__ === "function") { e.preventDefault(); e.stopPropagation(); window.__PI_ENH_RELOAD_CURRENT_SESSION__(true); }
    } else if (e.key === "u" || e.key === "U" || e.code === "KeyU") {
      if (typeof window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__ === "function") { e.preventDefault(); e.stopPropagation(); window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__(); }
    }
  }
  addManagedListener(document, "keydown", handleGlobalShortcuts, true);

  function closeNativeQuoteSelectionToolbar() {
    return typeof window !== "undefined" && typeof window.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__ === "function" ? Boolean(window.__PI_WEB_CLOSE_NATIVE_QUOTE_SELECTION__()) : false;
  }
  function listAnnotations() {
    try { return typeof window !== "undefined" && typeof window.__PI_ENH_ANNOTATIONS__?.list === "function" ? window.__PI_ENH_ANNOTATIONS__.list() : []; } catch { return []; }
  }
  function removeAnnotationUi() { try { window.__PI_ENH_ANNOTATIONS__?.removeUi?.(); } catch {} }
  function syncAnnotationComposer() { try { window.__PI_ENH_ANNOTATIONS__?.sync?.(); } catch {} }
  function syncAnnotationMarkers() {}
  function removeAnnotationMarkers() {}
  function closeAnnotationEditor() { try { window.__PI_ENH_ANNOTATIONS__?.closeEditor?.(); } catch {} }
  function closeAnnotationList() { try { window.__PI_ENH_ANNOTATIONS__?.closeList?.(); } catch {} }
  function scheduleAnnotationReposition() {}
  function openAnnotationEditor(...args) { return window.__PI_ENH_ANNOTATIONS__?.openEditor?.(...args); }
  function consumeAnnotationSnapshot() {}

  // ==========================================
  // 3. Cross-Project Session Status & Notifications
  // ==========================================
  function createProjectStatusModel() {
    let catalog = new Map(), entries = new Map(), epoch = null, revision = -1;
    let sync = { state: "connecting", at: 0 }, unread = new Set(), activeEngine = "pi";
    let acknowledged = new Set();
    const streams = new Map();
    const failureKey = (id, item) => item?.runId ? JSON.stringify([id, item.runId]) : null;
    let completedRead = new Set();
    const completionKey = (id, item) => JSON.stringify([id, item.runId]);
    const isCompletedRead = (id, item) => {
      if (!item?.runId) return true;
      if (completedRead.has(completionKey(id, item))) return true;
      if (completedRead.has(JSON.stringify([id, item.runId]))) return true;
      if (epoch && completedRead.has(JSON.stringify([epoch, id, item.runId]))) return true;
      for (const token of completedRead) {
        try {
          const parsed = JSON.parse(token);
          if (Array.isArray(parsed)) {
            if (parsed.length === 2 && parsed[0] === id && parsed[1] === item.runId) return true;
            if (parsed.length === 3 && parsed[1] === id && parsed[2] === item.runId) return true;
          }
        } catch (e) {}
      }
      return false;
    };
    const titleOf = session => String(session?.name || "").trim()
      || String(session?.firstMessage || "").trim().split(/\r?\n/, 1)[0].slice(0, 50)
      || String(session?.id || "").slice(0, 12) || "未命名会话";
    const key = value => {
      const raw = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
      const prefix = raw.startsWith("codex:") ? "codex:" : "", body = prefix ? raw.slice(prefix.length) : raw;
      return prefix + (/^[a-z]:\//i.test(body) || body.startsWith("//") ? body.toLowerCase() : body);
    };
    const empty = id => ({ id, status: sync.state === "live" ? "idle" : "unknown", execution: sync.state === "live" ? "idle" : "unknown", pendingRequests: [], runId: "", toolNames: [], observedAt: 0 });
    const buildEntry = id => {
      // Persisted or last-known states are never evidence of a current run.
      const sameEngine = (id.startsWith("codex:") ? "codex" : "pi") === activeEngine;
      const item = !sameEngine ? { ...empty(id), status: "unknown", execution: "unknown" } : sync.state === "live" ? (entries.get(id) || empty(id)) : empty(id);
      const session = catalog.get(id) || {};
      return { ...item, syncState: sameEngine ? sync.state : "unavailable", projectKey: key(session.projectKey || session.projectRoot || session.cwd || item.projectKey),
        title: titleOf({ ...session, id, title: item.title }), cwd: session.cwd || item.cwd || "",
        unread: item.status === "completed" && !!item.runId && !isCompletedRead(id, item),
        unseenError: item.status === "interrupted" && !acknowledged.has(failureKey(id, item)) };
    };
    const list = () => [...catalog.keys()].map(buildEntry);
    const entry = id => (entries.has(id) || catalog.has(id)) ? buildEntry(id) : empty(id);
    // Native unread flags are session-level activity hints, not evidence of a
    // new assistant answer. Ended rounds remain factual row labels only.
    const items = (projectKey, status = null, others = false) => list().filter(entry =>
      (projectKey === null || (others ? entry.projectKey !== key(projectKey) : entry.projectKey === key(projectKey)))
      && (!status || entry.status === status) && entry.status !== "completed"
      && !(entry.status === "interrupted" && !entry.unseenError));
    const apply = (payload, now, engine = "pi") => {
      if (engine !== "pi" && engine !== "codex") return { accepted: false, newRequests: [] };
      const old = streams.get(engine) || { entries: new Map(), epoch: null, revision: -1, retiredEpochs: new Set(), sync: { state: "connecting", at: 0 } };
      const interactions = payload?.interactionState, stamp = payload?.statusSnapshot;
      const reject = state => {
        old.sync = { ...old.sync, state }; streams.set(engine, old);
        if (engine === activeEngine) sync = old.sync;
        return { accepted: false, newRequests: [] };
      };
      if (interactions?.version !== 1 || stamp?.version !== 1) return reject("unsupported");
      if (!Array.isArray(interactions.sessions) || !Array.isArray(stamp.executions) || !Array.isArray(payload.runningSessionIds)
        || payload.runningSessionIds.some(id => typeof id !== "string") || !stamp.epoch || typeof stamp.epoch !== "string"
        || !Number.isSafeInteger(stamp.revision) || stamp.revision < 0) return reject("unavailable");
      if (old.retiredEpochs.has(stamp.epoch) || old.epoch === stamp.epoch && stamp.revision < old.revision) return { accepted: false, newRequests: [] };
      const sameEngine = id => (id.startsWith("codex:") ? "codex" : "pi") === engine;
      const running = new Set(payload.runningSessionIds);
      if (running.size !== payload.runningSessionIds.length || [...running].some(id => !sameEngine(id))) return reject("unavailable");
      const next = new Map(), seen = new Set(), newRequests = [];
      for (const item of stamp.executions) {
        if (!item || typeof item.sessionId !== "string" || !item.sessionId || !sameEngine(item.sessionId) || next.has(item.sessionId)
          || !["running", "idle", "ended", "failed", "stopped", "unknown"].includes(item.state)
          || (item.toolNames !== undefined && (!Array.isArray(item.toolNames) || item.toolNames.some(name => typeof name !== "string")))) return reject("unavailable");
        if ((item.state === "running") !== running.has(item.sessionId)) return reject("unavailable");
        const status = { ended: "completed", failed: "interrupted" }[item.state] || item.state;
        // A malformed failure ID cannot authorize a click even if it stringifies to a real run ID.
        const runId = item.state === "failed" && typeof item.runId !== "string" ? "" : String(item.runId || "");
        next.set(item.sessionId, { ...empty(item.sessionId), status, execution: item.state, runId, toolNames: item.toolNames || [] });
      }
      if ([...running].some(id => !next.has(id))) return reject("unavailable");
      for (const item of interactions.sessions) {
        if (!item || typeof item.sessionId !== "string" || !item.sessionId || !sameEngine(item.sessionId) || seen.has(item.sessionId) || !Array.isArray(item.pendingRequests)) return reject("unavailable");
        seen.add(item.sessionId);
        const ids = new Set(), previous = old.epoch === stamp.epoch ? old.entries.get(item.sessionId) : null;
        for (const request of item.pendingRequests) {
          if (!request || typeof request.id !== "string" || !request.id || ids.has(request.id)
            || !["select", "confirm", "input", "editor", "custom"].includes(request.method)) return reject("unavailable");
          ids.add(request.id);
          if (!previous?.pendingRequests.some(old => old.id === request.id)) newRequests.push({ sessionId: item.sessionId, id: request.id, epoch: stamp.epoch });
        }
        const entry = next.get(item.sessionId) || { ...empty(item.sessionId), status: "idle", execution: "idle" };
        entry.pendingRequests = item.pendingRequests.map(request => ({ id: request.id, method: request.method }));
        if (ids.size) { entry.status = "attention"; entry.observedAt = previous?.observedAt || now; }
        next.set(item.sessionId, entry);
      }
      // Commit only after the entire snapshot validates; no partial DOM transitions.
      if (old.epoch && old.epoch !== stamp.epoch) old.retiredEpochs.add(old.epoch);
      old.entries = next; old.epoch = stamp.epoch; old.revision = stamp.revision; old.sync = { state: "live", at: now };
      streams.set(engine, old); activeEngine = engine;
      entries = old.entries; epoch = old.epoch; revision = old.revision; sync = old.sync;
      return { accepted: true, newRequests };
    };
    const markAttention = (id, pendingRequests = []) => {
      if (!id) return;
      const current = entries.get(id) || empty(id);
      entries.set(id, {
        ...current,
        status: "attention",
        pendingRequests: pendingRequests.length ? pendingRequests.map(request => ({ ...request })) : current.pendingRequests,
        observedAt: current.observedAt || Date.now(),
      });
    };
    const clearAttention = (id, nextStatus = null) => {
      if (!id) return;
      const current = entries.get(id);
      if (current) {
        entries.set(id, {
          ...current,
          status: nextStatus || (current.execution === "running" ? "running" : "idle"),
          pendingRequests: [],
        });
      }
    };
    return {
      apply, list, items, titleOf, markAttention, clearAttention, setCatalog: sessions => { catalog = new Map(sessions.filter(s => s?.id).map(s => [s.id, s])); },
      entry,
      setUnread: ids => { unread = new Set(ids); }, // Native activity is not completion-read evidence.
      setCompletedRead: keys => {
        const next = new Set();
        for (const key of keys || []) {
          if (typeof key === "string") {
            next.add(key);
            try {
              const parsed = JSON.parse(key);
              if (Array.isArray(parsed)) {
                if (parsed.length === 3 && typeof parsed[1] === "string" && typeof parsed[2] === "string") {
                  next.add(JSON.stringify([parsed[1], parsed[2]]));
                }
              }
            } catch (e) {}
          }
        }
        completedRead = next;
      },
      readCompleted: id => {
        const item = entries.get(id);
        if (!item || item.status !== "completed" || !item.runId) return null;
        const simpleToken = JSON.stringify([id, item.runId]);
        const epochToken = epoch ? JSON.stringify([epoch, id, item.runId]) : simpleToken;
        if (completedRead.has(simpleToken) && completedRead.has(epochToken)) return null;
        completedRead.add(simpleToken);
        completedRead.add(epochToken);
        return simpleToken;
      },
      unreadCompleted: id => {
        if (!id) return;
        for (const token of Array.from(completedRead)) {
          try {
            const parsed = JSON.parse(token);
            if (Array.isArray(parsed)) {
              if ((parsed.length === 2 && parsed[0] === id) || (parsed.length === 3 && parsed[1] === id)) {
                completedRead.delete(token);
              }
            }
          } catch (e) {}
        }
      },
      setAcknowledged: tokens => { acknowledged = new Set((tokens || []).filter(token => typeof token === "string")); },
      acknowledge: id => {
        const item = entry(id);
        if (sync.state !== "live" || item.status !== "interrupted") return null;
        const token = failureKey(id, item);
        if (!token || acknowledged.has(token)) return null;
        acknowledged.add(token);
        return token;
      },
      unavailable: state => {
        sync = { ...sync, state };
        const current = streams.get(activeEngine); if (current) current.sync = sync;
      }, health: () => ({ ...sync }),
      summary(projectKey) {
        const counts = { attention: 0, interrupted: 0, running: 0, completed: 0, status: null };
        for (const entry of items(projectKey)) {
          if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
        }
        counts.status = ["attention", "interrupted", "running"].find(status => counts[status]) || null;
        return counts;
      },
    };
  }
  // END STATUS MODEL

  function createDesktopAttentionNotifier(env) {
    const opened = new Map(), delivering = new Set(); let disposed = false;
    const keyOf = r => `${r.epoch}:${r.sessionId}:${r.id}`, close = k => { try { opened.get(k)?.(); } catch {} opened.delete(k); };
    return {
      async notify(requests) {
        if (disposed || !env.canNotify()) return;
        await env.withLock(async () => {
          for (const request of requests) {
            if (disposed || !env.canNotify() || !env.isPending(request)) continue;
            const key = keyOf(request);
            if (env.readSeen().includes(key) || delivering.has(key)) continue;
            delivering.add(key);
            try {
              const retract = await env.deliver({ sessionId: request.sessionId, tag: `pi-attention-v2:${key}`, url: `/?session=${encodeURIComponent(request.sessionId)}` });
              if (typeof retract !== "function") continue;
              if (disposed || !env.canNotify() || !env.isPending(request)) { retract(); continue; }
              opened.set(key, retract); env.writeSeen([...new Set([...env.readSeen(), key])].slice(-500));
            } catch {} finally { delivering.delete(key); }
          }
        });
      },
      reconcile(requests) { const pending = new Set(requests.map(keyOf)); for (const key of opened.keys()) if (!pending.has(key)) close(key); },
      dispose() { disposed = true; for (const key of opened.keys()) close(key); },
    };
  }

  async function withAttentionDeliveryLock(name, work) {
    if (navigator.locks) return navigator.locks.request(name, work);
    const key = `pi-enh-delivery-lease:${name}`, owner = `${Date.now()}:${Math.random()}`;
    try {
      const current = JSON.parse(localStorage.getItem(key) || "null");
      if (current?.until > Date.now()) return;
      localStorage.setItem(key, JSON.stringify({ owner, until: Date.now() + 30000 }));
      await new Promise(resolve => setTimeout(resolve, 30));
      if (JSON.parse(localStorage.getItem(key) || "null")?.owner !== owner) return;
      return await work();
    } catch {} finally {
      try { if (JSON.parse(localStorage.getItem(key) || "null")?.owner === owner) localStorage.removeItem(key); } catch {}
    }
  }

  function createApprovalSound(env) {
    let context = null, disposed = false, pendingResume = null;
    const ready = () => !disposed && env.enabled() && context?.state === "running";
    const prepare = async (gesture = false) => {
      if (disposed || !env.enabled() || !env.AudioContext) return false;
      try {
        if (!context || context.state === "closed") { context = new env.AudioContext(); pendingResume = null; }
        if (context.state !== "running") {
          if (!pendingResume || gesture) {
            const attempt = Promise.resolve(context.resume()).catch(() => {});
            pendingResume = attempt;
            void attempt.then(() => { if (pendingResume === attempt) pendingResume = null; });
          }
          await new Promise(resolve => { const t = setTimeout(resolve, env.resumeTimeoutMs ?? 400); void pendingResume.then(() => { clearTimeout(t); resolve(); }); });
        }
        return ready();
      } catch { return false; }
    };
    return {
      ready, ensureReady: () => prepare(), unlock: () => prepare(true),
      play() {
        if (!ready()) return false;
        try {
          [880, 660, 880].forEach((freq, i) => {
            const osc = context.createOscillator(), gain = context.createGain(), time = context.currentTime + i * 0.19;
            osc.type = "triangle"; osc.frequency.value = freq; osc.connect(gain); gain.connect(context.destination);
            gain.gain.setValueAtTime(0, time); gain.gain.linearRampToValueAtTime(0.12, time + 0.015); gain.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
            osc.start(time); osc.stop(time + 0.14);
          });
          return true;
        } catch { return false; }
      },
      dispose() { disposed = true; try { context?.close()?.catch(() => {}); } catch {} context = null; },
    };
  }

  let approvalSound = null, approvalSoundNotifier = null, desktopAttentionNotifier = null, isApprovalSoundUnlocked = false;
  const isProjectStatusHealthy = () => !projectStatusDisposed && projectStatusModel?.health?.().state === "live";
  const readNoticeSeen = key => { try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
  const writeNoticeSeen = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const approvalSoundEnabled = () => !projectStatusDisposed && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-sound") && isNotificationEnabled("attention-sound") && localStorage.getItem("pi-sound-enabled") !== "false";
  const getApprovalSound = () => (approvalSound ||= createApprovalSound({ AudioContext: window.AudioContext || window.webkitAudioContext, enabled: approvalSoundEnabled }));
  const disposeApprovalSound = () => { approvalSoundNotifier?.dispose(); approvalSoundNotifier = null; approvalSound?.dispose(); approvalSound = null; };
  const disposeDesktopAttention = () => { desktopAttentionNotifier?.dispose(); desktopAttentionNotifier = null; };
  const isAttentionRequestPending = req => getDesktopPendingRequests().some(i => i.sessionId === req.sessionId && i.id === req.id && (!req.epoch || !i.epoch || i.epoch === req.epoch));

  function syncApprovalSound() {
    if (!approvalSoundNotifier) approvalSoundNotifier = createDesktopAttentionNotifier({
      canNotify: () => isProjectStatusHealthy() && approvalSoundEnabled(), isPending: isAttentionRequestPending,
      readSeen: () => readNoticeSeen("pi-enh-approval-sounded-v1"), writeSeen: v => writeNoticeSeen("pi-enh-approval-sounded-v1", v),
      withLock: work => withAttentionDeliveryLock("pi-web-approval-sound-v1", work),
      deliver: async payload => {
        const sound = getApprovalSound();
        if (!await sound.ensureReady() || !isProjectStatusHealthy()) return;
        if (getDesktopPendingRequests().some(item => `pi-attention-v2:${item.epoch}:${item.sessionId}:${item.id}` === payload.tag) && sound.play()) return () => {};
      },
    });
    const requests = getDesktopPendingRequests();
    approvalSoundNotifier.reconcile(requests); void approvalSoundNotifier.notify(requests);
  }
  async function unlockApprovalSound(preview = false) {
    if (isApprovalSoundUnlocked && !preview) return;
    if (!approvalSoundEnabled()) { if (preview) showToast("请开启审批提示音，并检查 Pi Web 声音总开关"); return; }
    const sound = getApprovalSound();
    if (sound.ready() && !preview) { isApprovalSoundUnlocked = true; return; }
    const unlocked = await sound.unlock();
    if (unlocked) isApprovalSoundUnlocked = true;
    if (preview) { if (unlocked) sound.play(); else showToast("浏览器尚未允许播放声音，请点击页面后重试"); }
    syncApprovalSound();
  }
  addManagedListener(document, "pointerdown", event => { if (event.isTrusted) void unlockApprovalSound(); }, { passive: true });
  addManagedListener(document, "keydown", event => {
    if (!event.isTrusted || isApprovalSoundUnlocked) return;
    const tag = event.target?.tagName;
    if (tag !== "TEXTAREA" && tag !== "INPUT" && !event.target?.isContentEditable) void unlockApprovalSound();
  }, { passive: true });
  addManagedListener(document, "click", event => { if (event.target?.closest?.("[data-attention-sound-preview]")) void unlockApprovalSound(true); });
  activeCleanups.push(disposeApprovalSound);

  const canSendDesktopAttention = () => isProjectStatusHealthy() && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-desktop") && isNotificationEnabled("attention-desktop") && window.isSecureContext && typeof Notification !== "undefined" && Notification.permission === "granted";
  function getDesktopPendingRequests() {
    const list = [], seen = new Set(), epoch = projectStatusLastPayload?.statusSnapshot?.epoch || "local";
    const pushReq = (sessionId, req) => {
      if (!sessionId || !req?.id) return;
      const k = `${sessionId}:${req.id}`;
      if (!seen.has(k)) { seen.add(k); list.push({ id: req.id, method: req.method || "select", sessionId, epoch }); }
    };
    for (const s of projectStatusLastPayload?.interactionState?.sessions || []) {
      if (s?.sessionId && Array.isArray(s.pendingRequests) && projectStatusModel.entry(s.sessionId)?.status === "attention") {
        for (const req of s.pendingRequests) pushReq(s.sessionId, req);
      }
    }
    for (const entry of typeof projectStatusModel !== "undefined" ? projectStatusModel.list() : []) {
      const eff = entry?.id ? getEffectiveProjectStatusEntry(entry.id) : null;
      if (eff?.status === "attention") for (const req of (eff.pendingRequests?.length ? eff.pendingRequests : [{ id: "local-ask", method: "select" }])) pushReq(entry.id, req);
    }
    return list;
  }
  function syncDesktopAttention() {
    const requests = getDesktopPendingRequests();
    if (!desktopAttentionNotifier) desktopAttentionNotifier = createDesktopAttentionNotifier({
      canNotify: canSendDesktopAttention,
      isPending: r => getDesktopPendingRequests().some(i => i.epoch === r.epoch && i.sessionId === r.sessionId && i.id === r.id),
      readSeen: () => readNoticeSeen("pi-enh-desktop-notified-v2"), writeSeen: v => writeNoticeSeen("pi-enh-desktop-notified-v2", v),
      withLock: work => withAttentionDeliveryLock("pi-web-desktop-notice-v2", work),
      deliver: async payload => {
        const entry = projectStatusModel.entry(payload.sessionId);
        recordNotificationEvent(`${entry.title || "后台任务"} 需要确认或输入`, "warning", "attention-desktop", "attention-desktop");
        const options = { body: `${entry.title || "后台任务"} 需要确认或输入，点击前往处理`, tag: payload.tag, icon: "/icons/icon-192.png", requireInteraction: true, renotify: false, data: { url: payload.url } };
        if (navigator.serviceWorker) {
          try {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) {
              await reg.showNotification("Pi Web · 待你处理", options);
              return () => { void reg.getNotifications({ tag: payload.tag }).then(items => items.forEach(item => item.close())).catch(() => {}); };
            }
          } catch {}
        }
        const n = new Notification("Pi Web · 待你处理", options);
        n.onclick = () => { n.close(); window.focus(); openProjectStatusSession(payload.sessionId); };
        return () => { n.onclick = null; n.close(); };
      },
    });
    desktopAttentionNotifier.reconcile(requests);
    if (projectStatusLeader) void desktopAttentionNotifier.notify(requests).catch(() => {});
  }
  async function requestDesktopAttentionPermission() {
    if (!window.isSecureContext || typeof Notification === "undefined") { showToast("浏览器通知需要 HTTPS 或 localhost/127.0.0.1"); return; }
    const permission = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    showToast(permission === "granted" ? "通知权限已允许；请开启桌面待处理提醒" : "通知未获允许；可在浏览器站点设置中修改，站内提醒不受影响");
    setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
  }

  projectStatusModel = createProjectStatusModel();
  const localSessionLoadErrors = new Map(), PROJECT_STATUS_STORAGE_KEY_V1 = "pi-enh-project-status-v1";
  projectStatusState = (() => {
    try { const p = JSON.parse(localStorage.getItem(PROJECT_STATUS_STORAGE_KEY_V1) || "null"); if (p?.sessions && typeof p.sessions === "object") return p; } catch {}
    return { sessions: {} };
  })();
  projectStatusCatalog = new Map();
  let projectInteractionGeneration = 0;
  projectStatusDisposed = false;

  function persistProjectStatusState() {
    const prev = projectStatusState.sessions || {};
    const next = Object.fromEntries(projectStatusModel.list().map(e => (e.status === "unknown" && prev[e.id]) ? [e.id, prev[e.id]] : [e.id, { ...e, status: (e.status === "completed" && !e.unread) ? "idle" : e.status }]));
    for (const [id, p] of Object.entries(prev)) {
      if (!next[id]) next[id] = p;
      else { next[id].title ||= p.title; next[id].cwd ||= p.cwd; next[id].projectKey ||= p.projectKey; }
    }
    projectStatusState.sessions = next;
    try { localStorage.setItem(PROJECT_STATUS_STORAGE_KEY_V1, JSON.stringify(projectStatusState)); } catch {}
  }

  function normalizeProjectStatusKey(value) {
    const raw = String(value || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const prefix = raw.startsWith("codex:") ? "codex:" : "", body = prefix ? raw.slice(prefix.length) : raw;
    return prefix + (/^[a-z]:\//i.test(body) || body.startsWith("//") ? body.toLowerCase() : body);
  }
  const getSessionProjectStatusKey = s => normalizeProjectStatusKey(s?.projectKey || s?.projectRoot || s?.cwd);
  const getSessionStatusTitle = s => projectStatusModel.titleOf(s);

  function markLocalActiveSessionAttention(sessionId, options = {}) {
    if (!sessionId) return;
    const session = projectStatusCatalog.get(sessionId) || {}, existing = projectStatusState.sessions[sessionId] || { id: sessionId };
    const pendingRequests = options.pendingRequests?.length ? options.pendingRequests : (existing.pendingRequests?.length ? existing.pendingRequests : [{ id: "local-ask", method: "select" }]);
    projectStatusState.sessions[sessionId] = {
      ...existing, id: sessionId, status: "attention", pendingRequests,
      projectKey: existing.projectKey || getSessionProjectStatusKey(session) || "",
      title: existing.title || getSessionStatusTitle(session) || "", cwd: existing.cwd || session.cwd || "",
    };
    projectStatusModel.markAttention(sessionId, pendingRequests);
    persistProjectStatusState(); syncProjectStatusIndicators();
    try { window.__PI_WEB_SESSION_PRELOAD__?.setSessionPriority?.(sessionId, "attention"); schedulePrioritySessionPreloads?.(); } catch {}
    if (options.notify !== false) { syncApprovalSound(); syncDesktopAttention(); }
  }

  function refreshProjectStatusCatalog(sessions) {
    projectStatusModel.setCatalog(sessions); persistProjectStatusState(); notifySessionCatalogFreshness(sessions);
    projectStatusCatalog = new Map();
    for (const s of sessions) {
      if (!s?.id) continue;
      projectStatusCatalog.set(s.id, s);
      const ex = projectStatusState.sessions[s.id];
      if (ex) { ex.projectKey = getSessionProjectStatusKey(s) || ex.projectKey || ""; ex.cwd = s.cwd || ex.cwd || ""; ex.title = getSessionStatusTitle(s) || ex.title || ""; }
    }
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
  }

  function getSessionIdFromCurrentUrl() { try { return new URLSearchParams(window.location.search).get("session"); } catch { return null; } }
  function getCurrentProjectStatusKey() {
    const selected = document.querySelector("[data-pi-enh-current-project]");
    if (selected) return normalizeProjectStatusKey(selected.getAttribute("data-pi-enh-current-project"));
    const sidebar = document.querySelector(".sidebar-container") || document.querySelector("aside") || document.body;
    for (const btn of sidebar.querySelectorAll("button")) {
      const t = (btn.getAttribute("title") || "").trim(), m = t.match(/在\s+(.*?)\s+中新建会话/) || t.match(/New session in\s+(.*)/i);
      if (m?.[1]) return normalizeProjectStatusKey(m[1]);
    }
    const curSid = getSessionIdFromCurrentUrl(), curSession = curSid ? projectStatusCatalog.get(curSid) : null;
    return getSessionProjectStatusKey(curSession) || normalizeProjectStatusKey(curSid && projectStatusState?.sessions?.[curSid]?.projectKey) || null;
  }

  function isSessionCurrentlyExecuting(id) {
    if (!id) return false;
    try {
      if (Array.isArray(projectStatusLastPayload?.runningSessionIds)) {
        if (!projectStatusLastPayload.runningSessionIds.includes(id)) return false;
        return typeof projectStatusModel?.isSessionRunning === "function" ? Boolean(projectStatusModel.isSessionRunning(id)) : true;
      }
      if (projectStatusModel?.isSessionRunning?.(id)) return true;
      const activeId = typeof getActiveSessionCleanId === "function" ? getActiveSessionCleanId() : null;
      if (activeId === id) {
        const stopBtn = document.querySelector('button[aria-label*="停止"], button[title*="停止"], .chat-stop-button');
        if ((stopBtn && !stopBtn.disabled && (stopBtn.offsetWidth > 0 || stopBtn.offsetHeight > 0)) || document.querySelector(".chat-content")?.textContent?.includes("正在等待模型")) return true;
      }
    } catch {}
    return false;
  }

  function getEffectiveProjectStatusEntry(id) {
    const entry = projectStatusModel.entry(id);
    if (projectStatusModel.health().state !== "live" || entry.status === "unknown" || entry.status === "attention") return entry;
    if (isSessionCurrentlyExecuting(id)) return { ...entry, status: "running" };
    if (localSessionLoadErrors.has(id) && entry.status === "idle") return { ...entry, status: "load-error", loadError: localSessionLoadErrors.get(id) };
    return entry;
  }
  function getEffectiveProjectStatusItems(projectKey, status = null, others = false) {
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return [];
    return projectStatusModel.items(projectKey, null, others).map(e => getEffectiveProjectStatusEntry(e.id)).filter(e => {
      const inScope = others ? (e.projectKey && e.projectKey !== target) : (e.projectKey === target);
      return inScope && (!status || e.status === status || (status === "interrupted" && e.status === "load-error"));
    });
  }
  function reconcileCurrentSessionLoadError() {
    const id = getSessionIdFromCurrentUrl(); if (!id) return;
    const error = Array.from(document.querySelectorAll("main .text-red-400")).find(node => {
      const c = node.classList;
      return c?.contains("flex") && c.contains("h-full") && c.contains("items-center") && c.contains("justify-center")
        && /^(?:Error|TypeError|Failed to fetch|错误)\s*[:：]?/i.test(String(node.textContent || "").trim());
    }) || null;
    if (error) localSessionLoadErrors.set(id, { message: String(error.textContent || "").trim().slice(0, 160), observedAt: Date.now() });
    else localSessionLoadErrors.delete(id);
  }

  const hasActiveAskUserOnScreen = () => { const p = document.querySelector("[data-ask-user-picker]"); return Boolean(p && p.getAttribute("aria-busy") !== "true"); };
  const isCurrentSessionInAttention = (sid = null) => {
    const sessionId = sid || getSessionIdFromCurrentUrl(), stored = sessionId ? projectStatusState.sessions[sessionId] : null;
    return Boolean(stored?.status === "attention" && stored.pendingRequests?.length);
  };
  function getCurrentEffectiveStatus(key = null) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return null;
    if (hasActiveAskUserOnScreen() || isCurrentSessionInAttention()) return "attention";
    const projectKey = key || getCurrentProjectStatusKey();
    let status = projectKey ? getProjectStatusForSummary(projectKey) : null;
    if (!status && typeof isLiveRunning === "function" && isLiveRunning()) status = "running";
    return status;
  }

  const getProjectStatusForSummary = (projectKey, others = false) => getProjectActivity(projectKey, others)?.status || null;
  function getProjectActivity(projectKey, others = false) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return null;
    const target = normalizeProjectStatusKey(projectKey);
    if (!target && !others) return null;
    const rows = getEffectiveProjectStatusItems(target, null, others);
    if (others && rows.length === 0) return null;
    const live = projectStatusModel.health().state === "live", counts = { attention: 0, interrupted: 0, running: 0, unknown: 0 };
    for (const entry of rows) {
      if (live && entry.status === "unknown" && entry.execution === "unknown" && typeof entry.id === "string" && entry.id.startsWith("codex:")) continue;
      if (Object.hasOwn(counts, entry.status)) counts[entry.status]++;
    }
    if (!rows.length && !live) counts.unknown++;
    const status = ["attention", "interrupted", "running", "unknown"].find(k => counts[k]) || null;
    const labels = { attention: "待回复", interrupted: "异常停止", running: "运行中", unknown: "状态待确认" };
    return { attention: counts.attention, interrupted: counts.interrupted, running: counts.running, status, label: status ? labels[status] : "" };
  }
  window.__PI_ENH_CLEAR_SESSION_ATTENTION__ = clearSessionAttention;
  window.__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__ = markLocalActiveSessionAttention;
  window.__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__ = getEffectiveProjectStatusEntry;
  window.__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__ = getCurrentProjectStatusKey;
  window.__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__ = getCurrentEffectiveStatus;
  window.__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__ = getProjectStatusForSummary;
  window.__PI_ENH_GET_PROJECT_ACTIVITY__ = getProjectActivity;

  let projectStatusRenderSignature = null, projectStatusHiddenNotified = false;
  function notifyNativeProjectStatus() {
    projectStatusHiddenNotified = false;
    const rows = projectStatusModel.list().map(item => { const e = getEffectiveProjectStatusEntry(item.id); return [e.id, e.projectKey, e.status, e.unread, e.unseenError, e.runId, e.pendingRequests]; });
    const sig = JSON.stringify([projectStatusModel.health().state, rows]);
    if (sig !== projectStatusRenderSignature && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") { projectStatusRenderSignature = sig; window.__PI_ENH_RERENDER_SESSIONS__(); }
  }
  function syncProjectStatusIndicators() {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) { removeProjectStatusIndicators(); return; }
    reconcileCurrentSessionLoadError();
    if (typeof document !== "undefined" && !document.hidden) {
      const curId = getSessionIdFromCurrentUrl();
      if (curId && !readSessionReadWatermarks()?.[curId]?.manualUnread) {
        if (typeof markSessionAsRead === "function") markSessionAsRead(curId); else markProjectCompletionRead?.(curId);
      }
    }
    notifyNativeProjectStatus();
  }
  function removeProjectStatusIndicators() {
    disposeDesktopAttention(); disposeApprovalSound();
    document.documentElement.removeAttribute("data-pi-enh-interaction-sync");
    projectStatusRenderSignature = null;
    if (!projectStatusHiddenNotified && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") { projectStatusHiddenNotified = true; window.__PI_ENH_RERENDER_SESSIONS__(); }
  }

  function clearSessionAttention(sessionId, nextStatus = null, resolvedRequestIds = []) {
    if (!sessionId) return;
    if (Array.isArray(resolvedRequestIds) && resolvedRequestIds.length > 0) rememberResolvedAskUserRequests(sessionId, resolvedRequestIds);
    projectStatusModel.clearAttention(sessionId, nextStatus);
    if (projectStatusState.sessions[sessionId]) {
      const cur = projectStatusState.sessions[sessionId];
      projectStatusState.sessions[sessionId] = { ...cur, status: nextStatus || (cur.execution === "running" ? "running" : "idle"), pendingRequests: [] };
    }
    persistProjectStatusState(); syncProjectStatusIndicators(); schedulePrioritySessionPreloads?.();
    const requests = getDesktopPendingRequests(); desktopAttentionNotifier?.reconcile(requests); approvalSoundNotifier?.reconcile(requests);
  }
  function resolveAskUserToolResult(sessionId, toolCallId, broadcast = true) {
    if (!sessionId || !toolCallId) return false;
    const current = getEffectiveProjectStatusEntry(sessionId), pending = current?.status === "attention" ? current.pendingRequests || [] : [];
    if (!pending.some(r => r?.id === toolCallId || r?.id === "local-ask" || r?.id === "pending-ask")) return false;
    rememberResolvedAskUserRequests(sessionId, [toolCallId]);
    const remaining = pending.filter(r => r?.id !== toolCallId && r?.id !== "local-ask" && r?.id !== "pending-ask");
    if (remaining.length) markLocalActiveSessionAttention(sessionId, { pendingRequests: remaining, broadcast: false, notify: false });
    else clearSessionAttention(sessionId, null, [toolCallId]);
    if (broadcast) projectStatusChannel?.postMessage({ type: "resolved-ask-user", sessionId, toolCallId });
    return true;
  }

  projectStatusLeader = false; projectStatusChannel = null; projectStatusLastPayload = null;
  const projectStatusResolvedAskUserRequests = new Map();
  const getProjectStatusAskUserRequestBucketKey = (sid, ep = null) => JSON.stringify([String(ep || projectStatusLastPayload?.statusSnapshot?.epoch || "local"), String(sid || "")]);
  function rememberResolvedAskUserRequests(sessionId, requestIds, epoch = null) {
    if (!sessionId || !Array.isArray(requestIds) || requestIds.length === 0) return;
    const key = getProjectStatusAskUserRequestBucketKey(sessionId, epoch), resolved = projectStatusResolvedAskUserRequests.get(key) || new Set();
    for (const id of requestIds) if (id !== undefined && id !== null && id !== "") resolved.add(String(id));
    if (resolved.size > 0) projectStatusResolvedAskUserRequests.set(key, resolved);
    while (projectStatusResolvedAskUserRequests.size > 128) {
      const oldest = projectStatusResolvedAskUserRequests.keys().next().value; if (oldest === undefined) break; projectStatusResolvedAskUserRequests.delete(oldest);
    }
  }
  function filterResolvedAskUserRequests(payload) {
    const sessions = payload?.interactionState?.sessions;
    if (!Array.isArray(sessions) || sessions.length === 0) return payload;
    const epoch = payload?.statusSnapshot?.epoch || "local"; let changed = false;
    const nextSessions = sessions.map(s => {
      const pending = s?.pendingRequests, resolved = projectStatusResolvedAskUserRequests.get(getProjectStatusAskUserRequestBucketKey(s?.sessionId, epoch));
      if (!resolved || !Array.isArray(pending) || pending.length === 0) return s;
      const filtered = pending.filter(req => req?.id === undefined || req?.id === null || req?.id === "" || !resolved.has(String(req.id)));
      if (filtered.length === pending.length) return s;
      changed = true; return { ...s, pendingRequests: filtered };
    });
    return changed ? { ...payload, interactionState: { ...payload.interactionState, sessions: nextSessions } } : payload;
  }

  // Acknowledgement only changes notification state, never the execution ledger.
  // Run identity survives polling/refresh; a later failed run is a new notification.
  const ERROR_READ_KEY = "pi-enh-error-read-v1";
  const inMemoryErrorTokens = new Set();
  function readErrorTokens() {
    try { const value = JSON.parse(localStorage.getItem(ERROR_READ_KEY) || "[]"); return [...new Set([...inMemoryErrorTokens, ...(Array.isArray(value) ? value.filter(item => typeof item === "string") : [])])]; } catch { return [...inMemoryErrorTokens]; }
  }
  projectStatusModel.setAcknowledged(readErrorTokens());
  function acknowledgeSessionError(id) {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return;
    const token = projectStatusModel.acknowledge(id);
    if (!token) return;
    inMemoryErrorTokens.add(token);
    try { localStorage.setItem(ERROR_READ_KEY, JSON.stringify([...new Set([...readErrorTokens(), token])].slice(-1000))); } catch {}
    syncProjectStatusIndicators();
  }
  window.__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__ = acknowledgeSessionError;
  const COMPLETED_READ_KEY = "pi-enh-completed-read-v1";
  const readCompletedTokens = () => { try { const v = JSON.parse(localStorage.getItem(COMPLETED_READ_KEY) || "[]"); return Array.isArray(v) ? v.filter(i => typeof i === "string") : []; } catch { return []; } };
  projectStatusModel.setCompletedRead(readCompletedTokens());

  function markProjectCompletionRead(id) {
    const token = id ? projectStatusModel.readCompleted(id) : null; if (!token) return;
    try { localStorage.setItem(COMPLETED_READ_KEY, JSON.stringify([...new Set([...readCompletedTokens(), token])].slice(-500))); } catch {}
    persistProjectStatusState();
  }
  function markProjectCompletionUnread(id) {
    if (!id) return;
    projectStatusModel?.unreadCompleted?.(id);
    const cur = readCompletedTokens();
    const filtered = cur.filter(token => { try { const p = JSON.parse(token); if (Array.isArray(p) && ((p.length === 2 && p[0] === id) || (p.length === 3 && p[1] === id))) return false; } catch {} return true; });
    if (filtered.length !== cur.length) { try { localStorage.setItem(COMPLETED_READ_KEY, JSON.stringify(filtered)); } catch {} persistProjectStatusState(); }
  }

  function receiveProjectStatus(payload, catalog = null, engine = "pi") {
    const reconciledPayload = filterResolvedAskUserRequests(payload);
    const result = projectStatusModel.apply(reconciledPayload, Date.now(), engine);
    if (result.accepted) {
      projectStatusLastPayload = reconciledPayload;
      if (catalog) refreshProjectStatusCatalog(catalog);
      projectStatusModel.setUnread([...readUnreadSessionIds()]);
      projectStatusModel.setCompletedRead(readCompletedTokens());
      projectStatusModel.setAcknowledged(readErrorTokens());
      reconcileUnreadSessions(); persistProjectStatusState(); syncApprovalSound(); syncDesktopAttention();
      const runningSet = new Set(payload.runningSessionIds);
      try {
        for (const [sId, entry] of sessionMemoryCache.entries()) if ((sId.startsWith("codex:") ? "codex" : "pi") === engine && entry.isRunning && !runningSet.has(sId)) markSessionRunning(sId, false);
        for (const rId of runningSet) markSessionRunning(rId, true);
      } catch {}
    }
    syncProjectStatusIndicators();
    if (typeof schedulePrioritySessionPreloads === "function") schedulePrioritySessionPreloads();
    return result.accepted;
  }

  let isProjectStatusMonitoringActive = false, projectStatusNativeListener = null;
  const currentProjectStatusEngine = () => { const e = window.__PI_ENH_GET_EXECUTION_ENGINE__?.(); return e === "pi" || e === "codex" ? e : null; };
  function consumeNativeProjectStatus(detail) {
    const engine = currentProjectStatusEngine(); if (!detail || !engine || detail.engine !== engine) return;
    const age = typeof detail.observedAt === "number" ? performance.now() - detail.observedAt : Infinity;
    if (!detail.payload || !Array.isArray(detail.catalog) || age < 0 || age >= 12000) { projectStatusLastPayload = null; projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); return; }
    receiveProjectStatus(detail.payload, detail.catalog, detail.engine);
  }
  function setProjectStatusMonitoring(enabled) {
    projectInteractionGeneration++;
    if (projectStatusNativeListener) window.removeEventListener("pi-web-project-status", projectStatusNativeListener);
    projectStatusNativeListener = null; projectStatusLeader = false;
    projectStatusChannel?.close(); projectStatusChannel = null;
    if (!enabled || projectStatusDisposed || isLoginPage()) { isProjectStatusMonitoringActive = false; return; }
    isProjectStatusMonitoringActive = true; projectStatusLeader = true;
    const generation = projectInteractionGeneration;
    if (typeof BroadcastChannel === "function") {
      projectStatusChannel = new BroadcastChannel("pi-web-status-v2");
      projectStatusChannel.onmessage = event => {
        if (generation !== projectInteractionGeneration) return;
        const data = event.data, engine = currentProjectStatusEngine();
        if (data?.sessionId && (!engine || (data.sessionId.startsWith("codex:") ? "codex" : "pi") === engine) && data.type === "resolved-ask-user" && data.toolCallId) {
          resolveAskUserToolResult(data.sessionId, data.toolCallId, false);
        }
      };
    }
    projectStatusNativeListener = event => consumeNativeProjectStatus(event.detail);
    window.addEventListener("pi-web-project-status", projectStatusNativeListener);
    if (window.__PI_WEB_TAB_STATUS_CONTEXT__) consumeNativeProjectStatus(window.__PI_WEB_TAB_STATUS_CONTEXT__);
    else { projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); }
  }
  function requestProjectStatusRefresh() {
    if (projectStatusDisposed || !isPluginEnabled("project-status-indicator")) return;
    if (typeof window.__PI_WEB_REFRESH_PROJECT_STATUS__ === "function") void window.__PI_WEB_REFRESH_PROJECT_STATUS__();
    else { projectStatusModel.unavailable("unavailable"); syncProjectStatusIndicators(); }
  }
  async function refreshProjectInteractions() { requestProjectStatusRefresh(); }
  function openProjectStatusSession(id) {
    acknowledgeSessionError(id); markProjectCompletionRead(id); syncProjectStatusIndicators();
    window.dispatchEvent(new CustomEvent("pi-enh-open-session", { detail: { sessionId: id } }));
  }

  const getAskUserToolCallId = v => { if (!v || typeof v !== "object") return null; const r = v.toolCallId ?? v.tool_call_id ?? v.id; return r === undefined || r === null || r === "" ? null : String(r); };
  function getPendingAskUserRequests(messages) {
    if (!Array.isArray(messages) || messages.length === 0) return [];
    let targetAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) { if (messages[i]?.role === "toolResult") continue; if (messages[i]?.role === "assistant") targetAssistantIdx = i; break; }
    if (targetAssistantIdx === -1) return [];
    const assistantMsg = messages[targetAssistantIdx];
    if (assistantMsg?.stopReason && ["end_turn", "stop", "aborted", "error", "cancelled"].includes(assistantMsg.stopReason)) return [];
    const askCalls = [];
    for (const block of Array.isArray(assistantMsg.content) ? assistantMsg.content : []) {
      if (block?.type === "toolCall" && (block.name === "ask_user" || block.toolName === "ask_user")) { const id = getAskUserToolCallId(block); if (id) askCalls.push({ id, method: "select" }); }
    }
    if (askCalls.length === 0) return [];
    const resolvedIds = new Set();
    for (let i = targetAssistantIdx + 1; i < messages.length; i++) if (messages[i]?.role === "toolResult") { const id = getAskUserToolCallId(messages[i]); if (id) resolvedIds.add(id); }
    return askCalls.filter(c => !resolvedIds.has(c.id));
  }
  const hasPendingAskUser = messages => getPendingAskUserRequests(messages).length > 0;
  function getProjectStatusRunningSnapshot() {
    const health = projectStatusModel.health();
    return !projectStatusDisposed && isPluginEnabled("project-status-indicator") && health.state === "live" && Date.now() - health.at < 6000 ? projectStatusLastPayload : null;
  }

  window.__PI_ENH_RUNNING_SNAPSHOT__ = getProjectStatusRunningSnapshot;
  window.__PI_ENH_OWNS_ATTENTION_NOTIFICATIONS__ = () => !projectStatusDisposed && isPluginEnabled("project-status-indicator") && isPluginEnabled("session-attention-desktop") && isNotificationEnabled("attention-desktop") && typeof window !== "undefined" && window.isSecureContext && typeof Notification !== "undefined" && Notification.permission === "granted";
  window.__PI_ENH_GET_PENDING_ASK_USER_REQUESTS__ = getPendingAskUserRequests;
  window.__PI_ENH_HAS_PENDING_ASK_USER__ = hasPendingAskUser;
  window.__PI_ENH_GET_DESKTOP_PENDING_REQUESTS__ = getDesktopPendingRequests;
  window.__PI_ENH_REFRESH_PROJECT_INTERACTIONS__ = refreshProjectInteractions;
  window.__PI_ENH_SET_PROJECT_STATUS_MONITORING__ = setProjectStatusMonitoring;
  window.__PI_ENH_PROJECT_STATUS_MODEL__ = projectStatusModel;
  window.__PI_ENH_IS_PROJECT_STATUS_HEALTHY__ = isProjectStatusHealthy;
  window.__PI_ENH_RECEIVE_PROJECT_STATUS__ = receiveProjectStatus;
  window.__PI_ENH_DEBUG_NOTIF_CONDITIONS__ = () => ({
    disposed: projectStatusDisposed, statusPlugin: isPluginEnabled("project-status-indicator"),
    desktopPlugin: isPluginEnabled("session-attention-desktop"), notifChannel: isNotificationEnabled("attention-desktop"),
    secureContext: typeof window !== "undefined" && window.isSecureContext,
    hasNotif: typeof Notification !== "undefined", granted: typeof Notification !== "undefined" && Notification.permission === "granted",
  });

  addManagedListener(window, "focus", () => {
    if (isPluginEnabled("project-status-indicator")) syncProjectStatusIndicators();
    const currentId = getActiveSessionId() || getCurrentSessionId() || getSessionIdFromCurrentUrl();
    if (currentId && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(currentId, { reason: "focus" });
  });
  addManagedListener(window, "storage", event => {
    if (event.key === ERROR_READ_KEY) { projectStatusModel.setAcknowledged(readErrorTokens()); syncProjectStatusIndicators(); }
    if (event.key === COMPLETED_READ_KEY) { projectStatusModel.setCompletedRead(readCompletedTokens()); syncProjectStatusIndicators(); }
    if (event.key === SESSION_READ_WATERMARKS_STORAGE_KEY) syncProjectStatusIndicators();
  });  // 2.6 AI Quick Actions (同轮 AI 结构化选择 + 原生匹配桥)
  let quickActionSelection = null, quickActionSelectionSessionId = null, quickActionLastContextScanAt = 0, quickActionContextRequest = null, quickActionMenu = null;
  const QUICK_ACTIONS_BRIDGE_URL = "http://127.0.0.1:30149/quick-actions";
  function getQuickActionsBridgeUrl() {
    if (typeof window === "undefined" || !window.location) return QUICK_ACTIONS_BRIDGE_URL;
    if (typeof navigator !== "undefined" && !/Win/i.test(navigator.platform || "")) return null; const h = window.location.hostname;
    return !h || h === "127.0.0.1" || h === "localhost" ? QUICK_ACTIONS_BRIDGE_URL : null;
  }
  const QUICK_ACTIONS_STORAGE_KEY = "pi-enh-ai-quick-actions-v1"; const QUICK_ACTIONS_DRAFT_STORAGE_KEY = "pi-enh-ai-quick-actions-draft-v1";
  const QUICK_ACTIONS_TOOL_NAME = "select_quick_action"; const QUICK_ACTIONS_MAX_ITEMS = 12;
  const QUICK_ACTION_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  const DEFAULT_QUICK_ACTIONS_CONFIG = {
    schemaVersion: 1, revision: 1, enabled: true,
    actions: [
      { id: "install-production", label: "安装到正式版", message: "安装到正式版", condition: "测试版、候选版或临时环境已经验证完成，但正式版或生产环境尚未更新，可以进入正式发布阶段。", mode: "send", priority: 100, enabled: true },
      { id: "start-implementation", label: "开始实施", message: "开始实施", condition: "方案已经明确并等待用户批准，可以开始实施。", mode: "send", priority: 50, enabled: true },
    ],
  };
  function cloneQuickAction(a) { return { id: a.id, label: a.label, message: a.message, condition: a.condition, mode: a.mode, priority: a.priority, enabled: a.enabled }; }
  function cloneQuickActionsConfig(c) { return { schemaVersion: 1, revision: c.revision, enabled: c.enabled, actions: c.actions.map(cloneQuickAction) }; }
  function normalizeQuickAction(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const allowed = ["id", "label", "message", "condition", "mode", "priority", "enabled"], keys = Object.keys(value);
    const valid = (t, max) => typeof t === "string" && t.trim() && [...t].length <= max;
    if (keys.length !== allowed.length || keys.some((k) => !allowed.includes(k))) return null;
    if (!valid(value.id, 64) || !QUICK_ACTION_ID_RE.test(value.id) || !valid(value.label, 24) || !valid(value.message, 200) || !valid(value.condition, 500)) return null;
    if ((value.mode !== "send" && value.mode !== "fill") || !Number.isSafeInteger(value.priority) || typeof value.enabled !== "boolean") return null;
    return cloneQuickAction(value);
  }
  function normalizeQuickActionsConfig(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    if (value.schemaVersion !== 1 || typeof value.enabled !== "boolean" || !Number.isSafeInteger(value.revision) || value.revision < 0) return null;
    if (!Array.isArray(value.actions) || value.actions.length > QUICK_ACTIONS_MAX_ITEMS) return null; const seen = new Set(), actions = [];
    for (const candidate of value.actions) { const a = normalizeQuickAction(candidate); if (!a || seen.has(a.id)) return null; seen.add(a.id); actions.push(a); }
    return { schemaVersion: 1, revision: value.revision, enabled: value.enabled, actions };
  }
  function readCachedQuickActionsConfig() { try { return normalizeQuickActionsConfig(JSON.parse(localStorage.getItem(QUICK_ACTIONS_STORAGE_KEY) || "null")); } catch { return null; } }
  function readCachedQuickActionsDraft(baseConfig) {
    try {
      const env = JSON.parse(localStorage.getItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY) || "null"), cfg = normalizeQuickActionsConfig(env?.config);
      if (cfg && Number.isSafeInteger(env?.baseRevision) && env.baseRevision === baseConfig.revision) return { baseRevision: env.baseRevision, config: cfg };
    } catch {} return null; }
  const cachedQuickActionsConfig = readCachedQuickActionsConfig(); quickActionsConfig = cloneQuickActionsConfig(cachedQuickActionsConfig || DEFAULT_QUICK_ACTIONS_CONFIG);
  const cachedQuickActionsDraft = readCachedQuickActionsDraft(quickActionsConfig);
  quickActionsDraftConfig = cloneQuickActionsConfig(cachedQuickActionsDraft?.config || quickActionsConfig);
  let quickActionsDraftBaseRevision = cachedQuickActionsDraft?.baseRevision || quickActionsConfig.revision; quickActionsDraftGeneration = 0;
  let quickActionsConfigSource = cachedQuickActionsConfig ? "cache" : "default";
  quickActionsSyncStatus = cachedQuickActionsDraft ? "dirty" : (cachedQuickActionsConfig ? "synced" : "loading");
  let quickActionsConfigRequest = null, quickActionsSaveRequest = null;
  function persistQuickActionsCache(config) { try { localStorage.setItem(QUICK_ACTIONS_STORAGE_KEY, JSON.stringify(config)); } catch {} }
  function persistQuickActionsDraft() { try { localStorage.setItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY, JSON.stringify({ baseRevision: quickActionsDraftBaseRevision, config: quickActionsDraftConfig })); } catch {} }
  function clearQuickActionsDraftCache() { try { localStorage.removeItem(QUICK_ACTIONS_DRAFT_STORAGE_KEY); } catch {} }
  function setQuickActionsConfig(config, source = "test", resetDraft = true) {
    const normalized = normalizeQuickActionsConfig(config); if (!normalized) return false;
    quickActionsConfig = normalized; quickActionsConfigSource = source; persistQuickActionsCache(normalized);
    if (resetDraft) { quickActionsDraftConfig = cloneQuickActionsConfig(normalized); quickActionsDraftBaseRevision = normalized.revision; quickActionsDraftGeneration += 1; clearQuickActionsDraftCache(); }
    if (quickActionSelection && quickActionSelection.revision !== normalized.revision) quickActionSelection = null;
    closeQuickActionMenu(); syncQuickActionButtons(); return true;
  }
  async function loadQuickActionsConfig(force = false) {
    if (!getQuickActionsBridgeUrl()) return cloneQuickActionsConfig(quickActionsConfig); if (quickActionsConfigRequest && !force) return quickActionsConfigRequest;
    const hadPending = ["dirty", "error"].includes(quickActionsSyncStatus), gen = quickActionsDraftGeneration; if (!hadPending) quickActionsSyncStatus = "loading";
    quickActionsConfigRequest = (async () => {
      try {
        const res = await (baseFetch || window.fetch)(QUICK_ACTIONS_BRIDGE_URL, { cache: "no-store" }); if (!res?.ok) throw new Error(`HTTP ${res?.status || "error"}`);
        const cfg = normalizeQuickActionsConfig(await res.json()); if (!cfg) throw new Error("配置格式无效");
        const preserve = hadPending || quickActionsDraftGeneration !== gen; setQuickActionsConfig(cfg, "bridge", !preserve);
        if (preserve) { quickActionsDraftBaseRevision = cfg.revision; quickActionsSyncStatus = "dirty"; persistQuickActionsDraft(); }
        else quickActionsSyncStatus = "synced"; return cloneQuickActionsConfig(cfg);
      } catch { quickActionsSyncStatus = "error"; return null; }
      finally { quickActionsConfigRequest = null; refreshQuickActionsEditorDom(); }
    })(); return quickActionsConfigRequest;
  }
  async function saveQuickActionsConfig(config) {
    if (quickActionsSaveRequest) return quickActionsSaveRequest; const normalized = normalizeQuickActionsConfig(config);
    if (!normalized) { quickActionsSyncStatus = "dirty"; refreshQuickActionsEditorDom(); return null; }
    if (!getQuickActionsBridgeUrl()) { setQuickActionsConfig(normalized, "local", true); showToast("快捷回复已保存在本机浏览器"); return cloneQuickActionsConfig(normalized); }
    const sig = JSON.stringify(normalized); quickActionsSyncStatus = "syncing"; refreshQuickActionsEditorDom();
    quickActionsSaveRequest = (async () => {
      try {
        const res = await (baseFetch || window.fetch)(QUICK_ACTIONS_BRIDGE_URL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(normalized) });
        if (!res?.ok) throw new Error(`HTTP ${res?.status || "error"}`); const saved = normalizeQuickActionsConfig(await res.json());
        if (!saved) throw new Error("配置响应无效"); const newer = JSON.stringify(quickActionsDraftConfig) !== sig;
        setQuickActionsConfig(saved, "bridge", !newer);
        if (newer) { quickActionsDraftBaseRevision = saved.revision; quickActionsSyncStatus = "dirty"; persistQuickActionsDraft(); showToast("上一版已同步；当前编辑仍待保存"); }
        else { quickActionsSyncStatus = "synced"; showToast("快捷回复已同步到 AI"); }
        return cloneQuickActionsConfig(saved);
      } catch { quickActionsSyncStatus = "error"; persistQuickActionsDraft(); showToast("快捷回复同步失败，AI 继续使用上一版"); return null; }
      finally { quickActionsSaveRequest = null; refreshQuickActionsEditorDom(); }
    })(); return quickActionsSaveRequest;
  }
  /* @pi-chunk:secondary-ui:start */
  function extractNormalText(content) {
    if (typeof content === "string") return content;
    return Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n") : "";
  }
  function matchConservativeQuickReplyFromText(rawText, config, options = {}) {
    return window.__PI_NATIVE_COMPOSER_ENHANCEMENTS__?.matchConservativeQuickReplyFromText?.(rawText, config, options) ?? null;
  }
  function parseQuickActionTurnMessages(messages, entryIds = [], config = quickActionsConfig, currentSessionId = (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null)) {
    if (!Array.isArray(messages) || messages.length === 0) return null; let lastUserIdx = -1, lastAssistantIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (lastAssistantIdx < 0 && messages[i]?.role === "assistant") lastAssistantIdx = i;
      if (lastUserIdx < 0 && messages[i]?.role === "user") { lastUserIdx = i; break; }
    }
    if (lastAssistantIdx < 0 || lastAssistantIdx < lastUserIdx) return null;
    const turnStart = lastUserIdx + 1, turnAssistantEntryId = Array.isArray(entryIds) ? (entryIds[lastAssistantIdx] || null) : null; const toolCalls = new Map();
    for (let i = turnStart; i < messages.length; i++) {
      const msg = messages[i]; if (msg?.role !== "assistant") continue;
      if (Array.isArray(msg.content)) for (const block of msg.content) if (block?.type === "toolCall" && block.id && block.name === QUICK_ACTIONS_TOOL_NAME) toolCalls.set(block.id, block.arguments || {});
      if (msg.stopReason === "error" || msg.stopReason === "aborted") return null;
    }
    for (let i = messages.length - 1; i >= turnStart; i--) {
      const msg = messages[i], d = msg?.details;
      if (msg?.role !== "custom" || msg?.customType !== "pi-quick-action-analysis" || !d || d.schemaVersion !== 1 || !Number.isSafeInteger(d.revision)) continue;
      if ((d.assistantEntryId && turnAssistantEntryId && d.assistantEntryId !== turnAssistantEntryId) || (d.sessionId && currentSessionId && d.sessionId !== currentSessionId)) continue;
      if (d.decision !== "select") return { schemaVersion: 1, revision: d.revision, decision: "none", action: null, reason: String(d.reason || ""), assistantEntryId: d.assistantEntryId || turnAssistantEntryId };
      const action = normalizeQuickAction(d.action);
      return action ? { schemaVersion: 1, revision: d.revision, action, reason: String(d.reason || ""), assistantEntryId: d.assistantEntryId || turnAssistantEntryId } : null;
    }
    for (let i = messages.length - 1; i >= turnStart; i--) {
      const msg = messages[i], d = msg?.details;
      if (msg?.role !== "toolResult" || msg?.toolName !== QUICK_ACTIONS_TOOL_NAME || msg?.isError || !d || d.schemaVersion !== 1 || !Number.isSafeInteger(d.revision)) continue;
      if (d.sessionId && currentSessionId && d.sessionId !== currentSessionId) continue;
      if (!d.action) return { schemaVersion: 1, revision: d.revision, decision: "none", action: null, reason: String(d.reason || ""), assistantEntryId: turnAssistantEntryId };
      const action = normalizeQuickAction(d.action); if (!action || (msg.toolCallId && !toolCalls.has(msg.toolCallId))) continue;
      return { schemaVersion: 1, revision: d.revision, action, reason: String(d.reason || ""), assistantEntryId: turnAssistantEntryId };
    }
    const lastMsg = messages[lastAssistantIdx];
    if (config?.enabled && lastMsg && !["error","aborted","toolUse"].includes(lastMsg.stopReason)) {
      const fallback = matchConservativeQuickReplyFromText(extractNormalText(lastMsg.content), config, { awaitingUserReply: true });
      if (fallback) return { schemaVersion: 1, revision: config.revision || 1, action: fallback, reason: "Conservative fallback match", assistantEntryId: turnAssistantEntryId, source: fallback.source || "fallback-text" };
    }
    return null;
  }
  function parseQuickActionMessages(messages, entryIds = []) { return parseQuickActionTurnMessages(messages, entryIds, quickActionsConfig, getCurrentSessionId()); }
  async function refreshQuickActionSelection(force = false) {
    if (!isPluginEnabled("quick-action-buttons") || !quickActionsConfig.enabled) return null; const sessionId = getCurrentSessionId();
    if (!sessionId || isChatSessionRunning()) return null;
    if (quickActionSelectionSessionId !== sessionId) { quickActionSelectionSessionId = sessionId; quickActionSelection = null; }
    const now = Date.now(); if (quickActionContextRequest || (!force && now - quickActionLastContextScanAt < 1200)) return quickActionContextRequest;
    quickActionLastContextScanAt = now;
    quickActionContextRequest = (async () => {
      try {
        const response = await (baseFetch || window.fetch)(`/api/sessions/${encodeURIComponent(sessionId)}/context?deferThinking=1&deferMedia=1&tail=24`, { cache: "no-store" });
        if (!response?.ok) return null; const payload = await response.json();
        if (sessionId !== getCurrentSessionId() || isChatSessionRunning() || !isPluginEnabled("quick-action-buttons")) return null;
        quickActionSelection = parseQuickActionMessages(payload?.context?.messages || [], payload?.context?.entryIds || []);
        hideQuickActionToolCards(); syncQuickActionButtons(); return quickActionSelection;
      } catch { return null; }
      finally { quickActionContextRequest = null; }
    })(); return quickActionContextRequest;
  }
  function hideQuickActionAnalysisCards() {
    for (const span of document.querySelectorAll("span")) {
      if (span.closest?.("[data-pi-native-message-column]")) continue;
      if (String(span.textContent || "").trim() === "pi-quick-action-analysis") {
        const card = span.closest('div[style*="margin-bottom"]') || span.parentElement?.parentElement?.parentElement;
        if (card && card.style.display !== "none") card.style.display = "none";
      }
    }
  }
  function restoreQuickActionToolCards() {
    for (const card of document.querySelectorAll('[data-pi-enh-quick-tool-hidden="true"]')) {
      card.style.display = card.getAttribute("data-pi-enh-quick-tool-display") || "";
      card.removeAttribute("data-pi-enh-quick-tool-hidden"); card.removeAttribute("data-pi-enh-quick-tool-display");
    }
  }
  function hideQuickActionToolCards() {
    if (!isPluginEnabled("quick-action-buttons")) return restoreQuickActionToolCards();
    for (const message of document.querySelectorAll('div[data-message-role="assistant"]')) {
      for (const span of message.querySelectorAll("span")) {
        if (String(span.textContent || "").trim() !== QUICK_ACTIONS_TOOL_NAME) continue; const card = span.closest?.("button")?.parentElement?.parentElement;
        if (!card || card === message || card.getAttribute("data-pi-enh-quick-tool-hidden") === "true") continue;
        card.setAttribute("data-pi-enh-quick-tool-display", card.style.display || ""); card.setAttribute("data-pi-enh-quick-tool-hidden", "true"); card.style.display = "none";
      }
    }
  }
  /* @pi-chunk:secondary-ui:end */
  // 3.3 Running State, Composer Finder & Submission Bridge
  function isAgentStopButton(btn) {
    if (!btn || btn.disabled || btn.closest?.('div[data-message-role], pre, code, .pi-enh-tool-card, [data-pi-enh-tool-card], #chat-message-list')) return false;
    const title = String(btn.getAttribute("title") || "").trim(), ariaLabel = String(btn.getAttribute("aria-label") || "").trim(), text = String(btn.textContent || "").trim();
    if (/^(打开|查看|运行|open|view|copy|复制)\b/i.test(ariaLabel) || /^(打开|查看|运行|open|view|copy|复制)\b/i.test(title)) return false;
    if (/\.(py|sh|js|ts|json|md|txt|html|css|yaml|yml|sql|rs|go|c|cpp|h)\b/i.test(title + " " + ariaLabel + " " + text)) return false;
    if (btn.classList?.contains?.("pi-enh-cursor-stop") || btn.querySelector?.('svg rect[x="1.5"]')) return true;
    return /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(title) || /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(ariaLabel) || /^(停止\s*Agent|停止代理|停止|中止|取消|Stop\s*Agent|Stop|Cancel\s*Agent|Cancel)$/i.test(text);
  }
  function getComposerSearchScopes(textarea = findComposerTextarea(), fallbackRoot = document) {
    const scopes = []; const add = (node) => { if (node?.querySelectorAll && !scopes.includes(node)) scopes.push(node); };
    if (textarea) { add(textarea.closest?.("[data-pi-native-composer-host]")); add(textarea.closest?.(".pi-enh-cursor-composer")); add(textarea.parentElement); add(textarea.parentElement?.parentElement); }
    if (fallbackRoot) add(fallbackRoot); return scopes;
  }
  function getComposerEffectivePlaceholder(textarea = findComposerTextarea()) { return textarea ? String(textarea.getAttribute("placeholder") || textarea.placeholder || "").trim() : ""; }
  function isRunningPlaceholderText(ph) { return /按.*(?:引导|interrupt|steer)|agent.*(?:正在运行|处理中|思考中|执行中)|(?:running|thinking|working|streaming)/i.test(String(ph || "")); }
  function findActiveStopButton(root = document) {
    for (const scope of getComposerSearchScopes(findComposerTextarea(), root)) {
      const direct = scope.querySelector('.pi-enh-cursor-stop, button[title="停止 Agent"], button[aria-label="停止 Agent"], button[title="Stop Agent"], button[aria-label="Stop Agent"]');
      if (isAgentStopButton(direct)) return direct; for (const btn of scope.querySelectorAll("button")) if (isAgentStopButton(btn)) return btn;
    }
    return null;
  }
  function isComposerIndicatingRunning() {
    const ta = findComposerTextarea(); if (!ta) return false;
    if (isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return true;
    return Boolean(ta.closest?.("[data-pi-native-composer-host]")?.querySelector?.('[data-pi-native-stop-owner="true"], .chat-composer-stop'));
  }
  function isComposerExplicitlyIdle() {
    const ta = findComposerTextarea(); if (!ta) return false;
    const host = ta.closest?.("[data-pi-native-composer-host]");
    if (host?.getAttribute("aria-busy") === "true" || isRunningPlaceholderText(getComposerEffectivePlaceholder(ta)) || findActiveStopButton()) return false;
    return Boolean(host?.querySelector?.('.chat-composer-send, [data-pi-native-send-button="true"]'));
  }
  function isServerRunningForSession(sid) {
    if (!sid) return false;
    const check = (cache) => { if (typeof cache !== "undefined" && cache?.has?.(sid)) { const e = cache.get(sid); if (e && Date.now() - (e.ts || 0) < 12000) return Boolean(e.isRunning); } return null; };
    return check(typeof projectStatusSessionsCache !== "undefined" ? projectStatusSessionsCache : undefined) ?? check(typeof runningSessionStatesCache !== "undefined" ? runningSessionStatesCache : undefined) ?? false;
  }
  function isChatSessionRunning(sessionId) {
    const targetSid = sessionId || (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null);
    const currentSid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    if (targetSid && currentSid && targetSid === currentSid) {
      if (isComposerIndicatingRunning()) return true; if (isComposerExplicitlyIdle()) return false;
    }
    return Boolean(targetSid && isServerRunningForSession(targetSid));
  }
  /* @pi-chunk:secondary-ui:start */
  function closeQuickActionMenu() { quickActionMenu = null; }
  function bindComposerInputListener() {}
  function removeQuickActionDoms() {}
  function removeQuickActionButtons() {}
  /* @pi-chunk:secondary-ui:end */
  function findComposerTextarea() {
    return document.querySelector("textarea.chat-input-textarea") || document.querySelector("[data-pi-native-composer-host] textarea") || document.querySelector("textarea");
  }
  function isComposerInputEmpty(textarea = findComposerTextarea()) { return !textarea || String(textarea.value || "").trim().length === 0; }
  function composerHasAnySendPayload() {
    const native = readNativeComposerDraft(); return Boolean(native && ((native.imagesRef?.current?.length || 0) > 0 || (native.filesRef?.current?.length || 0) > 0));
  }
  function isNativeComposerLayoutButton(button) { return Boolean(button?.closest?.("[data-pi-native-composer-layout]") && !button.closest(".pi-native-ask-host, .pi-native-ask-card")); }
  // 3.4 Composer Draft & 3.5 Submission State / File Helpers
  function getNativeDraftStore() { try { const s = typeof window !== "undefined" ? window.__PI_NATIVE_DRAFT_STORE__ : null; return s?.version === 1 ? s : null; } catch { return null; } }
  function validDraftImages(images) { return Array.isArray(images) && images.length <= 10 && images.every((img) => img && typeof img.data === "string" && img.data.length > 0 && typeof img.mimeType === "string" && img.mimeType.startsWith("image/")); }
  function getPersistedDraft(key) { return getNativeDraftStore()?.get(key) || null; }
  function removePersistedDraft(key) { return getNativeDraftStore()?.clear(key) ?? false; }
  function savePersistedDraft(key, draft) { return Boolean(isPluginEnabled("composer-draft-cache") && key && typeof draft?.value === "string" && validDraftImages(draft.images) && getNativeDraftStore()?.set(key, draft)); }
  function persistDraftNow(key) { return Boolean(getNativeDraftStore()?.persistNow?.(key)); }
  function readNativeComposerDraft() {
    try {
      const n = (typeof window !== "undefined" ? window.__PI_NATIVE_COMPOSER_CONTEXT__ : null)?.version === 1 ? window.__PI_NATIVE_COMPOSER_CONTEXT__.getSnapshot?.() : null;
      if (!n || !n.key || n.keyRef?.current !== n.key || typeof n.valueRef?.current !== "string" || !validDraftImages(n.imagesRef?.current) || !Array.isArray(n.filesRef?.current) || !n.textarea?.isConnected || n.textarea.closest?.("[data-pi-native-composer-host]") !== n.fieldset || typeof n.handle?.restoreSubmission !== "function") return null;
      return n;
    } catch { return null; }
  }
  function getCurrentDraftKey() { return readNativeComposerDraft()?.key || null; }
  function saveCurrentComposerDraft() { const ctx = readNativeComposerDraft(); return Boolean(isPluginEnabled("composer-draft-cache") && ctx && ctx.handle?.persistDraftNow?.()); }
  function attemptComposerDraftRestore() { return false; }
  function hasPendingComposerDraftRestore() { return false; }
  function restoreComposerDraftIfNeeded() { return false; }
  function syncComposerDraftOnInterval() {}
  function syncComposerDraftSessionContext() { saveCurrentComposerDraft(); }
  function notifySessionChangedForDraft() { saveCurrentComposerDraft(); }
  function stopComposerDraftCache() {}
  window.__PI_ENH_GET_PERSISTED_DRAFT__ = getPersistedDraft; window.__PI_ENH_SAVE_PERSISTED_DRAFT__ = savePersistedDraft;
  window.__PI_ENH_REMOVE_PERSISTED_DRAFT__ = removePersistedDraft; window.__PI_ENH_RESTORE_COMPOSER_DRAFT__ = restoreComposerDraftIfNeeded;
  window.__PI_ENH_GET_CURRENT_DRAFT_KEY__ = getCurrentDraftKey; window.__PI_ENH_NOTIFY_SESSION_CHANGED_FOR_DRAFT__ = notifySessionChangedForDraft;
  window.__PI_ENH_DRAFT_CACHE_VERSION__ = 3; const SESSION_UPLOADS_KEY = "pi-enh-session-uploads";
  let lastComposerSubmissionState = null;
  /* @pi-chunk:secondary-ui:start */
  function getQuickReplySnapshot() {
    if (!isPluginEnabled("quick-action-buttons") || isChatSessionRunning()) return null; const reply = getActiveQuickReply();
    const selection = reply ? currentQuickActionSelection() : null; const sessionId = reply ? getCurrentSessionId() : null;
    return reply && selection && sessionId && selection.assistantEntryId && Number.isSafeInteger(selection.revision) && selection.action?.id === reply.id
      ? { id: reply.id, label: reply.text, message: reply.message, mode: reply.mode, sessionId, assistantEntryId: selection.assistantEntryId, revision: selection.revision }
      : null;
  }
  /* @pi-chunk:secondary-ui:end */
  function getComposerSubmissionState() {
    let hasAnnotations = false;
    try { hasAnnotations = isPluginEnabled("quick-quote") && typeof listAnnotations === "function" && listAnnotations().length > 0; } catch {}
    const textarea = findComposerTextarea();
    const quickReply = textarea && isComposerInputEmpty(textarea) && !composerHasAnySendPayload(textarea) ? getQuickReplySnapshot() : null;
    return { hasAnnotations, hasAttachments: false, hasQuickReply: Boolean(quickReply), quickReply, emptyContinueEnabled: isPluginEnabled("empty-send-continue") };
  }
  function notifyComposerSubmissionStateChange() {
    const state = getComposerSubmissionState();
    const sig = JSON.stringify([state.hasAnnotations, state.hasAttachments, state.hasQuickReply, state.emptyContinueEnabled, state.quickReply]);
    if (lastComposerSubmissionState === sig) return; lastComposerSubmissionState = sig;
    window.dispatchEvent(new Event("pi-enh-composer-submission-state-change"));
  }
  window.__PI_ENH_GET_COMPOSER_SUBMISSION_STATE__ = getComposerSubmissionState; window.__PI_ENH_GET_QUICK_REPLY_IDENTITY__ = getQuickReplySnapshot;
  /* @pi-chunk:secondary-ui:start */
  const TEXT_FILE_EXTS = new Set(["js","jsx","mjs","cjs","ts","tsx","py","pyw","rs","go","java","c","cpp","cxx","cc","h","hpp","hxx","cs","php","rb","swift","kt","kts","scala","clj","cljs","ex","exs","erl","hrl","lua","pl","pm","sh","bash","zsh","fish","bat","cmd","ps1","psm1","vbs","awk","sed","html","htm","xhtml","vue","svelte","astro","css","scss","sass","less","styl","json","jsonl","jsonc","yaml","yml","toml","ini","conf","config","cfg","env","xml","svg","sql","graphql","gql","prisma","md","markdown","mdx","txt","log","rtf","tex","diff","patch","csv","tsv","dockerfile","makefile","gemfile","pipfile","procfile"]);
  const VIDEO_FILE_EXTS = new Set(["mp4","m4v","mov","webm","mkv","avi","flv","wmv","3gp","ogv","mpeg","mpg","m2ts","mts"]);
  function isVideoFile(fileOrName, mimeType) {
    const mime = typeof mimeType === "string" ? mimeType.trim().toLowerCase() : String(fileOrName?.type || "").trim().toLowerCase();
    if (mime.startsWith("video/")) return true;
    const ext = String(typeof fileOrName === "string" ? fileOrName : (fileOrName?.name || "")).trim().toLowerCase().split(/[?#]/)[0].split(/[\/]/).pop()?.split(".").pop() || "";
    return Boolean(ext && VIDEO_FILE_EXTS.has(ext));
  }
  function isTextFile(file) {
    if (!file || String(file.type || "").toLowerCase().startsWith("video/")) return false; const base = String(file.name || "").trim().toLowerCase().split(/[\/]/).pop() || "";
    if (base === "dockerfile" || base.startsWith("dockerfile.") || base === "makefile" || base === "gnumakefile" || base.startsWith(".env") || base.startsWith(".git") || base === "license" || base === "cname") return true;
    const ext = base.includes(".") ? base.split(".").pop() : ""; if (ext && VIDEO_FILE_EXTS.has(ext)) return false;
    return Boolean((ext && TEXT_FILE_EXTS.has(ext)) || (file.type && (file.type.startsWith("text/") || ["application/json","application/javascript","application/xml","image/svg+xml"].includes(file.type))));
  }
  function getLanguageForFilename(filename) {
    const ext = String(filename || "").toLowerCase().split(".").pop() || "";
    return ({ js:"javascript",mjs:"javascript",cjs:"javascript",jsx:"jsx",ts:"typescript",tsx:"tsx",py:"python",rs:"rust",go:"go",java:"java",c:"c",cpp:"cpp",h:"c",cs:"csharp",php:"php",rb:"ruby",swift:"swift",kt:"kotlin",sh:"bash",bash:"bash",zsh:"bash",ps1:"powershell",html:"html",htm:"html",css:"css",scss:"scss",json:"json",yaml:"yaml",yml:"yaml",toml:"toml",xml:"xml",svg:"xml",sql:"sql",md:"markdown",markdown:"markdown",csv:"csv" })[ext] || "text";
  }
  function formatTextFileSnippet(filename, content) { return `### \`${filename}\`
\`\`\`${getLanguageForFilename(filename)}
${content}
\`\`\``; }
  function getEffectiveComposerCwdSyncOrEmpty() { return typeof window !== "undefined" && typeof window.__PI_ENH_GET_ACTIVE_CWD__ === "function" ? String(window.__PI_ENH_GET_ACTIVE_CWD__() || "").trim() : ""; }
  async function getEffectiveComposerCwd() { return getEffectiveComposerCwdSyncOrEmpty(); }
  function cleanupSessionUploadedFiles(sessionId) {
    if (!sessionId) return;
    try { const store = JSON.parse(localStorage.getItem(SESSION_UPLOADS_KEY) || "{}"); if (store[sessionId]) { delete store[sessionId]; localStorage.setItem(SESSION_UPLOADS_KEY, JSON.stringify(store)); } } catch {}
  }
  /* @pi-chunk:secondary-ui:end */
  function removeComposerFilePaste() {}
  function syncComposerFilePaste() {}
  // 3.55 Image Zoom / Model Switch / Queue / Markdown Compat
  activeZoomDialog = null;
  /* @pi-chunk:secondary-ui:start */
  const HISTORY_IMAGE_MAX_BYTES = 10 * 1024 * 1024; const HISTORY_IMAGE_FAST_PATH_MAX_BYTES = 1024 * 1024;
  function isNativeImagePreviewTrigger(el) { return Boolean(el?.tagName?.toLowerCase() === "button" && el.getAttribute?.("data-pi-native-image-owner") === "true"); }
  function unwrapNativeImagePreviewTarget(el) { return el?.tagName?.toLowerCase() === "button" && isNativeImagePreviewTrigger(el) ? (el.querySelector?.("img") || el) : el; }
  function isComposerAttachmentImage(el) {
    if (!el || el.tagName?.toLowerCase() !== "img") return false; let p = el.parentElement;
    while (p) {
      const tag = p.tagName?.toLowerCase() || "", cls = typeof p.className === "string" ? p.className : "";
      if (tag === "dialog" || tag === "pre" || tag === "code" || (tag === "button" && (p !== el.parentElement || !isNativeImagePreviewTrigger(p)))) return false;
      if (cls.includes("chat-message") || cls.includes("markdown-body") || p.hasAttribute?.("data-message-role") || p.hasAttribute?.("data-entry-id")) return false;
      p = p.parentElement;
    }
    return Boolean(el.closest?.("form, [data-pi-native-composer-host], .chat-input-container"));
  }
  function replaceComposerImageState(ctx, index, expectedImage, replacement) {
    const images = ctx?.imagesRef?.current;
    if (!Array.isArray(images) || !Number.isInteger(index) || index < 0 || index >= images.length || images[index] !== expectedImage || !validDraftImages([replacement])) return false;
    return Boolean(ctx?.handle?.replaceAttachedImage?.(index, expectedImage, replacement));
  }
  function historyImageBase64ByteLength(data) {
    if (typeof data !== "string" || !data || data.length % 4 !== 0) return null; return (data.length / 4) * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  }
  function parseHistoryImageDataUrl(source) {
    if (typeof source !== "string" || source.slice(0, 5).toLowerCase() !== "data:") return null; const comma = source.indexOf(",");
    if (comma < 0) return null; const header = source.slice(5, comma), idx = header.toLowerCase().lastIndexOf(";base64");
    if (idx < 0 || idx !== header.length - 7) return null; const mimeType = header.slice(0, idx).split(";")[0].trim().toLowerCase();
    if (!mimeType.startsWith("image/")) return null; const data = source.slice(comma + 1), byteLength = historyImageBase64ByteLength(data);
    return byteLength === null ? null : { data, mimeType, byteLength };
  }
  function appendComposerImageState(ctx, image) {
    const images = ctx?.imagesRef?.current, byteLength = historyImageBase64ByteLength(image?.data);
    if (!Array.isArray(images) || images.length >= 10 || ctx.keyRef?.current !== ctx.key || ctx.pendingRef?.current > 0 || byteLength === null || byteLength > HISTORY_IMAGE_MAX_BYTES) return false;
    return Boolean(ctx?.handle?.appendAttachedImage?.(image));
  }
  function readBlobAsDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader(); r.onload = () => typeof r.result === "string" ? resolve(r.result) : reject(new Error("图片读取失败"));
      r.onerror = () => reject(r.error || new Error("图片读取失败")); r.onabort = () => reject(new Error("图片读取已取消")); r.readAsDataURL(blob);
    });
  }
  let imageEditorOpenGeneration = 0;
  let imageEditorFactory = null; let imageEditorOpen = null;
  function openComposerImageZoomModal(src, alt = "图片预览", editContext = null, galleryContext = null, options = null) {
    if (!src || isDisposed) return;
    const generation = ++imageEditorOpenGeneration;
    const apply = factory => {
      if (isDisposed || generation !== imageEditorOpenGeneration) return;
      if (imageEditorFactory !== factory) {
        imageEditorFactory = factory;
        imageEditorOpen = factory.create({
          HISTORY_IMAGE_FAST_PATH_MAX_BYTES, HISTORY_IMAGE_MAX_BYTES, appendComposerImageState, closeComposerImageZoomModal,
          isMobileEnvironment, parseHistoryImageDataUrl, readBlobAsDataUrl, readNativeComposerDraft, replaceComposerImageState, showToast,
          get activeZoomDialog() { return activeZoomDialog; }, set activeZoomDialog(v) { activeZoomDialog = v; },
        });
      }
      imageEditorOpen(src, alt, editContext, galleryContext, options);
    }; const stamp = window.__PI_OPTIONAL_LOADED_ASSETS__?.get("image-editor");
    if (stamp?.value === imageEditorFactory && imageEditorOpen) { apply(imageEditorFactory); return; }
    if (typeof window.__PI_ENH_LOAD_OPTIONAL__ !== "function") { showToast("图片编辑组件暂时不可用，请刷新后重试", "error"); return; }
    const cancelPending = event => { if (event.key !== "Escape" || event.isComposing || generation !== imageEditorOpenGeneration) return; event.preventDefault(); event.stopPropagation(); closeComposerImageZoomModal(); };
    document.addEventListener("keydown", cancelPending, true);
    window.__PI_ENH_LOAD_OPTIONAL__("image-editor").then(apply).catch(() => { if (!isDisposed && generation === imageEditorOpenGeneration) showToast("图片编辑组件加载失败，请重试", "error"); }).finally(() => document.removeEventListener("keydown", cancelPending, true));
  }
  function closeComposerImageZoomModal() {
    imageEditorOpenGeneration += 1;
    if (activeZoomDialog) {
      if (typeof activeZoomDialog.__piEnhCleanup === "function") activeZoomDialog.__piEnhCleanup();
      else { try { if (activeZoomDialog.open) activeZoomDialog.close?.(); activeZoomDialog.remove?.(); } catch {} activeZoomDialog = null; }
    }
    if (document.body.style?.overflow === "hidden") document.body.style.overflow = "";
  }
  function findComposerImageContainer(textarea) {
    return textarea?.closest?.("[data-pi-native-composer-host]")?.querySelector('div[style*="flex-wrap"], div[style*="flexWrap"]') || null;
  }
  function syncComposerImageZoom() {
    if (!isPluginEnabled("composer-image-zoom")) return; const textarea = findComposerTextarea(); if (!textarea) return;
    const container = findComposerImageContainer(textarea); if (!container) return;
    for (const img of container.querySelectorAll ? container.querySelectorAll("img") : []) {
      if (img.closest?.('button[data-pi-native-image-owner="true"]')) continue;
      if (isComposerAttachmentImage(img)) { img.classList?.add("pi-enh-composer-zoomable-img"); if (!img.hasAttribute?.("title") || !img.getAttribute("title")) img.setAttribute?.("title", "点击放大预览"); }
    }
  }
  function removeComposerImageZoom() {
    closeComposerImageZoomModal();
    for (const img of document.querySelectorAll?.(".pi-enh-composer-zoomable-img") || []) { img.classList?.remove("pi-enh-composer-zoomable-img"); if (img.getAttribute?.("title") === "点击放大预览") img.removeAttribute("title"); }
  }
  function handleComposerImageMouseOver(event) {
    if (!isPluginEnabled("composer-image-zoom")) return; const rawTarget = event.target, btn = rawTarget?.closest?.("button");
    if (!rawTarget || (btn && !isNativeImagePreviewTrigger(btn)) || btn?.getAttribute("data-pi-native-image-owner") === "true") return;
    const target = unwrapNativeImagePreviewTarget(rawTarget);
    if (isComposerAttachmentImage(target)) { target.classList?.add("pi-enh-composer-zoomable-img"); if (!target.hasAttribute?.("title") || !target.getAttribute("title")) target.setAttribute?.("title", "点击放大预览"); }
  }
  addManagedListener(document, "mouseover", handleComposerImageMouseOver, true); window.__PI_ENH_IS_COMPOSER_IMAGE__ = isComposerAttachmentImage;
  window.__PI_ENH_IS_NATIVE_IMAGE_PREVIEW_TRIGGER__ = isNativeImagePreviewTrigger; window.__PI_ENH_REPLACE_COMPOSER_IMAGE_STATE__ = replaceComposerImageState;
  window.__PI_ENH_IS_IMAGE_ZOOM_ACTIVE__ = () => Boolean(activeZoomDialog && activeZoomDialog.open); window.__PI_ENH_OPEN_IMAGE_ZOOM__ = openComposerImageZoomModal;
  window.__PI_ENH_CLOSE_IMAGE_ZOOM__ = closeComposerImageZoomModal; window.__PI_ENH_SYNC_COMPOSER_IMAGE_ZOOM__ = syncComposerImageZoom;
  window.__PI_ENH_REMOVE_COMPOSER_IMAGE_ZOOM__ = removeComposerImageZoom;
  /* @pi-chunk:secondary-ui:end */
  function syncStreamingThinkingGuard() { document.documentElement.classList.remove("pi-enh-streaming-thinking-guard-active"); }
  const RUNNING_MODEL_SWITCH_MARKER = "data-pi-enh-running-model-switch";
  function isComposerTaskRunning() {
    const fs = document.querySelector("[data-pi-native-composer-host]");
    return Boolean(fs && Array.from(fs.querySelectorAll("button")).some((b) => { const t = String(b.textContent || "").trim().toLowerCase(), a = String(b.getAttribute("title") || b.getAttribute("aria-label") || "").trim().toLowerCase(); return t === "停止" || t === "stop" || a.includes("停止") || a.includes("stop"); }));
  }
  function findComposerModelSelectorButton() { return document.querySelector('.model-selector button[aria-haspopup="listbox"], .model-selector > button'); }
  function restoreRunningModelSwitch() { const b = findComposerModelSelectorButton(); if (b && !b.closest?.('[data-pi-native-model-selector="true"]')) b.removeAttribute(RUNNING_MODEL_SWITCH_MARKER); }
  function syncRunningModelSwitch() {
    const b = findComposerModelSelectorButton(); if (!b || b.closest?.('[data-pi-native-model-selector="true"]')) return;
    if (!isPluginEnabled("running-model-switch") || !isComposerTaskRunning()) b.removeAttribute(RUNNING_MODEL_SWITCH_MARKER);
    else b.setAttribute(RUNNING_MODEL_SWITCH_MARKER, "true");
  }
  function guardModelSelectorDuringStreaming(event) {
    if (document.querySelector('[data-pi-native-model-menu="true"]') || !document.querySelector('div[role="listbox"]')) return;
    if (event.target && !event.target.isConnected) event.stopPropagation();
  }
  addManagedListener(document, "mousedown", guardModelSelectorDuringStreaming, true); addManagedListener(document, "pointerdown", guardModelSelectorDuringStreaming, true);
  window.__PI_ENH_SYNC_RUNNING_MODEL_SWITCH__ = syncRunningModelSwitch; window.__PI_ENH_RESTORE_RUNNING_MODEL_SWITCH__ = restoreRunningModelSwitch;
  /* @pi-chunk:secondary-ui:start */
  const queuedMessageDetailCache = new Map(), queuedMessageDetailInFlight = new Map();
  let currentQueueDetailCacheBytes = 0, queueDetailCacheGeneration = 0, queueAttachmentRevision = 0;
  function clearQueueDetailCache() { queueDetailCacheGeneration++; queuedMessageDetailCache.clear(); queuedMessageDetailInFlight.clear(); currentQueueDetailCacheBytes = 0; }
  function recordCapturedSubmissionAttachment() {}
  function removeComposerQueuePanel() { clearQueueDetailCache(); composerQueuePanel = null; }
  function syncComposerQueuePanel() {}
  async function fetchQueuedMessageDetail(sessionId, token) {
    const sid = getEffectiveQueueSessionId(sessionId); if (isDisposed || !sid || !token) return null;
    try { const res = await window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "get_queued_message", token }) }); const j = await res.json(); return res.ok && j.success && j.data ? j.data : null; } catch { return null; }
  }
  activeCleanups.push(() => removeComposerQueuePanel());
  /* @pi-chunk:secondary-ui:end */
  function syncComposerToolButtons() {}
  /* @pi-chunk:secondary-ui:start */
  let activeComposerFormatTextarea = null, composerFormatTextareaCleanup = null;
  function syncComposerMarkdownFormat() {
    if (!isPluginEnabled("composer-markdown-format")) { removeComposerMarkdownFormat(); return; }
    const textarea = findComposerTextarea();
    if (!textarea || textarea.tagName !== "TEXTAREA" || textarea.closest?.('[data-pi-native-composer-host="true"]')) { removeComposerMarkdownFormat(); return; }
    if (activeComposerFormatTextarea !== textarea) { composerFormatTextareaCleanup?.(); composerFormatTextareaCleanup = null; activeComposerFormatTextarea = textarea; }
    if (composerFormatTextareaCleanup) return; const noop = () => {};
    for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) textarea.addEventListener(ev, noop, ev === "paste");
    composerFormatTextareaCleanup = () => { for (const ev of ["paste", "keydown", "input", "compositionstart", "compositionend"]) textarea.removeEventListener(ev, noop, ev === "paste"); };
  }
  function removeComposerMarkdownFormat() { composerFormatTextareaCleanup?.(); composerFormatTextareaCleanup = null; activeComposerFormatTextarea = null; }
  window.__PI_ENH_SYNC_COMPOSER_MARKDOWN_FORMAT__ = syncComposerMarkdownFormat; window.__PI_ENH_REMOVE_COMPOSER_MARKDOWN_FORMAT__ = removeComposerMarkdownFormat;
  activeCleanups.push(removeComposerMarkdownFormat);
  /* @pi-chunk:secondary-ui:end */
  function syncComposerCleanPlaceholder() {}
  function removeComposerCleanPlaceholder() {}
  window.__PI_ENH_SYNC_COMPOSER_CLEAN_PLACEHOLDER__ = syncComposerCleanPlaceholder; window.__PI_ENH_REMOVE_COMPOSER_CLEAN_PLACEHOLDER__ = removeComposerCleanPlaceholder;
  // 3.55.3 Composer Modes & Status Text
  let composerAddMenuEl = null, composerAddMenuContext = null;
  const nativeComposerModeStore = window.__PI_NATIVE_COMPOSER_MODE_STORE__ || null; composerModesStateMap = nativeComposerModeStore?.states || new Map();
  let composerModeSwitching = false, isGoalActionRunning = false, composerModeFetchToken = 0; pendingNewComposerMode = null;
  pendingComposerNavOverride = null; lastTrackedModeUrlSessionId = undefined; lastTrackedModeNativeDraftKey = undefined; syntheticUrlSessionForNewDraft = null;
  function parseExtensionStatus(data, key) {
    const statuses = data?.extensionStatuses || data?.data?.extensionStatuses; if (!statuses) return null;
    const item = Array.isArray(statuses) ? statuses.find((s) => s && (s.key === key || s.id === key)) : null;
    const text = Array.isArray(statuses) ? (item?.text ?? item?.value ?? null) : (typeof statuses === "object" ? statuses[key] ?? null : null); if (!text) return null;
    if (typeof text === "object") return text;
    try { return JSON.parse(text); } catch { return null; }
  }
  function readComposerNativeDraftKey() { return readNativeComposerDraft()?.key || null; }
  function isNewSessionWelcomeDomVisible() {
    try {
      const r = document.querySelector?.('img[data-pi-brand-logo], img[src*="apple-touch-icon"]')?.getBoundingClientRect?.();
      return Boolean(r && r.width > 0 && r.height > 0 && !(document.querySelectorAll?.('div[data-message-role], [data-entry-id]')?.length));
    } catch { return false; }
  }
  function getEffectiveComposerSessionId() {
    const urlSid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null, draftKey = readComposerNativeDraftKey();
    const urlChanged = lastTrackedModeUrlSessionId !== undefined && urlSid !== lastTrackedModeUrlSessionId;
    const draftChanged = lastTrackedModeNativeDraftKey !== undefined && draftKey !== lastTrackedModeNativeDraftKey;
    if (draftChanged && draftKey && syntheticUrlSessionForNewDraft?.whileDraftKey !== draftKey) syntheticUrlSessionForNewDraft = null;
    if (urlChanged) syntheticUrlSessionForNewDraft = (urlSid && draftKey?.startsWith("new:") && !draftChanged) ? { sessionId: urlSid, whileDraftKey: draftKey } : (!urlSid ? null : syntheticUrlSessionForNewDraft);
    lastTrackedModeUrlSessionId = urlSid; lastTrackedModeNativeDraftKey = draftKey;
    if (pendingComposerNavOverride) {
      if (Date.now() < pendingComposerNavOverride.until) {
        if (pendingComposerNavOverride.mode === "new") { if (!urlSid) { pendingComposerNavOverride = null; return null; } if (urlSid === pendingComposerNavOverride.fromUrlSessionId) return null; pendingComposerNavOverride = null; }
        else if (pendingComposerNavOverride.mode === "session") { const t = pendingComposerNavOverride.sessionId || null; if (t && urlSid === t) pendingComposerNavOverride = null; else if (t) return t; }
      } else pendingComposerNavOverride = null;
    }
    if (syntheticUrlSessionForNewDraft && draftKey === syntheticUrlSessionForNewDraft.whileDraftKey) return syntheticUrlSessionForNewDraft.sessionId;
    if (draftKey) return draftKey.startsWith("new:") ? null : draftKey; return isNewSessionWelcomeDomVisible() ? null : urlSid;
  }
  function getSessionComposerMode(sessionId) { return !sessionId ? (pendingNewComposerMode?.mode || "normal") : (composerModesStateMap.get(sessionId)?.mode || "normal"); }
  function getComposerGoalState(sessionId = getEffectiveComposerSessionId()) {
    if (typeof nativeComposerModeStore !== "undefined" && nativeComposerModeStore) return nativeComposerModeStore.getGoal(sessionId);
    const state = sessionId ? composerModesStateMap.get(sessionId) : null; const nativeGoal = state?.goalKnown === true && state?.goalIdentity;
    const goal = state?.mode === "goal" || nativeGoal ? String(state.goal || "").trim() : ""; if (!sessionId || !goal) return null;
    const paused = Boolean(state.paused), pausePending = Boolean(state.pausePending);
    const nativeStatus = nativeGoal && ["active", "paused", "idle", "blocked", "usageLimited", "budgetLimited", "complete"].includes(state.goalStatus) ? state.goalStatus : null;
    const statusKey = nativeStatus || (pausePending ? "pending" : paused ? "paused" : "active");
    const action = nativeStatus ? (nativeStatus === "paused" ? "resume" : ["active", "blocked", "usageLimited", "budgetLimited"].includes(nativeStatus) ? "pause" : null) : (paused || pausePending ? "resume" : "pause");
    return { sessionId, mode: "goal", goal: String(state.goal), paused, pausePending, goalElapsedMs: typeof state.goalElapsedMs === "number" ? state.goalElapsedMs : null, goalActiveSinceMs: typeof state.goalActiveSinceMs === "number" ? state.goalActiveSinceMs : null, statusKey, action };
  }
  function dispatchComposerModeChange(sessionId = getEffectiveComposerSessionId()) {
    try { window.dispatchEvent(new CustomEvent("pi-enh-composer-mode-change", { detail: { sessionId: sessionId || null, mode: getSessionComposerMode(sessionId), goal: getComposerGoalState(sessionId) } })); } catch {}
  }
  /* @pi-chunk:secondary-ui:start */
  const SVG_GOAL_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><use href="/icons/composer-mode-icons.svg#goal"></use></svg>`;
  const SVG_PLAN_ICON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false"><use href="/icons/composer-mode-icons.svg#plan"></use></svg>`;
  function closeComposerAddMenu() { composerAddMenuEl = null; composerAddMenuContext = null; }
  function positionComposerAddMenu() {}
  function openComposerAddMenu(card) {
    if (!card || !document?.createElement) return;
    const goalItem = document.createElement("button"), planItem = document.createElement("button");
    goalItem.title = "设置要持续追求的目标"; goalItem.innerHTML = SVG_GOAL_ICON;
    planItem.title = "开启计划模式；快捷键 Shift+Tab"; planItem.innerHTML = SVG_PLAN_ICON;
    composerAddMenuEl = card;
  }
  /* @pi-chunk:secondary-ui:end */
  async function requestSwitchComposerMode(targetMode, targetSessionId) {
    if (!["normal", "plan", "goal"].includes(targetMode)) return false; findComposerTextarea()?.focus();
    const sessionId = targetSessionId || getEffectiveComposerSessionId();
    if (!sessionId) { pendingNewComposerMode = targetMode === "normal" ? null : { mode: targetMode, project: getCurrentProjectStatusKey() }; syncComposerModes(); findComposerTextarea()?.focus(); return true; }
    if (composerModeSwitching) return false; composerModeSwitching = true;
    const modeStore = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore; const modeWrite = modeStore?.beginWrite(sessionId);
    let refreshMode = Boolean(modeWrite);
    try {
      composerModeFetchToken++;
      const res = await window.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "set_composer_mode", mode: targetMode }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.success !== true) { showToast(data?.error || "模式切换失败，请检查网络后重试", null, 3000); return false; }
      const parsed = parseExtensionStatus(data, "composer-modes"), realMode = parsed?.mode;
      if (parsed?.version !== 1 || data?.success === false || realMode !== targetMode) { showToast(`模式切换未生效（当前仍为 ${realMode}），可能状态忙碌或参数受限`, null, 3000); return false; }
      composerModeFetchToken++;
      const updated = { ...parsed, mode: realMode, goal: parsed?.goal, goalKnown: parsed?.goalKnown, goalIdentity: parsed?.goalIdentity, goalStatus: parsed?.goalStatus, pausePending: Boolean(parsed?.pausePending), paused: Boolean(parsed?.paused) };
      if (typeof parsed?.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
      if (typeof parsed?.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
      if (modeStore && modeWrite) refreshMode = !modeStore.finishWrite(modeWrite, updated); else composerModesStateMap.set(sessionId, updated);
      syncComposerModes(); syncComposerGoalBar(); return true;
    } catch { showToast("切换模式发生异常，请检查网络", null, 3000); return false; }
    finally {
      if (modeStore && modeWrite) modeStore.cancelWrite(modeWrite); composerModeSwitching = false;
      if (refreshMode) modeStore.whenWritesSettled(sessionId, () => { if (getEffectiveComposerSessionId() === sessionId) void querySessionModeState(sessionId); });
    }
  }
  async function querySessionModeState(sessionId) {
    if (!sessionId) return; const token = ++composerModeFetchToken;
    const store = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore; const modeRead = store?.beginRead(sessionId);
    try {
      const res = await window.fetch(`/api/agent/${encodeURIComponent(sessionId)}`, { method: "GET", cache: "no-store", ...(store ? { headers: { "X-Pi-Native-State": "1" } } : {}) });
      if ((!store && token !== composerModeFetchToken) || getEffectiveComposerSessionId() !== sessionId || !res.ok) return; const data = await res.json().catch(() => null);
      if ((!store && token !== composerModeFetchToken) || getEffectiveComposerSessionId() !== sessionId) return; if (data && data.running === false && !data.state) return;
      const stateObj = data?.state || (data && typeof data === "object" && "extensionStatuses" in data ? data : null);
      const parsed = parseExtensionStatus(stateObj || data, "composer-modes");
      if (parsed?.mode) {
        const updated = { ...parsed, mode: parsed.mode, goal: parsed.goal, goalKnown: parsed.goalKnown, goalIdentity: parsed.goalIdentity, goalStatus: parsed.goalStatus, pausePending: Boolean(parsed.pausePending), paused: Boolean(parsed.paused) };
        if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
        if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs;
        if (store && modeRead) { if (!store.commitRead(modeRead, updated)) return; }
        else composerModesStateMap.set(sessionId, updated); syncComposerModes(); syncComposerGoalBar();
      } else if (!store && stateObj && Array.isArray(stateObj.extensionStatuses)) {
        composerModesStateMap.set(sessionId, { mode: "normal" }); syncComposerModes(); syncComposerGoalBar();
      }
    } catch {}
  }
  // ==========================================
  /* @pi-chunk:secondary-ui:start */
  const ALLOWED_COMPOSER_MODE_KEYS = new Set(["version","mode","goal","toolsBeforePlan","pausePending","paused","goalElapsedMs","goalActiveSinceMs"]);
  const composerModesTextNodeMap = new Map(), composerModesAttrMap = new Map();
  function extractTopLevelJsonBlocks(text) {
    if (!text || typeof text !== "string") return []; const blocks = []; let inString = false, escape = false, depth = 0, startIndex = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) { if (escape) escape = false; else if (ch === "\\") escape = true; else if (ch === '"') inString = false; continue; }
      if (ch === '"') { inString = true; continue; }
      if (ch === "{") { if (depth === 0) startIndex = i; depth++; }
      else if (ch === "}" && depth > 0 && --depth === 0 && startIndex !== -1) { blocks.push({ start: startIndex, end: i + 1, raw: text.slice(startIndex, i + 1) }); startIndex = -1; }
    }
    return blocks;
  }
  function sanitizeGoalInlineText(text) {
    if (!text || typeof text !== "string") return "";
    return text.trim().replace(/\\n/g, "\n").replace(/^[ \t]*>[ \t]*/gm, "").replace(/^[ \t]*&gt;[ \t]*/gm, "").replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*]+)\*/g, "$1").replace(/__([^_]+)__/g, "$1").replace(/_([^_]+)_/g, "$1").replace(/~~([^~]+)~~/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/\r?\n+/g, " ").replace(/[ \t]+(?:>|&gt;)[ \t]*/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  function cleanupStatusText(text) {
    return !text || typeof text !== "string" ? "" : text.trim().replace(/([|·•,])\s*(?:[|·•,]\s*)+/g, "$1 ").replace(/^[\s|·•,]+/, "").replace(/[\s|·•,]+$/, "").replace(/\s{2,}/g, " ").trim();
  }
  function formatComposerModesStatusText(rawText, options = {}) {
    if (!rawText || typeof rawText !== "string") return ""; const blocks = extractTopLevelJsonBlocks(rawText);
    if (!blocks.length) return rawText; let matched = false, result = rawText;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]; let p = null; try { p = JSON.parse(b.raw); } catch { continue; }
      if (!p || typeof p !== "object" || Array.isArray(p) || p.version !== 1 || !["normal","plan","goal"].includes(p.mode) || Object.keys(p).some((k) => !ALLOWED_COMPOSER_MODE_KEYS.has(k))) continue;
      matched = true;
      const rep = (options.hideAll || options.stripForBadge) ? "" : p.mode === "normal" ? (options.normalLabel ?? "") : p.mode === "plan" ? (options.planLabel ?? "计划模式") : (p.goal && typeof p.goal === "string" && p.goal.trim() ? (options.goalPrefix ? `${options.goalPrefix}${sanitizeGoalInlineText(p.goal)}` : `目标: ${sanitizeGoalInlineText(p.goal)}`) : (options.goalLabel ?? "目标模式"));
      result = result.slice(0, b.start) + rep + result.slice(b.end);
    }
    return matched ? cleanupStatusText(result) : rawText;
  }
  function clearGoalTimer() {}
  function removeComposerGoalBar() { dispatchComposerModeChange(); }
  async function handleComposerGoalAction(action, targetSessionId) {
    if (isGoalActionRunning) return false;
    const sid = targetSessionId || (typeof getEffectiveComposerSessionId === "function" ? getEffectiveComposerSessionId() : getCurrentSessionId()); if (!sid) return false;
    const nativeState = composerModesStateMap.get(sid); const store = typeof nativeComposerModeStore === "undefined" ? null : nativeComposerModeStore;
    if (typeof nativeState?.goalKnown === "boolean") {
      const id = nativeState.goalIdentity, norm = action === "remove" || action === "clear" ? "delete" : action;
      if (nativeState.goalKnown !== true || !id || !["pause","resume","delete"].includes(norm) || !id.objective || id.objective !== String(nativeState.goal || "").trim() || id.createdAt == null || !nativeState.goalStatus) { showToast("目标状态尚未确认，请刷新后重试", null, 3000); return false; }
      isGoalActionRunning = true; composerModeFetchToken++; const write = store?.beginWrite(sid); let refresh = Boolean(write);
      try {
        const res = await window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: "composer_goal_action", action: norm, expected: { ...id, goalStatus: nativeState.goalStatus } }) });
        const data = await res.json().catch(() => null), parsed = parseExtensionStatus(data, "composer-modes"), exp = norm === "pause" ? "paused" : "active";
        const ok = parsed?.version === 1 && parsed.goalKnown === true && (norm === "delete" ? !parsed.goal && !parsed.goalIdentity : parsed.goalIdentity?.objective === id.objective && parsed.goalIdentity?.createdAt === id.createdAt && parsed.goalStatus === exp);
        if (!res.ok || data?.success !== true || !ok) { showToast(data?.error || "目标操作尚未确认，请刷新状态", null, 3000); return false; }
        composerModeFetchToken++; if (store && write) refresh = !store.finishWrite(write, parsed); else composerModesStateMap.set(sid, { ...parsed });
        syncComposerModes(); syncComposerGoalBar(); syncComposerModesBottomStatus(); if (norm === "delete") showToast("已删除当前目标", null, 2000);
        return true;
      } catch { showToast("目标操作结果未知，请刷新状态后确认", null, 3000); return false; }
      finally { if (store && write) store.cancelWrite(write); isGoalActionRunning = false; if (refresh) store.whenWritesSettled(sid, () => { if (getEffectiveComposerSessionId() === sid) void querySessionModeState(sid); }); }
    }
    if (action === "delete" || action === "clear" || action === "remove") {
      isGoalActionRunning = true;
      try { const ok = await requestSwitchComposerMode("normal", sid); if (ok) showToast("已删除当前目标", null, 2000); return ok; } catch { return false; } finally { isGoalActionRunning = false; }
    }
    isGoalActionRunning = true; let write = null, refresh = false;
    try {
      const post = (body) => window.fetch(`/api/agent/${encodeURIComponent(sid)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const cmdRes = await post({ type: "get_commands" }), cmdData = cmdRes.ok ? await cmdRes.json().catch(() => null) : null, cmds = cmdData?.data?.commands || cmdData?.commands || [];
      if (!cmdRes.ok || cmdData?.success === false || !Array.isArray(cmds) || !cmds.some((c) => c?.name === "composer-goal" || c?.name === "/composer-goal")) { showToast("目标控制命令不可用或获取失败，已拒绝发送", null, 3000); return false; }
      write = store?.beginWrite(sid); refresh = Boolean(write);
      const pRes = await post({ type: "prompt", message: `/composer-goal ${action}` }), pData = pRes.ok ? await pRes.json().catch(() => null) : null;
      if (!pRes.ok || pData?.success === false) { showToast("目标控制请求失败，请稍后重试", null, 2500); return false; }
      const sRes = await post({ type: "get_state" }), sData = sRes.ok ? await sRes.json().catch(() => null) : null, parsed = parseExtensionStatus(sData, "composer-modes");
      if (!sRes.ok || !parsed || parsed.version !== 1 || parsed.mode !== "goal" || sData?.success === false) { showToast("回读状态异常或目标模式已改变，操作未确认", null, 3000); return false; }
      const newPending = Boolean(parsed.pausePending), newPaused = Boolean(parsed.paused);
      if ((action === "pause" && !newPending && !newPaused) || (action === "resume" && (newPending || newPaused))) { showToast("目标状态变更未生效，请重试", null, 3000); return false; }
      const prev = composerModesStateMap.get(sid) || {}, updated = { ...prev, ...parsed, mode: parsed.mode || "goal", goal: parsed.goal || prev.goal, pausePending: newPending, paused: newPaused };
      if (typeof parsed.goalElapsedMs === "number") updated.goalElapsedMs = parsed.goalElapsedMs;
      if (typeof parsed.goalActiveSinceMs === "number") updated.goalActiveSinceMs = parsed.goalActiveSinceMs; else delete updated.goalActiveSinceMs;
      if (store && write) refresh = !store.finishWrite(write, updated); else composerModesStateMap.set(sid, updated); syncComposerGoalBar(); syncComposerModesBottomStatus();
      return true;
    } catch { showToast("操作发生异常，请检查网络", null, 3000); return false; }
    finally { if (store && write) store.cancelWrite(write); isGoalActionRunning = false; if (refresh) store.whenWritesSettled(sid, () => { if (getEffectiveComposerSessionId() === sid) void querySessionModeState(sid); }); }
  }
  function ensureGoalDeleteButton() {}
  function syncComposerGoalBar() { dispatchComposerModeChange(); }
  let isCleaningComposerModesStatus = false;
  function syncComposerModesBottomStatus() {
    if (!isPluginEnabled("composer-modes")) { restoreComposerModesBottomStatus(); return; }
    if (isCleaningComposerModesStatus) return; isCleaningComposerModesStatus = true;
    try {
      ensureComposerModesStatusObserver(); const lines = document.querySelectorAll('.extension-status-line[role="status"], .extension-status-line');
      const roots = lines.length > 0 ? Array.from(lines) : Array.from(document.querySelectorAll('.extension-status-text'));
      for (const root of roots) {
        if (!root.isConnected || root.closest?.('[data-pi-native-composer-status-owner="true"]')) continue;
        const walker = typeof document.createTreeWalker === "function" ? document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null) : null;
        if (walker) {
          let node;
          while ((node = walker.nextNode())) {
            const val = node.nodeValue || ""; if (!val.trim()) continue; const formatted = formatComposerModesStatusText(val, { hideAll: true });
            if (formatted !== val) { composerModesTextNodeMap.set(node, { raw: val, formatted }); node.nodeValue = formatted; }
          }
        }
        for (const el of [root, ...(typeof root.querySelectorAll === "function" ? Array.from(root.querySelectorAll("[title], [aria-label]")) : [])]) {
          if (!el.isConnected) continue; let map = composerModesAttrMap.get(el);
          for (const attr of ["title", "aria-label"]) {
            if (!el.hasAttribute(attr)) continue; const raw = el.getAttribute(attr) || "", formatted = formatComposerModesStatusText(raw);
            if (formatted !== raw) { if (!map) { map = new Map(); composerModesAttrMap.set(el, map); } map.set(attr, { raw, formatted }); el.setAttribute(attr, formatted); }
          }
        }
      }
    } finally { isCleaningComposerModesStatus = false; }
  }
  function restoreComposerModesBottomStatus() {
    for (const [node, rec] of composerModesTextNodeMap) if (node.isConnected && !node.parentElement?.closest?.('[data-pi-native-composer-status-owner="true"]') && node.nodeValue === rec.formatted) node.nodeValue = rec.raw;
    composerModesTextNodeMap.clear();
    for (const [el, attrMap] of composerModesAttrMap) if (el.isConnected && !el.closest?.('[data-pi-native-composer-status-owner="true"]')) for (const [attr, rec] of attrMap) if (el.getAttribute(attr) === rec.formatted) el.setAttribute(attr, rec.raw);
    composerModesAttrMap.clear();
  }
  function ensureComposerModesStatusObserver() {}
  /* @pi-chunk:secondary-ui:end */
  const COMPOSER_MODES_STYLE_ID = "pi-enh-composer-modes-style";
  function unbindComposerModesEvents() {}
  function syncComposerModes() {
    if (!isPluginEnabled("composer-modes")) { handleComposerModesDisabled(); return; }
    document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
    dispatchComposerModeChange();
  }
  addManagedListener(window, "pi-native-composer-preferences-change", syncComposerModes);
  async function requestExitModeWithVerification(sessionId) {
    if (!sessionId || sessionId !== getEffectiveComposerSessionId()) return false;
    const confirmed = await requestSwitchComposerMode("normal", sessionId);
    if (confirmed) {
      document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
      showToast("已成功退出模式并恢复常规权限", null, 2500);
    }
    return confirmed;
  }
  function removeComposerModes(options = {}) {
    document.documentElement?.removeAttribute?.("data-pi-composer-modes-active");
    closeComposerAddMenu(); const textarea = findComposerTextarea();
    unbindComposerModesEvents(); restoreComposerModesBottomStatus(); removeComposerGoalBar();
    const sid = getEffectiveComposerSessionId(), mode = getSessionComposerMode(sid);
    const nativeComposer = textarea?.closest?.('[data-pi-native-composer-host="true"]');
    if ((mode === "plan" || mode === "goal") && sid && !options.forceCleanNotice && !nativeComposer) {
      const card = textarea?.closest?.(".pi-enh-cursor-composer") || textarea?.closest?.("[data-pi-native-composer-host]");
      if (card && !card.querySelector(".pi-enh-composer-modes-disabled-notice")) {
        const notice = document.createElement("div"), modeText = mode === "plan" ? "只读计划模式" : "目标模式";
        notice.className = "pi-enh-composer-modes-disabled-notice";
        notice.innerHTML = `<span>后台仍处于${modeText}${mode === "plan" ? "（只读）" : ""}，界面增强已关闭</span><button type="button">退出${mode === "plan" ? "只读计划" : "目标"}模式</button>`;
        notice.querySelector("button")?.addEventListener("click", () => { void requestExitModeWithVerification(sid); });
        card.insertBefore(notice, card.firstChild);
      }
    } else {
      document.querySelectorAll(".pi-enh-composer-modes-disabled-notice").forEach((el) => { try { el.remove(); } catch {} });
    }
    if (!document.querySelector(".pi-enh-composer-modes-disabled-notice")) {
      try { document.getElementById(COMPOSER_MODES_STYLE_ID)?.remove(); } catch {}
    }
    if (!options.preserveBackgroundNotice && !options.preserveState) { composerModesStateMap.clear(); pendingNewComposerMode = null; }
    dispatchComposerModeChange(sid);
  }
  function handleComposerModesDisabled() { pendingNewComposerMode = null; removeComposerModes({ preserveBackgroundNotice: true }); }
  activeCleanups.push(() => removeComposerModes({ forceCleanNotice: true }));
  window.__PI_ENH_GET_COMPOSER_MODE__ = getSessionComposerMode; window.__PI_ENH_GET_COMPOSER_GOAL_STATE__ = getComposerGoalState;
  window.__PI_ENH_GET_EFFECTIVE_COMPOSER_SESSION_ID__ = getEffectiveComposerSessionId; window.__PI_ENH_HANDLE_COMPOSER_GOAL_ACTION__ = handleComposerGoalAction;
  window.__PI_ENH_SYNC_COMPOSER_MODES__ = syncComposerModes; window.__PI_ENH_REMOVE_COMPOSER_MODES__ = removeComposerModes;
  window.__PI_ENH_SWITCH_COMPOSER_MODE__ = requestSwitchComposerMode; window.__PI_ENH_QUERY_COMPOSER_MODE_STATE__ = querySessionModeState;
  window.__PI_ENH_EXIT_DISABLED_COMPOSER_MODE__ = requestExitModeWithVerification; window.__PI_ENH_REQUEST_EXIT_COMPOSER_MODE__ = requestExitModeWithVerification;
  window.__PI_ENH_OPEN_COMPOSER_ADD_MENU__ = (target) => {
    if (!isPluginEnabled("composer-modes") || target?.closest?.('[data-pi-native-composer-host="true"]')) return false;
    const card = target?.closest?.(".pi-enh-cursor-composer"); if (!card) return false;
    if (composerAddMenuEl) { closeComposerAddMenu(); return true; }
    openComposerAddMenu(card, target); return Boolean(composerAddMenuEl);
  }; window.__PI_ENH_IS_COMPOSER_ADD_MENU_OPEN__ = () => Boolean(composerAddMenuEl);
  window.__PI_ENH_PARSE_COMPOSER_MODES_STATUS_TEXT__ = formatComposerModesStatusText; window.__PI_ENH_FORMAT_COMPOSER_MODES_STATUS_TEXT__ = formatComposerModesStatusText;
  window.__PI_ENH_SYNC_COMPOSER_MODES_BOTTOM_STATUS__ = syncComposerModesBottomStatus; window.__PI_ENH_RESTORE_COMPOSER_MODES_BOTTOM_STATUS__ = restoreComposerModesBottomStatus;
  window.__PI_ENH_COMPOSER_MODES_STATE_MAP__ = composerModesStateMap; window.__PI_ENH_COMPOSER_MODES_TEXT_NODE_MAP__ = composerModesTextNodeMap;
  window.__PI_ENH_COMPOSER_MODES_ATTR_MAP__ = composerModesAttrMap;
  // 3.55.4 At-Mention & 3.56 Image Preview & 3.6 Mobile / PWA / Search / Focus
  function closeAtMentionMenu() {}
  function getActiveAtMentionMenu() { return null; }
  function moveActiveAtMentionItem() {}
  function applyActiveAtMentionItem() { return false; }
  function syncAtMentionPluginsFeature() {}
  function syncAtMentionPluginsPluginState(enabled) { try { window.dispatchEvent(new CustomEvent("pi:at-mention-plugins-preferences-change", { detail: { enabled: Boolean(enabled) } })); } catch {} }
  /* @pi-chunk:secondary-ui:start */
  const IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT = "pi:image-dblclick-preview-preferences-change"; let lastImageDblClickPreviewPreference = null;
  function announceImageDblClickPreviewPreference(enabled) {
    const next = Boolean(enabled); if (lastImageDblClickPreviewPreference === next) return; lastImageDblClickPreviewPreference = next;
    try { window.dispatchEvent(new CustomEvent(IMAGE_DBLCLICK_PREVIEW_PREFERENCES_EVENT, { detail: { enabled: next } })); } catch {}
  }
  function isNativeFilePanelImagePreviewTarget(target) { return Boolean(target?.closest?.('button[data-pi-native-file-image-preview="true"]')); }
  function isNativeHistoryImagePreviewTarget(target) { return Boolean(target?.closest?.('button[data-pi-native-history-image="true"]') && isHistoryMessageImageTarget(target)); }
  function isHistoryMessageImageTarget(target) { return Boolean(target?.closest?.("[data-message-role], .chat-message, [data-message-id]")); }
  function isEligibleDblClickImage(el) {
    if (!el || el.tagName?.toLowerCase() !== "img" || isComposerAttachmentImage(el) || el.closest?.("dialog, pre, code")) return false;
    const nw = el.naturalWidth || el.width || 0, nh = el.naturalHeight || el.height || 0, cw = el.clientWidth || 0, ch = el.clientHeight || 0;
    if ((nw > 0 && nw <= 24 && nh > 0 && nh <= 24) || (cw > 0 && cw <= 24 && ch > 0 && ch <= 24)) return false;
    const src = el.currentSrc || el.src || el.getAttribute?.("src") || "";
    return Boolean(src && !(src.startsWith("data:image/svg+xml") && src.length < 100) && !el.hasAttribute?.("data-no-zoom") && !el.hasAttribute?.("data-pi-enh-no-zoom"));
  }
  function collectGalleryImages(target) {
    const toItems = (imgs) => ({ items: imgs.map((img, i) => ({ src: img.currentSrc || img.src || img.getAttribute("src") || "", alt: img.alt || img.getAttribute("alt") || `第 ${i + 1} 张图片`, domElement: img })), initialIndex: imgs.indexOf(target) });
    for (const sel of ["#file-panel, .right-panel-container, [data-panel='file']", "[data-message-role], .chat-message, [data-message-id]"]) {
      const box = target.closest?.(sel), imgs = box ? Array.from(box.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
      if (imgs.length > 0 && imgs.includes(target)) return toItems(imgs);
    }
    const chat = target.closest?.(".chat-container, [data-chat-scroll-container], main, .chat-column");
    const chatImgs = chat ? Array.from(chat.querySelectorAll("img")).filter(isEligibleDblClickImage) : [];
    if (chatImgs.length > 1 && chatImgs.includes(target)) return toItems(chatImgs);
    return { items: [{ src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览", domElement: target }], initialIndex: 0 };
  }
  function handleImageDblClick(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget); if (!isEligibleDblClickImage(target) || isHistoryMessageImageTarget(target)) return;
    event.preventDefault?.(); event.stopPropagation?.();
    const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex] || { src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览" };
    openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, dblClickPreview: true });
  }
  function openNativeHistoryImage(target) {
    if (!isPluginEnabled("image-dblclick-preview") || !isEligibleDblClickImage(target) || !isHistoryMessageImageTarget(target)) return false;
    const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex]; if (!cur?.src) return false;
    openComposerImageZoomModal(cur.src, cur.alt, null, gallery, { autoEdit: false, allowAddToConversation: true, dblClickPreview: true }); return true;
  }
  function handleImageClick(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget); if (!isEligibleDblClickImage(target)) return;
    if (btn?.getAttribute("data-pi-native-history-image") === "true" && isHistoryMessageImageTarget(target)) return;
    const inFile = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']")), inHistory = !inFile && isHistoryMessageImageTarget(target);
    if (inFile || inHistory) {
      event.preventDefault?.(); event.stopPropagation?.();
      const gallery = collectGalleryImages(target), cur = gallery.items[gallery.initialIndex] || { src: target.currentSrc || target.src || target.getAttribute?.("src") || "", alt: target.alt || target.getAttribute?.("alt") || "图片预览" };
      openComposerImageZoomModal(cur.src, cur.alt, null, gallery, inHistory ? { autoEdit: false, allowAddToConversation: true, dblClickPreview: true } : { autoEdit: false, dblClickPreview: true });
      return;
    }
    if (isNativeImagePreviewTrigger(target.parentElement)) { event.preventDefault?.(); event.stopPropagation?.(); }
  }
  function handleImageMouseOver(event) {
    if (!isPluginEnabled("image-dblclick-preview")) return; const rawTarget = event.target;
    if (!rawTarget || isNativeFilePanelImagePreviewTarget(rawTarget) || isNativeHistoryImagePreviewTarget(rawTarget)) return;
    const btn = rawTarget.closest?.("button"); if (btn && !isNativeImagePreviewTrigger(btn)) return;
    const target = unwrapNativeImagePreviewTarget(rawTarget);
    if (isEligibleDblClickImage(target)) {
      target.classList?.add("pi-enh-dblclick-zoomable");
      const inPanel = Boolean(target.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
      const hint = isHistoryMessageImageTarget(target) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
      if (!target.hasAttribute || !target.hasAttribute("title") || target.getAttribute("title") === "" || target.getAttribute("title").includes("全屏预览")) target.setAttribute?.("title", hint);
    }
  }
  function syncImageDblClickPreview() {
    const enabled = isPluginEnabled("image-dblclick-preview"); announceImageDblClickPreviewPreference(enabled); if (!enabled) return;
    for (const img of document.querySelectorAll?.("img") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      if (isEligibleDblClickImage(img)) {
        img.classList?.add("pi-enh-dblclick-zoomable");
        const inPanel = Boolean(img.closest?.("#file-panel, .right-panel-container, [data-panel='file']"));
        const hint = isHistoryMessageImageTarget(img) ? "单击全屏预览" : inPanel ? "点击全屏预览" : "双击全屏预览";
        if (!img.hasAttribute || !img.hasAttribute("title") || img.getAttribute("title") === "" || img.getAttribute("title").includes("全屏预览")) img.setAttribute?.("title", hint);
      }
    }
  }
  function removeImageDblClickPreview() {
    announceImageDblClickPreviewPreference(isPluginEnabled("image-dblclick-preview"));
    if (activeZoomDialog && activeZoomDialog.__isDblClickPreview) closeComposerImageZoomModal();
    for (const img of document.querySelectorAll?.(".pi-enh-dblclick-zoomable") || []) {
      if (isNativeFilePanelImagePreviewTarget(img) || isNativeHistoryImagePreviewTarget(img)) continue;
      img.classList?.remove("pi-enh-dblclick-zoomable");
      if (img.getAttribute && img.getAttribute("title")?.includes("全屏预览")) img.removeAttribute("title");
    }
  }
  addManagedListener(document, "click", handleImageClick, true); addManagedListener(document, "dblclick", handleImageDblClick, true); addManagedListener(document, "mouseover", handleImageMouseOver, true);
  window.__PI_ENH_IS_DBLCLICK_IMAGE__ = isEligibleDblClickImage; window.__PI_ENH_HANDLE_IMAGE_DBLCLICK__ = handleImageDblClick;
  window.__PI_ENH_OPEN_HISTORY_IMAGE__ = openNativeHistoryImage; window.__PI_ENH_SYNC_IMAGE_DBLCLICK_PREVIEW__ = syncImageDblClickPreview;
  window.__PI_ENH_REMOVE_IMAGE_DBLCLICK_PREVIEW__ = removeImageDblClickPreview;
  function closeFilePanel() { return window.__PI_WEB_NATIVE_PANELS__?.close() ?? false; }
  /* @pi-chunk:secondary-ui:end */
  function isMobileEnvironment() {
    try {
      if (typeof window !== "undefined" && typeof window.__PI_ENH_FORCE_MOBILE__ === "boolean") return window.__PI_ENH_FORCE_MOBILE__;
      if (typeof window !== "undefined") {
        let mode = typeof getPluginSetting === "function" ? getPluginSetting("mobile-enter-newline", "environmentMode") : null;
        if (!mode) { try { mode = JSON.parse(localStorage.getItem("pi-enh-settings-v1") || "{}").settings?.["mobile-enter-newline"]?.environmentMode || null; } catch {} }
        if (mode === "desktop") return false; if (mode === "mobile") return true;
      }
      const uaData = navigator?.userAgentData;
      if (uaData && typeof uaData.mobile === "boolean") { if (uaData.mobile) return true; if (typeof uaData.platform === "string" && ["Windows","macOS","Linux","Chrome OS","Chromium OS"].includes(uaData.platform)) return false; }
      const ua = navigator?.userAgent || ""; if (/Android.*Mobile|iPhone|iPod|Windows Phone|BlackBerry|IEMobile|Opera Mini/i.test(ua)) return true;
      if (/Windows NT|Macintosh|X11|CrOS/i.test(ua) && !/Mobile|Android|iPhone|iPad/i.test(ua)) return false; if (/iPad|Android/i.test(ua)) return true;
      return Boolean(window.matchMedia?.("(pointer: coarse)")?.matches && !window.matchMedia?.("(any-pointer: fine)")?.matches && (navigator?.maxTouchPoints || 0) > 0 && window.innerWidth <= 900);
    } catch { return false; }
  }
  window.__PI_ENH_IS_MOBILE_ENV__ = isMobileEnvironment;
  function getSessionSidebarElement() { return document.querySelector('.sidebar-container, [data-sidebar], aside'); }
  function isMobileDrawerMode() { return window.innerWidth <= 640; }
  function isSessionSidebarOpen() { return window.__PI_WEB_NATIVE_PANELS__?.isSidebarOpen() === true; }
  function closeSessionSidebar() { return window.__PI_WEB_NATIVE_PANELS__?.closeSidebar() ?? false; }
  function isPwaStandaloneMode() { return typeof window !== "undefined" && Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator?.standalone === true || new URLSearchParams(window.location.search).get("pwa") === "1"); }
  function syncPwaStandaloneState() {
    if (typeof document === "undefined" || !document.documentElement) return; const standalone = isPwaStandaloneMode();
    document.documentElement.classList.toggle("pi-pwa-standalone", standalone);
    if (document.body) { if (standalone) document.body.setAttribute("data-pwa", "standalone"); else document.body.removeAttribute("data-pwa"); }
  }
  function handleBackNavigationGuard() {
    if (activeZoomDialog?.open) { closeComposerImageZoomModal(); return; }
    if (typeof closeEnhancementsModal === "function" && document.getElementById("pi-enh-modal-backdrop")) { closeEnhancementsModal(); return; }
    if (isMobileDrawerMode() && isSessionSidebarOpen()) closeSessionSidebar();
  }
  if (typeof window !== "undefined") { syncPwaStandaloneState(); addManagedListener(window, "popstate", handleBackNavigationGuard); addManagedListener(window, "pi:mobile-drawer-opened", () => { try { window.history.pushState({ piEnhGuard: "drawer", ts: Date.now() }, ""); } catch {} }); }
  function getSessionSearchButton() { return document.querySelector('.sidebar-container button[title*="搜索会话"], .sidebar-container button[aria-label*="搜索会话"], .sidebar-container button[title*="Search sessions"], .sidebar-container button[aria-label*="Search sessions"]'); }
  function getSessionSearchInput() { return document.getElementById("session-search-input") || document.querySelector('.sidebar-container input[placeholder*="搜索"], .sidebar-container input[placeholder*="Search"]'); }
  function isSessionSearchOpen() { const input = getSessionSearchInput(); return Boolean(input && input.offsetParent !== null); }
  function toggleSessionSearch() { return isPluginEnabled("session-search-shortcut") && typeof window.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__ === "function" ? Boolean(window.__PI_ENH_NATIVE_TOGGLE_SESSION_SEARCH__()) : false; }
  function handleSearchShortcutKeydown(e) {
    if (!isPluginEnabled("session-search-shortcut")) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || String(e.key || "").toLowerCase() !== "f" || isMobileEnvironment()) return;
    if (document.querySelector('dialog[open], .settings-modal, .pi-enh-modal-backdrop, [role="dialog"]')) return;
    if (document.activeElement?.closest?.(".xterm, .terminal-panel, [data-terminal], .file-viewer, [data-file-viewer]")) return;
    e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation?.(); toggleSessionSearch();
  }
  addManagedListener(document, "keydown", handleSearchShortcutKeydown, true); window.__PI_ENH_TOGGLE_SESSION_SEARCH__ = toggleSessionSearch;
  function findActiveComposerEditable() { const ta = findComposerTextarea(); return ta?.isConnected ? ta : null; }
  function focusComposerEditable({ force = false } = {}) {
    const native = readNativeComposerDraft(); if (typeof native?.handle?.focusEditable === "function") return native.handle.focusEditable();
    if (isMobileEnvironment()) return false; const el = findActiveComposerEditable();
    if (!el || window.getComputedStyle(el).display === "none") return false; const active = document.activeElement;
    if (!force && active && active !== document.body && active !== el && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable) && !active.closest("[data-pi-native-composer-host]")) return false;
    try { el.focus({ preventScroll: true }); const len = el.value ? el.value.length : 0; el.setSelectionRange(len, len); return document.activeElement === el; } catch { return false; }
  }
  function triggerNewSessionComposerFocus() { if (isMobileEnvironment()) return; let f = 0; const p = () => { if (focusComposerEditable({ force: true }) || ++f >= 15 || isDisposed) return; requestAnimationFrame(p); }; requestAnimationFrame(p); }
  function isNewSessionButton(target) {
    const btn = target?.closest?.("button, a, [role='button']"); if (!btn) return false;
    const t = String(btn.getAttribute("title") || btn.getAttribute("aria-label") || "").trim();
    return /新建会话|New session/i.test(t) || (/^(?:\+\s*)?(?:新建|New)$/i.test(String(btn.textContent || "").trim()) && Boolean(btn.closest(".sidebar-container, aside")));
  }
  addManagedListener(document, "click", (e) => { if (isNewSessionButton(e.target)) triggerNewSessionComposerFocus(); }, true);
  addManagedListener(document, "keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === "n" || e.key === "N")) triggerNewSessionComposerFocus(); }, true);
  window.__PI_ENH_FOCUS_COMPOSER__ = focusComposerEditable;
  /* @pi-chunk:secondary-ui:start */
  isSessionBatchMode = false; selectedSessionBatchIds = selectedSessionBatchIds || new Set();
  const batchRangeState = { anchorId: null, snapshot: new Set(), targetChecked: null }; let batchDeleteInFlight = false;
  function getAllActiveSessionIds() {
    const groups = Array.isArray(latestKnownSessionGroups) ? latestKnownSessionGroups : []; const ids = new Set();
    for (const g of groups) { if (g?.root?.id) ids.add(g.root.id); }
    for (const el of document.querySelectorAll(".pi-enh-session-row-host[data-pi-enh-session-id]")) {
      const sid = el.getAttribute("data-pi-enh-session-id"); if (sid) ids.add(sid);
    }
    return Array.from(ids);
  }
  let lastNativeBatchSnapshot = "";
  function notifyNativeSessionBatchState() {
    const signature = JSON.stringify([isSessionBatchMode, batchDeleteInFlight, Array.from(selectedSessionBatchIds)]);
    if (signature === lastNativeBatchSnapshot) return;
    lastNativeBatchSnapshot = signature;
    window.dispatchEvent(new CustomEvent("pi-web:session-batch-change"));
  }
  function computeBatchRangeSelection(snapshot, orderedIds, anchorId, currentId, targetChecked) {
    const result = new Set();
    if (snapshot && typeof snapshot[Symbol.iterator] === "function") { for (const id of snapshot) result.add(id); }
    if (!Array.isArray(orderedIds)) return result; const anchorIndex = orderedIds.indexOf(anchorId);
    const currentIndex = orderedIds.indexOf(currentId); if (anchorIndex < 0 || currentIndex < 0) return result;
    const first = Math.min(anchorIndex, currentIndex); const last = Math.max(anchorIndex, currentIndex);
    for (let index = first; index <= last; index++) {
      if (targetChecked) result.add(orderedIds[index]); else result.delete(orderedIds[index]);
    }
    return result;
  }
  function updateBatchSelectionState(selectedIds, rangeState, orderedIds, sessionId, targetChecked, isShift) {
    if (!selectedIds || !rangeState || !sessionId) return; const anchorIndex = Array.isArray(orderedIds) ? orderedIds.indexOf(rangeState.anchorId) : -1;
    const currentIndex = Array.isArray(orderedIds) ? orderedIds.indexOf(sessionId) : -1;
    if (isShift && rangeState.anchorId && anchorIndex >= 0 && currentIndex >= 0) {
      if (rangeState.targetChecked === null) {
        rangeState.snapshot = new Set(selectedIds); rangeState.targetChecked = Boolean(targetChecked);
      }
      const next = computeBatchRangeSelection(
        rangeState.snapshot,
        orderedIds,
        rangeState.anchorId,
        sessionId,
        rangeState.targetChecked,
      ); selectedIds.clear();
      for (const id of next) selectedIds.add(id); return;
    }
    if (targetChecked) selectedIds.add(sessionId); else selectedIds.delete(sessionId);
    rangeState.anchorId = sessionId; rangeState.snapshot = new Set(selectedIds);
    rangeState.targetChecked = null;
  }
  function resetBatchRangeState() {
    batchRangeState.anchorId = null; batchRangeState.snapshot = new Set();
    batchRangeState.targetChecked = null;
  }
  function resolveOrderedBatchSessionIds(orderedIdsOverride, forceRefresh = false) {
    if (Array.isArray(orderedIdsOverride) && orderedIdsOverride.length > 0) { return orderedIdsOverride; }
    try {
      const nativeGetter = typeof window !== "undefined" ? window.__PI_ENH_GET_ORDERED_BATCH_SESSION_IDS__ : null;
      if (typeof nativeGetter === "function") {
        const nativeIds = nativeGetter(); if (Array.isArray(nativeIds) && nativeIds.length > 0) return nativeIds;
      }
    } catch (e) {} return getAllActiveSessionIds(forceRefresh); }
  function toggleSessionBatchSelect(sessionId, targetChecked, isShift, orderedIdsOverride) {
    if (batchDeleteInFlight || !sessionId) return; const allIds = resolveOrderedBatchSessionIds(orderedIdsOverride, false);
    updateBatchSelectionState(selectedSessionBatchIds, batchRangeState, allIds, sessionId, targetChecked, isShift); notifyNativeSessionBatchState();
  }
  function toggleSelectAllBatch(checked) {
    if (batchDeleteInFlight) return; if (checked) for (const id of resolveOrderedBatchSessionIds(null, true)) selectedSessionBatchIds.add(id);
    else selectedSessionBatchIds.clear(); resetBatchRangeState();
    notifyNativeSessionBatchState();
  }
  function setSessionBatchMode(active) {
    if (batchDeleteInFlight) return; const nextActive = Boolean(active);
    if (isSessionBatchMode !== nextActive) resetBatchRangeState(); isSessionBatchMode = nextActive;
    if (!isSessionBatchMode) {
      selectedSessionBatchIds.clear(); resetBatchRangeState();
    }
    notifyNativeSessionBatchState();
  }
  const BATCH_DELETE_JOBS_KEY = "pi-web:batch-delete-recovery:v1";
  const BATCH_DELETE_DB_NAME = "pi-web-session-batch-delete-v2"; const BATCH_DELETE_DB_VERSION = 1;
  const BATCH_DELETE_STORES = ["jobs", "targets", "legacyImports"];
  function openBatchDeleteRecoveryDb() {
    return new Promise((resolve, reject) => {
      const idb = window.indexedDB;
      if (!idb || typeof idb.open !== "function") {
        reject(new Error("IndexedDB 不可用")); return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return; settled = true;
        reject(new Error("删除任务存储打开超时"));
      }, 10000); let request;
      try { request = idb.open(BATCH_DELETE_DB_NAME, BATCH_DELETE_DB_VERSION); }
      catch (error) {
        clearTimeout(timer); reject(error);
        return;
      }
      request.onupgradeneeded = () => {
        const db = request.result; if (!db.objectStoreNames.contains("jobs")) db.createObjectStore("jobs", { keyPath: "id" });
        if (!db.objectStoreNames.contains("targets")) db.createObjectStore("targets", { keyPath: "id" });
        if (!db.objectStoreNames.contains("legacyImports")) db.createObjectStore("legacyImports", { keyPath: "id" });
      };
      request.onerror = () => {
        if (settled) return; settled = true;
        clearTimeout(timer); reject(request.error || new Error("删除任务存储不可用"));
      };
      request.onblocked = () => {
        if (settled) return; settled = true;
        clearTimeout(timer); reject(new Error("删除任务存储被其他页面锁定"));
      };
      request.onsuccess = () => {
        if (settled) {
          request.result.close(); return;
        }
        settled = true; clearTimeout(timer);
        request.result.onversionchange = () => request.result.close(); resolve(request.result);
      };
    });
  }
  function sameBatchIdList(left, right) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((id, index) => id === right[index]);
  }
  function validateLegacyBatchDeleteJobs(raw) {
    let jobs;
    try { jobs = JSON.parse(raw); }
    catch { throw new Error("旧删除任务记录无法核验"); }
    if (!Array.isArray(jobs)) throw new Error("旧删除任务记录无法核验");
    for (const job of jobs) {
      if (!job || !/^[a-f0-9]{32}$/.test(job.id) || !Array.isArray(job.ids) || !job.ids.length
        || job.ids.some(id => typeof id !== "string" || !id) || new Set(job.ids).size !== job.ids.length
        || !Array.isArray(job.unresolved) || new Set(job.unresolved).size !== job.unresolved.length
        || job.unresolved.some(id => !job.ids.includes(id))) { throw new Error("旧删除任务记录无法核验"); }
    }
    return jobs;
  }
  async function migrateLegacyBatchDeleteRecovery(db) {
    let raw;
    try { raw = localStorage.getItem(BATCH_DELETE_JOBS_KEY); }
    catch { throw new Error("旧删除任务记录无法读取"); }
    if (raw === null) return; const legacyJobs = validateLegacyBatchDeleteJobs(raw);
    await new Promise((resolve, reject) => {
      let failure = null; let tx;
      try { tx = db.transaction(BATCH_DELETE_STORES, "readwrite"); }
      catch (error) { reject(error); return; }
      const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
      const importsStore = tx.objectStore("legacyImports"); let index = 0;
      const abort = (error) => {
        if (failure) return; failure = error || new Error("旧删除任务迁移冲突");
        try { tx.abort(); } catch (e) {}
      }; tx.oncomplete = () => resolve();
      tx.onerror = () => { failure = failure || tx.error || new Error("旧删除任务迁移失败"); }; tx.onabort = () => reject(failure || tx.error || new Error("旧删除任务迁移失败"));
      const next = () => {
        if (index >= legacyJobs.length) return; const legacy = legacyJobs[index++];
        const markerRequest = importsStore.get(legacy.id); markerRequest.onerror = () => abort(markerRequest.error);
        markerRequest.onsuccess = () => {
          if (markerRequest.result) { next(); return; }
          const existingRequest = jobsStore.get(legacy.id); existingRequest.onerror = () => abort(existingRequest.error);
          existingRequest.onsuccess = () => {
            const existing = existingRequest.result;
            if (existing) {
              if (!sameBatchIdList(existing.ids, legacy.ids)) {
                abort(new Error("旧删除任务标识与本地任务冲突")); return;
              }
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
              return;
            }
            const unresolved = [...legacy.unresolved];
            if (!unresolved.length) {
              importsStore.put({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
              return;
            }
            let remaining = unresolved.length; let conflict = null;
            const finishChecks = () => {
              if (--remaining !== 0) return;
              if (conflict) { abort(conflict); return; }
              const imported = {
                id: legacy.id, ids: [...legacy.ids], unresolved,
                status: "pending", createdAt: Date.now(), legacyImported: true,
              }; jobsStore.add(imported);
              for (const id of unresolved) targetsStore.add({ id, jobId: legacy.id });
              importsStore.add({ id: legacy.id, source: "localStorage-v1", importedAt: Date.now(), ids: legacy.ids }); next();
            };
            for (const id of unresolved) {
              const targetRequest = targetsStore.get(id); targetRequest.onerror = () => abort(targetRequest.error);
              targetRequest.onsuccess = () => {
                if (targetRequest.result) conflict = new Error("旧删除任务与现有目标锁冲突"); finishChecks();
              };
            }
          };
        };
      }; next();
    });
  }
  function createBatchDeleteJobId() {
    const bytes = new Uint8Array(16); if (!globalThis.crypto?.getRandomValues) throw new Error("无法安全生成删除任务标识");
    globalThis.crypto.getRandomValues(bytes); return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function reserveBatchDeleteJob(job) {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let failure = null; let tx;
          try { tx = db.transaction(["jobs", "targets"], "readwrite"); }
          catch (error) { reject(error); return; }
          const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
          let outcome = null; let remaining = job.unresolved.length;
          const locks = [];
          const abort = (error) => {
            if (failure) return; failure = error || new Error("删除任务意图无法持久化");
            try { tx.abort(); } catch (e) {}
          }; tx.oncomplete = () => resolve(outcome);
          tx.onerror = () => { failure = failure || tx.error || new Error("删除任务意图无法持久化"); }; tx.onabort = () => reject(failure || tx.error || new Error("删除任务意图无法持久化"));
          const afterTargets = () => {
            const lockedJobIds = Array.from(new Set(locks.filter(Boolean).map(row => row.jobId)));
            if (lockedJobIds.length) {
              const existingJobs = []; let left = lockedJobIds.length;
              for (const id of lockedJobIds) {
                const request = jobsStore.get(id); request.onerror = () => abort(request.error);
                request.onsuccess = () => {
                  const existing = request.result;
                  if (!existing || !Array.isArray(existing.unresolved)) {
                    abort(new Error("目标已有删除锁，但原任务记录缺失")); return;
                  }
                  existingJobs.push(existing);
                  if (--left === 0) {
                    const inconsistent = locks.some(lock => lock && !existingJobs.some(existing =>
                      existing.id === lock.jobId && existing.unresolved.includes(lock.id)));
                    if (inconsistent) {
                      abort(new Error("删除任务目标锁无法核验")); return;
                    }
                    outcome = { kind: "locked", jobs: existingJobs };
                  }
                };
              }
              return;
            }
            const collisionRequest = jobsStore.get(job.id); collisionRequest.onerror = () => abort(collisionRequest.error);
            collisionRequest.onsuccess = () => {
              if (collisionRequest.result) {
                abort(new Error("删除任务标识已存在")); return;
              }
              jobsStore.add(job); for (const id of job.unresolved) targetsStore.add({ id, jobId: job.id });
              outcome = { kind: "created", job };
            };
          };
          if (!remaining) {
            afterTargets(); return;
          }
          job.unresolved.forEach((id, index) => {
            const request = targetsStore.get(id); request.onerror = () => abort(request.error);
            request.onsuccess = () => {
              locks[index] = request.result || null; if (--remaining === 0) afterTargets();
            };
          });
        });
      } finally { db.close(); } }); }
  function updateBatchDeleteJob(jobId, unresolvedIds) {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let failure = null; let tx;
          try { tx = db.transaction(["jobs", "targets"], "readwrite"); }
          catch (error) { reject(error); return; }
          const jobsStore = tx.objectStore("jobs"); const targetsStore = tx.objectStore("targets");
          let outcome = false;
          const abort = (error) => {
            if (failure) return; failure = error || new Error("删除任务状态无法保存");
            try { tx.abort(); } catch (e) {}
          }; tx.oncomplete = () => resolve(outcome);
          tx.onerror = () => { failure = failure || tx.error || new Error("删除任务状态无法保存"); }; tx.onabort = () => reject(failure || tx.error || new Error("删除任务状态无法保存"));
          const jobRequest = jobsStore.get(jobId); jobRequest.onerror = () => abort(jobRequest.error);
          jobRequest.onsuccess = () => {
            const job = jobRequest.result;
            if (!job || !Array.isArray(job.ids) || unresolvedIds.some(id => !job.ids.includes(id))) {
              abort(new Error("删除任务原始记录无法核验")); return;
            }
            const unresolved = Array.from(new Set(unresolvedIds)); let remaining = job.ids.length;
            const targetRows = [];
            const finish = () => {
              if (--remaining !== 0) return;
              for (let index = 0; index < job.ids.length; index++) {
                const id = job.ids[index], row = targetRows[index];
                if (row && row.jobId !== jobId) {
                  abort(new Error("删除任务目标锁被其他任务占用")); return;
                }
              }
              for (let index = 0; index < job.ids.length; index++) {
                const id = job.ids[index], row = targetRows[index]; if (unresolved.includes(id)) targetsStore.put({ id, jobId });
                else if (row?.jobId === jobId) targetsStore.delete(id);
              }
              if (unresolved.length) jobsStore.put({ ...job, unresolved, status: "unknown" }); else jobsStore.delete(jobId);
              outcome = true;
            };
            for (const id of job.ids) {
              const request = targetsStore.get(id); request.onerror = () => abort(request.error);
              request.onsuccess = () => {
                targetRows[job.ids.indexOf(id)] = request.result || null; finish();
              };
            }
          };
        });
      } finally { db.close(); } }); }
  function listPendingBatchDeleteJobs() {
    return openBatchDeleteRecoveryDb().then(async db => {
      try {
        await migrateLegacyBatchDeleteRecovery(db);
        return await new Promise((resolve, reject) => {
          let tx;
          try { tx = db.transaction("jobs", "readonly"); }
          catch (error) { reject(error); return; }
          const request = tx.objectStore("jobs").getAll(); let value = [];
          request.onerror = () => reject(request.error || new Error("删除任务无法读取"));
          request.onsuccess = () => { value = (request.result || []).filter(job => Array.isArray(job.unresolved) && job.unresolved.length); };
          tx.oncomplete = () => resolve(value); tx.onerror = () => reject(tx.error || new Error("删除任务无法读取"));
          tx.onabort = () => reject(tx.error || new Error("删除任务无法读取"));
        });
      } finally { db.close(); } }); }
  async function readBatchDeleteJob(job, confirmBtn) {
    let cursor = 0; const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000);
      let payload;
      try {
        const url = "/api/sessions/batch-delete/jobs/" + encodeURIComponent(job.id) + "/events?after=" + cursor;
        const response = await fetch(url, { headers: { "Accept": "application/json" }, cache: "no-store", signal: controller.signal, });
        if (!response.ok) throw new Error("删除任务暂时无法核对"); payload = await response.json();
      } finally { clearTimeout(timer); }
      if (!payload || payload.id !== job.id || !Array.isArray(payload.ids)
        || JSON.stringify(payload.ids) !== JSON.stringify(job.ids) || !Array.isArray(payload.frames)) { throw new Error("删除任务回执无法核验"); }
      for (const event of payload.frames) {
        if (!event || event.seq !== cursor + 1 || !event.frame || typeof event.frame.type !== "string") { throw new Error("删除任务进度无法核验"); }
        cursor = event.seq; if (event.frame.type === "done") return event.frame;
      }
      if (confirmBtn) confirmBtn.textContent = "正在删除 (" + (Number(payload.processed) || 0) + "/" + job.ids.length + ")..."; if (payload.frames.length === 256) continue;
      await new Promise(resolve => setTimeout(resolve, 700));
    }
    throw new Error("删除任务仍在执行或暂时无法核对");
  }
  async function resolveBatchDeleteJob(job, confirmBtn) {
    const tracked = new Set(job.unresolved); const activeSessionId = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    for (const sid of tracked) markSessionAsDeleted(sid, 60000, false);
    try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
    let done = null;
    try { done = await readBatchDeleteJob(job, confirmBtn); }
    catch (error) { console.warn("[pi-enh] Batch deletion receipt unavailable:", error?.message || String(error)); }
    const rows = new Map();
    if (done && Array.isArray(done.results)) {
      for (const row of done.results) {
        if (!row || !tracked.has(row.id) || rows.has(row.id)
          || !["deleted", "missing", "failed", "unknown", "not_started"].includes(row.state)) continue;
        rows.set(row.id, row);
      }
    }
    const confirmed = new Set(), unknown = new Set(), notDeleted = new Set();
    for (const sid of tracked) {
      const row = rows.get(sid); if (row?.ok === true && (row.state === "deleted" || row.state === "missing")) confirmed.add(sid);
      else if (done && (row?.state === "failed" || row?.state === "not_started")) notDeleted.add(sid); else unknown.add(sid);
    }
    let recoverySaved = false;
    try { recoverySaved = await updateBatchDeleteJob(job.id, Array.from(unknown)); }
    catch (e) { console.warn("[pi-enh] Batch deletion recovery lock could not be updated"); }
    for (const sid of confirmed) {
      markSessionDeleteConfirmed(sid); selectedSessionBatchIds.delete(sid);
      cleanupDeletedSessionEverywhere(sid);
      try { window.__PI_ENH_SESSION_DELETED__?.(sid); } catch (e) {}
      try { void cleanupSessionUploadedFiles(sid).catch(() => {}); } catch (e) {}
    }
    for (const sid of [...notDeleted, ...unknown]) {
      restoreSessionDeleteState(sid, false); selectedSessionBatchIds.add(sid);
    }
    resetBatchRangeState();
    if (confirmed.has(activeSessionId)) { try { window.history.replaceState(null, "", "/"); } catch (e) {} }
    if (unknown.size) { return { done: Boolean(done), unknown, notDeleted, confirmed, recoverySaved }; }
    return { done: Boolean(done), unknown, notDeleted, confirmed, recoverySaved };
  }
  async function executeBatchDeleteSessions(targetIds, confirmBtn) {
    if (batchDeleteInFlight || !Array.isArray(targetIds) || targetIds.length === 0) return false; targetIds = Array.from(new Set(targetIds));
    if (targetIds.length > 10000) {
      showToast("每批最多处理 10000 个会话。", sessionDeleteIcon); return false;
    }
    let job; let reservation;
    try {
      job = { id: createBatchDeleteJobId(), ids: [...targetIds], unresolved: [...targetIds], status: "pending", createdAt: Date.now() };
      reservation = await reserveBatchDeleteJob(job);
    } catch (error) {
      showToast("无法安全保存或读取删除任务，未发送删除请求。", sessionDeleteIcon); return false;
    }
    batchDeleteInFlight = true; notifyNativeSessionBatchState();
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = "正在核对删除任务 (0/" + targetIds.length + ")..."; }
    await new Promise(resolve => setTimeout(resolve, 0));
    if (reservation.kind === "locked") {
      const conflicts = reservation.jobs || [];
      if (conflicts.length) {
        for (const existing of conflicts) await resolveBatchDeleteJob(existing, confirmBtn);
      } else { for (const id of targetIds) selectedSessionBatchIds.add(id); }
      resetBatchRangeState(); batchDeleteInFlight = false;
      notifyNativeSessionBatchState();
      try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
      requestSessionListRefresh(false, true); showToast("这些会话已有未确认删除任务，已查询原任务；本次没有再次提交删除。", sessionDeleteIcon);
      return false;
    }
    if (reservation.kind !== "created" || !reservation.job) {
      batchDeleteInFlight = false; notifyNativeSessionBatchState();
      showToast("删除任务状态无法核验，未发送删除请求。", sessionDeleteIcon); return false;
    }
    job = reservation.job; let rejected = false;
    let rejectMessage = "";
    try {
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/api/sessions/batch-delete/jobs", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: job.id, ids: job.ids }), signal: controller.signal,
        });
        if (!response.ok) {
          let body = null; try { body = await response.json(); } catch (e) {}
          if ([400, 409].includes(response.status) && body?.accepted === false) {
            rejected = true; rejectMessage = body.error || "删除任务被明确拒绝";
          }
        }
      } catch (e) { /* Admission may have succeeded: only read this job ID. */ }
      finally { clearTimeout(timer); }
    } catch (e) { /* Never remove the durable intent on an uncertain POST. */ }
    let result;
    if (rejected) {
      try { await updateBatchDeleteJob(job.id, []); result = { confirmed: new Set(), unknown: new Set(), notDeleted: new Set(job.ids), done: true, recoverySaved: true }; }
      catch (e) { result = { confirmed: new Set(), unknown: new Set(job.ids), notDeleted: new Set(), done: false, recoverySaved: false }; }
    } else { result = await resolveBatchDeleteJob(job, confirmBtn); }
    batchDeleteInFlight = false; if (selectedSessionBatchIds.size === 0) setSessionBatchMode(false);
    else notifyNativeSessionBatchState();
    try { window.__PI_ENH_RERENDER_SESSIONS__?.(); } catch (e) {}
    notifyNativeSessionBatchState(); requestSessionListRefresh(false, true);
    if (result.unknown.size) showToast("已确认删除 " + result.confirmed.size + " 个，" + result.unknown.size + " 个结果待核对；未重复发送删除请求。", sessionDeleteIcon);
    else if (result.notDeleted.size) showToast("已删除 " + result.confirmed.size + " 个，" + result.notDeleted.size + " 个确定未删除或未执行，已保留选择。" + (rejectMessage ? " " + rejectMessage : ""), sessionDeleteIcon);
    else showToast("已成功彻底删除 " + result.confirmed.size + " 个会话", sessionDeleteIcon); return true;
  }
  function syncSessionBatchActions() {
    if (!isPluginEnabled("session-batch-actions") && isSessionBatchMode) setSessionBatchMode(false); notifyNativeSessionBatchState();
  }
  window.__PI_ENH_SET_SESSION_BATCH_MODE__ = setSessionBatchMode; window.__PI_ENH_IS_SESSION_BATCH_MODE__ = () => isSessionBatchMode;
  window.__PI_ENH_IS_SESSION_BATCH_BUSY__ = () => batchDeleteInFlight; window.__PI_ENH_GET_SELECTED_BATCH_SESSION_IDS__ = () => Array.from(selectedSessionBatchIds);
  window.__PI_ENH_TOGGLE_SESSION_BATCH_SELECT__ = toggleSessionBatchSelect; window.__PI_ENH_TOGGLE_SELECT_ALL_BATCH__ = toggleSelectAllBatch;
  window.__PI_ENH_EXECUTE_BATCH_DELETE_SESSIONS__ = executeBatchDeleteSessions; window.__PI_ENH_SYNC_SESSION_BATCH_ACTIONS__ = syncSessionBatchActions;
  async function resumeBatchDeleteJobs() {
    if (!isPluginEnabled("session-batch-actions")) return; let pending;
    try { pending = await listPendingBatchDeleteJobs(); }
    catch (e) {
      showToast("删除任务恢复记录无法核验；不会重新发送删除请求。", sessionDeleteIcon); return;
    }
    for (const job of pending) {
      if (batchDeleteInFlight) return; setSessionBatchMode(true);
      for (const id of job.unresolved) selectedSessionBatchIds.add(id); notifyNativeSessionBatchState();
      await executeBatchDeleteSessions(job.unresolved);
    }
  }
  void resumeBatchDeleteJobs();
  /* @pi-chunk:secondary-ui:end */
  /* @pi-chunk:secondary-ui:start */
  function latestAssistantAwaitsUserReply() {
    const msgs = Array.from(document.querySelectorAll('div[data-message-role="user"], div[data-message-role="assistant"]'));
    return msgs.length > 0 && msgs[msgs.length - 1].getAttribute("data-message-role") === "assistant";
  }
  function getLatestAssistantEntryId() {
    const msgs = Array.from(document.querySelectorAll('div[data-message-role="assistant"]')); const last = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    return last?.getAttribute("data-entry-id") || last?.closest?.("[data-entry-id]")?.getAttribute("data-entry-id") || null;
  }
  function getActiveQuickReply() {
    if (!latestAssistantAwaitsUserReply()) return null; const sel = currentQuickActionSelection();
    return sel?.action?.label ? { id: sel.action.id, text: sel.action.label, message: sel.action.message || sel.action.label, mode: sel.action.mode || "send", source: sel.source || "tool" } : null;
  }
  function consumeQuickReplyClick(event) {
    const button = event?.target?.closest?.("button");
    if (button?.closest?.('[data-pi-native-quick-reply-owner="true"]') || !isNativeComposerLayoutButton(button)) return false; return false;
  }
  function currentQuickActionSelection() {
    if (!quickActionSelection || !quickActionsConfig.enabled) return null; const currentSid = getCurrentSessionId();
    if (quickActionSelectionSessionId && currentSid && quickActionSelectionSessionId !== currentSid) return null; const latestId = getLatestAssistantEntryId();
    if (latestId && quickActionSelection.assistantEntryId && quickActionSelection.assistantEntryId !== latestId) return null; if (!quickActionSelection.action) return null;
    const configured = quickActionsConfig.actions.find((a) => a.id === quickActionSelection.action.id);
    if (quickActionSelection.action.id !== "dynamic-next-step" && (!configured || !configured.enabled)) return null; return quickActionSelection;
  }
  function bindComposerInputListener() {}
  function syncQuickActionButtons() {
    notifyComposerSubmissionStateChange();
    if (!isPluginEnabled("quick-action-buttons") || (typeof quickActionsConfig !== "undefined" && !quickActionsConfig.enabled)) {
      if (typeof restoreQuickActionToolCards === "function") restoreQuickActionToolCards();
      return;
    }
    hideQuickActionToolCards();
    if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(false);
    const ta = findComposerTextarea(); if (!ta) return;
    if (typeof bindComposerInputListener === "function") bindComposerInputListener(ta);
    if (isChatSessionRunning() || !isComposerInputEmpty(ta) || composerHasAnySendPayload(ta)) return;
    if (ta.closest?.('[data-pi-native-quick-reply-owner="true"]')) return;
  }
  window.__PI_ENH_REFRESH_QUICK_ACTION_SELECTION__ = () => refreshQuickActionSelection(true); window.__PI_ENH_LOAD_QUICK_ACTION_CONFIG__ = () => loadQuickActionsConfig(true);
  window.__PI_ENH_SYNC_QUICK_ACTIONS__ = syncQuickActionButtons; window.__PI_ENH_SAVE_QUICK_ACTION_CONFIG__ = saveQuickActionsConfig;
  window.__PI_ENH_GET_QUICK_ACTION_STATE__ = () => ({
    syncStatus: quickActionsSyncStatus, configSource: quickActionsConfigSource, selection: currentQuickActionSelection(),
    architecture: "post-turn-v2", sessionId: quickActionSelectionSessionId,
    guards: (() => { const ta = findComposerTextarea(); return { hasTextarea: Boolean(ta), inputEmpty: isComposerInputEmpty(ta), hasPayload: composerHasAnySendPayload(ta), running: isChatSessionRunning(), awaitsReply: latestAssistantAwaitsUserReply() }; })(),
  }); addManagedListener(window, "pi-native-chat-messages-changed", () => { if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !isChatSessionRunning()) void refreshQuickActionSelection(false); }); addManagedListener(window, "pi-native-session-data-change", () => { if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__ && !isChatSessionRunning()) void refreshQuickActionSelection(false); }); if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void loadQuickActionsConfig().then(() => refreshQuickActionSelection(true));
  /* @pi-chunk:secondary-ui:end */
  // ==========================================
  // 3. Task Total Duration & Turn Usage Tooltips (点击展开耗时拆解与消耗明细气泡)
  // ==========================================
  durationTooltip = null; usageTooltip = null;
  let activeTooltipType = null;
  function hideUsageTooltip() { activeTooltipType = activeTooltipType === "usage" ? null : activeTooltipType; }
  function hideAllTooltips() { activeTooltipType = null; }
  function escapeHtml(s) { return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"); }
  function formatSec(sec) { if (sec < 60) return `${Number(sec).toFixed(1)}s`; if (sec < 3600) return `${Math.floor(sec / 60)}分${Math.round(sec % 60)}秒`; const hr = Math.floor(sec / 3600), min = Math.floor((sec % 3600) / 60), rem = Math.round(sec % 60); return rem > 0 ? `${hr}小时${min}分${rem}秒` : `${hr}小时${min}分`; }
  const knownTurnMetrics = new Map();
  const MAX_KNOWN_TURN_METRICS = 200;
  function setKnownTurnMetric(entryId, metrics) { if (!entryId) return; if (knownTurnMetrics.size >= MAX_KNOWN_TURN_METRICS) { const k = knownTurnMetrics.keys().next().value; if (k) knownTurnMetrics.delete(k); } knownTurnMetrics.set(entryId, metrics); }
  window.__PI_ENH_KNOWN_TURN_METRICS__ = knownTurnMetrics; window.__PI_ENH_FORMAT_SEC__ = formatSec;
  // Active session turn start tracking: sessionId -> { startTime: number, startEntryId: string | null, authoritative: boolean }
  const activeSessionTurns = new Map();
  function recordActiveTurnStart(sessionId, startTime, entryId = null, authoritative = false) {
    if (!sessionId || !startTime || startTime <= 0) return;
    const existing = activeSessionTurns.get(sessionId);
    // Ordinary composer/steering submissions only provide a provisional hint.
    // Once a turn has a start, never move it forward until a new agent_start
    // explicitly establishes an independent turn (or metrics calibrate it).
    if (existing && !authoritative) {
      return;
    }
    const validStartTime = Math.min(startTime, Date.now());
    activeSessionTurns.set(sessionId, {
      startTime: validStartTime,
      startEntryId: entryId || existing?.startEntryId || null,
      authoritative: Boolean(authoritative),
    });
  }
  function getActiveTurnStartTime(sessionId) {
    if (!sessionId) return null;
    const tracked = activeSessionTurns.get(sessionId);
    if (tracked && tracked.startTime > 0) {
      return tracked.startTime;
    }
    return null;
  }
  function clearActiveTurn(sessionId) {
    if (!sessionId) return;
    activeSessionTurns.delete(sessionId);
  }
  window.__PI_ENH_ACTIVE_TURNS__ = activeSessionTurns;
  window.__PI_ENH_RECORD_ACTIVE_TURN_START__ = recordActiveTurnStart;
  window.__PI_ENH_GET_ACTIVE_TURN_START__ = getActiveTurnStartTime;
  window.__PI_ENH_CLEAR_ACTIVE_TURN__ = clearActiveTurn;

  // Per-assistant-step throughput. This intentionally uses provider-reported
  // `usage.output`, not rendered thinking text: Gemini may stream encrypted or
  // empty thinking blocks, which made Pi Web's native CJK estimate stay at 0.
  const knownStepSpeeds = new Map();
  const liveStepSpeeds = new Map();
  const MAX_KNOWN_STEP_SPEEDS = 500;
  const MAX_LIVE_STEP_SPEEDS = 50;

  function scheduleModelSpeedSync() {
    addManagedTimeout(() => {
      if (!isDisposed) syncAllModelSpeedBadges();
    }, 0);
  }

  function handleModelSpeedStreamEvent(sessionId, eventData) {
    if (!sessionId || !eventData || typeof eventData !== "object") return;
    const type = eventData.type;
    const now = Date.now();

    if (type === "agent_start") {
      liveStepSpeeds.delete(sessionId);
      // SSE agent_start is the only explicit boundary for a new independent
      // turn. Invalidate both the per-session authoritative cache and the
      // current-page fallback so the stopwatch cannot inherit an old turn.
      clearActiveTurn(sessionId);
      if (sessionId === getCurrentSessionId()) {
        activeTurnStartTime = null;
        activeTurnEntryId = null;
        recordActiveTurnStart(sessionId, now, null, false);
        // The provisional `now` start is replaced by the new user timestamp
        // when session metrics arrive; start calibration immediately.
        scheduleCurrentSessionMetrics(0);
      }
      scheduleModelSpeedSync();
      return;
    }

    if (type === "message_start" && eventData.message?.role === "assistant") {
      const reportedStart = Number(eventData.message.timestamp) || 0;
      const startedAt = reportedStart > 0 && reportedStart <= now && now - reportedStart < 10 * 60 * 1000
        ? reportedStart
        : now;
      liveStepSpeeds.set(sessionId, {
        startedAt,
        output: 0,
        durationSec: 0,
        tps: 0,
        live: true,
        exact: false,
      });
      scheduleModelSpeedSync();
      return;
    }

    if (type !== "message_update" && type !== "message_end") return;
    const message = eventData.message;
    if (type === "message_end" && message?.role !== "assistant") return;
    const output = Number(type === "message_update" ? eventData.usage?.output : message?.usage?.output) || 0;
    if (output <= 0) return;

    let state = liveStepSpeeds.get(sessionId);
    if (!state || output < state.output) {
      const reportedStart = Number(message?.timestamp) || 0;
      state = {
        startedAt: reportedStart > 0 && reportedStart <= now ? reportedStart : now,
        output: 0,
        durationSec: 0,
        tps: 0,
        live: true,
        exact: false,
      };
    }
    const durationSec = Math.max(0.1, (now - state.startedAt) / 1000);
    state.output = output;
    state.durationSec = durationSec;
    state.tps = output / durationSec;
    state.live = type === "message_update";
    state.exact = false;
    liveStepSpeeds.set(sessionId, state);

    if (liveStepSpeeds.size > MAX_LIVE_STEP_SPEEDS) {
      for (const cachedSessionId of liveStepSpeeds.keys()) {
        if (cachedSessionId === sessionId) continue;
        liveStepSpeeds.delete(cachedSessionId);
        break;
      }
    }
    scheduleModelSpeedSync();
  }

  window.__PI_ENH_LIVE_STEP_SPEEDS__ = liveStepSpeeds;
  window.__PI_ENH_HANDLE_MODEL_SPEED_STREAM_EVENT__ = handleModelSpeedStreamEvent;
  function setKnownStepSpeed(entryId, metrics) {
    if (!entryId || !metrics || !Number.isFinite(metrics.output) || !Number.isFinite(metrics.durationSec) || !(metrics.output > 0) || !(metrics.durationSec > 0)) return;
    const existing = knownStepSpeeds.get(entryId);
    if (existing && existing.exact && !metrics.exact) return;
    if (knownStepSpeeds.size >= MAX_KNOWN_STEP_SPEEDS && !knownStepSpeeds.has(entryId)) { const k = knownStepSpeeds.keys().next().value; if (k) knownStepSpeeds.delete(k); }
    knownStepSpeeds.set(entryId, { output: metrics.output, durationSec: metrics.durationSec, tps: metrics.output / metrics.durationSec, exact: Boolean(metrics.exact) });
  }
  window.__PI_ENH_KNOWN_STEP_SPEEDS__ = knownStepSpeeds;
  function modelSpeedColor(tps) { return tps >= 50 ? "#0369a1" : tps >= 30 ? "#3f6212" : tps >= 15 ? "#92400e" : "#be123c"; }
  function upsertModelSpeedBadge(msg, metrics) {
    if (!msg || typeof msg.querySelectorAll !== "function") return;
    const hosts = msg.querySelectorAll('[data-pi-model-speed-host]');
    if (!hosts || hosts.length === 0) return;
    for (let h = 0; h < hosts.length; h++) {
      const host = hosts[h];
      if (host.getAttribute("data-pi-native-model-speed-host") === "true") continue;
      const badges = host.querySelectorAll(".pi-enh-model-speed");
      let badge = badges[0] || null;
      for (let i = 1; i < badges.length; i++) {
        badges[i].remove();
      }
      if (!metrics || !(metrics.tps > 0)) {
        if (badge) badge.remove();
        continue;
      }
      const tps = Math.max(0, metrics.tps);
      const text = `${tps.toFixed(1)} t/s`;
      const isLive = Boolean(metrics.live);
      const title = isLive
        ? `运行中实时平均速度：${tps.toFixed(1)} t/s（当前供应商输出 Tokens ÷ 本次模型请求已用时间）`
        : `已完成单步端到端平均速度：${tps.toFixed(1)} t/s（供应商输出 Tokens ÷ 请求总耗时）`;
      const bg = modelSpeedColor(tps);
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "pi-enh-model-speed";
        badge.style.padding = "1px 6px";
        badge.style.borderRadius = "4px";
        badge.style.color = "#fff";
        badge.style.fontSize = "11px";
        badge.style.fontWeight = "400";
        badge.style.display = "inline-flex";
        badge.style.alignItems = "center";
        badge.style.cursor = "default";
        host.appendChild(badge);
      }
      if (badge.textContent !== text) badge.textContent = text;
      if (badge.style.background !== bg) badge.style.background = bg;
      if (badge.getAttribute("title") !== title) badge.setAttribute("title", title);
      badge.setAttribute("data-live", isLive ? "true" : "false");
      badge.setAttribute("data-output-tokens", String(Math.round(metrics.output || 0)));
    }
  }

  function getMessageEntryId(el) { if (!el || typeof el.getAttribute !== "function") return null; return el.getAttribute("data-entry-id") || el.closest?.("[data-entry-id]")?.getAttribute("data-entry-id") || el.querySelector?.("[data-entry-id]")?.getAttribute("data-entry-id") || null; }
  function syncAllModelSpeedBadges() {
    if (!isPluginEnabled("model-generation-speed")) { for (const b of document.querySelectorAll(".pi-enh-model-speed:not([data-pi-native-model-speed])")) b.remove(); return; }
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    const currentSessionId = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    const streamed = currentSessionId ? (liveStepSpeeds.get(currentSessionId) || null) : null;
    for (let index = 0; index < assistantMsgs.length; index++) { const msg = assistantMsgs[index], entryId = getMessageEntryId(msg) || `msg-${index}`, recorded = knownStepSpeeds.get(entryId) || null; upsertModelSpeedBadge(msg, index === assistantMsgs.length - 1 && streamed?.tps > 0 && (streamed.live || !recorded) ? streamed : recorded); }
  }
  function findUserMessages() { return document.querySelectorAll ? Array.from(document.querySelectorAll('[data-message-role="user"]')) : []; }
  const MESSAGE_METRICS_HOST_SELECTOR = '[data-pi-enh-message-metrics-host="true"]';
  function findMessageMetricsHost(msg) { return msg && typeof msg.querySelector === "function" ? msg.querySelector(MESSAGE_METRICS_HOST_SELECTOR) : null; }
  function insertDurationBadge(msg, totalSec, queueSec = 0, toolCounts = {}, uTime = 0, aTime = 0, activeSec = null, pausedSec = 0, steerCount = 0, interruptCount = 0) {
    if (!msg || totalSec <= 0) return;
    const host = findMessageMetricsHost(msg);
    if (!host) return;
    if (host.hasAttribute("data-pi-native-duration-owner")) return;
    const liveTimer = host.querySelector(".pi-enh-live-timer");
    if (liveTimer) liveTimer.remove();
    let badge = host.querySelector(".pi-enh-duration-badge");
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "pi-enh-duration-badge";
      badge.setAttribute("title", "任务执行总耗时");
      badge.style.fontSize = "11px";
      badge.style.color = "#38bdf8";
      badge.style.fontWeight = "500";
      badge.style.display = "inline-flex";
      badge.style.alignItems = "center";
      badge.style.gap = "3px";
      badge.style.whiteSpace = "nowrap";
      badge.style.flexShrink = "0";
      badge.style.cursor = "pointer";
      host.appendChild(badge);
    }
    const badgeMarginTop = host.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
    if (badge.style.marginTop !== badgeMarginTop) badge.style.marginTop = badgeMarginTop;
    const realActiveSec = activeSec !== null ? activeSec : Math.max(1, totalSec - pausedSec);
    badge.setAttribute("data-total-sec", String(totalSec));
    badge.setAttribute("data-active-sec", String(realActiveSec));
    badge.setAttribute("data-paused-sec", String(pausedSec));
    badge.setAttribute("data-steer-count", String(steerCount));
    badge.setAttribute("data-interrupt-count", String(interruptCount));
    badge.setAttribute("data-queue-sec", String(queueSec));
    badge.setAttribute("data-tools", JSON.stringify(toolCounts || {}));
    if (uTime) badge.setAttribute("data-u-time", String(uTime));
    if (aTime) badge.setAttribute("data-a-time", String(aTime));
    let badgeText = `⏱️ ${formatSec(totalSec)}`;
    if (pausedSec > 3) {
      badgeText = `⏱️ ${formatSec(realActiveSec)} (含中断${formatSec(pausedSec)})`;
    }
    if (badge.textContent !== badgeText) badge.textContent = badgeText;
  }

  function parseSessionData(data, explicitSessionId = null) {
    if (!data?.context || !Array.isArray(data.context.messages)) return;
    const messages = data.context.messages, entryIds = Array.isArray(data.context.entryIds) ? data.context.entryIds : [];
    const parseTime = (t) => (typeof t === "number" ? (isFinite(t) ? t : 0) : (!t ? 0 : (isNaN(Date.parse(t)) || !isFinite(Date.parse(t)) ? 0 : Date.parse(t))));
    const extractCompletedAt = (msg) => (!msg || typeof msg.completedAt === "undefined" ? 0 : Math.max(0, parseTime(msg.completedAt)));
    let entryCompletionTimes = null;
    const getTreeEntryCompletionTime = (targetId) => {
      if (!targetId) return 0;
      if (entryCompletionTimes === null) {
        entryCompletionTimes = new Map();
        if (data.tree) {
          const visited = new Set(), stack = [data.tree];
          while (stack.length > 0) {
            const cur = stack.pop();
            if (!cur || typeof cur !== "object" || visited.has(cur)) continue; visited.add(cur);
            if (Array.isArray(cur)) { for (const item of cur) if (item && typeof item === "object") stack.push(item); continue; }
            const outerTime = parseTime(cur.timestamp), isCurrentMsg = !cur.type || cur.type === "message";
            if (cur.id && isCurrentMsg && outerTime > 0) entryCompletionTimes.set(cur.id, outerTime);
            if (cur.entry && typeof cur.entry === "object") { const entry = cur.entry, eid = entry.id || cur.id, etime = parseTime(entry.timestamp) || outerTime; if (eid && (entry.type ? entry.type === "message" : isCurrentMsg) && etime > 0) entryCompletionTimes.set(eid, etime); }
            if (Array.isArray(cur.children)) for (const c of cur.children) if (c && typeof c === "object") stack.push(c); else if (cur.children && typeof cur.children === "object") stack.push(cur.children);
          }
        }
      }
      return entryCompletionTimes.get(targetId) || 0;
    };
    const extractText = (c) => (typeof c === "string" ? c : (Array.isArray(c) ? c.map((x) => x.text || "").join(" ").trim() : ""));
    const isResumeInstruction = (t) => Boolean(t && (/^(继续|接着做|接着写|接着干|请继续|继续吧|接着完成|继续上面的任务|继续上面|好|继续推进|continue|go on|resume)$/i.test(t.trim()) || (/^继续|^接着/i.test(t.trim()) && t.trim().length <= 25)));
    const isAssistantTerminalMessage = (msg) => Boolean(msg && ((msg.stopReason && msg.stopReason !== "toolUse") || (Array.isArray(msg.content) && ((!msg.content.some((b) => b && b.type === "toolCall" && !["select_quick_action", "ask_user"].includes(b.toolName || b.name || "")) && msg.content.length > 0) || msg.content.some((b) => b && b.type === "toolCall" && ["select_quick_action", "ask_user"].includes(b.toolName || b.name || ""))))));
    const emptyTurnUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0, stepCount: 0, toolStepCount: 0, model: null, subagent: { callCount: 0, agents: [], items: [], input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, actualCost: 0, hypotheticalMainCost: 0, savedCost: 0, savedRatio: "0.0", savings: null } });
    let initialUMsg = null, firstAMsg = null, lastAMsg = null, lastAEntryId = null, lastAbortedAMsg = null, latestAMsgInTurn = null, latestAEntryIdInTurn = null;
    let steerCount = 0, interruptCount = 0, accumulatedPausedMs = 0, toolCounts = {}, toolEntryIds = [], turnUsage = emptyTurnUsage(), lastStepUsage = null, hasTerminalStop = false;
    const finalizeTurn = (hasNextUser = false) => {
      let targetAMsg = lastAMsg, targetAEntryId = lastAEntryId;
      if (!targetAMsg && hasNextUser && latestAMsgInTurn && !lastAbortedAMsg) { targetAMsg = latestAMsgInTurn; targetAEntryId = latestAEntryIdInTurn; }
      if (turnUsage.stepCount === 0 && !targetAMsg) return;
      const targetModel = turnUsage.model || targetAMsg?.model || null;
      if (initialUMsg && targetAMsg && targetAEntryId) {
        const uTime = parseTime(initialUMsg.timestamp), aStartTime = parseTime(targetAMsg.timestamp), aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && isFinite(aCompletedAt) && aCompletedAt >= aStartTime;
        const aTime = hasCompletedAt ? aCompletedAt : aStartTime, fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || aStartTime;
        if (uTime && aTime && aTime >= uTime) {
          const totalSec = Math.max(1, Math.round((aTime - uTime) / 1000)), pausedSec = Math.max(0, Math.round(accumulatedPausedMs / 1000));
          setKnownTurnMetric(targetAEntryId, { totalSec, activeSec: Math.max(1, totalSec - pausedSec), pausedSec, queueSec: Math.max(0, Math.round((fTime - uTime) / 1000)), steerCount, interruptCount, toolCounts: { ...toolCounts }, toolEntryIds: [...toolEntryIds], uTime, aTime, durationSource: hasCompletedAt ? "completedAt" : "timestamp", turnUsage: { ...turnUsage, model: targetModel }, lastStepUsage: (targetAMsg.usage || lastStepUsage) ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null });
        }
      } else if (!initialUMsg && targetAMsg && targetAEntryId && turnUsage.stepCount > 0) {
        const fTime = (firstAMsg && parseTime(firstAMsg.timestamp)) || 0, aStartTime = parseTime(targetAMsg.timestamp), aCompletedAt = extractCompletedAt(targetAMsg);
        const hasCompletedAt = aCompletedAt > 0 && isFinite(aCompletedAt) && aCompletedAt >= aStartTime, aTime = hasCompletedAt ? aCompletedAt : aStartTime;
        const totalSec = (fTime > 0 && aTime >= fTime) ? Math.max(1, Math.round((aTime - fTime) / 1000)) : 1;
        setKnownTurnMetric(targetAEntryId, { totalSec, activeSec: totalSec, pausedSec: 0, queueSec: 0, steerCount, interruptCount, toolCounts: { ...toolCounts }, toolEntryIds: [...toolEntryIds], uTime: fTime || aTime, aTime, durationSource: hasCompletedAt ? "completedAt" : "timestamp", turnUsage: { ...turnUsage, model: targetModel }, lastStepUsage: (targetAMsg.usage || lastStepUsage) ? { ...(targetAMsg.usage || lastStepUsage), model: targetAMsg?.model || targetModel } : null, isTruncatedTurn: true });
      }
    };
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i], entryId = entryIds[i] || msg.id || null;
      if (msg.role === "user") {
        const userText = extractText(msg.content), msgTime = parseTime(msg.timestamp), lastATime = latestAMsgInTurn ? parseTime(latestAMsgInTurn.timestamp) : 0;
        const hasLongElapsed = lastATime > 0 && msgTime > lastATime && (msgTime - lastATime > 45000);
        if (initialUMsg && !hasTerminalStop && !lastAbortedAMsg && !hasLongElapsed) steerCount += 1;
        else if (initialUMsg && lastAbortedAMsg && (isResumeInstruction(userText) || !hasTerminalStop)) {
          interruptCount += 1;
          const abortStart = parseTime(lastAbortedAMsg.timestamp), abortDone = extractCompletedAt(lastAbortedAMsg), abortTime = (abortDone > 0 && isFinite(abortDone) && abortDone >= abortStart) ? abortDone : abortStart;
          if (msgTime > abortTime && abortTime > 0) accumulatedPausedMs += (msgTime - abortTime); lastAbortedAMsg = null; hasTerminalStop = false;
        } else { finalizeTurn(true); initialUMsg = msg; firstAMsg = null; lastAMsg = null; lastAEntryId = null; latestAMsgInTurn = null; latestAEntryIdInTurn = null; lastAbortedAMsg = null; hasTerminalStop = false; steerCount = 0; interruptCount = 0; accumulatedPausedMs = 0; toolCounts = {}; toolEntryIds = []; turnUsage = emptyTurnUsage(); lastStepUsage = null; }
      } else if (msg.role === "assistant") {
        if (!firstAMsg) firstAMsg = msg; latestAMsgInTurn = msg; if (entryId) latestAEntryIdInTurn = entryId;
        const msgModel = msg.model || (msg.message && msg.message.model) || null;
        if (msgModel && !turnUsage.model) turnUsage.model = msgModel;
        if (window.__PI_ENH_NATIVE_HISTORY_SPEED__ !== 1) {
          const aStart = parseTime(msg.timestamp), stepDone = extractCompletedAt(msg);
          let aDone = (stepDone > 0 && isFinite(stepDone) && stepDone >= aStart) ? stepDone : 0;
          if (!aDone && entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0) { const fb = getTreeEntryCompletionTime(entryId); if (fb > 0 && isFinite(fb) && fb >= aStart) aDone = fb; }
          if (entryId && msg.usage && (msg.usage.output || 0) > 0 && aStart > 0 && aDone - aStart >= 100) setKnownStepSpeed(entryId, { output: msg.usage.output, durationSec: (aDone - aStart) / 1000, exact: true });
        }
        turnUsage.stepCount++; let hasTool = false, isTerminalAction = false;
        if (Array.isArray(msg.content)) { for (const b of msg.content) { if (b.type === "toolCall") { hasTool = true; const name = b.toolName || b.name || "tool"; toolCounts[name] = (toolCounts[name] || 0) + 1; if (name === "select_quick_action" || name === "ask_user") isTerminalAction = true; } } }
        if (hasTool && !isTerminalAction) { turnUsage.toolStepCount++; if (entryId) toolEntryIds.push(entryId); }
        if (msg.usage) {
          turnUsage.input += msg.usage.input || 0; turnUsage.output += msg.usage.output || 0; turnUsage.cacheRead += msg.usage.cacheRead || 0; turnUsage.cacheWrite += msg.usage.cacheWrite || 0;
          turnUsage.totalTokens += msg.usage.totalTokens || ((msg.usage.input || 0) + (msg.usage.output || 0) + (msg.usage.cacheRead || 0) + (msg.usage.cacheWrite || 0));
          if (msg.usage.cost && typeof msg.usage.cost.total === "number") turnUsage.cost += msg.usage.cost.total;
        }
        if (msg.stopReason === "aborted" || msg.stopReason === "error") lastAbortedAMsg = msg;
        else if (isAssistantTerminalMessage(msg)) { lastAMsg = msg; lastStepUsage = msg.usage || null; if (entryId) lastAEntryId = entryId; hasTerminalStop = true; lastAbortedAMsg = null; }
      } else if (msg.role === "toolResult" && (msg.toolName === "subagent" || msg.name === "subagent")) {
        const details = msg.details || (msg.message && msg.message.details);
        if (details && Array.isArray(details.results)) {
          for (const r of details.results) {
            if (!r || !r.usage) continue; turnUsage.subagent.callCount++;
            const label = String(r.agent || "subagent");
            if (!turnUsage.subagent.agents.includes(label)) turnUsage.subagent.agents.push(label); turnUsage.subagent.input += r.usage.input || 0; turnUsage.subagent.output += r.usage.output || 0;
            turnUsage.subagent.cacheRead += r.usage.cacheRead || 0; turnUsage.subagent.cacheWrite += r.usage.cacheWrite || 0; turnUsage.subagent.totalTokens += (r.usage.input || 0) + (r.usage.output || 0) + (r.usage.cacheRead || 0) + (r.usage.cacheWrite || 0);
          }
        }
      }
    }
    finalizeTurn(false);
    const activeSessionId = explicitSessionId || getCurrentSessionId();
    if (activeSessionId) { if (initialUMsg && !hasTerminalStop) { const uTime = parseTime(initialUMsg.timestamp); if (uTime > 0) recordActiveTurnStart(activeSessionId, uTime, initialUMsg.id || null, true); } else if (hasTerminalStop && typeof isChatSessionRunning === "function" && !isChatSessionRunning()) clearActiveTurn(activeSessionId); }
    syncAllDurationBadges(); syncAllUsageBadges(); syncAllModelSpeedBadges(); syncAllTaskToolAutoCollapse();
  }
  function syncToolCardLayoutStability() { document.documentElement?.classList.toggle("pi-enh-tool-card-layout-stability-active", isPluginEnabled("tool-card-layout-stability")); }
  function syncTaskToolCollapseActiveState() { const root = document.documentElement; if (!root) return; root.classList.toggle("pi-enh-tool-collapse-active", isPluginEnabled("task-tool-auto-collapse")); root.classList.toggle("pi-enh-chat-running", Boolean(typeof isChatSessionRunning === "function" && isChatSessionRunning())); }
  function syncAllTaskToolAutoCollapse() { syncTaskToolCollapseActiveState(); }
  function hasPendingToolCollapse() { return false; }
  window.__PI_ENH_HAS_PENDING_TOOL_COLLAPSE__ = hasPendingToolCollapse; window.__PI_ENH_FORCE_TOOL_COLLAPSE__ = syncAllTaskToolAutoCollapse;
  function removeOrphanProcessBars() { for (const bar of document.querySelectorAll(".pi-enh-orphan-process-bar")) bar.remove(); }
  function syncSubagentDispatchCards() {}
  function syncNativeMessageFont() {}
  function syncScrollbarPlugin() {}
  function syncSessionVirtualScroll() {}
  function syncWorkspacePickerHover() {}
  let historyAcceptedPage = null;
  async function deduplicateHistoryPage(url, response) {
    if (!isPluginEnabled("history-scroll-stability")) return response;
    try {
      const data = await response.clone().json(), context = data?.context;
      if (!Array.isArray(context?.messages) || !Array.isArray(context.entryIds) || context.messages.length !== context.entryIds.length) return response;
      const params = new URLSearchParams(url.split("?")[1] || ""), scope = `${getCurrentSessionId()}:${params.get("leafId") || ""}`;
      if (historyAcceptedPage?.scope !== scope) {
        const loaded = window.__PI_ENH_GET_HISTORY_STATE__?.();
        const ids = loaded?.sessionId === getCurrentSessionId() && Array.isArray(loaded.entryIds) ? loaded.entryIds : Array.from(getChatScrollContainer()?.querySelectorAll("[data-entry-id]") || []).map((n) => n.getAttribute("data-entry-id"));
        historyAcceptedPage = { scope, ids: new Set(ids), cursor: null, hasMore: true };
      }
      const state = historyAcceptedPage, keep = []; context.entryIds.forEach((id, index) => { if (!state.ids.has(id)) { state.ids.add(id); keep.push(index); } });
      if (keep.length || !state.cursor) { state.cursor = context.oldestEntryId; state.hasMore = context.hasMore; } else if (context.hasMore === false) state.hasMore = false;
      if (keep.length === context.entryIds.length) return response;
      if (keep.length === 0 && context.hasMore) { state.cursor = context.oldestEntryId; return response; }
      return createCachedResponse({ ...data, context: { ...context, messages: keep.map((i) => context.messages[i]), entryIds: keep.map((i) => context.entryIds[i]), oldestEntryId: state.cursor, hasMore: state.hasMore } }, response.headers, "HISTORY-DEDUP");
    } catch (e) { return response; }
  }
  function clampMinimapTurnSetting(v, fb) { const n = Number(v); return Number.isFinite(n) && n >= 1 ? Math.min(1000, Math.round(n)) : fb; }
  function getMinimapHistorySettings() { return { initialTurns: clampMinimapTurnSetting(getPluginSetting("chat-minimap-navigator", "initialTurns"), 20), stepTurns: clampMinimapTurnSetting(getPluginSetting("chat-minimap-navigator", "stepTurns"), 20) }; }
  function setMinimapInitialTurns(v) { setPluginSetting("chat-minimap-navigator", "initialTurns", clampMinimapTurnSetting(v, 20)); }
  function setMinimapStepTurns(v) { setPluginSetting("chat-minimap-navigator", "stepTurns", clampMinimapTurnSetting(v, 20)); }
  function readMinimapHistoryState(loadedTurns) { return window.__PI_ENH_GET_HISTORY_STATE__?.(loadedTurns) || { hasMore: false, loading: false, totalTurns: Number(loadedTurns) || 0, loadedTurns: Number(loadedTurns) || 0 }; }
  function getNativeMinimapOpenRatio(clientY) { if (typeof clientY !== "number" || !Number.isFinite(clientY)) return undefined; const h = window.innerHeight || document.documentElement?.clientHeight || 0; return h > 0 ? Math.max(0, Math.min(1, clientY / h)) : undefined; }
  function openMinimapPreview(clientY) { if (!isPluginEnabled("chat-minimap-navigator")) return; if (typeof window.__PI_ENH_OPEN_MINIMAP__ === "function") window.__PI_ENH_OPEN_MINIMAP__(getNativeMinimapOpenRatio(clientY)); else window.dispatchEvent(new CustomEvent("pi:minimap-open", { detail: { ratio: getNativeMinimapOpenRatio(clientY) } })); }
  function closeMinimapPreview() { if (typeof window.__PI_ENH_CLOSE_MINIMAP__ === "function") window.__PI_ENH_CLOSE_MINIMAP__(); else window.dispatchEvent(new CustomEvent("pi:minimap-close")); }
  function animateCloseMinimapPreview(onComplete) { closeMinimapPreview(); if (typeof onComplete === "function") onComplete(); }
  function syncMinimapEnhancements() { const enabled = isPluginEnabled("chat-minimap-navigator"); window.dispatchEvent(new CustomEvent("pi:minimap-preferences-change", { detail: { enabled, ...getMinimapHistorySettings() } })); if (!enabled) closeMinimapPreview(); }
  window.__PI_ENH_OPEN_MINIMAP_PREVIEW__ = openMinimapPreview; window.__PI_ENH_CLOSE_MINIMAP_PREVIEW__ = closeMinimapPreview;
  window.__PI_ENH_ANIMATE_CLOSE_MINIMAP_PREVIEW__ = animateCloseMinimapPreview; window.__PI_ENH_GET_MINIMAP_HISTORY_SETTINGS__ = getMinimapHistorySettings;
  window.__PI_ENH_SET_MINIMAP_INITIAL_TURNS__ = setMinimapInitialTurns; window.__PI_ENH_SET_MINIMAP_STEP_TURNS__ = setMinimapStepTurns; window.__PI_ENH_SYNC_MINIMAP__ = syncMinimapEnhancements;
  function getChatScrollContainer() { return document.querySelector("[data-pi-native-scroll-owner]"); }
  function getChatContentContainer() { return document.querySelector(".chat-content"); }
  function syncScrollBottomPreferences() { window.dispatchEvent(new CustomEvent("pi:scroll-bottom-preferences", { detail: { enabled: isPluginEnabled("scroll-to-bottom") } })); }
  syncScrollBottomPreferences();
  const SESSION_SCROLL_STORAGE_KEY = "pi-enh-session-scroll-memory-v2";
  let sessionClickCaptureAttached = false;
  function saveCurrentSessionScrollForReload() { window.dispatchEvent(new Event("pi-chat-save-scroll-position")); try { return sessionStorage.getItem(SESSION_SCROLL_STORAGE_KEY); } catch (_) { return null; } }
  function isSessionScrollRestoring(sid = getCurrentSessionId()) { const s = getChatScrollContainer(); return s?.dataset?.piNativeScrollOwner === sid && s.dataset.piNativeScrollRestoring === "true"; }
  function cancelActiveScrollRestore() { window.dispatchEvent(new Event("pi-chat-cancel-scroll-restore")); }
  function releaseHistoryTailForMinimapNavigation() {
    const active = document.activeElement;
    if (active?.matches?.('.pi-enh-formatted-composer[contenteditable="true"], textarea.chat-input-textarea')) active.blur();
    const scroll = getChatScrollContainer();
    if (scroll) { const maxTop = Math.max(0, scroll.scrollHeight - scroll.clientHeight); if (maxTop > 120 && maxTop - scroll.scrollTop <= 8) { scroll.scrollTop = maxTop - 24; scroll.dispatchEvent(new Event("scroll")); } }
    const sid = typeof getCurrentSessionId === "function" ? getCurrentSessionId() : null;
    if (isSessionScrollRestoring(sid)) cancelActiveScrollRestore("minimap-navigation");
  }
  document.addEventListener("pi:minimap-navigation", releaseHistoryTailForMinimapNavigation); activeCleanups.push(() => document.removeEventListener("pi:minimap-navigation", releaseHistoryTailForMinimapNavigation));
  function armHistoryScrollRestore() { if (isPluginEnabled("history-scroll-stability") && typeof window.__PI_ENH_PREPARE_HISTORY_COMMIT__ === "function") window.__PI_ENH_PREPARE_HISTORY_COMMIT__(); }
  function beginHistoryPageRequest() { return null; }
  function cleanupHistoryScrollStability() { historyAcceptedPage = null; }
  function syncHistoryScrollStability() {}
  activeCleanups.push(cleanupHistoryScrollStability);
  function handleSessionSwitchPreflight(targetSid) { if (!targetSid) return; try { const e = sessionMemoryCache?.get?.(targetSid); if (e && e.needsFreshSync && !e.isRunning) { e._lastRevalidatedAt = 0; e._skipNextRevalidationUntil = 0; } } catch (e) {} }
  function syncSessionScrollTracking() {
    if (sessionClickCaptureAttached) return; sessionClickCaptureAttached = true;
    const onCapture = (event) => {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;
      if (typeof window.__PI_ENH_IS_SESSION_ACTION_CONTROL__ === "function" && window.__PI_ENH_IS_SESSION_ACTION_CONTROL__(target)) return;
      const sessionEl = target.closest("[data-pi-enh-session-id], [data-session-id], [data-search-session-id], .pi-enh-session-row-host, .session-row");
      const targetSid = sessionEl?.getAttribute("data-pi-enh-session-id") || sessionEl?.getAttribute("data-session-id") || sessionEl?.getAttribute("data-search-session-id");
      const currentSid = getCurrentSessionId();
      if (targetSid && targetSid !== currentSid) { if (currentSid && typeof clearTerminalReconcileTimers === "function") clearTerminalReconcileTimers(currentSid); handleSessionSwitchPreflight(targetSid); }
    }; addManagedListener(document, "pointerdown", onCapture, { capture: true, passive: true }); addManagedListener(document, "click", onCapture, { capture: true, passive: true });
  }
  function syncCompactionActiveState() { document.documentElement?.classList.toggle("pi-enh-compaction-collapse-active", isPluginEnabled("compaction-auto-collapse")); }
  function removeCompactionEnhancements() {
    for (const btn of document.querySelectorAll(".pi-enh-compaction-toggle-btn")) btn.remove();
    for (const el of document.querySelectorAll(".pi-enh-compaction-header")) { if (el._piEnhCompactionHeaderClick) { try { el.removeEventListener("click", el._piEnhCompactionHeaderClick); } catch (e) {} el._piEnhCompactionHeaderClick = null; } el.classList.remove("pi-enh-compaction-header"); el.removeAttribute("data-user-expanded"); }
    for (const el of document.querySelectorAll(".pi-enh-compaction-body")) { el.classList.remove("pi-enh-compaction-body"); el.removeAttribute("data-user-expanded"); el.style.display = ""; }
  }
  function getCurrentSessionId() { return new URLSearchParams(window.location.search).get("session"); }
  let observedSessionId = getCurrentSessionId();
  function hasCompleteTurnStart(messages) { if (!messages || messages.length === 0) return false; const firstUserIndex = messages.findIndex((m) => m.role === "user"); if (firstUserIndex <= 0) return firstUserIndex === 0; const priorMsg = messages[firstUserIndex - 1]; return priorMsg.role !== "toolResult" && !(priorMsg.role === "assistant" && priorMsg.stopReason === "toolUse"); }
  let metricsScheduleToken = 0, metricsScheduleTimer = null, metricsAbortController = null;
  function scheduleCurrentSessionMetrics(delay = 0) {
    const token = ++metricsScheduleToken;
    try { metricsAbortController?.abort(); } catch (e) {}
    metricsAbortController = null;
    if (metricsScheduleTimer !== null) { try { clearManagedTimeout(metricsScheduleTimer); } catch (e) {} metricsScheduleTimer = null; }
    const effectiveDelay = isMobileEnvironment() ? Math.max(500, delay) : delay;
    const timer = addManagedTimeout(() => {
      if (metricsScheduleTimer === timer) metricsScheduleTimer = null;
      if (token !== metricsScheduleToken || isDisposed) return;
      const controller = typeof AbortController === "function" ? new AbortController() : null; metricsAbortController = controller;
      Promise.resolve(fetchCurrentSessionMetrics(controller?.signal)).finally(() => { if (metricsAbortController === controller) metricsAbortController = null; });
    }, effectiveDelay); metricsScheduleTimer = timer;
  }
  let lastNativeMetricsInput = null;
  async function fetchSessionDataWithTurnStart(sessionId, signal) {
    if (signal?.aborted || isDisposed) return null;
    const options = "deferThinking=1&deferMedia=1&metricsOnly=1", encodedId = encodeURIComponent(sessionId);
    const memEntry = typeof sessionMemoryCache !== "undefined" ? sessionMemoryCache.get(sessionId) : null;
    const memHit = (memEntry && !memEntry.isRunning && !memEntry.needsFreshSync && !memEntry.hasPendingAgentEnd) ? findCompatibleSessionDetail(memEntry, `/api/sessions/${encodedId}?deferThinking=1&deferMedia=1&tail=1000`) : null;
    const nativeReader = window.__PI_WEB_GET_RESIDENT_SESSION_DATA__;
    if (sessionId.startsWith("codex:") && typeof nativeReader !== "function") return null;
    let data = typeof nativeReader === "function" ? nativeReader(sessionId) : null;
    if (typeof nativeReader === "function" && !data) return null;
    const nativeInput = data ? { sessionId, messages: data.context?.messages, entryIds: data.context?.entryIds, tree: data.tree } : null;
    if (nativeInput && lastNativeMetricsInput?.sessionId === sessionId && lastNativeMetricsInput.messages === nativeInput.messages && lastNativeMetricsInput.entryIds === nativeInput.entryIds && lastNativeMetricsInput.tree === nativeInput.tree) return null;
    if (!data) {
      if (memHit?.data?.context?.messages?.length) data = memHit.data; else if (inFlightSessionDetailRequests.has(sessionId)) data = await inFlightSessionDetailRequests.get(sessionId);
      if (!data) { const response = await fetch(`/api/sessions/${encodedId}?${options}&tail=1000`, signal ? { signal } : undefined); if (signal?.aborted || isDisposed || !response || !response.ok) return null; data = await response.json(); }
    }
    if (signal?.aborted || isDisposed) return null;
    let context = data?.context, pagesLoaded = 0;
    if (sessionId.startsWith("codex:") && context?.hasMore && (!hasCompleteTurnStart(context.messages) || context.messages?.[0]?.role === "user")) return null;
    while (context?.hasMore && (!hasCompleteTurnStart(context.messages) || context.messages?.[0]?.role === "user") && context.oldestEntryId && pagesLoaded < 10) {
      if (signal?.aborted || isDisposed) return null;
      const olderResponse = await fetch(`/api/sessions/${encodedId}/context?${options}&before=${encodeURIComponent(context.oldestEntryId)}&tail=1000`, signal ? { signal } : undefined);
      if (signal?.aborted || isDisposed || !olderResponse || !olderResponse.ok) break;
      const olderData = await olderResponse.json();
      if (signal?.aborted || isDisposed || !olderData?.context?.messages?.length) break;
      context = { ...context, messages: [...olderData.context.messages, ...context.messages], entryIds: [...(olderData.context.entryIds || []), ...(context.entryIds || [])], oldestEntryId: olderData.context.oldestEntryId, hasMore: olderData.context.hasMore };
      data = { ...data, context }; pagesLoaded += 1;
    }
    if (signal?.aborted || isDisposed) return null;
    if (nativeInput && getCurrentSessionId() === sessionId) lastNativeMetricsInput = nativeInput;
    return data;
  }
  function fetchCurrentSessionMetrics(signal) { if (isDisposed || isLoginPage()) return; try { const sessionId = getCurrentSessionId(); observedSessionId = sessionId || null; if (sessionId) return fetchSessionDataWithTurnStart(sessionId, signal).then((data) => { if (!signal?.aborted && !isDisposed && data && getCurrentSessionId() === sessionId) parseSessionData(data, sessionId); }).catch(() => {}); } catch (e) {} }
  function syncAllDurationBadges() { 
    if (!isPluginEnabled("turn-duration")) {
      for (const host of document.querySelectorAll(MESSAGE_METRICS_HOST_SELECTOR)) {
        for (const staleBadge of host.querySelectorAll(".pi-enh-duration-badge")) {
          staleBadge.remove();
        }
      }
      return;
    }
    const isRunning = (typeof isLiveRunning === "function" ? isLiveRunning() : Boolean(findActiveStopButton())) || Boolean(document.querySelector(".animate-spin"));
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    const userMsgs = findUserMessages();
    const lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
    for (let i = 0; i < assistantMsgs.length; i++) {
      const msg = assistantMsgs[i];
      const host = findMessageMetricsHost(msg);
      if (!host) continue;
      if (host.hasAttribute("data-pi-native-duration-owner")) continue;
      const entryId = getMessageEntryId(msg);
      const metrics = entryId ? knownTurnMetrics.get(entryId) : null;
      if (isRunning && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function") {
        const isPreceding = Boolean(lastUserMsg.compareDocumentPosition(msg) & 2);
        if (!isPreceding && msg !== lastUserMsg) {
          continue;
        }
      }
      if (!metrics) {
        let isKnownTool = false;
        for (const m of knownTurnMetrics.values()) {
          if (m.toolEntryIds && m.toolEntryIds.includes(entryId)) {
            isKnownTool = true;
            break;
          }
        }
        const existingBadge = host.querySelector(".pi-enh-duration-badge");
        const hasValidExistingBadge = existingBadge && Number(existingBadge.getAttribute("data-total-sec")) > 0;
        if (hasValidExistingBadge && !isKnownTool) {
          continue;
        }
        for (const staleBadge of host.querySelectorAll(".pi-enh-duration-badge")) {
          staleBadge.remove();
        }
        continue;
      }
      insertDurationBadge(
        msg,
        metrics.totalSec,
        metrics.queueSec,
        metrics.toolCounts,
        metrics.uTime,
        metrics.aTime,
        metrics.activeSec,
        metrics.pausedSec,
        metrics.steerCount,
        metrics.interruptCount
      );
    }
  }

  const MARKDOWN_LIST_FIX_STYLE_ID = "pi-enh-markdown-list-fix-style";
  function ensureMarkdownListNumberFixStyle() {
    if (typeof document === "undefined" || document.getElementById(MARKDOWN_LIST_FIX_STYLE_ID)) return;
    const style = document.createElement("style"); style.id = MARKDOWN_LIST_FIX_STYLE_ID;
    style.textContent = `.markdown-body ol{padding-left:32px!important}@media(max-width:640px){.markdown-body ol{padding-left:34px!important}}header,[data-mobile-toolbar="true"],#mobile-toolbar-actions,.sidebar-container,.chat-composer-footer,.chat-composer-card:not(textarea):not(input),.chat-composer-goal-host,.chat-composer-goal-summary,.extension-status-shelf,.extension-status-line,.assistant-message-copy,.pi-enh-turn-number-badge,[data-message-role="assistant"]>div:first-child,button,summary{-webkit-user-select:none!important;user-select:none!important}.markdown-body,.markdown-user-message,textarea,input{-webkit-user-select:text!important;user-select:text!important}`;
    (document.head || document.documentElement).appendChild(style);
  }
  ensureMarkdownListNumberFixStyle();
  const syncOperationErrors = new Map();
  function recordSyncStepError(fnName, err) {
    const errorObj = err instanceof Error ? err : new Error(String(err || "Unknown sync operation error"));
    const errSig = `${fnName}:${errorObj.name || "Error"}:${errorObj.message || ""}`, now = Date.now(), existing = syncOperationErrors.get(fnName);
    if (existing && existing.signature === errSig && (now - existing.lastLoggedAt) < 10000) return;
    if (syncOperationErrors.size >= 50 && !syncOperationErrors.has(fnName)) { const k = syncOperationErrors.keys().next().value; if (k) syncOperationErrors.delete(k); }
    syncOperationErrors.set(fnName, { signature: errSig, error: errorObj, lastLoggedAt: now }); console.error(`[Pi Web Enhancements] Sync operation "${fnName}" failed:`, errorObj);
  }
  function executeSyncStep(fn) {
    if (isDisposed || typeof fn !== "function") return;
    const fnName = fn.name || "anonymousSyncStep";
    try {
      const result = fn();
      if (result && typeof result.then === "function") result.then(() => { if (!isDisposed) syncOperationErrors.delete(fnName); }, (err) => { if (!isDisposed) recordSyncStepError(fnName, err); }); else syncOperationErrors.delete(fnName);
    } catch (err) { recordSyncStepError(fnName, err); }
  }
  let lastFullDomSyncTime = performance.now();
  const ALL_SYNC_STEPS = [
    { fn: syncModelScopeWarnings, scope: "full" }, { fn: hideQuickActionAnalysisCards, scope: "full" }, { fn: syncQuickActionButtons, scope: "full" }, { fn: syncBottomShortcutsBar, scope: "full" }, { fn: syncProjectStatusIndicators, scope: "full" }, { fn: syncSessionBatchActions, scope: "full" }, { fn: syncSessionItemCompact, scope: "full" }, { fn: syncSessionColorEffects, scope: "full" }, { fn: syncSessionSectionHeaders, scope: "full" }, { fn: syncSessionSearchTagFilterBar, scope: "full" }, { fn: highlightSearchResultsKeywords, scope: "full" }, { fn: syncSearchResultsArchivedDecoration, scope: "full" }, { fn: syncComposerImageZoom, scope: "full" }, { fn: syncRunningModelSwitch, scope: "full" }, { fn: syncComposerToolButtons, scope: "full" }, { fn: syncComposerMarkdownFormat, scope: "full" }, { fn: syncComposerModes, scope: "full" }, { fn: syncAtMentionPluginsFeature, scope: "full" }, { fn: syncImageDblClickPreview, scope: "full" }, { fn: () => typeof window.__PI_ENH_SCAN_NATIVE_NOTICES__ === "function" && window.__PI_ENH_SCAN_NATIVE_NOTICES__(document), scope: "full" },
  ];
  function isSyncTargetHardIgnored(el) {
    if (!el) return false;
    if (typeof isHardIgnoredNativeReactElement === "function" && isHardIgnoredNativeReactElement(el)) {
      return true;
    }
    return typeof el.closest === "function" && Boolean(el.closest(
      '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], ' +
      '[data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], ' +
      '[data-native-owner], [data-minimap-native-owner], ' +
      '.slash-command-menu, [data-slash-menu], [data-pi-slash-menu], ' +
      '.at-mention-menu, [data-pi-at-mention-plugin-menu="true"]'
    ));
  }

  function runAllSyncOperations(scopeOrOptions) {
    if (isDisposed) return;
    if (scopeOrOptions && typeof scopeOrOptions === "object" && isSyncTargetHardIgnored(scopeOrOptions.target || scopeOrOptions.container)) {
      return;
    }
    const targetScope = (typeof scopeOrOptions === "string" ? scopeOrOptions : scopeOrOptions?.scope) === "chat-text"
      ? "chat-text"
      : "full";

    if (targetScope === "full") {
      lastFullDomSyncTime = performance.now();
    }

    withMutationGuard(() => {
      if (isDisposed) return;
      for (let i = 0; i < ALL_SYNC_STEPS.length; i++) {
        if (isDisposed) return;
        const step = ALL_SYNC_STEPS[i];
        if (targetScope === "chat-text" && step.scope !== "chat-text") {
          continue;
        }
        executeSyncStep(step.fn);
      }
    });
  }
  window.__PI_ENH_RUN_ALL_SYNC_OPERATIONS__ = runAllSyncOperations; window.__PI_ENH_EXECUTE_SYNC_STEP__ = executeSyncStep; window.__PI_ENH_SYNC_OPERATION_ERRORS__ = syncOperationErrors; setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
  let mainSyncIntervalId = null;
  let lastRecordedRunningState = false;
  function reconcileSessionViewLifecycle(reason = "event") {
    if (isDisposed || isLoginPage()) return;
    const isRunning = typeof isChatSessionRunning === "function" && isChatSessionRunning(), runningStateChanged = lastRecordedRunningState !== isRunning;
    if (lastRecordedRunningState && !isRunning) { if (typeof notifyChatStreamingEnded === "function") notifyChatStreamingEnded(); scheduleCurrentSessionMetrics(50); scheduleCurrentSessionMetrics(300); if (typeof refreshQuickActionSelection === "function" && !window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(true); }
    lastRecordedRunningState = isRunning;
    let sessionChanged = false;
    const sessionId = getCurrentSessionId();
    if (sessionId !== observedSessionId) {
      sessionChanged = true; observedSessionId = sessionId; autoLoadEarlierTriggered = false; handleSessionSwitchLiveCleanup();
      if (isPluginEnabled("task-tool-auto-collapse")) syncAllTaskToolAutoCollapse(); syncComposerMarkdownFormat(); syncComposerModes(); syncComposerQueuePanel(); scheduleCurrentSessionMetrics(300);
      if (sessionId && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(sessionId, { reason: "session_switch" });
    }
    if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext();
    const isForeground = typeof document === "undefined" || document.visibilityState !== "hidden";
    if (isForeground && (sessionChanged || runningStateChanged || reason === "visibility" || reason === "state-change")) { if (typeof scheduleDomSync === "function") scheduleDomSync("full"); }
  }
  addManagedListener(window, "online", () => { refreshProjectInteractions(); const id = getActiveSessionId() || getCurrentSessionId(); if (id) scheduleTerminalSyncCheck(id, { reason: "online", force: true }); });
  addManagedListener(window, "resize", () => { syncSessionItemCompact(); syncMinimapEnhancements(); });
  addManagedListener(window, "pi-native-session-data-change", (e) => { if (e.detail?.sessionId === getCurrentSessionId()) scheduleCurrentSessionMetrics(0); reconcileSessionViewLifecycle("session-data"); });
  addManagedListener(window, "pi-enh-state-change", () => reconcileSessionViewLifecycle("state-change"));
  addManagedListener(document, "visibilitychange", () => {
    setProjectStatusMonitoring(isPluginEnabled("project-status-indicator"));
    if (document.visibilityState === "visible") { syncProjectStatusIndicators(); const id = getActiveSessionId() || getCurrentSessionId(); if (id && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(id, { reason: "visibility" }); reconcileSessionViewLifecycle("visibility"); }
  });
  addManagedListener(window, "pageshow", (e) => {
    if (e.persisted) { if (document.visibilityState !== "hidden") setProjectStatusMonitoring(isPluginEnabled("project-status-indicator")); const id = getActiveSessionId() || getCurrentSessionId(); if (id && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(id, { reason: "pageshow" }); if (document.visibilityState !== "hidden") reconcileSessionViewLifecycle("pageshow"); }
  }); addManagedListener(window, "pagehide", () => setProjectStatusMonitoring(false));
  activeCleanups.push(() => {
    projectStatusDisposed = true; setProjectStatusMonitoring(false);
    for (const k of ["__PI_ENH_CLEAR_SESSION_ATTENTION__", "__PI_ENH_MARK_LOCAL_ACTIVE_SESSION_ATTENTION__", "__PI_ENH_GET_EFFECTIVE_PROJECT_STATUS_ENTRY__", "__PI_ENH_ACKNOWLEDGE_SESSION_ERROR__", "__PI_ENH_GET_CURRENT_PROJECT_STATUS_KEY__", "__PI_ENH_GET_CURRENT_EFFECTIVE_STATUS__", "__PI_ENH_GET_PROJECT_STATUS_FOR_SUMMARY__", "__PI_ENH_GET_PROJECT_ACTIVITY__", "__PI_ENH_RUNNING_SNAPSHOT__"]) { if (window[k]) delete window[k]; }
    removeProjectStatusIndicators();
  }); scheduleCurrentSessionMetrics(200);
  let lastNativeHistoryUrl = window.location.href;
  addManagedListener(window, "popstate", () => {
    const currentUrl = window.location.href;
    if (window.__PI_ENH_NATIVE_STATE_API__ && currentUrl === lastNativeHistoryUrl) return; lastNativeHistoryUrl = currentUrl;
    clearHistorySyncWarning(); handleSessionSwitchLiveCleanup(); syncComposerMarkdownFormat(); syncComposerModes(); syncComposerQueuePanel();
    if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext(); scheduleCurrentSessionMetrics(0); if (typeof reconcileSessionViewLifecycle === "function") reconcileSessionViewLifecycle("popstate");
    try {
      const sid = getSessionIdFromCurrentUrl();
      if (sid && typeof markProjectCompletionRead === "function") { markProjectCompletionRead(sid); if (typeof syncProjectStatusIndicators === "function") syncProjectStatusIndicators(); }
      if (sid && typeof scheduleTerminalSyncCheck === "function") scheduleTerminalSyncCheck(sid, { reason: "session_switch" });
    } catch (e) {}
  });
  addManagedListener(window, "beforeunload", () => { saveCurrentSessionScrollForReload(); if (typeof saveCurrentComposerDraft === "function") saveCurrentComposerDraft(); });
  addManagedListener(window, "pagehide", () => { saveCurrentSessionScrollForReload(); if (typeof saveCurrentComposerDraft === "function") saveCurrentComposerDraft(); });
  for (const method of ["pushState", "replaceState"]) {
    const original = window.history && window.history[method];
    if (typeof original !== "function" || original.__piEnhDurationWrapped) continue;
    const wrapped = function (...args) {
      if (window.__PI_ENH_NATIVE_STATE_API__) {
        let sameNativeUrl = false;
        try {
          const current = new URL(window.location.href), next = new URL(args[2] == null ? current.href : args[2], current.href);
          sameNativeUrl = !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(current.pathname.replace(/^\/+|\/+$/g, "")) && next.href === current.href;
        } catch (_) {}
        if (sameNativeUrl) return original.apply(this, args);
      }
      if (args.length >= 3 && typeof args[2] === "string") {
        try {
          const rawArg = args[2], parsed = new URL(rawArg, window.location.href), rawPath = parsed.pathname.replace(/^\/+|\/+$/g, "");
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawPath)) {
            if (!parsed.searchParams.has("session")) parsed.searchParams.set("session", rawPath);
            parsed.pathname = "/"; args[2] = parsed.pathname + (parsed.search || "");
          } else if (rawArg.startsWith("?") && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(window.location.pathname.replace(/^\/+|\/+$/g, ""))) {
            args[2] = "/" + rawArg;
          }
        } catch (e) {}
      }
      clearHistorySyncWarning(); handleSessionSwitchLiveCleanup();
      const currentSidBefore = getCurrentSessionId();
      saveCurrentComposerDraft();
      const result = original.apply(this, args);
      lastNativeHistoryUrl = window.location.href;
      if (typeof syncComposerDraftSessionContext === "function") syncComposerDraftSessionContext();
      const newSessionId = getCurrentSessionId();
      if (newSessionId && newSessionId !== currentSidBefore && typeof scheduleTerminalSyncCheck === "function") {
        scheduleTerminalSyncCheck(newSessionId, { reason: "session_switch" });
      }
      if (typeof reconcileSessionViewLifecycle === "function") reconcileSessionViewLifecycle(method);
      scheduleCurrentSessionMetrics(0);
      return result;
    };
    wrapped.__piEnhDurationWrapped = true;
    window.history[method] = wrapped;
    activeCleanups.push(() => { if (window.history[method] === wrapped) window.history[method] = original; });
  }

  // ==========================================
  /* @pi-chunk:secondary-ui:start */
  function formatModelDisplayName(rawModel) {
    if (!rawModel || rawModel === "默认模型" || rawModel === "unknown" || rawModel === "未知") return "未知模型";
    return String(rawModel).trim().replace(/^[a-zA-Z0-9_\-\.]+\//, "").replace(/^models?\//i, "").replace(/-/g, " ");
  }
  function formatTurnUsageText(u, stepCount) {
    const q = [];
    if (u.input) q.push(`${u.input.toLocaleString()} in`);
    if (u.output) q.push(`${u.output.toLocaleString()} out`);
    if (u.cacheRead) q.push(`${u.cacheRead.toLocaleString()} cache R`);
    if (u.cacheWrite) q.push(`${u.cacheWrite.toLocaleString()} cache W`);
    if (typeof u.cost === "number" && u.cost > 0) q.push(`$${u.cost.toFixed(4)}`);
    const partsText = q.join(" · ");
    return stepCount > 1 ? `总计 ${partsText} (${stepCount}步)` : partsText;
  }
  function renderTurnUsageHTML(targetText) {
    if (!targetText) return "";
    return targetText.split(" · ").map((p) => p.trim()).filter(Boolean).map((part) => {
      const m = part.match(/^(.*?)(\s*\(\d+步\))$/);
      if (m) return `${m[1].trim() ? `<span class="pi-enh-usage-chunk">${m[1].trim()}</span> ` : ""}<span class="pi-enh-usage-chunk">${m[2].trim()}</span>`;
      return `<span class="pi-enh-usage-chunk">${part}</span>`;
    }).join(' <span class="pi-enh-usage-dot">·</span> ');
  }
  function clearTurnUsageBadge(usageBadge) {
    if (!usageBadge) return;
    if (usageTooltip?.__currentBadge === usageBadge) hideUsageTooltip();
    usageBadge.remove();
  }
  function syncAllUsageBadges() {
    const enabled = isPluginEnabled("turn-usage-total");
    const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]');
    for (const msg of assistantMsgs) {
      const host = findMessageMetricsHost(msg);
      if (!host) continue;
      let usageBadge = host.querySelector(".pi-enh-usage-badge");
      if (host.hasAttribute("data-pi-native-usage-owner")) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      if (!enabled) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      const entryId = getMessageEntryId(msg);
      const metrics = entryId ? knownTurnMetrics.get(entryId) : null;
      let turnUsage = metrics?.turnUsage || null;
      let lastStepUsage = metrics?.lastStepUsage || null;
      if (!turnUsage) {
        clearTurnUsageBadge(usageBadge);
        continue;
      }
      const stepCount = turnUsage.stepCount || 1;
      const targetText = formatTurnUsageText(turnUsage, stepCount, lastStepUsage);
      if (!usageBadge) {
        usageBadge = document.createElement("span");
        usageBadge.className = "pi-enh-usage-badge";
        host.appendChild(usageBadge);
      }
      const badgeMarginTop = host.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
      if (usageBadge.style.marginTop !== badgeMarginTop) usageBadge.style.marginTop = badgeMarginTop;
      const badgeText = stepCount > 1 ? targetText : "用量明细";
      const renderedText = usageBadge.getAttribute("data-pi-enh-rendered-text");
      if (renderedText !== targetText) {
        usageBadge.setAttribute("data-pi-enh-rendered-text", targetText);
        usageBadge.innerHTML = stepCount > 1 ? renderTurnUsageHTML(targetText) : badgeText;
      }
      usageBadge.setAttribute("data-turn-usage", JSON.stringify(turnUsage));
      if (lastStepUsage) {
        usageBadge.setAttribute("data-last-step-usage", JSON.stringify(lastStepUsage));
      } else {
        usageBadge.removeAttribute("data-last-step-usage");
      }
      const modelDisplayName = formatModelDisplayName(turnUsage.model);
      usageBadge.setAttribute("title", `点击查看 ${modelDisplayName} 回合真实消耗与 DeepSeek 折算明细`);
      usageBadge.style.cursor = "pointer";
    }
  }

  function syncCompactionCards() {
    syncCompactionActiveState();
    if (!isPluginEnabled("compaction-auto-collapse")) { removeCompactionEnhancements(); return; }
    for (const s of Array.from(document.querySelectorAll("span"))) {
      if ((s.textContent || "").trim() !== "compaction" || s.closest?.('[data-pi-native-compaction="true"]')) continue;
      const header = s.parentElement, body = header ? (header.nextElementSibling || header.nextSibling) : null;
      if (!header || !body) continue; header.classList.add("pi-enh-compaction-header"); body.classList.add("pi-enh-compaction-body");
      let toggleBtn = header.querySelector(".pi-enh-compaction-toggle-btn");
      if (!toggleBtn) {
        toggleBtn = document.createElement("button"); toggleBtn.type = "button"; toggleBtn.className = "pi-enh-compaction-toggle-btn";
        toggleBtn.setAttribute("aria-expanded", "false"); toggleBtn.setAttribute("title", "展开/收起压缩摘要"); toggleBtn.setAttribute("aria-label", "展开/收起压缩摘要");
        toggleBtn.innerHTML = `<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-compaction-arrow"><polyline points="2 3.5 5 6.5 8 3.5"></polyline></svg>`;
        if (!Array.from(header.children).some((c) => c !== toggleBtn && (c.style?.marginLeft === "auto" || c.style?.marginInlineStart === "auto"))) toggleBtn.style.marginLeft = "auto"; header.appendChild(toggleBtn);
        const handleToggle = (e) => {
          e.stopPropagation();
          const next = toggleBtn.getAttribute("aria-expanded") !== "true"; toggleBtn.setAttribute("aria-expanded", next ? "true" : "false");
          const arrow = toggleBtn.querySelector(".pi-enh-compaction-arrow"); if (arrow) arrow.style.transform = next ? "rotate(180deg)" : "none";
          if (next) { header.setAttribute("data-user-expanded", "true"); body.setAttribute("data-user-expanded", "true"); body.style.display = ""; }
          else { header.removeAttribute("data-user-expanded"); body.removeAttribute("data-user-expanded"); body.style.display = "none"; }
        }; toggleBtn.addEventListener("click", handleToggle); header._piEnhCompactionHeaderClick = (e) => { if (e.target !== toggleBtn && !toggleBtn.contains(e.target)) handleToggle(e); }; header.addEventListener("click", header._piEnhCompactionHeaderClick);
      }
      const isExpanded = toggleBtn.getAttribute("aria-expanded") === "true";
      if (!isExpanded) { header.removeAttribute("data-user-expanded"); body.style.display = "none"; }
      else { header.setAttribute("data-user-expanded", "true"); body.style.display = ""; }
    }
  }
  const CODE_SCAN_GUARD_MARKER = "data-pi-code-scan-guard";
  const CODE_SCAN_GUARD_ATTRIBUTES = { translate: "no", spellcheck: "false", autocorrect: "off", autocapitalize: "off" };
  function protectCodeBlockElement(element) {
    if (!element || element.getAttribute?.("data-pi-native-code-guard") === "true" || element.closest?.('[data-pi-native-code-guard="true"]')) return;
    if (!element.hasAttribute(CODE_SCAN_GUARD_MARKER)) { const prev = {}; for (const name of Object.keys(CODE_SCAN_GUARD_ATTRIBUTES)) prev[name] = element.getAttribute(name); element.setAttribute(CODE_SCAN_GUARD_MARKER, JSON.stringify(prev)); }
    for (const [k, v] of Object.entries(CODE_SCAN_GUARD_ATTRIBUTES)) if (element.getAttribute(k) !== v) element.setAttribute(k, v); element.classList?.add("notranslate");
  }
  function restoreCodeBlockScanAttributes() { for (const el of document.querySelectorAll(`[${CODE_SCAN_GUARD_MARKER}]`)) { let prev = {}; try { prev = JSON.parse(el.getAttribute(CODE_SCAN_GUARD_MARKER) || "{}"); } catch (e) {} for (const k of Object.keys(CODE_SCAN_GUARD_ATTRIBUTES)) { if (prev[k] == null) el.removeAttribute(k); else el.setAttribute(k, prev[k]); } el.removeAttribute(CODE_SCAN_GUARD_MARKER); } }
  function startCodeBlockScanGuard() { if (!isPluginEnabled("code-block-scan-guard")) return; const root = document.body || document.documentElement; if (!root) return; if (root.matches?.("pre, code, pre code, .markdown-body pre, .markdown-body code")) protectCodeBlockElement(root); for (const el of root.querySelectorAll("pre, code, .markdown-body pre, .markdown-body code")) protectCodeBlockElement(el); }
  function stopCodeBlockScanGuard() { restoreCodeBlockScanAttributes(); }
  activeCleanups.push(() => { try { stopCodeBlockScanGuard(); } catch (e) {} });
  function extractLocalPath(raw) {
    if (typeof raw !== "string") return null;
    const text = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim();
    if (!text || text.includes("\n") || text.length > 260) return null;
    if (/^file:\/\/\/[a-zA-Z]:/i.test(text)) { let p = text.replace(/^file:\/\/\//i, ""); try { p = decodeURIComponent(p); } catch (e) {} return p.replace(/\//g, "\\"); }
    if (/^file:\/\/\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) { let p = text.replace(/^file:\/\//i, ""); try { p = decodeURIComponent(p); } catch (e) {} return p; }
    if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(text)) return text;
    if (/^[a-zA-Z]:[\\/]/i.test(text) || /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+/i.test(text)) return text.replace(/\//g, "\\");
    return null;
  }
  function triggerSilentProtocol(url) { try { let frame = document.getElementById("pi-enh-protocol-frame"); if (!frame) { frame = document.createElement("iframe"); frame.id = "pi-enh-protocol-frame"; frame.style.display = "none"; document.body.appendChild(frame); } frame.src = url; } catch (err) { window.location.href = url; } }
  function flashPathBtn(btn, tempText, duration = 1200) {
    if (!btn.hasAttribute("data-orig-icon")) btn.setAttribute("data-orig-icon", btn.innerHTML);
    const orig = btn.getAttribute("data-orig-icon"); btn.innerHTML = tempText || "✓"; btn.classList.add("flashed");
    if (btn._flashTimer) clearTimeout(btn._flashTimer); btn._flashTimer = setTimeout(() => { btn.innerHTML = orig; btn.classList.remove("flashed"); btn.removeAttribute("data-orig-icon"); btn._flashTimer = null; }, duration);
  }
  function normalizeToLocalFsPath(raw) {
    if (!raw || typeof raw !== "string") return null;
    const s = raw.trim().replace(/^[`"']+|[`"']+$/g, "").trim(); if (!s) return null;
    if (/^file:\/\//i.test(s)) {
      try { const u = new URL(s); if (u.protocol === "file:") { const p = decodeURIComponent(u.pathname || ""); return u.hostname ? `//${u.hostname}${p.startsWith("/") ? p : "/" + p}` : (/^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p); } }
      catch (e) { let p = s.replace(/^file:\/\/\//i, "/").replace(/^file:\/\//i, "/"); try { p = decodeURIComponent(p); } catch (_) {} return /^\/[a-zA-Z]:\//.test(p) ? p.slice(1) : p; }
    }
    let decoded = s.split("#")[0].split("?")[0].trim();
    try { decoded = decodeURIComponent(decoded); } catch (e) {}
    if (/^\/(workspace|root|home|srv|volume\d+|tmp|var|opt|etc)\//i.test(decoded)) return decoded;
    return /^[a-zA-Z]:[\\/]/i.test(decoded) ? decoded.replace(/\\/g, "/") : null;
  }
  function getActiveSessionIdForFileApi() { try { if (typeof getCurrentSessionId === "function") { const sid = getCurrentSessionId(); if (sid) return sid; } if (typeof window !== "undefined" && window.location?.search) return new URLSearchParams(window.location.search).get("session") || ""; } catch (e) {} return ""; }
  function buildLocalFileApiUrl(rawPath, explicitSessionId) { const fsPath = normalizeToLocalFsPath(rawPath); if (!fsPath) return null; const enc = fsPath.split("/").filter(Boolean).map((seg) => encodeURIComponent(seg)).join("/"), sid = explicitSessionId || getActiveSessionIdForFileApi(); return `/api/files/${enc}?type=download${sid ? `&sessionId=${encodeURIComponent(sid)}` : ""}`; }
  window.__PI_ENH_BUILD_LOCAL_FILE_API_URL__ = buildLocalFileApiUrl;
  const _sessionMdImgCache = new Map();
  async function fetchSessionMarkdownImages(sessionId) {
    if (!sessionId) return [];
    const cached = _sessionMdImgCache.get(sessionId);
    if (cached?.ts && Date.now() - cached.ts < 8000) return cached.items;
    if (cached?.promise) return cached.promise;
    const promise = (async () => {
      try {
        const resp = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}?tail=120`); if (!resp || !resp.ok) return [];
        const data = await resp.json(), imgs = [], re = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
        for (const msg of data?.context?.messages || []) { const texts = typeof msg?.content === "string" ? [msg.content] : (Array.isArray(msg?.content) ? msg.content.map((b) => b?.text || "") : []); for (const t of texts) { let m; while (t && (m = re.exec(t)) !== null) { const apiUrl = buildLocalFileApiUrl(m[2], sessionId); if (apiUrl) imgs.push({ alt: (m[1] || "").trim(), rawSrc: m[2], apiUrl }); } } }
        _sessionMdImgCache.set(sessionId, { ts: Date.now(), items: imgs }); return imgs;
      } catch (e) { return []; }
    })(); _sessionMdImgCache.set(sessionId, { promise }); return promise;
  }
  function syncLocalMarkdownImages() {
    if (!document.querySelectorAll) return;
    const sid = getActiveSessionIdForFileApi();
    const imgs = document.querySelectorAll(
      ".markdown-body img:not([data-pi-img-resolved]), [data-chat-scroll-container] img:not([data-pi-img-resolved]), main img:not([data-pi-img-resolved])"
    );
    for (const img of imgs) {
      if (img.getAttribute("data-pi-native-markdown-image") === "true" ||
          img.closest?.('[data-user-message-images="true"]')) continue;
      const rawSrc = (img.getAttribute("src") || "").trim();
      if (rawSrc) {
        if (rawSrc.startsWith("/api/files/")) {
          if (sid && !rawSrc.includes("sessionId=")) {
            const sep = rawSrc.includes("?") ? "&" : "?";
            img.setAttribute("src", `${rawSrc}${sep}sessionId=${encodeURIComponent(sid)}`);
          }
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        const mappedUrl = buildLocalFileApiUrl(rawSrc, sid);
        if (mappedUrl) {
          img.setAttribute("data-orig-src", rawSrc);
          img.setAttribute("src", mappedUrl);
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        if (/^(https?:|data:|blob:)/i.test(rawSrc)) {
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
      }
      if (!rawSrc) {
        const container = img.closest?.(".markdown-body") || img.parentElement;
        let recoveredUrl = null;
        if (container && typeof container.querySelectorAll === "function") {
          const links = container.querySelectorAll("a[href]");
          for (const a of links) {
            const href = (a.getAttribute("href") || "").trim();
            const cleanHref = href.split("?")[0].split("#")[0];
            if (/\.(png|jpg|jpeg|gif|webp|svg|bmp|avif)$/i.test(cleanHref)) {
              const apiUrl = buildLocalFileApiUrl(href, sid);
              if (apiUrl) {
                recoveredUrl = apiUrl;
                break;
              }
            }
          }
        }
        if (recoveredUrl) {
          img.setAttribute("src", recoveredUrl);
          img.setAttribute("data-pi-img-resolved", "true");
          continue;
        }
        if (sid && !img.hasAttribute("data-pi-img-fetching")) {
          img.setAttribute("data-pi-img-fetching", "true");
          const altText = (img.getAttribute("alt") || "").trim();
          fetchSessionMarkdownImages(sid).then((list) => {
            if (!Array.isArray(list) || list.length === 0) return;
            const match = (altText && list.find((item) => item.alt === altText)) || list[list.length - 1];
            if (match && match.apiUrl && !img.getAttribute("src") &&
                !img.closest?.('[data-user-message-images="true"]')) {
              img.setAttribute("src", match.apiUrl);
              img.setAttribute("data-pi-img-resolved", "true");
            }
          });
        }
      }
    }
  }

  function syncLocalPathLauncher() {
    if (!isPluginEnabled("local-path-launcher")) { removeLocalPathLauncher(); return; }
    syncLocalMarkdownImages();
    for (const leaked of document.querySelectorAll("#file-panel .pi-enh-path-actions, .file-viewer-shell .pi-enh-path-actions, .markdown-file-preview .pi-enh-path-actions, [data-panel='file'] .pi-enh-path-actions, #session-sidebar .pi-enh-path-actions, [role='dialog'] .pi-enh-path-actions")) leaked.remove();
    const chatContainer = document.querySelector(".chat-content"); if (!chatContainer) return;
    for (const code of chatContainer.querySelectorAll("code:not([data-pi-path-enhanced])")) {
      if (code.closest?.('[data-pi-native-local-path-owner="true"]')) continue; code.setAttribute("data-pi-path-enhanced", "true");
      if (code.closest("#file-panel, .file-viewer-shell, .markdown-file-preview, [data-panel='file'], pre, [data-pi-native-composer-host], [role='dialog']")) continue;
      const cleanPath = extractLocalPath(code.textContent || ""); if (!cleanPath) continue;
      const nextEl = code.nextElementSibling;
      if (nextEl?.classList.contains("pi-enh-path-actions")) { nextEl.setAttribute("data-path", cleanPath); continue; }
      let sibling = code.nextSibling; while (sibling && sibling.nodeType === 3 && !sibling.textContent.trim()) sibling = sibling.nextSibling;
      if (sibling?.nodeType === 1 && sibling.classList?.contains("pi-enh-path-actions")) { sibling.setAttribute("data-path", cleanPath); continue; }
      const actionsSpan = document.createElement("span"); actionsSpan.className = "pi-enh-path-actions"; actionsSpan.setAttribute("data-path", cleanPath); actionsSpan.setAttribute("title", `本地路径: ${cleanPath}`);
      actionsSpan.innerHTML = `<button type="button" class="pi-enh-path-btn pi-enh-path-view" title="在右侧文件窗口中打开浏览 (View in Right Panel)" data-act="view">👁️</button><button type="button" class="pi-enh-path-btn pi-enh-path-open" title="在 Windows 资源管理器中打开并定位 (Open in Explorer)" data-act="open">📂</button><button type="button" class="pi-enh-path-btn pi-enh-path-copy" title="复制 Windows 本地绝对路径 (Copy Path)" data-act="copy">📋</button>`;
      if (typeof code.after === "function") code.after(actionsSpan); else if (code.parentElement) code.parentElement.insertBefore(actionsSpan, code.nextSibling || null);
    }
  }
  function removeLocalPathLauncher() { for (const el of document.querySelectorAll(".pi-enh-path-actions")) if (!el.closest?.('[data-pi-native-local-path-owner="true"]')) el.remove(); for (const code of document.querySelectorAll("[data-pi-path-enhanced]")) code.removeAttribute("data-pi-path-enhanced"); }
  function onLocalPathClick(e) {
    const btn = e.target && typeof e.target.closest === "function" ? e.target.closest(".pi-enh-path-btn") : null;
    if (!btn || btn.closest?.('[data-pi-native-local-path-owner="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const container = btn.closest(".pi-enh-path-actions");
    const rawPath = container ? container.getAttribute("data-path") : null;
    if (!rawPath) return;
    const act = btn.getAttribute("data-act") || (
      btn.classList.contains("pi-enh-path-open") ? "open" : "copy"
    );
    if (act !== "view" && !window.__PI_WEB_NATIVE_PANELS__?.authorizeFileAction()) return;
    if (act === "copy") {
      copyText(rawPath, "已复制本地路径: " + rawPath);
      flashPathBtn(btn, "✓");
    } else if (act === "view") {
      if (openFileInRightViewer(rawPath)) flashPathBtn(btn, "✓", 800);
    } else if (act === "open") {
      flashPathBtn(btn, "⏳", 4000);
      fetch("http://127.0.0.1:30149/open?path=" + encodeURIComponent(rawPath), {
        method: "GET",
        mode: "cors",
      })
        .then((res) => {
          if (res.ok) {
            flashPathBtn(btn, "✓", 1200);
            showToast("已打开 Windows 资源管理器并定位");
          } else {
            throw new Error("Bridge status " + res.status);
          }
        })
        .catch(() => {
          const piOpenUrl = "pi-open://" + encodeURIComponent(rawPath);
          triggerSilentProtocol(piOpenUrl);
          flashPathBtn(btn, "✓", 1200);
          showToast("已调起 Windows 资源管理器");
        });
    }
  }
  addManagedListener(document, "click", onLocalPathClick);

  viewerFileContentCache = new Map();
  async function handleUniversalCrossPlatformFileFetch(input, init, urlStr, activeFetch) {
    const baseOrigin = (typeof window !== "undefined" && (window.location?.origin || window.location?.href)) || "http://127.0.0.1:30141";
    let parsedUrl; try { parsedUrl = new URL(urlStr, baseOrigin); } catch (e) { return null; }
    if (!parsedUrl.pathname.startsWith("/api/files/")) return null;
    const rawPath = parsedUrl.pathname.slice("/api/files/".length), reqType = parsedUrl.searchParams.get("type") || "list";
    if (!rawPath || !["read", "meta", "download", "preview"].includes(reqType)) return null;
    let candidatePath = rawPath; try { candidatePath = decodeURIComponent(rawPath); } catch (e) {}
    const clean = candidatePath.replace(/\\+/g, "/").replace(/\/+/g, "/").replace(/^\/+/, ""), candidatePaths = [];
    if (/^([a-zA-Z]:?)\//i.test(clean)) {
      const sub = clean.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, ""), fileName = sub.split("/").pop();
      if (/^Pi\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^Pi\//i, "")); else if (/^workspace\//i.test(sub)) candidatePaths.push("workspace/" + sub.replace(/^workspace\//i, ""));
      else candidatePaths.push("workspace/work/" + fileName, "workspace/" + sub, sub);
    } else if (clean.startsWith("Obsidian/") || clean.includes("/Obsidian/")) candidatePaths.push("workspace/work/" + clean.split("/").pop(), clean);
    const nativeResp = await activeFetch(input, init);
    if (nativeResp && nativeResp.ok) { if (reqType === "read") try { nativeResp.clone().json().then((d) => { if (typeof d?.content === "string") { viewerFileContentCache.set(candidatePath, d.content); viewerFileContentCache.set(rawPath, d.content); } }).catch(() => {}); } catch (_) {} return nativeResp; }
    for (const cand of candidatePaths) {
      try {
        const mappedUrl = new URL(parsedUrl.toString()); mappedUrl.pathname = "/api/files/" + cand.split("/").filter(Boolean).map(encodeURIComponent).join("/"); mappedUrl.searchParams.delete("engine"); mappedUrl.searchParams.delete("executionEngine");
        if (mappedUrl.searchParams.get("sessionId")?.startsWith("codex:")) mappedUrl.searchParams.delete("sessionId");
        const mappedResp = await activeFetch(mappedUrl.toString(), init);
        if (mappedResp && mappedResp.ok) { if (reqType === "read") try { mappedResp.clone().json().then((d) => { if (typeof d?.content === "string") { viewerFileContentCache.set(candidatePath, d.content); viewerFileContentCache.set(rawPath, d.content); } }).catch(() => {}); } catch (_) {} return mappedResp; }
      } catch (_) {}
    }
    if (/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}|[a-zA-Z0-9_-]+\.[a-zA-Z0-9_.-]+)[\\/]/.test(candidatePath) || /^(\\\\|\/\/)/.test(candidatePath) || candidatePath.includes("Obsidian")) {
      try {
        const rawFetch = originalWindowFetch || (typeof fetch === "function" ? fetch : activeFetch);
        const bridgeResp = await rawFetch(`http://127.0.0.1:30149/read-file?path=${encodeURIComponent(candidatePath)}`, { method: "GET", mode: "cors" });
        if (bridgeResp?.ok) {
          const bd = await bridgeResp.json();
          if (bd?.ok) {
            const ext = candidatePath.split(".").pop()?.toLowerCase() || "", lang = bd.language || (ext === "yaml" || ext === "yml" ? "yaml" : ext === "json" ? "json" : "text");
            if (reqType === "read") { viewerFileContentCache.set(candidatePath, bd.content); viewerFileContentCache.set(rawPath, bd.content); return new Response(JSON.stringify({ content: bd.content, nextOffset: bd.size, truncated: false, language: lang, size: bd.size }), { status: 200, headers: { "Content-Type": "application/json" } }); }
            if (reqType === "meta") return new Response(JSON.stringify({ size: bd.size, language: lang, mime: "text/plain", previewKind: null }), { status: 200, headers: { "Content-Type": "application/json" } });
          }
        }
      } catch (_) {}
    }
    return nativeResp;
  }
  const handleObsidianFileFetch = handleUniversalCrossPlatformFileFetch; window.__PI_ENH_HANDLE_OBSIDIAN_FETCH__ = handleUniversalCrossPlatformFileFetch;
  function openFileInRightViewer(rawPath) {
    if (!rawPath || typeof rawPath !== "string") return false;
    let cleanPath = rawPath.trim();
    if (cleanPath.startsWith("file:///")) {
      cleanPath = cleanPath.slice("file://".length);
      try { cleanPath = decodeURIComponent(cleanPath); } catch (e) {}
    } else if (cleanPath.startsWith("file://")) {
      cleanPath = cleanPath.slice("file:/".length);
      try { cleanPath = decodeURIComponent(cleanPath); } catch (e) {}
    }
    let targetFilePath = cleanPath;
    let targetCwd = undefined;
    const winNorm = cleanPath.replace(/\\+/g, "/").replace(/\/+/g, "/");
    const cleanWin = winNorm.replace(/^\/+/, "");
    if (/^([a-zA-Z]:?)\//i.test(cleanWin)) {
      const sub = cleanWin.replace(/^[a-zA-Z]:?\//i, "").replace(/^\/+/, "");
      const fileName = sub.split("/").pop();
      if (/^Pi\//i.test(sub)) {
        targetFilePath = "/workspace/" + sub.replace(/^Pi\//i, "");
      } else if (/^workspace\//i.test(sub)) {
        targetFilePath = "/" + sub;
      } else {
        targetFilePath = "/workspace/work/" + fileName;
      }
      targetCwd = "/workspace/work";
    }
    const fileName = cleanPath.replace(/\\/g, "/").split("/").pop() || cleanPath;
    return window.__PI_WEB_NATIVE_PANELS__?.openFile(targetFilePath, fileName, { cwd: targetCwd }) === true;
  }
  window.__PI_ENH_OPEN_FILE_IN_RIGHT_VIEWER__ = openFileInRightViewer;

  const PI_AGENT_UPDATE_STORAGE_KEY = "pi_enh_agent_update_cache_v2", PI_AGENT_UPDATE_CACHE_TTL = 6 * 3600 * 1000, PI_AGENT_OFFICIAL_REPO = "https://github.com/earendil-works/pi";
  function parseSemVer(v) { const m = v ? /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).replace(/^v/i, "").trim()) : null; return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; }
  function isNewerSemVer(latest, current) { const l = parseSemVer(latest), c = parseSemVer(current); if (!l || !c) return false; for (let i = 0; i < 3; i++) if (l[i] !== c[i]) return l[i] > c[i]; return false; }
  function getPiAgentUpdateState() {
    if (!window.__PI_AGENT_UPDATE_STATE__) {
      const currentVer = (typeof window !== "undefined" && window.__PI_OFFICIAL_AGENT_VERSION__) || "0.99.1";
      window.__PI_AGENT_UPDATE_STATE__ = {
        currentVersion: currentVer,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: `${PI_AGENT_OFFICIAL_REPO}/releases`,
        checkedAt: 0,
        isChecking: false,
        error: null,
      };
      try {
        const raw = localStorage.getItem(PI_AGENT_UPDATE_STORAGE_KEY);
        if (raw) {
          const cached = JSON.parse(raw);
          if (cached && cached.latestVersion && cached.checkedAt) {
            if (Date.now() - cached.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL && cached.currentVersion === currentVer) {
              window.__PI_AGENT_UPDATE_STATE__.latestVersion = cached.latestVersion;
              window.__PI_AGENT_UPDATE_STATE__.updateAvailable = Boolean(cached.updateAvailable);
              window.__PI_AGENT_UPDATE_STATE__.releaseUrl = cached.releaseUrl || `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${cached.latestVersion}`;
              window.__PI_AGENT_UPDATE_STATE__.checkedAt = cached.checkedAt;
            }
          }
        }
      } catch (e) {}
    }
    return window.__PI_AGENT_UPDATE_STATE__;
  }

  let piAgentCheckInFlight = null, piAgentCheckInFlightIncludesUpstream = false;
  async function checkPiAgentUpdate(force = false) {
    const state = getPiAgentUpdateState();
    if (piAgentCheckInFlight) return (!force || piAgentCheckInFlightIncludesUpstream) ? piAgentCheckInFlight : piAgentCheckInFlight.then(() => checkPiAgentUpdate(true));
    if (!force && state.checkedAt && Date.now() - state.checkedAt <= PI_AGENT_UPDATE_CACHE_TTL) return state; state.isChecking = true; state.error = null; piAgentCheckInFlightIncludesUpstream = Boolean(force);
    piAgentCheckInFlight = (async () => {
      try {
        let latestVer = null;
        const readVer = async (url, ms, pick, headers) => {
          try {
            const ctrl = new AbortController(), tid = setTimeout(() => ctrl.abort(), ms);
            const resp = await fetch(url, { signal: ctrl.signal, cache: "no-store", ...(headers ? { headers } : {}) }); clearTimeout(tid);
            if (resp?.ok) { const v = pick(await resp.json()); if (v && (!latestVer || isNewerSemVer(v, latestVer))) latestVer = v; }
          } catch (e) {}
        }; await readVer("/api/pi-update?cachedOnly=1", 2000, (j) => typeof j?.latestVersion === "string" ? j.latestVersion.trim() : "");
        if (force) {
          await readVer("https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest", 4000, (j) => typeof j?.version === "string" ? j.version.trim() : "");
          await readVer("https://api.github.com/repos/earendil-works/pi/releases/latest", 4000, (j) => typeof j?.tag_name === "string" ? j.tag_name.replace(/^v/i, "").trim() : "", { Accept: "application/vnd.github.v3+json" });
        }
        state.checkedAt = Date.now();
        if (latestVer) {
          state.latestVersion = latestVer; state.updateAvailable = isNewerSemVer(latestVer, state.currentVersion); state.releaseUrl = `${PI_AGENT_OFFICIAL_REPO}/releases/tag/v${latestVer}`;
          try { localStorage.setItem(PI_AGENT_UPDATE_STORAGE_KEY, JSON.stringify({ currentVersion: state.currentVersion, latestVersion: state.latestVersion, updateAvailable: state.updateAvailable, releaseUrl: state.releaseUrl, checkedAt: state.checkedAt })); } catch (e) {}
        }
      } catch (err) { state.error = err instanceof Error ? err.message : String(err); state.checkedAt = Date.now(); }
      finally { state.isChecking = false; piAgentCheckInFlight = null; piAgentCheckInFlightIncludesUpstream = false; if (state.latestVersion && typeof scheduleDomSync === "function") scheduleDomSync(); try { window.dispatchEvent(new CustomEvent("pi-agent-update-state-change")); } catch (_) {} }
      return state;
    })();
    return piAgentCheckInFlight;
  }
  window.__PI_ENH_CHECK_AGENT_UPDATE__ = checkPiAgentUpdate;
  function setupExclusiveMediaPlayback() {
    if (typeof window === "undefined" || isDisposed || window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__) return; window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__ = true;
    addManagedListener(window, "play", (event) => {
      if (window.__PI_NATIVE_EXCLUSIVE_MEDIA_OWNER__ === true) return;
      const activeMedia = event.target;
      if (!activeMedia || (activeMedia.tagName !== "AUDIO" && activeMedia.tagName !== "VIDEO")) return;
      const allMedia = document.querySelectorAll("audio, video");
      for (let i = 0; i < allMedia.length; i++) { const media = allMedia[i]; if (media !== activeMedia && !media.paused) { try { media.pause(); } catch (_) {} } }
    }, true); activeCleanups.push(() => { delete window.__PI_ENH_EXCLUSIVE_MEDIA_SETUP__; });
  }
  if (typeof window !== "undefined") { setupExclusiveMediaPlayback(); }
  /* @pi-chunk:secondary-ui:end */
  // DOM 同步模式与流式感知防抖/节流闸门
  const IDLE_DOM_SYNC_DEBOUNCE_MS = 50;
  const STREAMING_DOM_SYNC_THROTTLE_MS = 150;
  const STREAMING_SETTLE_DELAY_MS = 180;
  const STREAMING_BURST_WINDOW_MS = 350;
  const STREAMING_BURST_THRESHOLD = 4;
  const STREAMING_BURST_HOLD_MS = 150;

  let pendingDomSyncMode = null, domSyncScheduledUrgent = false, lastDomSyncRunAt = 0;
  let streamingFinalConvergencePending = false, streamingWasActive = false, streamingBurstTimestamps = [], streamingBurstUntil = 0;

  const STREAMING_MICRO_TAGS = new Set(["SPAN", "P", "STRONG", "EM", "B", "I", "U", "S", "DEL", "CODE", "PRE", "LI", "UL", "OL", "BR", "HR", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "A", "DIV", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SUP", "SUB", "MARK", "SMALL", "KBD"]);
  const NATIVE_REACT_HARD_IGNORE_SELECTOR = '[data-swarm-panel], [data-checkpoint-modal], [data-checkpoint-modal-backdrop], [data-durable-banner], [data-durable-status-banner], [data-durable-banner-kind], [data-native-owner], [data-minimap-native-owner], .slash-command-menu, [data-slash-menu], [data-pi-slash-menu], .at-mention-menu, [data-pi-at-mention-plugin-menu="true"]';
  const INTERACTIVE_URGENT_SELECTOR = '[role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [aria-modal="true"], .pi-enh-menu, .directory-picker-panel, .settings-dialog, [data-pi-native-session-menu="true"], [data-session-load-state], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer';
  const STREAMING_BODY_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, [data-message-role="assistant"] [data-message-text], [data-message-role="assistant"] [data-message-text="true"], [data-message-role="assistant"] .markdown-body';
  const STREAMING_DOM_SIGNAL_SELECTOR = '[data-streaming="true"], [data-is-streaming="true"], [data-pi-streaming="true"], [data-pi-native-live-timer="true"], .pi-enh-live-timer, .animate-spin';

  function isFloatingComposerOverlayElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (String(el.getAttribute?.("class") || "").includes("pi-enh-")) return false;
    if (!el.style || el.style.position !== "absolute") return false;
    const zIndex = Number.parseInt(String(el.style.zIndex || ""), 10);
    return Number.isFinite(zIndex) && zIndex >= 100 && Boolean(el.closest?.('[data-pi-native-composer-layout="true"], fieldset'));
  }
  function isHardIgnoredNativeReactElement(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || el.nodeType !== 1) return false;
    if (el.closest?.(NATIVE_REACT_HARD_IGNORE_SELECTOR) || el.matches?.(NATIVE_REACT_HARD_IGNORE_SELECTOR)) return true;
    let cur = el, depth = 0;
    while (cur && cur.nodeType === 1 && depth < 12) {
      if (isFloatingComposerOverlayElement(cur)) return true;
      cur = cur.parentElement; depth += 1;
    }
    return false;
  }
  function isHardIgnoredNativeReactMutation(m) {
    if (!m) return false;
    if (isHardIgnoredNativeReactElement(m.target)) return true;
    if (m.type !== "childList") return false;
    let elementCount = 0;
    for (const node of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
      if (!node || node.nodeType !== 1) continue;
      elementCount += 1;
      if (!isHardIgnoredNativeReactElement(node)) return false;
    }
    return elementCount > 0;
  }
  function isEditorLocalTextOrNodeMutation(m) {
    if (!m) return false;
    const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
    if (!targetEl || typeof targetEl.closest !== "function") return false;
    if (!targetEl.closest("textarea.chat-input-textarea") && !targetEl.closest(".pi-enh-formatted-composer")) return false;
    if (targetEl.closest('.pi-enh-queue-panel, [data-queue], [role="dialog"], [role="menu"], [role="listbox"], [role="alert"], .at-mention-menu, .slash-command-menu, .pi-enh-quick-actions-bar, .pi-enh-composer-below-host, .pi-enh-cursor-controls, .pi-enh-mode-switch, button, select, [role="button"]')) return false;
    if (m.type === "characterData") return true;
    if (m.type !== "childList") return false;
    const nodes = [...(m.addedNodes || []), ...(m.removedNodes || [])];
    if (!nodes.length) return false;
    for (const node of nodes) {
      if (node.nodeType === 3) continue;
      if (node.nodeType !== 1) return false;
      const tag = node.nodeName;
      if (["TEXTAREA", "BUTTON", "IMG", "SVG", "SELECT", "INPUT"].includes(tag)) return false;
      if (node.classList?.contains("pi-enh-formatted-composer") || node.classList?.contains("pi-enh-cursor-composer")) return false;
      if (node.getAttribute?.("role") || node.querySelector?.('textarea, button, img, svg, [role="dialog"], [role="menu"], [role="listbox"], .pi-enh-formatted-composer')) return false;
      if (!["BR", "SPAN", "DIV", "P"].includes(tag)) return false;
    }
    return true;
  }
  function hasActiveDomStreamingSignal(container) {
    try {
      const root = container || getChatContentContainer();
      if (root?.querySelector?.(STREAMING_DOM_SIGNAL_SELECTOR)) return true;
      if (typeof document !== "undefined" && document.querySelector?.('[data-pi-native-composer-host].has-running-controls, [data-pi-native-stop-owner="true"]')) return true;
    } catch (e) {}
    return false;
  }
  function isChatStreamingActive(container) {
    return hasActiveDomStreamingSignal(container) || (typeof isChatSessionRunning === "function" && Boolean(isChatSessionRunning())) || Date.now() < streamingBurstUntil;
  }
  function isInteractiveOrUrgentNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isHardIgnoredNativeReactElement(node)) return false;
    if (node.matches?.(INTERACTIVE_URGENT_SELECTOR) || node.closest?.(INTERACTIVE_URGENT_SELECTOR)) return true;
    return Boolean(node.querySelector?.('[role="dialog"], [role="menu"], [aria-modal="true"], [data-pi-native-session-menu="true"], [data-message-role="user"], fieldset, .pi-enh-queue-panel, .pi-enh-cursor-composer'));
  }
  function isInteractiveOrUrgentMutation(m) {
    if (!m || isHardIgnoredNativeReactMutation(m)) return false;
    if (isInteractiveOrUrgentNode(m.target)) return true;
    if (m.type === "childList") {
      for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) if (isInteractiveOrUrgentNode(n)) return true;
    }
    return false;
  }
  function isStreamingMicroNode(node) {
    if (!node) return false;
    if (node.nodeType === 3) return true;
    if (node.nodeType !== 1) return false;
    if (isInteractiveOrUrgentNode(node)) return false;
    if (node.hasAttribute?.("data-message-role") && node.getAttribute("data-message-role") !== "assistant") return false;
    if (node.classList?.contains("pi-enh-duration-badge") || node.classList?.contains("pi-enh-usage-badge") || node.classList?.contains("pi-enh-model-speed") || node.classList?.contains("pi-enh-live-timer")) return true;
    if (STREAMING_MICRO_TAGS.has(node.tagName)) return !node.querySelector?.('[data-message-role="user"], fieldset, [role="dialog"], [role="menu"], .pi-enh-queue-panel');
    return false;
  }
  function isPureStreamingNoiseMutation(m, container) {
    if (!m || isHardIgnoredNativeReactMutation(m)) return true;
    if (m.type === "characterData") return true;
    if (m.type === "attributes") return !isInteractiveOrUrgentNode(m.target);
    if (m.type !== "childList") return false;
    const target = m.target;
    if (!isChatStreamingActive(container) && !target?.closest?.(STREAMING_BODY_SELECTOR)) return false;
    if (isInteractiveOrUrgentMutation(m)) return false;
    const nodes = [...(m.addedNodes || []), ...(m.removedNodes || [])];
    if (nodes.length === 0) return true;
    for (const n of nodes) if (!isStreamingMicroNode(n)) return false;
    return true;
  }
  function isChatTextMutation(m, container) {
    if (!m || isHardIgnoredNativeReactMutation(m) || isInteractiveOrUrgentMutation(m)) return false;
    const target = m.target, el = target?.nodeType === 1 ? target : target?.parentElement;
    if (!el) return false;
    const inAssistantMsg = Boolean(el.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body, [data-pi-enh-message-metrics-host="true"]'));
    if (!inAssistantMsg && !(container && container === el && isChatStreamingActive(container))) return false;
    for (const n of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
      if (n.nodeType === 1 && n.getAttribute?.("data-message-role") === "user") return false;
      if (!isStreamingMicroNode(n) && !n.closest?.('[data-message-role="assistant"], [data-message-text], .markdown-body')) return false;
    }
    return true;
  }
  function classifyChatMutations(mutations, container) {
    if (!mutations || mutations.length === 0) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
    let sawFull = false, sawChatText = false, sawUrgent = false, sawStreamingMicro = false, sawAnyNonIgnored = false;
    const now = Date.now();
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m)) continue;
      if (isEditorLocalTextOrNodeMutation(m)) continue;
      sawAnyNonIgnored = true;
      if (isInteractiveOrUrgentMutation(m)) { sawUrgent = true; sawFull = true; continue; }
      if (m.type === "characterData" || (m.type === "attributes" && !isInteractiveOrUrgentNode(m.target))) { sawStreamingMicro = true; continue; }
      if (isChatTextMutation(m, container)) {
        sawChatText = true;
        if (isPureStreamingNoiseMutation(m, container)) sawStreamingMicro = true;
        continue;
      }
      if (isPureStreamingNoiseMutation(m, container)) { sawStreamingMicro = true; continue; }
      sawFull = true;
    }
    if (!sawAnyNonIgnored) return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: true };
    if (!sawUrgent && !sawFull && (sawChatText || sawStreamingMicro)) {
      streamingBurstTimestamps = streamingBurstTimestamps.filter((ts) => now - ts <= STREAMING_BURST_WINDOW_MS);
      streamingBurstTimestamps.push(now);
      if (streamingBurstTimestamps.length >= STREAMING_BURST_THRESHOLD) streamingBurstUntil = Math.max(streamingBurstUntil, now + STREAMING_BURST_HOLD_MS);
    }
    const streamingNow = isChatStreamingActive(container);
    if (sawFull) return { scope: "full", urgent: sawUrgent || !streamingNow, streamingMicroOnly: false, filteredNoiseOnly: false };
    if (sawChatText) {
      if (streamingNow && sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: false };
      return { scope: "chat-text", urgent: false, streamingMicroOnly: sawStreamingMicro, filteredNoiseOnly: false };
    }
    if (sawStreamingMicro) return { scope: "none", urgent: false, streamingMicroOnly: true, filteredNoiseOnly: true };
    return { scope: "none", urgent: false, streamingMicroOnly: false, filteredNoiseOnly: false };
  }
  function getMutationSyncScope(mutations) {
    return classifyChatMutations(mutations).scope;
  }

  function cancelPendingDomSyncSchedule() {
    if (domSyncFrameId !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(domSyncFrameId); } catch (e) {} }
    if (domSyncTimerId !== null) { try { clearTimeout(domSyncTimerId); } catch (e) {} }
    domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
  }
  function armStreamingConvergenceWatcher() {
    if (isDisposed) return;
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    streamingSettleTimerId = setTimeout(() => {
      streamingSettleTimerId = null;
      if (isDisposed) return;
      if (isChatStreamingActive(getChatContentContainer())) { if (streamingFinalConvergencePending) armStreamingConvergenceWatcher(); return; }
      streamingWasActive = false; streamingBurstTimestamps = []; streamingBurstUntil = 0;
      if (streamingFinalConvergencePending) { streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true }); }
    }, STREAMING_SETTLE_DELAY_MS);
  }
  function notifyChatStreamingEnded() {
    if (isDisposed) return;
    streamingBurstTimestamps = []; streamingBurstUntil = 0;
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    if (streamingWasActive || streamingFinalConvergencePending) { streamingWasActive = false; streamingFinalConvergencePending = false; scheduleDomSync("full", { urgent: true }); if (typeof refreshQuickActionSelection === "function" && !window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void refreshQuickActionSelection(true); }
  }
  if (typeof window !== "undefined") window.__PI_ENH_NOTIFY_STREAMING_ENDED__ = notifyChatStreamingEnded;

  function scheduleDomSync(rawScope, rawOptions) {
    if (isDisposed) return;
    const opts = (rawScope && typeof rawScope === "object") ? rawScope : (rawOptions || {});
    const requestedScope = typeof rawScope === "string" ? rawScope : rawScope?.scope;
    if (requestedScope === "none") return;
    const scopeToSchedule = requestedScope === "chat-text" ? "chat-text" : "full";
    const urgent = Boolean(opts.urgent);
    const streaming = !urgent && (opts.streaming === true || (opts.streaming !== false && isChatStreamingActive()));
    if (pendingDomSyncMode === null || scopeToSchedule === "full") pendingDomSyncMode = scopeToSchedule;
    if (streaming) { streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher(); }
    if (isMutatingInternally) { hasDeferredSync = true; return; }
    if (urgent && !domSyncScheduledUrgent && (domSyncTimerId !== null || domSyncFrameId !== null)) cancelPendingDomSyncSchedule();
    syncScheduled = true;
    if (domSyncTimerId !== null || domSyncFrameId !== null) return;
    const runFlush = () => {
      domSyncFrameId = null; domSyncTimerId = null; domSyncScheduledUrgent = false; syncScheduled = false;
      let targetScope = pendingDomSyncMode || "full"; pendingDomSyncMode = null;
      if (isDisposed) return;
      if (streamingFinalConvergencePending && !isChatStreamingActive()) {
        targetScope = "full"; streamingFinalConvergencePending = false; streamingWasActive = false;
        if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
      }
      lastDomSyncRunAt = Date.now(); runAllSyncOperations(targetScope);
    };
    const scheduleViaRaf = () => {
      domSyncTimerId = null; if (isDisposed) return;
      if (typeof requestAnimationFrame === "function") domSyncFrameId = requestAnimationFrame(runFlush); else runFlush();
    };
    if (urgent) { domSyncScheduledUrgent = true; scheduleViaRaf(); return; }
    if (streaming) {
      const elapsed = lastDomSyncRunAt > 0 ? Math.max(0, Date.now() - lastDomSyncRunAt) : STREAMING_DOM_SYNC_THROTTLE_MS;
      domSyncTimerId = setTimeout(scheduleViaRaf, elapsed < STREAMING_DOM_SYNC_THROTTLE_MS ? Math.max(STREAMING_DOM_SYNC_THROTTLE_MS - elapsed, 120) : STREAMING_DOM_SYNC_THROTTLE_MS);
      return;
    }
    domSyncTimerId = setTimeout(scheduleViaRaf, IDLE_DOM_SYNC_DEBOUNCE_MS);
  }
  activeCleanups.push(() => {
    cancelPendingDomSyncSchedule();
    if (streamingSettleTimerId !== null) { try { clearTimeout(streamingSettleTimerId); } catch (e) {} streamingSettleTimerId = null; }
    hasDeferredSync = false; pendingDomSyncMode = null; streamingFinalConvergencePending = false;
    streamingWasActive = false; streamingBurstTimestamps = []; streamingBurstUntil = 0;
    if (chatObserver) { try { chatObserver.disconnect(); } catch (e) {} chatObserver = null; }
    observedTarget = null;
  });

  function initChatObserver() {
    if (chatObserver || typeof MutationObserver !== "function") return;
    try {
      chatObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        const container = getChatContentContainer();
        if ((observedTarget === document.body || observedTarget === document.documentElement) && container && container !== observedTarget) {
          chatObserver.disconnect(); chatObserver.observe(container, { childList: true, subtree: true }); observedTarget = container;
        }
        const classified = classifyChatMutations(mutations, container), streamingNow = isChatStreamingActive(container);
        if (streamingNow && !classified.urgent) {
          streamingWasActive = true; streamingFinalConvergencePending = true; armStreamingConvergenceWatcher();
          if (classified.scope === "none" || classified.scope === "chat-text") return;
          scheduleDomSync(classified.scope, { streaming: true }); return;
        }
        if (!streamingNow && (streamingWasActive || streamingFinalConvergencePending)) {
          notifyChatStreamingEnded();
          if (classified.scope === "none") return;
        }
        if (classified.scope === "none" || classified.scope === "chat-text") return;
        scheduleDomSync(classified.scope, { urgent: classified.urgent, streaming: false });
      });
      const container = getChatContentContainer();
      observedTarget = container || document.body || document.documentElement;
      if (observedTarget) chatObserver.observe(observedTarget, { childList: true, subtree: true });
    } catch (e) { console.warn("[Pi Web Enhancements] chatObserver init warning:", e); }
  }
  initChatObserver();

  function syncSidebarRowsImmediate() { withMutationGuard(() => { syncSessionItemCompact(); syncSessionBatchActions(); syncSessionColorEffects(); syncSessionSectionHeaders(); }); }
  function scheduleSidebarRowsSync() {
    if (isDisposed || sidebarSyncFrameId !== null || sidebarSyncTimerId !== null) return;
    const run = () => { sidebarSyncFrameId = null; sidebarSyncTimerId = null; if (!isDisposed && !isMutatingInternally) syncSidebarRowsImmediate(); };
    if (typeof requestAnimationFrame === "function") sidebarSyncFrameId = requestAnimationFrame(run); else sidebarSyncTimerId = setTimeout(run, 16);
  }
  const SIDEBAR_IGNORED_TARGET_SELECTOR = '[data-pi-native-project-status-dot], [data-pi-native-project-status], [data-pi-native-title-naming], [role="status"], .pi-enh-project-status-dot, .pi-enh-session-tags-row, .pi-enh-session-odoo-addons';
  function isSidebarStatusOrTextNode(node) {
    if (!node || node.nodeType !== 1) return true;
    if (node.hasAttribute?.("data-pi-native-project-status-dot") || node.hasAttribute?.("data-pi-native-title-naming") || node.classList?.contains("pi-enh-project-status-dot") || node.classList?.contains("pi-enh-session-tags-row") || node.classList?.contains("pi-enh-session-odoo-addons")) return true;
    return Boolean(node.closest?.(SIDEBAR_IGNORED_TARGET_SELECTOR));
  }
  function hasRelevantSidebarStructureChange(mutations) {
    if (!mutations || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m || isHardIgnoredNativeReactMutation(m) || isSidebarStatusOrTextNode(m.target)) continue;
      for (const node of [...(m.addedNodes || []), ...(m.removedNodes || [])]) {
        if (isSidebarStatusOrTextNode(node)) continue;
        if (node.classList?.contains("pi-enh-session-row-host") || node.classList?.contains("pi-enh-session-section-header") || node.querySelector?.(".pi-enh-session-row-host, .pi-enh-session-section-header")) return true;
      }
    }
    return false;
  }
  function initSidebarObserver() {
    if (sidebarObserver || typeof MutationObserver !== "function" || typeof document === "undefined") return;
    try {
      sidebarObserver = new MutationObserver((mutations) => {
        if (isMutatingInternally) return;
        if (sidebarObservedTarget === document.documentElement || sidebarObservedTarget === document.body) {
          const sidebarRoot = document.querySelector(".sidebar-container");
          if (sidebarRoot && sidebarRoot !== sidebarObservedTarget) {
            try { sidebarObserver.disconnect(); sidebarObserver.observe(sidebarRoot, { childList: true, subtree: true }); sidebarObservedTarget = sidebarRoot; } catch (e) {}
          }
        }
        if (hasRelevantSidebarStructureChange(mutations) && !isMutatingInternally) scheduleSidebarRowsSync();
      });
      const root = document.querySelector(".sidebar-container") || document.documentElement || document.body;
      if (root) {
        sidebarObservedTarget = root; sidebarObserver.observe(root, { childList: true, subtree: true });
        activeCleanups.push(() => {
          if (sidebarSyncFrameId !== null && typeof cancelAnimationFrame === "function") { try { cancelAnimationFrame(sidebarSyncFrameId); } catch (e) {} sidebarSyncFrameId = null; }
          if (sidebarSyncTimerId !== null) { try { clearTimeout(sidebarSyncTimerId); } catch (e) {} sidebarSyncTimerId = null; }
          if (sidebarObserver) { try { sidebarObserver.disconnect(); } catch (e) {} sidebarObserver = null; }
          sidebarObservedTarget = null;
        });
      }
    } catch (e) {}
  }
  initSidebarObserver();
  if (typeof window !== "undefined") {
    window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ = isHardIgnoredNativeReactElement;
    activeCleanups.push(() => { if (window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__ === isHardIgnoredNativeReactElement) delete window.__PI_ENH_IS_HARD_IGNORED_NATIVE_DOM__; });
  }

  try {
    const rawSessions = typeof window !== "undefined" && typeof window.__PI_ENH_GET_RAW_SESSIONS__ === "function" ? window.__PI_ENH_GET_RAW_SESSIONS__() : null;
    if (Array.isArray(rawSessions)) for (const s of rawSessions) if (s?.id) { knownSessionsMap.set(s.id, s); knownSessionTitles.set(s.id, computeSessionTitle(s)); }
    if ((!Array.isArray(latestKnownSessionGroups) || latestKnownSessionGroups.length === 0) && typeof window !== "undefined" && typeof window.__PI_ENH_RERENDER_SESSIONS__ === "function") window.__PI_ENH_RERENDER_SESSIONS__();
  } catch (e) {}

  reconcileUnreadSessions(); syncSessionBatchActions();
  void syncManifestPinnedEntries(); void syncManifestQuickShortcuts(); void syncManifestArchivedEntries();
  if (typeof syncManifestSessionColors === "function") void syncManifestSessionColors(false);
  if (typeof syncManifestSessionTags === "function") void syncManifestSessionTags(false);
  syncSessionItemCompact(); syncToolCardLayoutStability(); syncSidebarRowsImmediate();

  // ==========================================
  // 4. Live Running Stopwatch (实时运行计时)
  // ==========================================
  activeTurnStartTime = null; activeTurnEntryId = null; wasRunning = false; notRunningConsecutiveTicks = 0;

  function clearLiveStopwatchDom() {
    if (!document.querySelectorAll) return;
    for (const timer of document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) timer.remove();
  }
  function isElementVisibleForLiveTimer(el) {
    if (!el) return false;
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.hasAttribute?.("hidden") || cur.hasAttribute?.("data-pi-enh-orphan-grouped")) return false;
      if (cur.style && (cur.style.display === "none" || cur.style.visibility === "hidden")) return false;
      if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
        try { const cs = window.getComputedStyle(cur); if (cs && (cs.display === "none" || cs.visibility === "hidden")) return false; } catch {}
      }
    }
    return true;
  }
  function isCompletedAssistantMsg(m) {
    if (!m) return true;
    if (m.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-duration-badge')) return true;
    const entryId = getMessageEntryId(m); return Boolean(entryId && knownTurnMetrics.has(entryId));
  }
  function handleSessionSwitchLiveCleanup() {
    activeTurnStartTime = null; activeTurnEntryId = null; wasRunning = false; notRunningConsecutiveTicks = 0;
    clearLiveStopwatchDom();
  }
  function isCurrentEmptySession() {
    try {
      const brandLogo = document.querySelector('img[data-pi-brand-logo], img[src*="apple-touch-icon"]');
      if (brandLogo && isElementVisibleForLiveTimer(brandLogo)) return true;
      if ((typeof findUserMessages === "function" ? findUserMessages() : []).length > 0) return false;
      if (document.querySelectorAll && (document.querySelectorAll('div[data-message-role="assistant"]').length > 0 || document.querySelectorAll('div[data-message-role]').length > 0)) return false;
      return true;
    } catch { return false; }
  }
  function isLiveRunning(sessionId) {
    const currentSid = getCurrentSessionId(), sid = sessionId || currentSid, isCurrent = !sid || !currentSid || sid === currentSid;
    if (isCurrent && isCurrentEmptySession()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "empty new session is idle"; return false; }
    const checkSettled = typeof isSessionTerminallySettled === "function" ? isSessionTerminallySettled : (typeof window !== "undefined" ? window.__PI_ENH_IS_SESSION_TERMINALLY_SETTLED__ : null);
    if (typeof checkSettled === "function" && checkSettled(sid)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "terminally settled protected"; return false; }
    if (isCurrent) {
      const stopBtn = findActiveStopButton();
      if (stopBtn) { window.__PI_ENH_LAST_RUNNING_REASON__ = "active stop button: " + (stopBtn.outerHTML || stopBtn.textContent); return true; }
      const textarea = findComposerTextarea();
      if (textarea) {
        const ph = typeof getComposerEffectivePlaceholder === "function" ? getComposerEffectivePlaceholder(textarea) : String(textarea.getAttribute("placeholder") || textarea.placeholder || textarea.getAttribute("data-pi-orig-placeholder") || "");
        if (typeof isRunningPlaceholderText === "function" ? isRunningPlaceholderText(ph) : /引导|排队|运行中|代理正在运行|Steer|running/.test(ph)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "textarea placeholder: " + ph; return true; }
      }
      if (typeof isComposerIndicatingRunning === "function" && isComposerIndicatingRunning()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "composer running controls"; return true; }
      if (Array.from(document.querySelectorAll(".animate-spin")).some((el) => Boolean(el.closest?.(".chat-content")))) { window.__PI_ENH_LAST_RUNNING_REASON__ = "animate-spin in chat"; return true; }
      if (typeof isComposerExplicitlyIdle === "function" && isComposerExplicitlyIdle()) { window.__PI_ENH_LAST_RUNNING_REASON__ = "composer explicitly idle"; return false; }
    }
    if (sid) {
      if (typeof isServerRunningForSession === "function" && isServerRunningForSession(sid)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "server runningSessionIds / projectStatusModel running"; return true; }
      if (typeof projectStatusModel !== "undefined" && projectStatusModel?.health?.().state === "live" && projectStatusModel?.entry) {
        const st = projectStatusModel.entry(sid);
        if (["ended", "completed", "idle", "stopped"].includes(st?.execution) || ["completed", "idle", "stopped", "interrupted"].includes(st?.status)) { window.__PI_ENH_LAST_RUNNING_REASON__ = "projectStatusModel idle/completed"; return false; }
      }
    }
    window.__PI_ENH_LAST_RUNNING_REASON__ = "default false"; return false;
  }
  window.__PI_ENH_IS_LIVE_RUNNING__ = isLiveRunning;

  let lastTrackedLiveSessionId = null;
  function tickLiveDuration() {
    if (!isPluginEnabled("live-stopwatch")) { clearLiveStopwatchDom(); return; }
    const currentSessionId = getCurrentSessionId();
    if (lastTrackedLiveSessionId !== currentSessionId) { lastTrackedLiveSessionId = currentSessionId; handleSessionSwitchLiveCleanup(); }
    if (isCurrentEmptySession()) { handleSessionSwitchLiveCleanup(); return; }
    if (isLiveRunning(currentSessionId)) {
      notRunningConsecutiveTicks = 0;
      let turnStartTime = getActiveTurnStartTime(currentSessionId);
      if (!turnStartTime) { turnStartTime = Date.now(); recordActiveTurnStart(currentSessionId, turnStartTime, null, false); scheduleCurrentSessionMetrics(100); }
      activeTurnStartTime = turnStartTime;
      if (!wasRunning) { wasRunning = true; activeTurnEntryId = null; }
      const timeStr = formatSec(Math.max(0, (Date.now() - turnStartTime) / 1000)), userMsgs = findUserMessages(), lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
      const assistantMsgs = document.querySelectorAll ? document.querySelectorAll('div[data-message-role="assistant"]') : [], activeAssistantMsgs = [];
      let hasCompletedAssistantAfterLastUser = false;
      for (let i = 0; i < assistantMsgs.length; i++) {
        const m = assistantMsgs[i]; if (!isElementVisibleForLiveTimer(m)) continue;
        let isFollowing = !lastUserMsg ? (i === assistantMsgs.length - 1) : (typeof lastUserMsg.compareDocumentPosition === "function" ? (() => { const p = lastUserMsg.compareDocumentPosition(m); return !(p & 2) && !(p & 1) && m !== lastUserMsg; })() : true);
        if (isFollowing) {
          if (isCompletedAssistantMsg(m)) {
            const eid = getMessageEntryId(m), hasTerm = Boolean(eid && knownTurnMetrics.has(eid));
            if (hasTerm || !m.querySelector?.('[data-pi-enh-tool-card="true"], [data-pi-enh-tool-card]')) hasCompletedAssistantAfterLastUser = true;
          } else activeAssistantMsgs.push(m);
        }
      }
      let currentMsg = null, metricsHost = null;
      if (activeAssistantMsgs.length > 0) {
        const latestActiveMsg = activeAssistantMsgs[activeAssistantMsgs.length - 1], assistantHost = latestActiveMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]');
        if (assistantHost) { currentMsg = latestActiveMsg; metricsHost = assistantHost; }
      }
      if (!metricsHost && lastUserMsg && !hasCompletedAssistantAfterLastUser) metricsHost = lastUserMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"]') || null;
      syncAllModelSpeedBadges();
      if (metricsHost && !metricsHost.hasAttribute("data-pi-native-live-timer-owner")) {
        activeTurnEntryId = currentMsg ? (getMessageEntryId(currentMsg) || null) : null;
        let liveBadge = metricsHost.querySelector(".pi-enh-live-timer") || document.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (!liveBadge) {
          liveBadge = document.createElement("span"); liveBadge.className = "pi-enh-live-timer";
          Object.assign(liveBadge.style, { fontSize: "11px", color: "#38bdf8", display: "inline-flex", alignItems: "center", gap: "3px", whiteSpace: "nowrap", flexShrink: "0", fontWeight: "500" });
        }
        if (liveBadge.parentElement !== metricsHost) metricsHost.appendChild(liveBadge);
        const liveMarginTop = metricsHost.getAttribute("data-pi-enh-message-role") === "assistant" && metricsHost.getAttribute("data-pi-enh-message-compact") === "true" ? "4px" : "0px";
        if (liveBadge.style.marginTop !== liveMarginTop) liveBadge.style.marginTop = liveMarginTop;
        const liveText = `⏱️ 运行中 ${timeStr}`;
        if (liveBadge.textContent !== liveText) liveBadge.textContent = liveText;
        for (const timer of document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')) if (timer !== liveBadge) timer.remove();
      } else clearLiveStopwatchDom();
    } else {
      clearLiveStopwatchDom();
      if (wasRunning) {
        if (hasActiveAskUserOnScreen() || isCurrentSessionInAttention(currentSessionId)) return;
        notRunningConsecutiveTicks++; if (notRunningConsecutiveTicks < 2) return;
        const turnStartTime = getActiveTurnStartTime(currentSessionId) || activeTurnStartTime;
        if (turnStartTime) {
          const finalSec = Math.max(1, Math.round(Math.max(0, (Date.now() - turnStartTime) / 1000)));
          const assistantMsgs = document.querySelectorAll('div[data-message-role="assistant"]'), userMsgs = findUserMessages(), lastUserMsg = userMsgs.length > 0 ? userMsgs[userMsgs.length - 1] : null;
          let targetMsg = null;
          for (let i = assistantMsgs.length - 1; i >= 0; i--) {
            const cand = assistantMsgs[i];
            if (!lastUserMsg) { if (!isCompletedAssistantMsg(cand)) targetMsg = cand; break; }
            if (typeof lastUserMsg.compareDocumentPosition !== "function" || (!(lastUserMsg.compareDocumentPosition(cand) & 2) && cand !== lastUserMsg)) { targetMsg = cand; break; }
          }
          if (!targetMsg && activeTurnEntryId) targetMsg = document.querySelector(`div[data-message-role="assistant"][data-entry-id="${activeTurnEntryId}"]`);
          if (!targetMsg && !lastUserMsg) for (let i = assistantMsgs.length - 1; i >= 0; i--) if (!isCompletedAssistantMsg(assistantMsgs[i])) { targetMsg = assistantMsgs[i]; break; }
          if (targetMsg && lastUserMsg && typeof lastUserMsg.compareDocumentPosition === "function" && (lastUserMsg.compareDocumentPosition(targetMsg) & 2)) targetMsg = null;
          if (targetMsg && isCompletedAssistantMsg(targetMsg)) targetMsg = null;
          if (targetMsg) {
            targetMsg.querySelector?.('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer')?.remove();
            insertDurationBadge(targetMsg, finalSec, 0, {}, turnStartTime, Date.now());
            if (activeTurnEntryId) setKnownTurnMetric(activeTurnEntryId, { totalSec: finalSec, queueSec: 0, toolCounts: {}, uTime: turnStartTime, aTime: Date.now() });
          }
          clearActiveTurn(currentSessionId); activeTurnStartTime = null; activeTurnEntryId = null; clearLiveStopwatchDom(); scheduleCurrentSessionMetrics(600);
        }
        wasRunning = false; notRunningConsecutiveTicks = 0; notifyChatStreamingEnded();
      } else {
        notRunningConsecutiveTicks = 0;
        const strayTimers = document.querySelectorAll('[data-pi-enh-message-metrics-host="true"] .pi-enh-live-timer');
        if (strayTimers.length > 0) strayTimers.forEach((el) => el.remove());
      }
    }
  }
  const liveStopwatchIntervalId = addManagedInterval(tickLiveDuration, 400);

  try {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("click", (e) => {
        const btn = e.target?.closest?.("button, a"); if (!btn) return;
        const t = `${btn.getAttribute("title") || ""} ${btn.getAttribute("aria-label") || ""}`, txt = String(btn.textContent || "").trim();
        if (t.includes("新建会话") || t.includes("New session") || txt === "新建" || txt === "New" || btn.hasAttribute("data-pi-enh-new-session")) handleSessionSwitchLiveCleanup();
      }, true);
    }
  } catch {}
  // ==========================================
  // 设置对话框原生托管与独立 Host 架构 (Native Owner & Isolated Extension Hosts)
  // ==========================================

  // Maintenance, Notifications, and Tags UIs are natively owned in React.

  /* @pi-chunk:settings-panel:start */
  const SECTION_SHORTCUT_METADATA = {
    general: { id: "settings", label: "常规", aliasId: "general" },
    settings: { id: "settings", label: "常规", aliasId: "general" },
    "browser-tab": { id: "browser-tab", label: "浏览器标签页" },
    help: { id: "help", label: "帮助" },
    notifications: { id: "notifications", label: "通知管理" },
    models: { id: "models", label: "模型" },
    skills: { id: "skills", label: "技能" },
    agents: { id: "agents", label: "子代理" },
    plugins: { id: "plugins", label: "插件" },
    mcp: { id: "mcp", label: "MCP" },
    "execution-engine": { id: "execution-engine", label: "执行引擎" },
    collaboration: { id: "collaboration", label: "协作接力" },
    enhancements: { id: "enhancements", label: "增强插件" },
    archived: { id: "archived", label: "已归档" },
    usage: { id: "usage", label: "用量统计" },
    tags: { id: "tags", label: "会话标签" },
  };

  function getSectionShortcutMetadata(sectionId) {
    const predefined = SECTION_SHORTCUT_METADATA[sectionId];
    const label = predefined ? predefined.label : sectionId;
    const id = predefined ? predefined.id : sectionId;
    const icons = getSettingsPanelsEngine()?.SHORTCUT_ICONS || {};
    const iconHtml = icons[sectionId] || icons[id] || icons.settings || "";
    return { id, label, iconHtml };
  }

  // React owns tab events; the extension owns only shortcut state/persistence.
  function toggleSettingsTabShortcut(sectionId) {
    if (!isPluginEnabled("settings-tab-shortcuts")) return;
    const meta = getSectionShortcutMetadata(sectionId);
    const currentShortcuts = getStoredQuickShortcuts();
    const idx = currentShortcuts.findIndex((s) => s.id === sectionId || (sectionId === "general" && s.id === "settings") || (sectionId === "settings" && s.id === "general"));
    if (idx >= 0) {
      currentShortcuts.splice(idx, 1);
      setStoredQuickShortcuts(currentShortcuts);
      showToast(`已从快捷入口移除「${meta.label}」`, meta.iconHtml);
    } else {
      const newItem = { id: meta.id, label: meta.label, iconHtml: meta.iconHtml || "" };
      const settingsIdx = currentShortcuts.findIndex((s) => s.id === "settings" || s.id === "general");
      if (settingsIdx >= 0) currentShortcuts.splice(settingsIdx, 0, newItem);
      else currentShortcuts.push(newItem);
      setStoredQuickShortcuts(currentShortcuts);
      showToast(`已添加「${meta.label}」到左下角快捷入口`, meta.iconHtml);
    }
    syncBottomShortcutsBar(true);
  }

  // 3. Register isolated panels and native-owned tab actions.
  let nativeBridgeRegistered = false;
  let unregisterNativeRenderers = [];
  const archiveFenceCapabilities = new WeakMap();

  function onSettingsNativeReady() {
    initSettingsNativeBridge();
  }

  function initSettingsNativeBridge() {
    if (nativeBridgeRegistered) return;
    const abi = typeof window !== "undefined" ? window.__PI_WEB_SETTINGS_NATIVE__ : undefined;
    if (!abi || typeof abi.registerRenderer !== "function") return;
    nativeBridgeRegistered = true;

    unregisterNativeRenderers = [
      abi.registerRenderer("enhancements", (host, context) => {
        if (!host.classList.contains("pi-enh-plugins-panel")) host.classList.add("pi-enh-plugins-panel");
        renderEnhancementsPanel(host, context);
        return () => {
          host.classList.remove("pi-enh-plugins-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("archived", (host, context) => {
        archiveFenceCapabilities.delete(host);
        if (!host.classList.contains("pi-enh-archived-panel")) host.classList.add("pi-enh-archived-panel");
        renderArchivedPanel(host, context);
        return () => {
          archiveFenceCapabilities.delete(host);
          host.classList.remove("pi-enh-archived-panel");
          host.innerHTML = "";
        };
      }),
      abi.registerRenderer("usage", (host, context) => {
        if (!host.classList.contains("pi-enh-usage-panel")) host.classList.add("pi-enh-usage-panel");
        const disposeUsagePanel = renderUsagePanel(host, context);
        return () => {
          disposeUsagePanel?.();
          host.classList.remove("pi-enh-usage-panel");
          host.innerHTML = "";
        };
      }),
    ];

    const allSections = ["general", "browser-tab", "help", "notifications", "models", "skills", "agents", "plugins", "mcp", "execution-engine", "collaboration", "enhancements", "archived", "usage", "tags"];
    for (const sec of allSections) {
      const unreg = abi.registerTabAction(sec, () => toggleSettingsTabShortcut(sec));
      if (typeof unreg === "function") {
        unregisterNativeRenderers.push(unreg);
      }
    }
  }

  function cleanupSettingsNativeBridge() {
    if (typeof window !== "undefined") {
      window.removeEventListener("pi-web:settings-native-ready", onSettingsNativeReady);
    }
    for (const unreg of unregisterNativeRenderers) {
      try { if (typeof unreg === "function") unreg(); } catch (_) {}
    }
    unregisterNativeRenderers = [];
    nativeBridgeRegistered = false;
  }

  // 4. 模块初始化：单次注册 Native 桥
  if (typeof window !== "undefined") {
    if (window.__PI_WEB_SETTINGS_NATIVE__) {
      initSettingsNativeBridge();
    } else {
      window.addEventListener("pi-web:settings-native-ready", onSettingsNativeReady, { once: true });
    }
  }

  /* @pi-chunk:settings-panel:end */
  // ==========================================
  // 6.1 Settings Tab Shortcuts & Bottom Bar (设置选项卡双击快捷入口与跨设备同步)
  // ==========================================
  const SHORTCUTS_STORAGE_KEY = "pi-web-quick-shortcuts";
  function getLocalShortcutsRevision() { return getSettingsPanelsEngine()?.getLocalShortcutsRevision?.() || 0; }
  function setLocalShortcutsRevision(rev) { getSettingsPanelsEngine()?.setLocalShortcutsRevision?.(rev); }
  function getSettingsPanelsEngine() {
    return typeof window !== "undefined" ? window.__PI_ENH_SETTINGS_PANELS_ENGINE__ : null;
  }
  function getShortcutsEngineDeps() {
    return {
      getCrossDeviceSyncChannel: () => (typeof crossDeviceSyncChannel !== "undefined" ? crossDeviceSyncChannel : null),
      isPluginEnabled,
    };
  }
  const DEFAULT_SHORTCUTS = [
    { id: "enhancements", label: "增强插件" },
    { id: "archived", label: "已归档" },
    { id: "usage", label: "Pi 统计" },
    { id: "settings", label: "设置" },
  ];
  async function persistQuickShortcutsToServer(list) {
    return getSettingsPanelsEngine()?.persistQuickShortcutsToServer?.(list, getShortcutsEngineDeps()) ?? false;
  }
  async function syncManifestQuickShortcuts(force = false) {
    const engine = getSettingsPanelsEngine();
    if (engine?.syncManifestQuickShortcuts) return engine.syncManifestQuickShortcuts(force, getShortcutsEngineDeps());
  }
  window.__PI_ENH_SYNC_MANIFEST_SHORTCUTS__ = syncManifestQuickShortcuts;
  function getStoredQuickShortcuts() {
    return getSettingsPanelsEngine()?.getStoredQuickShortcuts?.() || DEFAULT_SHORTCUTS.map((s) => ({ ...s }));
  }
  function setStoredQuickShortcuts(list, shouldPersist = true) {
    getSettingsPanelsEngine()?.setStoredQuickShortcuts?.(list, shouldPersist, getShortcutsEngineDeps());
  }
  function syncBottomShortcutsBar() {
    const abi = typeof window !== "undefined" ? window.__PI_WEB_SETTINGS_NATIVE__ : null;
    if (!abi?.setSidebarShortcuts) return;
    if (!isPluginEnabled("settings-tab-shortcuts")) { abi.setSidebarShortcuts(null); return; }
    abi.setSidebarShortcuts(getStoredQuickShortcuts());
    const engine = getSettingsPanelsEngine();
    if (engine?.syncBottomShortcutsBar) { engine.syncBottomShortcutsBar(getShortcutsEngineDeps()); return; }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-settings-panels-ready", () => {
        getSettingsPanelsEngine()?.syncBottomShortcutsBar?.(getShortcutsEngineDeps());
      }, { once: true });
    }
  }
  function triggerShortcutNavigation(shortcutId) {
    getSettingsPanelsEngine()?.triggerShortcutNavigation?.(shortcutId);
  }
  window.__PI_ENH_TRIGGER_SHORTCUT__ = triggerShortcutNavigation;
  function removeBottomShortcutsBar() {
    getSettingsPanelsEngine()?.removeBottomShortcutsBar?.();
  }
  /* @pi-chunk:settings-panel:start */
  isForceReloading = false;
  function getMaintenanceDeps() {
    return {
      showToast: typeof showToast === "function" ? showToast : undefined,
      saveCurrentSessionScrollForReload: typeof saveCurrentSessionScrollForReload === "function" ? saveCurrentSessionScrollForReload : undefined,
      scrollStorageKey: typeof SESSION_SCROLL_STORAGE_KEY !== "undefined" ? SESSION_SCROLL_STORAGE_KEY : undefined,
    };
  }
  async function forceHardReloadApp() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.forceHardReloadApp === "function") {
      return bridge.forceHardReloadApp(getMaintenanceDeps());
    }
    if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
      window.location.reload();
    }
    return false;
  }
  window.__PI_ENH_FORCE_HARD_RELOAD__ = forceHardReloadApp;
  function resolveCurrentPiInstanceInfo() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.resolveCurrentPiInstanceInfo === "function") {
      return bridge.resolveCurrentPiInstanceInfo();
    }
    return { id: "current-origin", type: "process", displayName: "Agent Web Plus 当前实例", bridgeCandidateUrls: [], manualCommand: "agent-web" };
  }
  function triggerManualRestartPiWebModal() {
    const bridge = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (bridge && typeof bridge.triggerManualRestartPiWebModal === "function") {
      return bridge.triggerManualRestartPiWebModal(getMaintenanceDeps());
    }
  }
  window.__PI_ENH_MANUAL_RESTART_PI_WEB__ = triggerManualRestartPiWebModal;

// ==========================================
// 全局用量与成本大盘 (Usage & Cost Dashboard)
// ==========================================

function formatTokenNumber(num) {
  if (typeof num !== "number" || isNaN(num) || num <= 0) return "0";
  if (num >= 1000000) return (num / 1000000).toFixed(2) + "M";
  if (num >= 1000) return (num / 1000).toFixed(1) + "k";
  return num.toLocaleString();
}

function renderUsagePanel(panel, nav) {
  if (!panel) return () => {};

  let active = true;
  let disposed = false;
  let currentAttempt = 0;
  let running = false;
  let mountedModule = null;

  function cleanup() {
    if (disposed) return;
    disposed = true;
    active = false;
    currentAttempt++;
    try {
      if (mountedModule && typeof mountedModule.dispose === "function") {
        mountedModule.dispose(panel);
      }
    } catch (err) {
      console.error("[UsagePanel] 释放异常:", err);
    }
  }

  function showLoading() {
    panel.replaceChildren();
    const wrap = document.createElement("div");
    wrap.className = "pi-enh-usage-panel-content";
    wrap.style.cssText = "padding:60px 0;text-align:center;color:var(--text-dim, #a1a1aa);";

    const spinner = document.createElement("div");
    spinner.className = "pi-enh-history-spinner";
    spinner.style.cssText = "width:24px;height:24px;border-width:2px;margin:0 auto 12px;";

    const text = document.createElement("div");
    text.textContent = "正在载入用量统计组件...";

    wrap.appendChild(spinner);
    wrap.appendChild(text);
    panel.appendChild(wrap);
  }

  function showError(errorMessage) {
    panel.replaceChildren();
    const alertBox = document.createElement("div");
    alertBox.setAttribute("role", "alert");
    alertBox.className = "pi-enh-usage-panel-content pi-enh-usage-error-container";
    alertBox.style.cssText = "padding:24px 0;max-width:900px;margin:0 auto;color:var(--text);";

    const card = document.createElement("div");
    card.style.cssText = "background:var(--bg-panel);border:1px solid rgba(239,68,68,0.45);border-radius:8px;padding:20px;";

    const title = document.createElement("div");
    title.style.cssText = "color:#f87171;font-weight:600;margin-bottom:8px;";
    title.textContent = "⚠️ 用量统计组件加载或渲染失败";

    const msg = document.createElement("div");
    msg.style.cssText = "color:var(--text-muted);font-size:12px;font-family:monospace;margin-bottom:12px;white-space:pre-wrap;word-break:break-all;";
    msg.textContent = errorMessage || "发生未知错误";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "pi-enh-btn-sm";
    retryBtn.style.cssText = "background:var(--bg-hover);color:var(--text);border:1px solid var(--border);border-radius:4px;padding:6px 16px;cursor:pointer;";
    retryBtn.textContent = "重试";
    retryBtn.addEventListener("click", () => {
      if (!active || disposed) return;
      runAttempt();
    }, { once: true });

    card.appendChild(title);
    card.appendChild(msg);
    card.appendChild(retryBtn);
    alertBox.appendChild(card);
    panel.appendChild(alertBox);
  }

  function runAttempt() {
    if (!active || disposed) return;
    if (running) return;
    running = true;

    const attemptId = ++currentAttempt;
    showLoading();

    Promise.resolve()
      .then(() => {
        if (typeof window !== "undefined" && window.PiUsagePanel && typeof window.PiUsagePanel.render === "function") {
          return window.PiUsagePanel;
        }
        if (typeof window !== "undefined" && typeof window.__PI_ENH_LOAD_OPTIONAL__ === "function") {
          return window.__PI_ENH_LOAD_OPTIONAL__("usage-panel");
        }
        throw new Error("用量统计加载器不可用 (__PI_ENH_LOAD_OPTIONAL__ 未定义)");
      })
      .then((loadedModule) => {
        if (!active || disposed || attemptId !== currentAttempt) return;

        const usagePanel = (typeof window !== "undefined" && window.PiUsagePanel) ||
                           (loadedModule && loadedModule.PiUsagePanel) ||
                           loadedModule;

        if (!usagePanel || typeof usagePanel.render !== "function") {
          throw new Error("用量统计组件未导出有效的 render 方法");
        }

        panel.replaceChildren();

        const options = {
          enabled: () => {
            if (typeof isPluginEnabled === "function") return isPluginEnabled("usage-cost-dashboard");
            if (typeof window !== "undefined" && typeof window.isPluginEnabled === "function") return window.isPluginEnabled("usage-cost-dashboard");
            return true;
          },
          openSession: (sid, meta) => {
          if (!knownSessionsMap.has(sid)) {
            showToast("该会话属于其他实例或已删除；用量仍保留", null, 3500);
            return;
          }
          if (sid) {
            const closeBtn = panel.closest(".settings-dialog-backdrop, [role='dialog']")?.querySelector(".settings-dialog-close, button.config-close-button");
            if (closeBtn) closeBtn.click();
            const targetItem = document.querySelector(`[data-pi-enh-session-id="${sid}"], [data-session-id="${sid}"], a[href*="session=${sid}"]`);
            if (targetItem) {
              targetItem.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
            } else {
              try { window.location.href = `/?session=${encodeURIComponent(sid)}`; } catch (e) {}
            }
          }
        },
        };

        mountedModule = usagePanel;
        usagePanel.render(panel, nav, options);
      })
      .catch((err) => {
        if (!active || disposed || attemptId !== currentAttempt) return;
        if (mountedModule) {
          try { mountedModule.dispose?.(panel); } catch (_) {}
          mountedModule = null;
        }
        const errMsg = err && err.message ? String(err.message) : String(err || "用量组件加载或渲染失败");
        showError(errMsg);
      })
      .finally(() => {
        running = false;
      });
  }

  runAttempt();

  return cleanup;
}

function openUsageDashboard() {
  triggerShortcutNavigation("usage");
}

function toggleUsageDashboard() {
  const existingNav = document.querySelector(".settings-section-tabs");
  const usageTab = existingNav?.querySelector?.("[data-pi-enh-tab='usage']");
  if (usageTab && usageTab.getAttribute("aria-current") === "page") {
    const closeBtn = document.querySelector(".settings-dialog-close, button.config-close-button");
    if (closeBtn) closeBtn.click();
  } else {
    triggerShortcutNavigation("usage");
  }
}

window.__PI_ENH_OPEN_USAGE_DASHBOARD__ = openUsageDashboard;
window.__PI_ENH_TOGGLE_USAGE_DASHBOARD__ = toggleUsageDashboard;
window.__PI_ENH_RENDER_USAGE_PANEL__ = renderUsagePanel;


  // Notification settings UI is natively owned by components/settings/NotificationsSettingsPanel.tsx.

  archivedPanelSearchQuery = "";
  selectedArchivedIds = new Set();
  lastCheckedArchivedIndex = null;
  isDateCleanPanelOpen = false;
  archivedDateCutoffValue = "";

  function getArchivedPanelDeps() {
    return {
      knownSessionsMap,
      knownSessionTitles,
      showToast,
      sessionDeleteIcon,
      sessionArchiveIcon,
      escapeHtml,
      readStoredArchivedEntries,
      writeStoredArchivedEntries,
      persistArchivedSessionsToServer,
      deleteArchivedSession,
      restoreArchivedSession,
      restoreArchivedSessions,
      requestSessionListRefresh,
      renderArchivedPanel,
      getArchivedPanelSearchQuery: () => archivedPanelSearchQuery,
      setArchivedPanelSearchQuery: (q) => { archivedPanelSearchQuery = q; },
      getSelectedArchivedIds: () => selectedArchivedIds,
      getLastCheckedArchivedIndex: () => lastCheckedArchivedIndex,
      setLastCheckedArchivedIndex: (idx) => { lastCheckedArchivedIndex = idx; },
      getIsDateCleanPanelOpen: () => isDateCleanPanelOpen,
      setIsDateCleanPanelOpen: (open) => { isDateCleanPanelOpen = open; },
      getArchivedDateCutoffValue: () => archivedDateCutoffValue,
      setArchivedDateCutoffValue: (val) => { archivedDateCutoffValue = val; },
      getArchiveFenceCapabilities: () => archiveFenceCapabilities,
    };
  }
  function getSessionIdsBeforeDate(dateStr, entries) {
    return getSettingsPanelsEngine()?.getSessionIdsBeforeDate?.(dateStr, entries, knownSessionsMap) || [];
  }
  async function executeBatchDeleteArchived(targetIds, panel, nav, triggerBtn) {
    return getSettingsPanelsEngine()?.executeBatchDeleteArchived?.(targetIds, panel, nav, triggerBtn, getArchivedPanelDeps());
  }
  function renderArchivedPanel(panel, nav) {
    if (!panel) return;
    if (!panel.classList.contains("pi-enh-archived-panel")) panel.classList.add("pi-enh-archived-panel");
    const allEntries = readStoredArchivedEntries();
    const archiveStore = typeof window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__ === "function"
      ? window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__()
      : { ready: false, available: false, blocked: true, reason: "归档状态存储不可用", operations: [] };
    const archiveSync = window.__PI_ENH_ARCHIVE_SYNC_STATUS__ || {};
    const pendingArchiveOps = Array.isArray(archiveStore.operations) ? archiveStore.operations : [];
    const archiveNeedsReview = !archiveStore.available || archiveStore.blocked || pendingArchiveOps.length > 0
      || ["conflict", "unverified", "pending", "pending-verified"].includes(archiveSync.status);
    const pendingSummary = pendingArchiveOps.slice(0, 5).map((operation) => {
      const action = operation.action === "archive" ? "归档" : "还原";
      const outcome = operation.outcome === "not-submitted" ? "尚未发送"
        : operation.outcome === "observed-match" ? "远端状态相同，归因未知"
        : operation.outcome === "verified" ? "已读回确认"
        : "结果未知";
      const title = operation.entry?.name || operation.sessionId || operation.id;
      return `${action}「${escapeHtml(String(title || "").slice(0, 72))}」：${outcome}`;
    }).join("；");
    const remoteConflictEntries = Array.isArray(window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__)
      ? window.__PI_ENH_ARCHIVE_REMOTE_CONFLICT__
      : [];
    const archiveReviewMarkup = archiveNeedsReview ? `
      <section role="status" aria-live="polite" data-archive-review-state
        style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:color-mix(in srgb, var(--accent) 8%, transparent);">
        <div style="flex:1 1 280px; font-size:12px; color:var(--text); line-height:1.5;">
          <strong>${!archiveStore.available ? "归档状态存储不可用" : archiveStore.blocked ? "旧归档数据或旧标签状态待核对" : archiveSync.status === "conflict" ? "归档状态存在冲突" : "归档/还原尚未确认"}</strong>
          ${pendingArchiveOps.length
            ? `<div>${pendingArchiveOps.length} 条本地操作意图仍保留；${pendingSummary}${pendingArchiveOps.length > 5 ? "；…" : ""}</div>`
            : `<div>${escapeHtml(String(archiveStore.reason || ({ conflict: "归档状态存在冲突", unverified: "服务端状态尚未核实", pending: "等待同步确认", "pending-verified": "已发往服务端，等待确认" })[archiveSync.status] || "服务端状态尚未核实"))}</div>`}
          ${remoteConflictEntries.length ? `<div>保留的服务端快照包含 ${remoteConflictEntries.length} 条；本地快照仍单独保留。</div>` : ""}
          <div>只读核对不会重新发送或清除待确认操作。</div>
        </div>
        ${pendingArchiveOps.length ? `<button type="button" class="pi-enh-btn-sm" data-action="check-pending-archive">只读核对服务端</button>` : ""}
        <span data-archive-fence-controls></span>
        ${!pendingArchiveOps.length && archiveStore.available && !archiveStore.blocked ? `<button type="button" class="pi-enh-btn-sm" data-action="check-archive-snapshots">只读比较快照</button>` : ""}
        ${!archiveStore.available ? `<button type="button" class="pi-enh-btn-sm" data-action="refresh-archive-store">重新读取本地状态</button>` : ""}
      </section>
    ` : "";
    const needsTitleSync = allEntries.some((e) => !e.name || e.name === e.id || !knownSessionTitles.has(e.id));
    if (needsTitleSync) {
      addManagedTimeout(syncArchivedTitles, 0);
    }
    const engine = getSettingsPanelsEngine();
    if (engine && typeof engine.renderArchivedPanelBody === "function") {
      engine.renderArchivedPanelBody(panel, nav, { allEntries, archiveReviewMarkup }, getArchivedPanelDeps());
    } else if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      panel.innerHTML = `<div class="settings-general-container" style="display:flex;flex-direction:column;gap:10px;min-height:100%;">${archiveReviewMarkup}<div style="padding:24px;color:var(--text-muted);font-size:13px;">正在加载已归档面板…</div></div>`;
      window.addEventListener("pi-enh-settings-panels-ready", () => {
        if (panel.isConnected) renderArchivedPanel(panel, nav);
      }, { once: true });
    }
    const fenceControls = panel.querySelector("[data-archive-fence-controls]");
    if (fenceControls && archiveStore.available && !archiveStore.blocked && typeof window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__ === "function") {
      let cache = archiveFenceCapabilities.get(panel);
      if (!cache || cache.generation !== archiveStore.generation) {
        cache = { generation: archiveStore.generation, entries: new Map() };
        archiveFenceCapabilities.set(panel, cache);
      }
      for (const operation of pendingArchiveOps) {
        if (operation.legacy || operation.action !== "archive" || operation.outcome !== "unknown" || !(operation.entry?.archivedAt > 0)) continue;
        const key = JSON.stringify([operation.sessionId, operation.operationId, operation.entry.archivedAt]);
        if (!cache.entries.has(key)) {
          cache.entries.set(key, "pending");
          const currentCache = cache;
          void window.__PI_ENH_ARCHIVE_FENCE_CAPABILITY__(operation.sessionId, operation.entry.archivedAt).then((available) => {
            if (archiveFenceCapabilities.get(panel) !== currentCache) return;
            currentCache.entries.set(key, available === true ? "available" : "unavailable");
            const current = window.__PI_ENH_GET_ARCHIVE_STATE_STATUS__?.();
            const item = current?.operations?.find((candidate) => candidate.sessionId === operation.sessionId && candidate.operationId === operation.operationId);
            if (available === true && panel.isConnected && panel.classList.contains("pi-enh-archived-panel") && panel.style.display !== "none"
              && current?.available && !current.blocked && current.generation === currentCache.generation
              && item && !item.legacy && item.action === "archive" && item.outcome === "unknown" && item.entry?.archivedAt === operation.entry.archivedAt) {
              renderArchivedPanel(panel, nav);
            }
          }).catch(() => {
            if (archiveFenceCapabilities.get(panel) === currentCache) currentCache.entries.set(key, "unavailable");
          });
        }
        if (cache.entries.get(key) === "available") {
          const button = document.createElement("button");
          button.type = "button"; button.className = "pi-enh-btn-sm";
          button.dataset.action = "fence-pending-archive";
          button.textContent = `解除「${String(operation.entry?.name || operation.sessionId).slice(0, 48)}」的待确认归档`;
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              const result = await window.__PI_ENH_FENCE_PENDING_ARCHIVE_INTENT__?.(operation.sessionId, operation.operationId);
              if (!result?.ok) throw new Error(result?.error || "无法解除归档意图");
              showToast("已解除本条意图；服务端当前未归档", sessionArchiveIcon, 6500);
            } catch (error) {
              showToast(error?.message || "归档意图仍保留", sessionArchiveIcon, 6500);
            } finally {
              renderArchivedPanel(panel, nav);
            }
          });
          fenceControls.appendChild(button);
        }
      }
    } else {
      archiveFenceCapabilities.delete(panel);
    }
    panel.querySelector('[data-action="check-archive-snapshots"]')?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await window.__PI_ENH_SYNC_MANIFEST_ARCHIVED__?.(true);
      } catch (error) {
        showToast(error?.message || "快照比较失败；本地状态仍保留", sessionArchiveIcon, 6500);
      } finally {
        renderArchivedPanel(panel, nav);
      }
    });
    panel.querySelector('[data-action="refresh-archive-store"]')?.addEventListener("click", async () => {
      try {
        const refreshed = await window.__PI_ENH_REFRESH_ARCHIVE_STATE__?.();
        if (!refreshed) throw new Error("仍无法读取归档状态；操作继续禁用");
      } catch (error) {
        showToast(error?.message || "归档状态读取失败", sessionArchiveIcon, 6500);
      } finally {
        renderArchivedPanel(panel, nav);
      }
    });
  }

  if (!window.__PI_ENH_ARCHIVE_STATE_PANEL_LISTENER__) {
    window.__PI_ENH_ARCHIVE_STATE_PANEL_LISTENER__ = true;
    window.addEventListener("pi-enh:archive-state-changed", () => {
      const panel = document.querySelector(".pi-enh-archived-panel");
      const nav = document.querySelector(".settings-section-tabs");
      if (panel && panel.style.display !== "none") renderArchivedPanel(panel, nav);
    });
  }

  function rerenderArchivedPanelNow() {
    const panel = document.querySelector(".pi-enh-archived-panel");
    if (panel) renderArchivedPanel(panel, document.querySelector(".settings-section-tabs"));
  }
  window.__PI_ENH_SET_ARCHIVED_SEARCH__ = (q) => { archivedPanelSearchQuery = String(q || ""); rerenderArchivedPanelNow(); };
  window.__PI_ENH_GET_SELECTED_ARCHIVED_IDS__ = () => [...selectedArchivedIds];
  window.__PI_ENH_CLEAR_ARCHIVED_SELECTION__ = () => { selectedArchivedIds.clear(); lastCheckedArchivedIndex = null; rerenderArchivedPanelNow(); };
  window.__PI_ENH_SELECT_ARCHIVED_BEFORE_DATE__ = (dateStr) => {
    const ids = getSessionIdsBeforeDate(dateStr, readStoredArchivedEntries());
    for (const id of ids) selectedArchivedIds.add(id);
    rerenderArchivedPanelNow();
    return ids;
  };
  window.__PI_ENH_SET_ARCHIVED_DATE_CUTOFF__ = (dateStr) => { archivedDateCutoffValue = String(dateStr || ""); rerenderArchivedPanelNow(); };
  window.__PI_ENH_TOGGLE_DATE_CLEAN_PANEL__ = (force) => { isDateCleanPanelOpen = force !== undefined ? Boolean(force) : !isDateCleanPanelOpen; rerenderArchivedPanelNow(); };
  window.__PI_ENH_EXECUTE_BATCH_DELETE_ARCHIVED__ = executeBatchDeleteArchived;

  const enhancementPanelFilter = { query: "", category: "all" };

  function quickActionsSyncLabel() {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.quickActionsSyncLabel === "function") {
      return bridge.quickActionsSyncLabel(quickActionsSyncStatus);
    }
    return quickActionsSyncStatus === "dirty" ? "本地有修改，尚未同步" : quickActionsSyncStatus === "error" ? "同步失败，AI 继续使用上一版" : (quickActionsSyncStatus === "syncing" || quickActionsSyncStatus === "loading") ? "正在同步" : "已同步到 AI";
  }
  async function fetchSubagentJson(url, options = {}) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.fetchSubagentJson === "function") {
      return bridge.fetchSubagentJson(url, options);
    }
    const { timeoutMs = 20000, ...rest } = options || {};
    const signal = rest.signal || (Number(timeoutMs) > 0 && typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(Number(timeoutMs)) : undefined);
    const res = await fetch(url, { ...rest, cache: "no-store", ...(signal ? { signal } : {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data?.error) throw new Error(typeof data?.error === "string" ? data.error : `HTTP ${res.status}`);
    return data && typeof data === "object" ? data : {};
  }
  function escapeQuickActionHtml(value) {
    return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function getQuickActionsEditorDeps() {
    return {
      actions: quickActionsDraftConfig.actions,
      syncStatus: quickActionsSyncStatus,
      maxItems: QUICK_ACTIONS_MAX_ITEMS,
      isModuleEnabled,
      isPluginEnabled,
    };
  }
  function getPanelHelpersBridge() {
    return typeof window !== "undefined" ? window.__PI_ENH_PANEL_HELPERS__ : null;
  }
  function renderQuickActionsEditor(disabled) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.renderQuickActionsEditor === "function") {
      return bridge.renderQuickActionsEditor(disabled, getQuickActionsEditorDeps());
    }
    return `<details class="pi-enh-quick-config-editor" data-quick-actions-editor ${disabled ? "data-disabled=true" : ""}><summary>管理快捷回复 · 正在加载…</summary></details>`;
  }
  function refreshQuickActionsEditorDom(root = document) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.refreshQuickActionsEditorDom === "function") {
      bridge.refreshQuickActionsEditorDom(root, getQuickActionsEditorDeps());
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.refreshQuickActionsEditorDom?.(root, getQuickActionsEditorDeps());
      }, { once: true });
    }
  }

  function getQuickActionsBindDeps() {
    return {
      getDraftConfig: () => quickActionsDraftConfig,
      setDraftConfig: (cfg) => { quickActionsDraftConfig = cfg; quickActionsDraftGeneration += 1; },
      setSyncStatus: (status) => { quickActionsSyncStatus = status; },
      getSyncLabel: quickActionsSyncLabel,
      cloneQuickAction,
      normalizeQuickActionsConfig,
      defaultQuickActions: DEFAULT_QUICK_ACTIONS_CONFIG.actions,
      maxItems: QUICK_ACTIONS_MAX_ITEMS,
      persistDraft: persistQuickActionsDraft,
      saveConfig: saveQuickActionsConfig,
      refreshEditorDom: refreshQuickActionsEditorDom,
    };
  }
  function bindQuickActionsEditor(panel) {
    getSettingsPanelsEngine()?.bindQuickActionsEditor?.(panel, getQuickActionsBindDeps());
  }
  function renderFeatureToggle(plugin, disabled) {
    const enabled = isPluginSelected(plugin.id);
    return `
      <div class="pi-enh-module-feature" data-plugin-row="${plugin.id}">
        <div class="pi-enh-module-feature-copy">
          <span class="pi-enh-module-feature-name">${plugin.name}</span>
          <span class="pi-enh-module-feature-desc">${plugin.desc}</span>
          ${plugin.id === "session-attention-sound" ? `<button type="button" class="pi-enh-btn-sm" data-attention-sound-preview ${disabled ? "disabled" : ""}>试听审批提示音</button>` : ""}
        </div>
        <button type="button" role="switch" aria-checked="${enabled ? "true" : "false"}" aria-label="${plugin.name}" title="${enabled ? "点击禁用" : "点击启用"}" class="config-switch" data-plugin-toggle="${plugin.id}" ${disabled ? "disabled" : ""}>
          <span class="config-switch-knob" aria-hidden="true"></span>
        </button>
      </div>`;
  }

  const SUBAGENT_DISPATCH_CLIENT_ID = "subagent-dispatch-control";
  const SUBAGENT_DISPATCH_PREF_KEY = "pi-enh-plugin-subagent-dispatch-enabled";
  const SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY = "pi-enh-plugin-subagent-dispatch-origin-session";
  const SUBAGENT_DISPATCH_RESUME_TOKEN_KEY = "pi-enh-plugin-subagent-dispatch-resume-token";
  const SUBAGENT_DISPATCH_MODULE_ID = "subagent-dispatch";

  function getSubagentRemoteDeps() {
    return {
      clientId: SUBAGENT_DISPATCH_CLIENT_ID,
      prefKey: SUBAGENT_DISPATCH_PREF_KEY,
      originSessionKey: SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
      resumeTokenKey: SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
      moduleId: SUBAGENT_DISPATCH_MODULE_ID,
      getCurrentSessionId: () => (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : ""),
      isModuleEnabled, setModuleEnabled, generateDecorationOpUuid, getDurableStateBaseUrl, getDurableStateInstanceParam, fetchSubagentJson,
    };
  }
  function syncSubagentDispatchRemoteState() {
    return getSettingsPanelsEngine()?.syncSubagentDispatchRemoteState?.(getSubagentRemoteDeps()) ?? Promise.resolve(false);
  }
  function commitSubagentDispatchRemoteState(enabled) {
    const eng = getSettingsPanelsEngine();
    return eng ? eng.commitSubagentDispatchRemoteState(enabled, getSubagentRemoteDeps()) : Promise.reject(new Error("设置引擎未就绪"));
  }
  function enqueueSubagentDispatchCommit(enabled) {
    const eng = getSettingsPanelsEngine();
    return eng ? eng.enqueueSubagentDispatchCommit(enabled, getSubagentRemoteDeps()) : Promise.reject(new Error("设置引擎未就绪"));
  }
  if (typeof window !== "undefined") {
    Object.assign(window, {
      __PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__: syncSubagentDispatchRemoteState,
      __PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__: commitSubagentDispatchRemoteState,
      __PI_ENH_GET_DURABLE_STATE_BASE_URL__: getDurableStateBaseUrl,
      __PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__: getDurableStateInstanceParam,
      __PI_ENH_SUBAGENT_DISPATCH_CLIENT_ID__: SUBAGENT_DISPATCH_CLIENT_ID,
      __PI_ENH_SUBAGENT_DISPATCH_PREF_KEY__: SUBAGENT_DISPATCH_PREF_KEY,
      __PI_ENH_SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY__: SUBAGENT_DISPATCH_ORIGIN_SESSION_KEY,
      __PI_ENH_SUBAGENT_DISPATCH_RESUME_TOKEN_KEY__: SUBAGENT_DISPATCH_RESUME_TOKEN_KEY,
    });
  }
  function getSubagentControlDeps() {
    return {
      getActiveSubagentCwd: () => {
        try {
          if (typeof getEffectiveComposerCwdSyncOrEmpty === "function") {
            const c = String(getEffectiveComposerCwdSyncOrEmpty() || "").trim();
            if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(c) && !c.includes("...")) return c;
          }
          const cwd = String(window.__PI_CURRENT_SESSION_DATA__?.info?.cwd || "").trim();
          if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(cwd) && !cwd.includes("...")) return cwd;
        } catch {}
        return "";
      },
      getCurrentSessionId: () => (typeof getCurrentSessionId === "function" ? getCurrentSessionId() : ""),
      isModuleEnabled,
      isPluginEnabled,
      showToast: typeof showToast === "function" ? showToast : undefined,
    };
  }
  function syncSubagentModelControlDisabled(control) {
    getPanelHelpersBridge()?.syncSubagentModelControlDisabled?.(control, getSubagentControlDeps());
  }
  function bindSubagentModelControls(panel) {
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.bindSubagentModelControls === "function") {
      bridge.bindSubagentModelControls(panel, getSubagentControlDeps());
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.bindSubagentModelControls?.(panel, getSubagentControlDeps());
      }, { once: true });
    }
  }

  function getPanelControlsSyncDeps() {
    return {
      enhancementModules: ENHANCEMENT_MODULES,
      enhancementPluginsCount: ENHANCEMENT_PLUGINS.length,
      suiteVersion: ENHANCEMENT_SUITE_VERSION,
      subagentDispatchModuleId: SUBAGENT_DISPATCH_MODULE_ID,
      getModuleState, isModuleEnabled, isPluginSelected, isPluginEnabled,
      getPluginSettingDefinition, getPluginSetting, getSessionMemoryCacheLimit,
      isMobileEnvironment: () => typeof isMobileEnvironment === "function" && isMobileEnvironment(),
      moduleStateLabel, syncSubagentModelControlDisabled, refreshQuickActionsEditorDom,
      getSyncOperationErrorsSize: () => (typeof syncOperationErrors !== "undefined" && syncOperationErrors instanceof Map ? syncOperationErrors.size : 0),
    };
  }
  function renderModuleSettingControl(setting, disabled) {
    return getSettingsPanelsEngine()?.renderModuleSettingControl?.(setting, disabled, getPanelControlsSyncDeps()) ?? "";
  }
  function moduleStateLabel(state, enabled) {
    if (typeof enabled === "boolean") {
      if (!enabled) return `已关闭 0/${state.total}`;
      return `${state.selected === state.total ? "全部开启" : (state.selected === 0 ? "已启用" : "部分开启")} ${state.selected}/${state.total}`;
    }
    return state.state === "off" ? `已关闭 0/${state.total}` : `${state.state === "partial" ? "部分开启" : "全部开启"} ${state.active}/${state.total}`;
  }
  if (typeof window !== "undefined") window.moduleStateLabel = moduleStateLabel;
  function renderKernelHealthBadgeHtml() {
    return getSettingsPanelsEngine()?.renderKernelHealthBadgeHtml?.(getPanelControlsSyncDeps()) ?? "";
  }
  function syncEnhancementPanelControls() {
    getSettingsPanelsEngine()?.syncEnhancementPanelControls?.(getPanelControlsSyncDeps());
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    addManagedListener(window, "pi-enh-settings-panels-ready", () => {
      syncEnhancementPanelControls();
    });
  }
  async function resolveWindowsPiBridgeUrl() {
    const m = typeof window !== "undefined" ? window.__PI_ENH_NATIVE_MAINTENANCE__ : null;
    if (m && typeof m.resolveWindowsPiBridgeUrl === "function") {
      return m.resolveWindowsPiBridgeUrl();
    }
    throw new Error("Windows 本地桥接未运行（127.0.0.1:30149）");
  }
  function initCrossDeviceSyncController(card) {
    const deps = {
      suiteVersion: typeof ENHANCEMENT_SUITE_VERSION !== "undefined" ? ENHANCEMENT_SUITE_VERSION : "1.15.0",
      showToast: typeof showToast === "function" ? showToast : undefined,
      getReloadFn: () => (typeof window !== "undefined" && typeof window.__PI_ENH_RELOAD__ === "function" ? window.__PI_ENH_RELOAD__ : undefined),
    };
    const bridge = getPanelHelpersBridge();
    if (bridge && typeof bridge.initCrossDeviceSyncController === "function") {
      bridge.initCrossDeviceSyncController(card, deps);
      return;
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("pi-enh-panel-helpers-ready", () => {
        getPanelHelpersBridge()?.initCrossDeviceSyncController?.(card, deps);
      }, { once: true });
    }
  }

  function renderEnhancementModulesPanel(panel, nav) {
    const enabledCount = ENHANCEMENT_MODULES.filter((module) => getModuleState(module.id).active > 0).length;
    const categories = [...new Set(ENHANCEMENT_MODULES.map((module) => module.category))];
    panel.innerHTML = `
      <div class="settings-general-container pi-enh-plugins-shell">
        <section class="pi-enh-plugins-toolbar" aria-label="增强模块管理工具栏">
          <div class="pi-enh-plugins-heading-row">
            <div class="pi-enh-plugins-title-wrap">
              <h2 class="settings-general-title pi-enh-plugins-title">
                <span>网页增强模块</span>
                <span class="pi-enh-module-version">独立版 v${ENHANCEMENT_SUITE_VERSION}</span>
                <span class="pi-enh-plugins-enabled-count" data-enabled-count>${enabledCount} / ${ENHANCEMENT_MODULES.length} 个模块已启用</span>
              </h2>
            </div>
            <div class="pi-enh-plugins-actions" aria-label="批量操作">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-action="hot-reload" title="无感重新加载最新前端补丁，无需刷新或重启后台">↻ 重新热载</button>
              <button type="button" class="pi-enh-btn-sm" data-action="force-hard-reload" title="穿透 HTTP 强缓存更新前端静态资源并强制刷新">⚡ 强制刷新</button>
              <button type="button" class="pi-enh-btn-sm" data-action="enable-all" title="恢复各模块，保留原有子功能选择">全部恢复</button>
              <button type="button" class="pi-enh-btn-sm" data-action="disable-all">全部关闭</button>
              <button type="button" class="pi-enh-btn-sm" data-action="reset-defaults">恢复默认</button>
            </div>
          </div>
          <p class="pi-enh-plugins-description">
            <span>总开关：开启 / 部分开启 / 关闭。关闭保留子项选择，再次开启恢复；参数即时生效。</span>
            ${renderKernelHealthBadgeHtml()}
          </p>
          <div class="pi-enh-plugins-filter-row" role="search">
            <label class="pi-enh-plugin-search-wrap">
              <svg class="pi-enh-plugin-search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.5-3.5"></path></svg>
              <input class="pi-enh-plugin-search" type="search" data-plugin-search aria-label="搜索增强模块" placeholder="搜索模块或子功能…" autocomplete="off">
            </label>
            <div class="pi-enh-category-filters" role="group" aria-label="按类别筛选">
              <button type="button" class="pi-enh-category-btn" data-plugin-category="all" aria-pressed="${enhancementPanelFilter.category === "all" ? "true" : "false"}">全部</button>
              ${categories.map((category) => `<button type="button" class="pi-enh-category-btn" data-plugin-category="${category}" aria-pressed="${enhancementPanelFilter.category === category ? "true" : "false"}">${category}</button>`).join("")}
            </div>
            <span class="pi-enh-plugin-result-count" data-plugin-count aria-live="polite">共 ${ENHANCEMENT_MODULES.length} 个模块</span>
          </div>
        </section>

        <div class="pi-enh-quick-preferences-card">
          <div class="pi-enh-quick-prefs-header">
            <div class="pi-enh-quick-prefs-title-wrap">
              <span class="pi-enh-quick-prefs-title">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon pi-enh-quick-prefs-badge-icon" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>常用核心偏好设置
              </span>
            </div>
            <span class="pi-enh-quick-prefs-badge">即时调整 · 秒级生效</span>
          </div>

          <div class="pi-enh-quick-prefs-grid">
            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>输入框默认自适应行数</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="codex-composer-layout:maxRows" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}" aria-label="输入框自适应最大行数滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="codex-composer-layout:maxRows" aria-label="输入框自适应最大行数" min="2" max="16" step="1" value="${getPluginSetting("codex-composer-layout", "maxRows") || 4}">
                <span class="pi-enh-quick-prefs-unit">行</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">默认 4 行（之前为 8 行），超出此行数后自动出现内部滚动条。</span>
            </div>

            <div class="pi-enh-quick-prefs-item">
              <span class="pi-enh-quick-prefs-item-title"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>手机端滑动手势触发距离</span>
              <div class="pi-enh-quick-prefs-control-row">
                <input type="range" class="pi-enh-quick-prefs-range" data-plugin-setting-range="mobile-swipe-drawer:swipeDistance" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}" aria-label="手机滑动手势灵敏度滑块">
                <input type="number" inputmode="numeric" class="pi-enh-quick-prefs-number" data-plugin-setting="mobile-swipe-drawer:swipeDistance" aria-label="手机滑动手势灵敏度" min="10" max="120" step="5" value="${getPluginSetting("mobile-swipe-drawer", "swipeDistance") || 30}">
                <span class="pi-enh-quick-prefs-unit">px</span>
              </div>
              <span class="pi-enh-quick-prefs-desc">独立排他手势，横滑达设定距离平滑关闭。</span>
            </div>
          </div>
        </div>

        <div class="pi-enh-sync-card" data-pi-enh-sync-card>
          <div class="pi-enh-sync-header">
            <div class="pi-enh-sync-title-wrap">
              <span class="pi-enh-sync-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>跨端自动同步 (群晖 30141 开发源 ➔ 30142 同事端 &amp; Windows &amp; Mac 本地)</span>
              <span class="pi-enh-sync-status-badge" data-sync-badge data-state="LOADING">正在检测各端对齐状态…</span>
            </div>
            <div class="pi-enh-sync-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-sync-action="sync" title="立即将 30141 最新增强插件同步并热生效至各目标端">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>立即同步至各端
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="rollback" title="一键回滚目标端至最近一次历史快照">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><polyline points="1 4 1 10 7 10"></polyline><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path></svg>回滚快照
              </button>
              <button type="button" class="pi-enh-btn-sm" data-sync-action="refresh" title="重新获取 30141、30142、Windows 与 Mac 的版本及对齐状态">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M23 4v6h-6M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>刷新
              </button>
            </div>
          </div>
          <div class="pi-enh-sync-body" data-sync-body>
            <div class="pi-enh-sync-node pi-enh-sync-node-source" data-sync-node="source">
              <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="2" width="20" height="8" rx="2" ry="2"></rect><rect x="2" y="14" width="20" height="8" rx="2" ry="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>群晖 30141 (日常开发源)</span>
              <span class="pi-enh-sync-node-detail" data-sync-source-detail>检测中…</span>
            </div>
            <div class="pi-enh-sync-arrow" data-sync-arrow>➔</div>
            <div class="pi-enh-sync-targets-col">
              <div class="pi-enh-sync-node" data-sync-node="target-colleague">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 30142 同事端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>群晖 30142 (同事使用端)</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="colleague" aria-label="开启/暂停 30142 同事端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-target-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-windows">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 Windows 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>Windows 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="windows" aria-label="开启/暂停 Windows 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-windows-detail>检测中…</span>
              </div>
              <div class="pi-enh-sync-node" data-sync-node="target-mac">
                <label class="pi-enh-sync-target-check-wrap" title="开启/暂停 MacBook 本地端自动同步">
                  <span class="pi-enh-sync-node-name"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/></svg>MacBook 本地端</span>
                  <input type="checkbox" class="pi-enh-sync-checkbox" data-sync-target-toggle="mac" aria-label="开启/暂停 MacBook 本地端自动同步" checked>
                </label>
                <span class="pi-enh-sync-node-detail" data-sync-mac-detail>检测中…</span>
              </div>
            </div>
          </div>
        </div>

        <div class="pi-enh-pwa-card" data-pi-enh-pwa-card>
          <div class="pi-enh-pwa-header">
            <div class="pi-enh-pwa-title-wrap">
              <span class="pi-enh-pwa-title"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"></rect><line x1="12" y1="18" x2="12.01" y2="18"></line></svg>移动端与 PWA 独立应用模式</span>
              <span class="pi-enh-pwa-badge" data-pwa-status-badge data-standalone="${isPwaStandaloneMode() ? 'true' : 'false'}">${isPwaStandaloneMode() ? "● 原生 PWA 独立运行中" : "○ 浏览器标签页模式"}</span>
            </div>
            <div class="pi-enh-pwa-actions">
              <button type="button" class="pi-enh-btn-sm pi-enh-btn-primary" data-pwa-action="copy-flag-origin" title="一键复制局域网安全源地址用于 Chrome Flags 信任">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="pi-enh-inline-icon" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>复制局域网安全源地址
              </button>
            </div>
          </div>
          <div class="pi-enh-pwa-body">
            <p class="pi-enh-pwa-desc">
              ${isPwaStandaloneMode()
                ? "当前已处于原生 PWA 独立窗口运行状态，已自动激活全面屏防误触安全区域与系统返回键防误退保护。"
                : "在手机端 Chrome 打开时，如需像原生 App 一样全屏无地址栏运行：在手机 Chrome 访问 <code>chrome://flags/#unsafely-treat-insecure-origin-as-secure</code>，将当前地址填入并启用，即可在右上角菜单一键【安装应用】。"}
            </p>
          </div>
        </div>

        <div class="pi-enh-plugins-list pi-enh-modules-list">
          ${ENHANCEMENT_MODULES.map((module) => {
            const enabled = isModuleEnabled(module.id);
            const disabled = !enabled;
            const state = getModuleState(module.id);
            const features = module.features.map((featureId) => ENHANCEMENT_PLUGINS.find((plugin) => plugin.id === featureId)).filter((p) => p && !p.builtin);
            const isSubagent = module.id === SUBAGENT_DISPATCH_MODULE_ID;
            const ariaChecked = isSubagent ? String(enabled) : (state.state === "partial" ? "mixed" : String(state.state === "on"));
            const dataState = isSubagent ? (enabled ? "on" : "off") : state.state;
            const statusText = isSubagent ? moduleStateLabel(state, enabled) : moduleStateLabel(state);
            return `<article class="pi-enh-plugin-item pi-enh-module-item" data-module-row="${module.id}" data-plugin-category-name="${module.category}" data-enabled="${enabled ? "true" : "false"}">
              <div class="pi-enh-module-header">
                <div class="pi-enh-plugin-copy">
                  <div class="pi-enh-plugin-name-row">
                    <span class="pi-enh-plugin-name">${module.name}</span>
                    <span class="pi-enh-plugin-category">${module.category}</span>
                    <span class="pi-enh-module-version">v${module.version}</span>
                  </div>
                  <div class="pi-enh-plugin-desc">${module.desc}</div>
                </div>
                <div class="pi-enh-module-master">
                  <span class="pi-enh-module-status" id="pi-enh-status-${module.id}" data-module-status data-state="${dataState}" aria-live="polite">${statusText}</span>
                  <button type="button" role="checkbox" aria-checked="${ariaChecked}" aria-label="${module.name}总开关" aria-describedby="pi-enh-status-${module.id}" class="config-switch pi-enh-module-toggle" data-state="${dataState}" data-module-toggle="${module.id}">
                    <span class="config-switch-knob" aria-hidden="true"></span>
                  </button>
                </div>
              </div>
                <details class="pi-enh-module-settings" data-module-settings="${module.id}" ${disabled ? "data-module-disabled=true" : ""}>
                  <summary data-module-expand="${module.id}">配置 ${features.length} 项子功能${module.settings.length ? ` · ${module.settings.length} 项参数` : ""}</summary>
                  <div class="pi-enh-module-settings-body" ${disabled ? "aria-disabled=true" : ""}>
                    ${module.settings.length ? `<div class="pi-enh-plugin-number-settings pi-enh-module-parameters">${module.settings.map((setting) => renderModuleSettingControl(setting, disabled || (setting.featureId && !isPluginEnabled(setting.featureId)))).join("")}</div>` : ""}
                    <div class="pi-enh-module-features">${features.map((plugin) => renderFeatureToggle(plugin, disabled)).join("")}</div>
                    ${module.id === "composer-workflow" ? renderQuickActionsEditor(disabled || !isPluginEnabled("quick-action-buttons")) : ""}
                  </div>
                </details>
            </article>`;
          }).join("")}
        </div>
        <div class="pi-enh-plugin-empty" data-plugin-empty role="status" hidden>没有匹配的模块，请调整搜索词或分类。</div>
      </div>`;

    bindQuickActionsEditor(panel);
    if (!window.__PI_ENH_DISABLE_QUICK_ACTION_CONTEXT_FETCH__) void loadQuickActionsConfig().then(() => refreshQuickActionsEditorDom(panel));

    const searchInput = panel.querySelector("[data-plugin-search]");
    if (searchInput) {
      searchInput.value = enhancementPanelFilter.query;
      searchInput.addEventListener("input", () => {
        enhancementPanelFilter.query = searchInput.value || "";
        applyEnhancementPanelFilter(panel);
      });
    }
    for (const categoryButton of panel.querySelectorAll("[data-plugin-category]")) {
      categoryButton.addEventListener("click", () => {
        enhancementPanelFilter.category = categoryButton.getAttribute("data-plugin-category") || "all";
        applyEnhancementPanelFilter(panel);
      });
    }
    panel.querySelector('[data-action="hot-reload"]')?.addEventListener("click", () => {
      if (typeof window.__PI_ENH_RELOAD__ === "function") {
        if (typeof window.__PI_WEB_ENHANCEMENTS_CLEANUP__ === "function") {
          try { window.__PI_WEB_ENHANCEMENTS_CLEANUP__(); } catch (e) {}
        }
        window.__PI_ENH_PENDING_TOAST__ = { message: "已成功热载最新补丁，会话零中断" };
        window.__PI_ENH_RELOAD__();
      } else showToast("已处于最新热载状态");
    });
    panel.querySelector('[data-action="force-hard-reload"]')?.addEventListener("click", forceHardReloadApp);
    let isSubagentDispatchBusy = false;
    function setSubagentDispatchBusyState(busy) {
      isSubagentDispatchBusy = busy;
      const masterToggle = panel.querySelector(`[data-module-toggle="${SUBAGENT_DISPATCH_MODULE_ID}"]`);
      if (masterToggle) {
        masterToggle.disabled = busy;
        if (busy) masterToggle.setAttribute("aria-busy", "true");
        else masterToggle.removeAttribute("aria-busy");
      }
      const batchBtns = panel.querySelectorAll('[data-action="enable-all"], [data-action="disable-all"], [data-action="reset-defaults"]');
      for (const btn of batchBtns) {
        btn.disabled = busy;
      }
    }

    panel.querySelector('[data-action="enable-all"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(true);
        for (const module of ENHANCEMENT_MODULES) {
          if (module.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(module.id, true);
        }
        const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
        const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
        if (st && st.selected === 0 && mod) {
          for (const fId of mod.features) {
            const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
            if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
          }
        }
        showToast("已恢复全部模块；保留原有子功能选择");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`恢复全部模块时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-action="disable-all"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(false);
        for (const module of ENHANCEMENT_MODULES) {
          if (module.id !== SUBAGENT_DISPATCH_MODULE_ID) setModuleEnabled(module.id, false);
        }
        showToast("已关闭所有增强模块；子功能偏好已保留");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`关闭全部模块时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-action="reset-defaults"]')?.addEventListener("click", async () => {
      if (isSubagentDispatchBusy) return;
      setSubagentDispatchBusyState(true);
      const prevSubagentEnabled = isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
      try {
        await enqueueSubagentDispatchCommit(true);
        resetEnhancementSettings();
        showToast("已恢复默认增强设置");
      } catch (err) {
        setModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID, prevSubagentEnabled);
        showToast(`恢复默认设置时同步子 Agent 调度失败: ${err.message || "请求异常"}`, null, 5000);
      } finally {
        setSubagentDispatchBusyState(false);
        syncEnhancementPanelControls();
      }
    });

    panel.querySelector('[data-pwa-action="copy-flag-origin"]')?.addEventListener("click", () => {
      const origin = (typeof window !== "undefined" && window.location ? window.location.origin : "http://127.0.0.1:30141");
      copyText(origin, "已复制局域网安全源地址: " + origin);
      showToast("已复制地址！在手机 Chrome 访问 chrome://flags/#unsafely-treat-insecure-origin-as-secure 粘贴并启用即可一键安装 PWA", null, 6000);
    });

    for (const toggle of panel.querySelectorAll("[data-module-toggle]")) {
      toggle.addEventListener("click", async () => {
        const id = toggle.getAttribute("data-module-toggle");
        if (id === SUBAGENT_DISPATCH_MODULE_ID) {
          if (isSubagentDispatchBusy) return;
          const nextEnabled = !isModuleEnabled(SUBAGENT_DISPATCH_MODULE_ID);
          setSubagentDispatchBusyState(true);
          try {
            await enqueueSubagentDispatchCommit(nextEnabled);
            const mod = getEnhancementModule(SUBAGENT_DISPATCH_MODULE_ID);
            const st = getModuleState(SUBAGENT_DISPATCH_MODULE_ID);
            if (nextEnabled && st && st.selected === 0 && mod) {
              for (const fId of mod.features) {
                const plugin = ENHANCEMENT_PLUGINS.find((p) => p.id === fId);
                if (plugin?.defaultEnabled) setPluginEnabled(fId, true);
              }
            }
            showToast(`子 Agent 调度已${nextEnabled ? "开启" : "关闭"}`);
          } catch (err) {
            showToast(`保存子 Agent 调度服务端总开关失败: ${err.message || "请求异常"}`, null, 5000);
          } finally {
            setSubagentDispatchBusyState(false);
            syncEnhancementPanelControls();
          }
          return;
        }
        toggleModuleFromPanel(id);
      });
    }
    for (const toggle of panel.querySelectorAll("[data-plugin-toggle]")) {
      toggle.addEventListener("click", () => {
        const id = toggle.getAttribute("data-plugin-toggle");
        if (!toggle.disabled) setPluginEnabled(id, !isPluginSelected(id));
      });
    }
    for (const range of panel.querySelectorAll("[data-plugin-setting-range]")) {
      const identity = range.getAttribute("data-plugin-setting-range");
      const [featureId, key] = identity.split(":");
      const counterpartInput = panel.querySelector(`input[data-plugin-setting="${identity}"]`);
      range.addEventListener("input", () => {
        if (counterpartInput) counterpartInput.value = range.value;
      });
      range.addEventListener("change", () => {
        const val = setPluginSetting(featureId, key, range.value);
        range.value = String(val);
        if (counterpartInput) counterpartInput.value = String(val);
        if (key === "maxRows") {
          try {
            localStorage.setItem("pi-enh-composer-max-rows", String(val));
            window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: val } }));
          } catch (_) {}
        }
        showToast(`已设置 ${range.getAttribute("aria-label")?.replace("滑块", "") || "参数"}: ${val}`);
      });
    }
    for (const input of panel.querySelectorAll("[data-plugin-setting]")) {
      input.addEventListener("change", () => {
        const identity = String(input.getAttribute("data-plugin-setting") || "");
        const [featureId, key] = identity.split(":");
        const value = setPluginSetting(featureId, key, input.value);
        input.value = String(value);
        const counterpartRange = panel.querySelector(`[data-plugin-setting-range="${identity}"]`);
        if (counterpartRange) counterpartRange.value = String(value);
        if (key === "maxRows") {
          try {
            localStorage.setItem("pi-enh-composer-max-rows", String(value));
            window.dispatchEvent(new CustomEvent("pi:composer-preferences-change", { detail: { maxRows: value } }));
          } catch (_) {}
        }
        if (featureId === "session-pin-archive" && isPluginEnabled(featureId)) void purgeExpiredArchives();
        showToast(`已更新 ${input.getAttribute("aria-label") || "参数"}: ${value}`);
      });
    }
    for (const action of panel.querySelectorAll("[data-plugin-action]")) {
      action.addEventListener("click", async () => {
        const type = action.getAttribute("data-plugin-action");
        if (type === "clear-session-cache") {
          await clearSessionCaches();
          showToast("已清空会话缓存");
        } else if (type === "download-crash-diagnostics") {
          window.__PI_ENH_CRASH_DIAGNOSTICS__?.download();
        } else if (type === "request-desktop-notification") {
          await requestDesktopAttentionPermission();
        } else if (type === "sync-pinned-manifest") {
          showToast("正在读取统一置顶配置...", sessionPinIcon, 2000);
          await syncManifestPinnedEntries(true);
          showToast("已同步统一置顶配置，正在刷新页面...", sessionPinIcon, 1500);
          setTimeout(() => {
            if (typeof window !== "undefined" && window.location && typeof window.location.reload === "function") {
              window.location.reload();
            }
          }, 350);
        }
      });
    }
    bindSubagentModelControls(panel);
    syncEnhancementPanelControls();
    void syncSubagentDispatchRemoteState().then(() => {
      syncEnhancementPanelControls();
    });
    const syncCard = panel.querySelector("[data-pi-enh-sync-card]");
    if (syncCard) {
      initCrossDeviceSyncController(syncCard);
    }
    applyEnhancementPanelFilter(panel);
  }

  function applyEnhancementPanelFilter(panel) {
    const query = enhancementPanelFilter.query.trim().toLocaleLowerCase();
    let visibleCount = 0;

    for (const row of panel.querySelectorAll("[data-module-row]")) {
      const module = getEnhancementModule(row.getAttribute("data-module-row"));
      const featureText = module?.features.map((featureId) => {
        const plugin = ENHANCEMENT_PLUGINS.find((item) => item.id === featureId);
        return plugin ? `${plugin.name} ${plugin.desc}` : "";
      }).join(" ") || "";
      const matchesCategory = enhancementPanelFilter.category === "all" || module?.category === enhancementPanelFilter.category;
      const searchable = module ? `${module.name} ${module.desc} ${module.category} ${featureText}`.toLocaleLowerCase() : "";
      const visible = Boolean(matchesCategory && (!query || searchable.includes(query)));
      row.hidden = !visible;
      if (visible) visibleCount += 1;
    }

    for (const button of panel.querySelectorAll("[data-plugin-category]")) {
      const active = button.getAttribute("data-plugin-category") === enhancementPanelFilter.category;
      button.setAttribute("aria-pressed", active ? "true" : "false");
    }

    const resultCount = panel.querySelector("[data-plugin-count]");
    if (resultCount) {
      const filtering = Boolean(query || enhancementPanelFilter.category !== "all");
      resultCount.textContent = filtering ? `显示 ${visibleCount} / ${ENHANCEMENT_MODULES.length} 个模块` : `共 ${ENHANCEMENT_MODULES.length} 个模块`;
    }
    const emptyState = panel.querySelector("[data-plugin-empty]");
    if (emptyState) emptyState.hidden = visibleCount !== 0;
  }

  function renderEnhancementsPanel(panel, nav) {
    if (!panel) return;
    if (!panel.classList.contains("pi-enh-plugins-panel")) panel.classList.add("pi-enh-plugins-panel");
    if (!window.__PI_ENH_LEGACY_SETTINGS_RENDERER__) return renderEnhancementModulesPanel(panel, nav);
    return renderEnhancementModulesPanel(panel, nav);
  }

  /* @pi-chunk:settings-panel:end */
  // ==========================================
  // Silent ETag / Mtime Poller (静默热载探针)
  // ==========================================
  currentScriptTag = null;
  pollerIntervalId = null;
  function getHotReloadDeps() {
    return { isLoginPage, isLiveRunning: () => (typeof isLiveRunning === "function" ? isLiveRunning() : Boolean(findActiveStopButton())) };
  }
  function checkScriptUpdate() { return getSettingsPanelsEngine()?.checkScriptUpdate?.(getHotReloadDeps()); }
  window.__PI_ENH_CHECK_UPDATE__ = checkScriptUpdate;
  if (typeof window !== "undefined") {
    setTimeout(() => { void getSettingsPanelsEngine()?.checkImmutableBundleAndHotSyncOnBoot?.(getHotReloadDeps()); }, 1200);
  }
  // Register clean teardown hook for safe zero-downtime hot-reloads
  window.__PI_WEB_ENHANCEMENTS_CLEANUP__ = function () {
    if (isDisposed) return;
    isDisposed = true;
    try {
      if (chatObserver) { try { chatObserver.disconnect(); } catch {} chatObserver = null; }
      if (sidebarObserver) { try { sidebarObserver.disconnect(); } catch {} sidebarObserver = null; }
      sidebarObservedTarget = null; observedTarget = null; isMutatingInternally = false; syncScheduled = false; hasDeferredSync = false;
      for (const id of [sidebarSyncTimerId, streamingSettleTimerId, domSyncTimerId, pendingPersistDecorationsTimer, pendingPersistArchivedTimer]) {
        if (id !== null && id) try { clearTimeout(id); } catch {}
      }
      sidebarSyncTimerId = null; streamingSettleTimerId = null; domSyncTimerId = null;
      pendingPersistDecorationsTimer = null; pendingPersistArchivedTimer = null;
      for (const fid of [sidebarSyncFrameId, domSyncFrameId]) {
        if (fid !== null && typeof cancelAnimationFrame === "function") try { cancelAnimationFrame(fid); } catch {}
      }
      sidebarSyncFrameId = null; domSyncFrameId = null;
      ++metricsScheduleToken;
      if (metricsScheduleTimer !== null) { try { clearManagedTimeout(metricsScheduleTimer); } catch {} metricsScheduleTimer = null; }
      if (metricsAbortController) { try { metricsAbortController.abort(); } catch {} metricsAbortController = null; }
      try { window.__PI_ENH_NATIVE_DECORATIONS__?.resetDurableRetry?.(); } catch {}
      for (const resolvers of [pendingPersistDecorationsResolvers, pendingPersistArchivedResolvers]) {
        while (resolvers.length > 0) try { resolvers.shift()(false); } catch {}
      }
      try { window.__PI_ENH_SIDEBAR_METADATA_ENGINE__?.abortAllModelsConfigRequests?.(); } catch {}
      clearQueueDetailCache();
      while (activeCleanups.length > 0) try { activeCleanups.pop()(); } catch {}
      managedTimeoutCleanups.clear();
      try { clearInterval(mainSyncIntervalId); } catch {}
      try { clearInterval(liveStopwatchIntervalId); } catch {}
      try { clearInterval(pollerIntervalId); } catch {}
      try { setProjectStatusMonitoring(false); } catch {}
      isProjectStatusMonitoringActive = false;
      const hooks = [
        removeQuickActionButtons, removeLocalPathLauncher, removeProjectStatusIndicators,
        removeCompactionEnhancements, removeOrphanProcessBars, removeComposerFilePaste,
        typeof removeScrollBottomButton === "function" ? removeScrollBottomButton : undefined,
        typeof removeDraftRestoredBadge === "function" ? removeDraftRestoredBadge : undefined,
        removeComposerImageZoom, removeImageDblClickPreview, () => syncStreamingThinkingGuard(false), removeAnnotationUi,
        removeBottomShortcutsBar, clearModelScopeWarningVisibility,
        () => { if (typeof setSessionBatchMode === "function") setSessionBatchMode(false); },
        () => { if (typeof cleanupSessionScrollTracking === "function") cleanupSessionScrollTracking(); },
        () => { if (typeof dismissToast === "function") dismissToast(true); },
        cleanupSettingsNativeBridge,
      ];
      const eng = getSettingsPanelsEngine();
      if (eng?.cleanupEnhancementDomAndGlobals) {
        eng.cleanupEnhancementDomAndGlobals({ removeHooks: hooks });
      } else {
        for (const fn of hooks) try { fn(); } catch {}
        document.documentElement?.classList.remove("pi-enh-tool-collapse-active", "pi-enh-native-message-font-active");
      }
      for (const tip of [durationTooltip, usageTooltip]) {
        if (tip?.parentNode) try { tip.parentNode.removeChild(tip); } catch {}
      }
      durationTooltip = null; usageTooltip = null; activeTooltipType = null;
      for (const k of [
        "__PI_WEB_ENHANCEMENTS_LOADED__", "__PI_ENH_ACTIVE_CLEANUPS_COUNT__", "__PI_ENH_CLEAR_MANAGED_TIMEOUT__",
        "__PI_ENH_ADD_MANAGED_TIMEOUT__", "__PI_ENH_WITH_MUTATION_GUARD__", "__PI_ENH_SCHEDULE_DOM_SYNC__",
        "__PI_ENH_NOTIFY_STREAMING_ENDED__", "__PI_ENH_HAS_DEFERRED_SYNC__", "__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__",
        "__PI_ENH_METRICS_ABORT_CONTROLLER__", "__PI_ENH_IS_PROJECT_STATUS_MONITORING__", "__PI_ENH_SYNC_COMPACTION__",
        "__PI_ENH_REMOVE_COMPACTION__", "__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__", "__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__",
        "__PI_ENH_RECONCILE_USER_MESSAGE__", "__PI_ENH_SESSION_HISTORY_ORDER_GUARD__", "__PI_ENH_SYNC_SUBAGENT_DISPATCH_REMOTE_STATE__",
        "__PI_ENH_COMMIT_SUBAGENT_DISPATCH_REMOTE_STATE__", "__PI_ENH_GET_DURABLE_STATE_BASE_URL__", "__PI_ENH_GET_DURABLE_STATE_INSTANCE_PARAM__",
      ]) delete window[k];
    } catch (e) {
      console.warn("[Pi Web Enhancements] cleanup warning:", e);
    }
  };
  window.__PI_ENH_ACTIVE_CLEANUPS_COUNT__ = () => activeCleanups.length;
  window.__PI_ENH_CLEAR_MANAGED_TIMEOUT__ = clearManagedTimeout;
  window.__PI_ENH_ADD_MANAGED_TIMEOUT__ = addManagedTimeout;
  window.__PI_ENH_WITH_MUTATION_GUARD__ = withMutationGuard;
  window.__PI_ENH_SCHEDULE_DOM_SYNC__ = scheduleDomSync;
  window.__PI_ENH_HAS_DEFERRED_SYNC__ = () => hasDeferredSync;
  window.__PI_ENH_SCHEDULE_CURRENT_SESSION_METRICS__ = scheduleCurrentSessionMetrics;
  Object.defineProperty(window, "__PI_ENH_METRICS_ABORT_CONTROLLER__", {
    configurable: true,
    get() { return metricsAbortController; }
  });
  window.__PI_ENH_IS_PROJECT_STATUS_MONITORING__ = () => isProjectStatusMonitoringActive;
  window.__PI_ENH_SYNC_COMPACTION__ = syncCompactionCards;
  window.__PI_ENH_REMOVE_COMPACTION__ = removeCompactionEnhancements;
  window.__PI_ENH_FETCH_QUEUED_MESSAGE_DETAIL__ = fetchQueuedMessageDetail;
  window.__PI_ENH_GET_QUEUE_ATTACHMENT_REVISION__ = () => queueAttachmentRevision;
  window.__PI_ENH_GET_QUEUE_DETAIL_CACHE_STATS__ = () => ({
    count: queuedMessageDetailCache.size,
    bytes: currentQueueDetailCacheBytes,
    generation: queueDetailCacheGeneration,
    inFlightCount: queuedMessageDetailInFlight.size,
  });
  window.__PI_ENH_SESSION_HISTORY_ORDER_GUARD__ = {
    handleStreamEvent: handleSessionHistoryOrderStreamEvent,
    handleAction: handleSessionHistoryOrderAction,
    wrapFetch: wrapSessionHistoryOrderGuard,
    shouldProtect: shouldProtectSessionHistoryOrder,
    isMessagesUpToDate: isMessagesUpToDateWithWatermark,
    clearState: clearSessionHistoryOrderState,
    getState: getOrCreateHistoryOrderState,
    extractNormalizedHistoryKey,
  };
  window.__PI_ENH_IS_PLUGIN_ENABLED__ = isPluginEnabled;


  const kernelHealth = window.__PI_ENH_KERNEL_HEALTH__ || {
    edition: `koxir-standalone-${ENHANCEMENT_SUITE_VERSION}`,
    version: ENHANCEMENT_SUITE_VERSION,
    bootedAt: Date.now(),
    initialSyncCompleted: false,
    isolatedErrors: [],
  };
  kernelHealth.edition = `koxir-standalone-${ENHANCEMENT_SUITE_VERSION}`;
  kernelHealth.version = ENHANCEMENT_SUITE_VERSION;
  window.__PI_ENH_KERNEL_HEALTH__ = kernelHealth;
  function runIsolatedKernelStep(stepName, fn) {
    try {
      if (typeof fn === "function") fn();
    } catch (err) {
      kernelHealth.isolatedErrors.push({
        step: stepName,
        error: String(err && err.message ? err.message : err),
        at: Date.now(),
      });
      console.warn(`[Pi Web Kernel Sandbox] Isolated error in ${stepName}:`, err);
    }
  }
  window.__PI_ENH_RUN_ISOLATED_STEP__ = runIsolatedKernelStep;

  window.__PI_WEB_ENHANCEMENTS_LOADED__ = true;
  runIsolatedKernelStep("initialDomSyncImmediate", () => {
    if (!isLoginPage()) {
      runAllSyncOperations();
      kernelHealth.initialSyncCompleted = true;
    }
  });
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      if (!isDisposed && !isLoginPage()) {
        runIsolatedKernelStep("initialDomSyncAnimationFrame", () => runAllSyncOperations());
      }
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      if (!isDisposed && !isLoginPage()) {
        runIsolatedKernelStep("initialDomSyncDOMContentLoaded", () => runAllSyncOperations());
      }
    }, { once: true });
  }

  // 页面加载完成后后台静默预热模型设置数据（延迟 1.2s，避免首屏主资源竞争，确保后续点击 0ms 秒开）
  if (typeof setTimeout === "function") {
    setTimeout(() => {
      try {
        if (!isDisposed && !isLoginPage() && typeof window.__PI_ENH_PRELOAD_MODELS_CACHE__ === "function") {
          window.__PI_ENH_PRELOAD_MODELS_CACHE__();
        }
      } catch (e) {}
    }, 1200);
  }

  // 页面加载完成后后台静默探测上游更新（延迟 1.5s，避免首屏主资源竞争）
  if (typeof setTimeout === "function") {
    setTimeout(() => {
      try {
        if (!isDisposed && !isLoginPage() && typeof window.__PI_ENH_CHECK_AGENT_UPDATE__ === "function") {
          window.__PI_ENH_CHECK_AGENT_UPDATE__(false);
        }
      } catch (e) {}
    }, 1500);
  }

  console.log(`[Pi Web Enhancements] v${ENHANCEMENT_SUITE_VERSION} Loaded: Module Settings Manager active.`);
})();
