import {
  DEFAULT_MEMBER_FEATURE_PERMISSIONS,
  FEATURE_PERMISSION_LABELS,
  type PermissionGroupRecord,
  type WebUserFeaturePermissions,
  type WebUserPermissionOverrides,
} from "./web-permissions";

export type SkillCategory = "odoo" | "rule" | "dev";

export interface SkillCatalogOptionLike {
  name: string;
  description?: string;
}

export interface ResolvedSkillCatalogItem {
  name: string;
  description: string;
  installed: boolean;
  category: SkillCategory;
  inheritedFromGroups: string[];
  personalSelected: boolean;
  effectiveEnabled: boolean;
}

const BUILTIN_RULE_DESCRIPTIONS: Record<string, { description: string; category: SkillCategory }> = {
  "webui-safe-business-rules": {
    category: "rule",
    description: "员工业务安全红线：禁止越权改单、禁止旁路审批与绕网关执行脚本。",
  },
  "webui-business-experience-common": {
    category: "rule",
    description: "全员通用 ERP 业务口径与单据状态核对历史经验摘录。",
  },
  "webui-business-experience-sales": {
    category: "rule",
    description: "销售报价客户料号匹配、最低起订量与币种核对经验。",
  },
  "webui-business-experience-purchase": {
    category: "rule",
    description: "采购询价供应商历史低价与交期稳定性核对经验。",
  },
  "odoo18-customer-quotation-import": {
    category: "odoo",
    description: "客户报价单 / BOM 物料清单导入与 Odoo 产品匹配核价流程。",
  },
  "odoo18-supplier-catalog-import": {
    category: "odoo",
    description: "批量导入或核对供应商产品清单与价格表至 Odoo 18，含查重与价格更新。",
  },
  "odoo18-after-sales-project-ops": {
    category: "odoo",
    description: "售后服务工单、客诉退换货与关联项目进度跟踪规范。",
  },
  "odoo18-mrp-production-ops": {
    category: "odoo",
    description: "MRP 生产工单排产、齐套备料与工序报工核对工作流。",
  },
  "odoo18-stock-warehouse-ops": {
    category: "odoo",
    description: "仓库库存查询、出入库调拨单与盘点差异复核规则。",
  },
};

export function classifySkillCategory(name: string, description = ""): SkillCategory {
  const lower = name.trim().toLowerCase();
  const preset = BUILTIN_RULE_DESCRIPTIONS[lower];
  if (preset) return preset.category;
  if (lower.startsWith("webui-") || /(experience|safe-business|policy-rule)/.test(lower)) {
    return "rule";
  }
  if (/odoo-dev|odoo-security|devtools|git|clash|n8n|codex|swarm|workflow|browser|plugin/.test(lower)) {
    return "dev";
  }
  if (/(odoo|srm|quotation|supplier|mrp|stock|warehouse|after-sales|sales|purchase|finance)/.test(lower)) {
    return "odoo";
  }
  if (/销售|采购|仓储|报价|供应商|生产/.test(description)) {
    return "odoo";
  }
  return "dev";
}

function inferFallbackDescription(name: string, installed: boolean): string {
  const preset = BUILTIN_RULE_DESCRIPTIONS[name.trim().toLowerCase()];
  if (preset) return preset.description;
  const lower = name.trim().toLowerCase();
  if (/srm.*supplier|supplier.*discovery/.test(lower)) {
    return "供应商寻源、替代料比价与供应商档案核对工作流。";
  }
  if (installed) {
    return "工作区已安装技能（暂未提供 SKILL.md 摘要说明）。";
  }
  return "预设规则 ID 或历史白名单技能（当前工作区目录中未检测到对应 SKILL.md）。";
}

export function resolveSkillCatalogItems(options: {
  availableSkills: readonly SkillCatalogOptionLike[];
  assignedGroups?: readonly PermissionGroupRecord[];
  selectedSkills: readonly string[];
}): ResolvedSkillCatalogItem[] {
  const installedMap = new Map<string, string>();
  for (const s of options.availableSkills) {
    const id = (s.name || "").trim();
    if (!id) continue;
    if (!installedMap.has(id)) {
      installedMap.set(id, (s.description || "").trim());
    }
  }

  const groupMap = new Map<string, string[]>();
  for (const grp of options.assignedGroups ?? []) {
    for (const rawId of grp.allowedSkills ?? []) {
      const id = rawId.trim();
      if (!id) continue;
      const list = groupMap.get(id) ?? [];
      if (!list.includes(grp.name)) list.push(grp.name);
      groupMap.set(id, list);
    }
  }

  const selectedSet = new Set(options.selectedSkills.map((s) => s.trim()).filter(Boolean));
  const allIds = new Set<string>([...installedMap.keys(), ...groupMap.keys(), ...selectedSet]);

  const items: ResolvedSkillCatalogItem[] = [];
  for (const name of allIds) {
    const installed = installedMap.has(name);
    const rawDesc = installedMap.get(name) || "";
    const description = rawDesc || inferFallbackDescription(name, installed);
    const category = classifySkillCategory(name, description);
    const inheritedFromGroups = groupMap.get(name) ?? [];
    const personalSelected = selectedSet.has(name);
    items.push({
      name,
      description,
      installed,
      category,
      inheritedFromGroups,
      personalSelected,
      effectiveEnabled: inheritedFromGroups.length > 0 || personalSelected,
    });
  }

  return items.sort((a, b) => {
    if (a.effectiveEnabled !== b.effectiveEnabled) return a.effectiveEnabled ? -1 : 1;
    if (a.inheritedFromGroups.length !== b.inheritedFromGroups.length) {
      return a.inheritedFromGroups.length > b.inheritedFromGroups.length ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

export function computeGroupBaselinePermissions(
  groupIds: readonly string[],
  groups: readonly PermissionGroupRecord[],
): WebUserFeaturePermissions {
  const selected = new Set(groupIds);
  const matched = groups.filter((g) => selected.has(g.id));
  const out: WebUserFeaturePermissions = { ...DEFAULT_MEMBER_FEATURE_PERMISSIONS };
  if (matched.length === 0) return out;
  for (const { key } of FEATURE_PERMISSION_LABELS) {
    out[key] = matched.some((g) => Boolean(g.permissions?.[key]));
  }
  return out;
}

export function computeGroupInheritedRoots(
  groupIds: readonly string[],
  groups: readonly PermissionGroupRecord[],
): string[] {
  const selected = new Set(groupIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const grp of groups) {
    if (!selected.has(grp.id)) continue;
    for (const root of grp.allowedRoots ?? []) {
      const trimmed = root.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function computeGroupInheritedModels(
  groupIds: readonly string[],
  groups: readonly PermissionGroupRecord[],
): string[] {
  const selected = new Set(groupIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const grp of groups) {
    if (!selected.has(grp.id)) continue;
    for (const model of grp.allowedModels ?? []) {
      const trimmed = model.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function computeGroupInheritedScopes(
  groupIds: readonly string[],
  groups: readonly PermissionGroupRecord[],
): string[] {
  const selected = new Set(groupIds);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const grp of groups) {
    if (!selected.has(grp.id)) continue;
    for (const sid of grp.knowledgeScopes ?? []) {
      const trimmed = sid.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function normalizeSparseOverrides(
  raw: WebUserPermissionOverrides | undefined | null,
): WebUserPermissionOverrides {
  if (!raw || typeof raw !== "object") return {};
  const out: WebUserPermissionOverrides = {};
  for (const { key } of FEATURE_PERMISSION_LABELS) {
    if (typeof raw[key] === "boolean") {
      out[key] = raw[key];
    }
  }
  return out;
}
