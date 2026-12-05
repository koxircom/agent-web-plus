import type {
  BuiltinGroupPreset,
  EffectiveUserPermissions,
  KnowledgeScopeDefinition,
  PermissionGroupRecord,
  WebUserFeaturePermissions,
  WebUserPermissionKey,
  WebUserPermissionOverrides,
} from "@/lib/web-permissions";

export type {
  BuiltinGroupPreset,
  EffectiveUserPermissions,
  KnowledgeScopeDefinition,
  PermissionGroupRecord,
  WebUserFeaturePermissions,
  WebUserPermissionKey,
  WebUserPermissionOverrides,
};

export interface OdooAccountBindingRow {
  uid: number;
  login: string;
  partnerName: string;
  email?: string;
  department?: string;
  jobTitle?: string;
  db?: string;
  openWebUiUserId?: string;
  source?: "open-webui" | "manual";
}

export interface AccountUserRow {
  id: string;
  username: string;
  displayName: string;
  role: "admin" | "member";
  allowedRoots: string[];
  defaultCwd: string;
  department: string;
  externalAccount: string;
  odooBinding?: OdooAccountBindingRow | null;
  groupIds: string[];
  allowedModels: string[];
  allowedSkills: string[];
  knowledgeScopes: string[];
  permissions: WebUserPermissionOverrides;
  personalPromptRules: string;
  effectivePermissions: EffectiveUserPermissions;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  isLegacyAdmin?: boolean;
}

export interface UsersPermissionsApiResponse {
  authEnabled: boolean;
  hasEnvPassword: boolean;
  multiUserEnabled: boolean;
  canManage: boolean;
  catalogCwd?: string | null;
  catalogSkills?: SelectableSkillOption[];
  currentUser: AccountUserRow | null;
  users: AccountUserRow[];
  groups: PermissionGroupRecord[];
  knowledgeScopes: KnowledgeScopeDefinition[];
  groupPresets: BuiltinGroupPreset[];
}

export interface SelectableModelOption {
  key: string;
  id: string;
  name: string;
  provider: string;
}

export interface SelectableSkillOption {
  name: string;
  description?: string;
}

export function parseMultilineList(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}
