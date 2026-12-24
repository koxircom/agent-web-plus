export type KnowledgeLayerId = "public" | "department" | "personal" | "admin";

export interface KnowledgeScopeDefinition {
  id: string;
  label: string;
  layer: KnowledgeLayerId;
  description: string;
  adminOnly?: boolean;
}

export const KNOWLEDGE_SCOPE_CATALOG: readonly KnowledgeScopeDefinition[] = [
  {
    id: "public",
    label: "公司公共",
    layer: "public",
    description: "公司术语、基础流程、公开文档与通用规则",
  },
  {
    id: "dept:sales",
    label: "岗位 · 销售",
    layer: "department",
    description: "客户报价规则、销售经验与报价单流程",
  },
  {
    id: "dept:purchase",
    label: "岗位 · 采购",
    layer: "department",
    description: "供应商目录、采购比价与寻源经验",
  },
  {
    id: "dept:production",
    label: "岗位 · 生产与备货",
    layer: "department",
    description: "MRP 生产备料、仓库出入库与交期协同规则",
  },
  {
    id: "dept:finance",
    label: "岗位 · 财务",
    layer: "department",
    description: "往来对账、税务发票与财务核算规则",
  },
  {
    id: "personal",
    label: "个人规则与偏好",
    layer: "personal",
    description: "个人工作习惯、自定义提示规则与独立界面状态",
  },
  {
    id: "admin",
    label: "系统管理",
    layer: "admin",
    description: "部署维护规则、管理员工具、全量历史经验与系统配置",
    adminOnly: true,
  },
] as const;

export const VALID_KNOWLEDGE_SCOPE_IDS = new Set(KNOWLEDGE_SCOPE_CATALOG.map((s) => s.id));

export interface WebUserFeaturePermissions {
  allowTerminal: boolean;
  allowFileWrite: boolean;
  allowGit: boolean;
  allowSkillsView: boolean;
  allowPersonalMemory: boolean;
  allowWriteTools: boolean;
}

export type WebUserPermissionKey = keyof WebUserFeaturePermissions;

export type WebUserPermissionOverrides = Partial<WebUserFeaturePermissions>;

export const DEFAULT_MEMBER_FEATURE_PERMISSIONS: WebUserFeaturePermissions = {
  allowTerminal: true,
  allowFileWrite: true,
  allowGit: true,
  allowSkillsView: true,
  allowPersonalMemory: true,
  allowWriteTools: true,
};

export const FULL_ADMIN_FEATURE_PERMISSIONS: WebUserFeaturePermissions = {
  allowTerminal: true,
  allowFileWrite: true,
  allowGit: true,
  allowSkillsView: true,
  allowPersonalMemory: true,
  allowWriteTools: true,
};

export const FEATURE_PERMISSION_LABELS: ReadonlyArray<{
  key: WebUserPermissionKey;
  label: string;
  description: string;
}> = [
  { key: "allowTerminal", label: "终端访问", description: "打开网页终端并执行 Shell 命令" },
  { key: "allowFileWrite", label: "文件写入 / 上传", description: "新建、修改或上传工作区文件" },
  { key: "allowGit", label: "Git 版本操作", description: "查看 Git 差异、切换分支或交付提交" },
  { key: "allowSkillsView", label: "技能目录查看", description: "在对话或设置中查看已授权 Skills 列表" },
  { key: "allowPersonalMemory", label: "个人规则与偏好", description: "保存本人固定系统提示词与个人偏好设置" },
  { key: "allowWriteTools", label: "AI 写操作工具", description: "允许对话中的 bash / edit / write 工具执行修改" },
];

export interface PermissionGroupRecord {
  id: string;
  name: string;
  description: string;
  allowedRoots: string[];
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  permissions: WebUserFeaturePermissions;
  createdAt: string;
  updatedAt: string;
}

export interface BuiltinGroupPreset {
  key: string;
  name: string;
  description: string;
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  permissions: WebUserFeaturePermissions;
}

export const BUILTIN_PERMISSION_GROUP_PRESETS: readonly BuiltinGroupPreset[] = [
  {
    key: "sales",
    name: "销售岗位",
    description: "参照 Open WebUI 岗位最小权限：公司公共 + 销售知识与报价技能，禁用终端与代码写入",
    allowedModels: [],
    allowedSkills: [
      "webui-safe-business-rules",
      "webui-business-experience-common",
      "webui-business-experience-sales",
      "odoo18-customer-quotation-import",
      "odoo18-after-sales-project-ops",
    ],
    knowledgeScopes: ["public", "dept:sales", "personal"],
    permissions: {
      allowTerminal: false,
      allowFileWrite: false,
      allowGit: false,
      allowSkillsView: true,
      allowPersonalMemory: true,
      allowWriteTools: false,
    },
  },
  {
    key: "purchase",
    name: "采购岗位",
    description: "公司公共 + 采购知识与供应商目录技能，禁用终端与代码写入",
    allowedModels: [],
    allowedSkills: [
      "webui-safe-business-rules",
      "webui-business-experience-common",
      "webui-business-experience-purchase",
      "odoo18-supplier-catalog-import",
      "koxir-srm-supplier-discovery",
    ],
    knowledgeScopes: ["public", "dept:purchase", "personal"],
    permissions: {
      allowTerminal: false,
      allowFileWrite: false,
      allowGit: false,
      allowSkillsView: true,
      allowPersonalMemory: true,
      allowWriteTools: false,
    },
  },
  {
    key: "production",
    name: "生产与备货",
    description: "公司公共 + 生产备货与仓储库存技能，禁用终端与代码写入",
    allowedModels: [],
    allowedSkills: [
      "webui-safe-business-rules",
      "webui-business-experience-common",
      "odoo18-mrp-production-ops",
      "odoo18-stock-warehouse-ops",
    ],
    knowledgeScopes: ["public", "dept:production", "personal"],
    permissions: {
      allowTerminal: false,
      allowFileWrite: false,
      allowGit: false,
      allowSkillsView: true,
      allowPersonalMemory: true,
      allowWriteTools: false,
    },
  },
  {
    key: "finance",
    name: "财务岗位",
    description: "公司公共 + 财务核算范围（默认只读查询）",
    allowedModels: [],
    allowedSkills: [
      "webui-safe-business-rules",
      "webui-business-experience-common",
    ],
    knowledgeScopes: ["public", "dept:finance", "personal"],
    permissions: {
      allowTerminal: false,
      allowFileWrite: false,
      allowGit: false,
      allowSkillsView: true,
      allowPersonalMemory: true,
      allowWriteTools: false,
    },
  },
  {
    key: "developer",
    name: "研发成员",
    description: "开通本人白名单目录内的终端、文件写入、Git 与研发工具能力，不含管理员配置",
    allowedModels: [],
    allowedSkills: [],
    knowledgeScopes: ["public", "personal"],
    permissions: {
      allowTerminal: true,
      allowFileWrite: true,
      allowGit: true,
      allowSkillsView: true,
      allowPersonalMemory: true,
      allowWriteTools: true,
    },
  },
] as const;

export interface EffectiveUserPermissions {
  allModels: boolean;
  allSkills: boolean;
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  allowedRoots: string[];
  groupIds: string[];
  groupNames: string[];
  permissions: WebUserFeaturePermissions;
}

export const READ_ONLY_AGENT_TOOLS = ["read", "grep", "find", "ls"] as const;
export const WRITE_AGENT_TOOLS = new Set(["bash", "powershell", "edit", "write"]);

export function normalizeStringIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function normalizeKnowledgeScopes(raw: unknown, allowAdmin = false): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!VALID_KNOWLEDGE_SCOPE_IDS.has(id)) continue;
    if (!allowAdmin && id === "admin") continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function normalizePermissionOverrides(raw: unknown): WebUserPermissionOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: WebUserPermissionOverrides = {};
  for (const { key } of FEATURE_PERMISSION_LABELS) {
    if (typeof obj[key] === "boolean") {
      out[key] = obj[key] as boolean;
    }
  }
  return out;
}

export function normalizeGroupPermissions(raw: unknown, fallback: WebUserFeaturePermissions = DEFAULT_MEMBER_FEATURE_PERMISSIONS): WebUserFeaturePermissions {
  const patch = normalizePermissionOverrides(raw);
  return {
    allowTerminal: patch.allowTerminal ?? fallback.allowTerminal,
    allowFileWrite: patch.allowFileWrite ?? fallback.allowFileWrite,
    allowGit: patch.allowGit ?? fallback.allowGit,
    allowSkillsView: patch.allowSkillsView ?? fallback.allowSkillsView,
    allowPersonalMemory: patch.allowPersonalMemory ?? fallback.allowPersonalMemory,
    allowWriteTools: patch.allowWriteTools ?? fallback.allowWriteTools,
  };
}

export function resolveEffectiveUserPermissions(
  user: {
    role: "admin" | "member";
    allowedRoots?: string[];
    defaultCwd?: string;
    groupIds?: string[];
    allowedModels?: string[];
    allowedSkills?: string[];
    knowledgeScopes?: string[];
    permissions?: WebUserPermissionOverrides;
  },
  allGroups: readonly PermissionGroupRecord[] = [],
): EffectiveUserPermissions {
  if (user.role === "admin") {
    return {
      allModels: true,
      allSkills: true,
      allowedModels: [],
      allowedSkills: [],
      knowledgeScopes: KNOWLEDGE_SCOPE_CATALOG.map((s) => s.id),
      allowedRoots: normalizeStringIdList([...(user.allowedRoots ?? []), ...(user.defaultCwd ? [user.defaultCwd] : [])]),
      groupIds: normalizeStringIdList(user.groupIds ?? []),
      groupNames: [],
      permissions: { ...FULL_ADMIN_FEATURE_PERMISSIONS },
    };
  }

  const groupMap = new Map(allGroups.map((g) => [g.id, g]));
  const requestedGroupIds = normalizeStringIdList(user.groupIds ?? []);
  const assignedGroups = requestedGroupIds
    .map((id) => groupMap.get(id))
    .filter((g): g is PermissionGroupRecord => Boolean(g));
  const hasOrphanedGroupBindings = requestedGroupIds.length > 0 && assignedGroups.length === 0;

  const mergedRoots = normalizeStringIdList([
    ...(user.allowedRoots ?? []),
    ...(user.defaultCwd ? [user.defaultCwd] : []),
    ...assignedGroups.flatMap((g) => g.allowedRoots),
  ]);

  const userAllowedModels = normalizeStringIdList(user.allowedModels ?? []);
  const userAllowedSkills = normalizeStringIdList(user.allowedSkills ?? []);
  const groupGrantsAllModels = assignedGroups.length > 0 && assignedGroups.some((g) => g.allowedModels.length === 0);
  const groupGrantsAllSkills = assignedGroups.length > 0 && assignedGroups.some((g) => g.allowedSkills.length === 0);

  const mergedModels = normalizeStringIdList([
    ...assignedGroups.flatMap((g) => g.allowedModels),
    ...userAllowedModels,
  ]);

  const mergedSkills = normalizeStringIdList([
    ...assignedGroups.flatMap((g) => g.allowedSkills),
    ...userAllowedSkills,
  ]);

  const allModels = mergedModels.length === 0 || (userAllowedModels.length === 0 && groupGrantsAllModels);
  const allSkills = mergedSkills.length === 0 || (userAllowedSkills.length === 0 && groupGrantsAllSkills);

  const rawScopes = normalizeKnowledgeScopes([
    ...assignedGroups.flatMap((g) => g.knowledgeScopes),
    ...(user.knowledgeScopes ?? []),
  ], false);
  const knowledgeScopes = rawScopes.length > 0 ? rawScopes : ["public", "personal"];

  const userPatch = normalizePermissionOverrides(user.permissions);
  const resolvedPermissions: WebUserFeaturePermissions = { ...DEFAULT_MEMBER_FEATURE_PERMISSIONS };

  for (const { key } of FEATURE_PERMISSION_LABELS) {
    if (typeof userPatch[key] === "boolean") {
      resolvedPermissions[key] = userPatch[key] as boolean;
    } else if (assignedGroups.length > 0) {
      resolvedPermissions[key] = assignedGroups.some((g) => Boolean(g.permissions?.[key]));
    } else if (hasOrphanedGroupBindings) {
      // Fail closed when all assigned groups were removed/missing rather than
      // silently escalating back to DEFAULT_MEMBER_FEATURE_PERMISSIONS.
      resolvedPermissions[key] = false;
    } else {
      resolvedPermissions[key] = DEFAULT_MEMBER_FEATURE_PERMISSIONS[key];
    }
  }

  return {
    allModels,
    allSkills,
    allowedModels: allModels ? [] : mergedModels,
    allowedSkills: allSkills ? [] : mergedSkills,
    knowledgeScopes,
    allowedRoots: mergedRoots,
    groupIds: assignedGroups.map((g) => g.id),
    groupNames: assignedGroups.map((g) => g.name),
    permissions: resolvedPermissions,
  };
}

export function isModelAllowedByPermissions(
  model: { id?: string; provider?: string },
  effective: EffectiveUserPermissions,
): boolean {
  if (effective.allModels || effective.allowedModels.length === 0) return true;
  const id = (model.id ?? "").trim().toLowerCase();
  const provider = (model.provider ?? "").trim().toLowerCase();
  if (!id) return false;
  const candidates = new Set<string>([id]);
  if (provider) {
    candidates.add(`${provider}/${id}`);
    candidates.add(`${provider}:${id}`);
  }
  return effective.allowedModels.some((entry) => candidates.has(entry.trim().toLowerCase()));
}

export function isSkillAllowedByPermissions(
  skillName: string,
  effective: EffectiveUserPermissions,
): boolean {
  if (effective.allSkills || effective.allowedSkills.length === 0) return true;
  const target = skillName.trim().toLowerCase();
  if (!target) return false;
  return effective.allowedSkills.some((entry) => entry.trim().toLowerCase() === target);
}
