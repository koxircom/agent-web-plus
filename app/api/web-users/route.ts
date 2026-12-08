import { existsSync } from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import { discoverAdminSkillsCatalog } from "@/lib/admin-skills-catalog";
import { getAllowedFileRoots } from "@/lib/file-access";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  isWebPasswordEnabled,
  PI_WEB_SESSION_COOKIE,
  PI_WEB_SESSION_MAX_AGE,
} from "@/lib/web-auth";
import {
  BUILTIN_PERMISSION_GROUP_PRESETS,
  KNOWLEDGE_SCOPE_CATALOG,
} from "@/lib/web-permissions";
import {
  applyPresetPermissionGroups,
  changeLegacyAdminPassword,
  changeOwnWebUserPassword,
  createPermissionGroup,
  createWebSessionTokenForUser,
  createWebUser,
  deletePermissionGroup,
  deleteWebUser,
  hasLegacyAdminPasswordOverride,
  isAnyAuthEnabled,
  isMultiUserConfigured,
  listPermissionGroups,
  listSanitizedWebUsers,
  resolveEffectiveUserPermissionsForUser,
  resolveRequestWebUser,
  updateOwnPersonalRules,
  updatePermissionGroup,
  updateWebUser,
} from "@/lib/web-users";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:"
    || request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim() === "https";
}

function attachSessionCookie(response: NextResponse, request: NextRequest, user: Parameters<typeof createWebSessionTokenForUser>[0], password: string | undefined): void {
  response.cookies.set({
    name: PI_WEB_SESSION_COOKIE,
    value: createWebSessionTokenForUser(user, password),
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: PI_WEB_SESSION_MAX_AGE,
  });
}

function authorizeAdmin(request: NextRequest): { status: number; error: string } | null {
  const password = process.env.PI_WEB_PASSWORD;
  if (!isAnyAuthEnabled(password)) {
    return null; // Single-host local dev mode without password allows initial admin setup
  }
  const user = resolveRequestWebUser(request, password);
  if (!user) return { status: 401, error: "请先登录" };
  if (user.role !== "admin") return { status: 403, error: "仅管理员可管理账号与目录权限" };
  return null;
}

export async function GET(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers: NO_STORE });
  }

  const password = process.env.PI_WEB_PASSWORD;
  const authEnabled = isAnyAuthEnabled(password);
  const currentUser = authEnabled ? resolveRequestWebUser(request, password) : null;
  if (authEnabled && !currentUser) {
    return NextResponse.json({ error: "请先登录" }, { status: 401, headers: NO_STORE });
  }

  const canManage = !authEnabled || currentUser?.role === "admin";
  const scope = new URL(request.url).searchParams.get("scope");
  const serializedCurrentUser = currentUser
    ? {
        id: currentUser.id,
        username: currentUser.username,
        displayName: currentUser.displayName,
        role: currentUser.role,
        allowedRoots: currentUser.allowedRoots,
        defaultCwd: currentUser.defaultCwd,
        department: currentUser.department,
        externalAccount: currentUser.externalAccount,
        odooBinding: currentUser.odooBinding ?? null,
        groupIds: currentUser.groupIds,
        allowedModels: currentUser.allowedModels,
        allowedSkills: currentUser.allowedSkills,
        knowledgeScopes: currentUser.knowledgeScopes,
        permissions: currentUser.permissions,
        personalPromptRules: currentUser.personalPromptRules,
        effectivePermissions: resolveEffectiveUserPermissionsForUser(currentUser),
        isLegacyAdmin: Boolean(currentUser.isLegacyAdmin),
      }
    : null;

  if (scope === "self") {
    return NextResponse.json(
      {
        authEnabled,
        hasEnvPassword: isWebPasswordEnabled(password),
        hasLegacyPasswordOverride: hasLegacyAdminPasswordOverride(),
        multiUserEnabled: isMultiUserConfigured(),
        canManage,
        currentUser: serializedCurrentUser,
      },
      { headers: NO_STORE },
    );
  }

  const allGroups = listPermissionGroups();
  const visibleGroups = canManage
    ? allGroups
    : currentUser
      ? allGroups.filter((g) => currentUser.groupIds.includes(g.id))
      : [];

  let catalogCwd: string | null = null;
  let catalogSkills: Array<{ name: string; description: string }> = [];
  if (canManage) {
    try {
      const allowedRoots = Array.from(await getAllowedFileRoots());
      catalogCwd = allowedRoots.find((root) => existsSync(root)) ?? null;
    } catch {
      catalogCwd = null;
    }
    catalogSkills = discoverAdminSkillsCatalog({ cwd: catalogCwd });
  }

  return NextResponse.json(
    {
      authEnabled,
      hasEnvPassword: isWebPasswordEnabled(password),
      hasLegacyPasswordOverride: hasLegacyAdminPasswordOverride(),
      multiUserEnabled: isMultiUserConfigured(),
      canManage,
      catalogCwd,
      catalogSkills,
      currentUser: serializedCurrentUser,
      users: canManage ? listSanitizedWebUsers() : [],
      groups: visibleGroups,
      knowledgeScopes: KNOWLEDGE_SCOPE_CATALOG,
      groupPresets: canManage ? BUILTIN_PERMISSION_GROUP_PRESETS : [],
    },
    { headers: NO_STORE },
  );
}

export async function POST(request: NextRequest) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403, headers: NO_STORE });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415, headers: NO_STORE });
  }
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body.action !== "string") {
    return NextResponse.json({ error: "Missing action" }, { status: 400, headers: NO_STORE });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (body.action === "change_password" || body.action === "change_self_password") {
    if (!isAnyAuthEnabled(password)) {
      return NextResponse.json({ error: "当前未开启账号认证" }, { status: 400, headers: NO_STORE });
    }
    const currentUser = resolveRequestWebUser(request, password);
    if (!currentUser) {
      return NextResponse.json({ error: "请先登录" }, { status: 401, headers: NO_STORE });
    }
    if (typeof body.currentPassword !== "string" || typeof body.newPassword !== "string") {
      return NextResponse.json({ error: "请输入当前密码和新密码" }, { status: 400, headers: NO_STORE });
    }
    try {
      const updated = currentUser.isLegacyAdmin
        ? changeLegacyAdminPassword(body.currentPassword, body.newPassword, password)
        : changeOwnWebUserPassword(currentUser.id, body.currentPassword, body.newPassword);
      const response = NextResponse.json({ ok: true, user: updated }, { headers: NO_STORE });
      attachSessionCookie(response, request, updated, password);
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return NextResponse.json({ error: message }, { status: 400, headers: NO_STORE });
    }
  }

  if (body.action === "update_personal_rules" || body.action === "update_self_rules") {
    if (!isAnyAuthEnabled(password)) {
      return NextResponse.json({ error: "当前未开启账号认证" }, { status: 400, headers: NO_STORE });
    }
    const currentUser = resolveRequestWebUser(request, password);
    if (!currentUser) {
      return NextResponse.json({ error: "请先登录" }, { status: 401, headers: NO_STORE });
    }
    try {
      const updated = updateOwnPersonalRules(currentUser, body.personalPromptRules);
      return NextResponse.json({ ok: true, user: updated }, { headers: NO_STORE });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = message.includes("未开通") ? 403 : 400;
      return NextResponse.json({ error: message }, { status, headers: NO_STORE });
    }
  }

  const denied = authorizeAdmin(request);
  if (denied) {
    return NextResponse.json({ error: denied.error }, { status: denied.status, headers: NO_STORE });
  }

  try {
    if (body.action === "create") {
      const created = createWebUser({
        username: body.username,
        displayName: body.displayName,
        password: body.password,
        role: body.role,
        allowedRoots: body.allowedRoots,
        defaultCwd: body.defaultCwd,
        department: body.department,
        externalAccount: body.externalAccount,
        odooBinding: body.odooBinding,
        groupIds: body.groupIds,
        allowedModels: body.allowedModels,
        allowedSkills: body.allowedSkills,
        knowledgeScopes: body.knowledgeScopes,
        permissions: body.permissions,
        personalPromptRules: body.personalPromptRules,
      });
      return NextResponse.json({ ok: true, user: created, users: listSanitizedWebUsers(), groups: listPermissionGroups() }, { headers: NO_STORE });
    }
    if (body.action === "update") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return NextResponse.json({ error: "Missing user id" }, { status: 400, headers: NO_STORE });
      const actor = resolveRequestWebUser(request, password);
      const updated = updateWebUser(id, {
        displayName: body.displayName,
        password: body.password,
        role: body.role,
        allowedRoots: body.allowedRoots,
        defaultCwd: body.defaultCwd,
        disabled: body.disabled,
        department: body.department,
        externalAccount: body.externalAccount,
        odooBinding: body.odooBinding,
        groupIds: body.groupIds,
        allowedModels: body.allowedModels,
        allowedSkills: body.allowedSkills,
        knowledgeScopes: body.knowledgeScopes,
        permissions: body.permissions,
        personalPromptRules: body.personalPromptRules,
      });
      const response = NextResponse.json({ ok: true, user: updated, users: listSanitizedWebUsers(), groups: listPermissionGroups() }, { headers: NO_STORE });
      if (actor && !actor.isLegacyAdmin && actor.id === updated.id && typeof body.password === "string" && body.password.length > 0) {
        attachSessionCookie(response, request, updated, password);
      }
      return response;
    }
    if (body.action === "delete") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return NextResponse.json({ error: "Missing user id" }, { status: 400, headers: NO_STORE });
      deleteWebUser(id);
      return NextResponse.json({ ok: true, users: listSanitizedWebUsers(), groups: listPermissionGroups() }, { headers: NO_STORE });
    }
    if (body.action === "create_group") {
      const group = createPermissionGroup({
        name: body.name,
        description: body.description,
        allowedRoots: body.allowedRoots,
        allowedModels: body.allowedModels,
        allowedSkills: body.allowedSkills,
        knowledgeScopes: body.knowledgeScopes,
        permissions: body.permissions,
      });
      return NextResponse.json({ ok: true, group, groups: listPermissionGroups(), users: listSanitizedWebUsers() }, { headers: NO_STORE });
    }
    if (body.action === "update_group") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return NextResponse.json({ error: "Missing group id" }, { status: 400, headers: NO_STORE });
      const group = updatePermissionGroup(id, {
        name: body.name,
        description: body.description,
        allowedRoots: body.allowedRoots,
        allowedModels: body.allowedModels,
        allowedSkills: body.allowedSkills,
        knowledgeScopes: body.knowledgeScopes,
        permissions: body.permissions,
      });
      return NextResponse.json({ ok: true, group, groups: listPermissionGroups(), users: listSanitizedWebUsers() }, { headers: NO_STORE });
    }
    if (body.action === "delete_group") {
      const id = typeof body.id === "string" ? body.id : "";
      if (!id) return NextResponse.json({ error: "Missing group id" }, { status: 400, headers: NO_STORE });
      deletePermissionGroup(id);
      return NextResponse.json({ ok: true, groups: listPermissionGroups(), users: listSanitizedWebUsers() }, { headers: NO_STORE });
    }
    if (body.action === "apply_preset_groups") {
      const groups = applyPresetPermissionGroups();
      return NextResponse.json({ ok: true, groups, users: listSanitizedWebUsers() }, { headers: NO_STORE });
    }
    return NextResponse.json({ error: `Unsupported action: ${body.action}` }, { status: 400, headers: NO_STORE });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 400, headers: NO_STORE });
  }
}
