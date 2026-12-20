import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const tempDir = mkdtempSync(path.join(tmpdir(), "pi-web-permissions-test-"));
const workDir = path.join(tempDir, "work");
mkdirSync(path.join(tempDir, "agent", "skills", "odoo18-customer-quotation-import"), { recursive: true });
mkdirSync(path.join(tempDir, "agent", "skills", "admin-deploy-secret"), { recursive: true });
writeFileSync(
  path.join(tempDir, "agent", "skills", "odoo18-customer-quotation-import", "SKILL.md"),
  "---\nname: odoo18-customer-quotation-import\ndescription: Sales quote import\n---\n# Sales\n",
  "utf8",
);
writeFileSync(
  path.join(tempDir, "agent", "skills", "admin-deploy-secret", "SKILL.md"),
  "---\nname: admin-deploy-secret\ndescription: Internal deploy ops\n---\n# Admin\n",
  "utf8",
);

const origPassword = process.env.PI_WEB_PASSWORD;
const origUsersFile = process.env.PI_WEB_USERS_FILE;
const origAgentDir = process.env.PI_CODING_AGENT_DIR;

process.env.PI_WEB_PASSWORD = "super-admin-password";
process.env.PI_WEB_USERS_FILE = path.join(tempDir, "web-users.json");
process.env.PI_CODING_AGENT_DIR = path.join(tempDir, "agent");
mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  isModelAllowedByPermissions,
  isSkillAllowedByPermissions,
  normalizeKnowledgeScopes,
  resolveEffectiveUserPermissions,
} = await jiti.import("./web-permissions.ts");
const {
  createWebSessionToken,
} = await jiti.import("./web-auth.ts");
const {
  createWebSessionTokenForUser,
  getMemberWhitelistRoots,
} = await jiti.import("./web-users.ts");
const usersRoute = await jiti.import("../app/api/web-users/route.ts");
const skillsRoute = await jiti.import("../app/api/skills/route.ts");
const { NextRequest } = await jiti.import("next/server");
const { proxy } = await jiti.import("../proxy.ts");

after(() => {
  if (origPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = origPassword;
  if (origUsersFile === undefined) delete process.env.PI_WEB_USERS_FILE;
  else process.env.PI_WEB_USERS_FILE = origUsersFile;
  if (origAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = origAgentDir;
  rmSync(tempDir, { recursive: true, force: true });
});

function nextReq(url, { method = "GET", cookie = "", body } = {}) {
  return new NextRequest(url, {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

test("pure permission helpers strip admin scope for members and match models/skills flexibly", () => {
  assert.deepEqual(normalizeKnowledgeScopes(["public", "admin", "dept:sales"], false), ["public", "dept:sales"]);
  assert.deepEqual(normalizeKnowledgeScopes(["public", "admin"], true), ["public", "admin"]);

  const eff = resolveEffectiveUserPermissions(
    {
      role: "member",
      allowedRoots: [workDir],
      groupIds: ["grp_sales"],
      allowedModels: ["openai/gpt-5"],
      knowledgeScopes: ["admin"],
      permissions: { allowTerminal: true },
    },
    [
      {
        id: "grp_sales",
        name: "销售岗位",
        description: "",
        allowedRoots: [],
        allowedModels: [],
        allowedSkills: ["odoo18-customer-quotation-import"],
        knowledgeScopes: ["public", "dept:sales"],
        permissions: {
          allowTerminal: false,
          allowFileWrite: false,
          allowGit: false,
          allowSkillsView: true,
          allowPersonalMemory: true,
          allowWriteTools: false,
        },
        createdAt: "",
        updatedAt: "",
      },
    ],
  );

  assert.equal(eff.knowledgeScopes.includes("admin"), false);
  assert.deepEqual(eff.knowledgeScopes, ["public", "dept:sales"]);
  // Explicit user override wins for allowTerminal while other flags inherit least-privilege group settings
  assert.equal(eff.permissions.allowTerminal, true);
  assert.equal(eff.permissions.allowGit, false);
  assert.equal(eff.permissions.allowWriteTools, false);

  assert.equal(isModelAllowedByPermissions({ id: "gpt-5", provider: "openai" }, eff), true);
  assert.equal(isModelAllowedByPermissions({ id: "claude-opus", provider: "anthropic" }, eff), false);
  assert.equal(isSkillAllowedByPermissions("odoo18-customer-quotation-import", eff), true);
  assert.equal(isSkillAllowedByPermissions("admin-deploy-secret", eff), false);
});

test("API manages 4-layer groups, enforces member feature gates in proxy, filters skills, and updates personal rules", async () => {
  const adminCookie = `pi_web_session=${createWebSessionToken(process.env.PI_WEB_PASSWORD)}`;

  // 1. Apply built-in Open WebUI style preset groups
  const presetRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: adminCookie,
    body: { action: "apply_preset_groups" },
  }));
  assert.equal(presetRes.status, 200);
  const presetJson = await presetRes.json();
  const salesGroup = presetJson.groups.find((g) => g.name === "销售岗位");
  assert.ok(salesGroup);
  assert.equal(salesGroup.permissions.allowTerminal, false);
  assert.equal(salesGroup.permissions.allowWriteTools, false);

  // 2. Custom group CRUD & detachment
  const customGroupRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: adminCookie,
    body: {
      action: "create_group",
      name: "临时专案组",
      allowedRoots: [workDir],
      permissions: { allowTerminal: false, allowGit: true },
    },
  }));
  assert.equal(customGroupRes.status, 200);
  const customGroup = (await customGroupRes.json()).group;

  // 3. Create restricted sales member bound to salesGroup + workDir
  const createRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: adminCookie,
    body: {
      action: "create",
      username: "haiqin",
      displayName: "海琴",
      password: "haiqin-pass-1",
      role: "member",
      department: "销售部",
      externalAccount: "haiqin@koxir.com",
      defaultCwd: workDir,
      allowedRoots: [workDir],
      groupIds: [salesGroup.id, customGroup.id],
      knowledgeScopes: ["public", "dept:sales", "admin"], // admin must be stripped
    },
  }));
  assert.equal(createRes.status, 200);
  const createdUser = (await createRes.json()).user;
  assert.equal(createdUser.effectivePermissions.knowledgeScopes.includes("admin"), false);
  assert.equal(getMemberWhitelistRoots(createdUser).has(workDir), true);

  // Delete custom group -> detaches from haiqin, leaving only salesGroup (allowGit becomes false!)
  const delGrpRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: adminCookie,
    body: { action: "delete_group", id: customGroup.id },
  }));
  assert.equal(delGrpRes.status, 200);
  const afterDelJson = await delGrpRes.json();
  const updatedHaiqin = afterDelJson.users.find((u) => u.id === createdUser.id);
  assert.deepEqual(updatedHaiqin.groupIds, [salesGroup.id]);
  assert.equal(updatedHaiqin.effectivePermissions.permissions.allowGit, false);
  assert.equal(updatedHaiqin.effectivePermissions.permissions.allowTerminal, false);

  const memberCookie = `pi_web_session=${createWebSessionTokenForUser(updatedHaiqin, process.env.PI_WEB_PASSWORD)}`;

  // 4. Proxy enforces feature gates for restricted member
  assert.equal(proxy(nextReq("http://localhost/api/terminal", { method: "POST", cookie: memberCookie })).status, 403);
  assert.equal(proxy(nextReq("http://localhost/api/git/status", { method: "GET", cookie: memberCookie })).status, 403);
  assert.equal(proxy(nextReq("http://localhost/api/files/work/test.txt", { method: "POST", cookie: memberCookie })).status, 403);
  assert.equal(proxy(nextReq("http://localhost/api/skills?cwd=" + encodeURIComponent(workDir), { method: "GET", cookie: memberCookie })).status, 200);
  assert.equal(proxy(nextReq("http://localhost/api/skills", { method: "PATCH", cookie: memberCookie })).status, 403);

  // 5. /api/skills filters by allowedSkills cleanly
  const skillsRes = await skillsRoute.GET(nextReq(`http://localhost/api/skills?cwd=${encodeURIComponent(workDir)}`, { cookie: memberCookie }));
  assert.equal(skillsRes.status, 200);
  const skillsPayload = await skillsRes.json();
  assert.deepEqual(skillsPayload.skills.map((s) => s.name), ["odoo18-customer-quotation-import"]);

  // 6. Self-service personal rules update works when allowPersonalMemory=true
  const rulesRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: memberCookie,
    body: { action: "update_personal_rules", personalPromptRules: "报价货币默认使用 CNY，按客户简称优先匹配" },
  }));
  assert.equal(rulesRes.status, 200);
  const rulesJson = await rulesRes.json();
  assert.equal(rulesJson.user.personalPromptRules, "报价货币默认使用 CNY，按客户简称优先匹配");

  // Disable allowPersonalMemory -> member update_personal_rules returns 403
  const lockRulesRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: adminCookie,
    body: { action: "update", id: createdUser.id, permissions: { allowPersonalMemory: false, allowSkillsView: false } },
  }));
  assert.equal(lockRulesRes.status, 200);
  const blockedRulesRes = await usersRoute.POST(nextReq("http://localhost/api/web-users", {
    method: "POST",
    cookie: memberCookie,
    body: { action: "update_personal_rules", personalPromptRules: "hacked" },
  }));
  assert.equal(blockedRulesRes.status, 403);
  assert.equal(proxy(nextReq("http://localhost/api/skills?cwd=" + encodeURIComponent(workDir), { method: "GET", cookie: memberCookie })).status, 403);
});
