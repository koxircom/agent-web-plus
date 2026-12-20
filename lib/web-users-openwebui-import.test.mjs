import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import bcrypt from "bcryptjs";
import { createJiti } from "jiti";

const tempRoot = mkdtempSync(path.join(tmpdir(), "awp-openwebui-import-test-"));
const agentDir = path.join(tempRoot, "agent");
const usersFile = path.join(agentDir, "web-users.json");
const knowledgeDir = path.join(agentDir, "knowledge-scopes");
const memberDir = path.join(tempRoot, "workspaces", "sales-user");
mkdirSync(agentDir, { recursive: true });
mkdirSync(memberDir, { recursive: true });

mkdirSync(path.join(knowledgeDir, "public"), { recursive: true });
mkdirSync(path.join(knowledgeDir, "dept", "sales"), { recursive: true });
mkdirSync(path.join(knowledgeDir, "dept", "purchase"), { recursive: true });
mkdirSync(path.join(knowledgeDir, "personal", "sales@example.com"), { recursive: true });
mkdirSync(path.join(knowledgeDir, "personal", "other@example.com"), { recursive: true });
mkdirSync(path.join(knowledgeDir, "admin"), { recursive: true });

writeFileSync(path.join(knowledgeDir, "public", "common.md"), "---\ntitle: Common\n---\n公共业务规则说明", "utf8");
writeFileSync(path.join(knowledgeDir, "dept", "sales", "sales.md"), "销售报价核对流程", "utf8");
writeFileSync(path.join(knowledgeDir, "dept", "purchase", "purchase.md"), "SECRET_PURCHASE_ONLY", "utf8");
writeFileSync(path.join(knowledgeDir, "personal", "sales@example.com", "pref.md"), "个人销售偏好设置", "utf8");
writeFileSync(path.join(knowledgeDir, "personal", "other@example.com", "secret.md"), "SECRET_OTHER_USER_PREF", "utf8");
writeFileSync(path.join(knowledgeDir, "admin", "ops-history.md"), "ADMIN_HISTORY_SECRET_BODY", "utf8");

process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.PI_WEB_USERS_FILE = usersFile;
process.env.PI_WEB_KNOWLEDGE_DIR = knowledgeDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});

const {
  applyPresetPermissionGroups,
  createWebUser,
  listSanitizedWebUsers,
  resolveEffectiveUserPermissionsForUser,
  upsertImportedWebUser,
  verifyUserCredentials,
  verifyUserPasswordHash,
} = await jiti.import("./web-users.ts");
const { buildUserSessionPromptAppendix } = await jiti.import("./web-user-prompt-context.ts");
const { shouldPersistGlobalStartupPreferences } = await jiti.import("./startup-preferences.ts");

test.after(() => {
  delete process.env.PI_CODING_AGENT_DIR;
  delete process.env.PI_WEB_USERS_FILE;
  delete process.env.PI_WEB_KNOWLEDGE_DIR;
  rmSync(tempRoot, { recursive: true, force: true });
});

test("accepts email and short usernames while rejecting malformed identifiers", () => {
  const emailUser = createWebUser({
    username: "Sales@Example.com",
    displayName: "Sales Rep",
    password: "pass-word-123",
    role: "member",
  });
  assert.equal(emailUser.username, "sales@example.com");

  const shortUser = createWebUser({
    username: "buyer01",
    displayName: "Buyer",
    password: "pass-word-456",
    role: "member",
  });
  assert.equal(shortUser.username, "buyer01");

  for (const bad of ["bad@@example.com", ".leading", "trailing.", "no..dots", "pi", "a@b"]) {
    assert.throws(() =>
      createWebUser({
        username: bad,
        password: "valid-password-1",
      }),
    );
  }
});

test("verifies both bcrypt ($2b$/$2y$) and native scrypt hashes cleanly", () => {
  const bcrypt2b = bcrypt.hashSync("MySecretPass!88", 10);
  const bcrypt2y = `$2y$${bcrypt2b.slice(4)}`;
  assert.equal(verifyUserPasswordHash("MySecretPass!88", bcrypt2b), true);
  assert.equal(verifyUserPasswordHash("MySecretPass!88", bcrypt2y), true);
  assert.equal(verifyUserPasswordHash("WrongPassword", bcrypt2b), false);

  const groups = applyPresetPermissionGroups();
  const salesGroup = groups.find((g) => g.name === "销售岗位");
  assert.ok(salesGroup);

  const imported = upsertImportedWebUser({
    username: "erp_sales@example.com",
    displayName: "ERP Sales",
    passwordHash: bcrypt2b,
    role: "member",
    department: "Sales Dept",
    defaultCwd: memberDir,
    allowedRoots: [memberDir],
    groupIds: [salesGroup.id],
    knowledgeScopes: ["public", "dept:sales", "personal"],
    personalPromptRules: "报价货币优先按客户历史确认",
    odooBinding: {
      uid: 42,
      login: "erp_sales@example.com",
      partnerName: "ERP Sales",
      department: "Sales Dept",
      db: "erp_prod",
      openWebUiUserId: "owui-42",
      source: "open-webui",
    },
  });

  assert.equal(imported.odooBinding?.uid, 42);
  assert.equal(imported.externalAccount, "erp_sales@example.com (#42)");

  const authed = verifyUserCredentials("ERP_SALES@example.com", "MySecretPass!88");
  assert.ok(authed);
  assert.equal(authed.id, imported.id);
  assert.equal(authed.odooBinding?.uid, 42);
  assert.equal(verifyUserCredentials("erp_sales@example.com", "wrong-pass"), null);

  // Idempotent upsert preserves user ID
  const updated = upsertImportedWebUser({
    username: "erp_sales@example.com",
    displayName: "ERP Sales Updated",
    passwordHash: bcrypt2y,
    role: "member",
    defaultCwd: memberDir,
    allowedRoots: [memberDir],
    groupIds: [salesGroup.id],
    odooBinding: {
      uid: 42,
      login: "erp_sales@example.com",
      partnerName: "ERP Sales Updated",
      db: "erp_prod",
      source: "open-webui",
    },
  });
  assert.equal(updated.id, imported.id);
  assert.equal(updated.displayName, "ERP Sales Updated");
  const list = listSanitizedWebUsers();
  assert.equal(list.every((u) => !("passwordHash" in u)), true);
});

test("builds strictly scoped prompt appendix without leaking unauthorized departments, other users, or admin docs", () => {
  const groups = applyPresetPermissionGroups();
  const salesGroup = groups.find((g) => g.name === "销售岗位");
  assert.ok(salesGroup);

  const member = upsertImportedWebUser({
    username: "sales@example.com",
    displayName: "Sales User",
    passwordHash: bcrypt.hashSync("Secret1234", 8),
    role: "member",
    department: "Sales",
    defaultCwd: memberDir,
    allowedRoots: [memberDir],
    groupIds: [salesGroup.id],
    knowledgeScopes: ["public", "dept:sales", "personal"],
    personalPromptRules: "只查看本人权限范围内的销售记录",
    odooBinding: {
      uid: 26,
      login: "sales@example.com",
      partnerName: "Sales User",
      db: "erp_db",
      source: "open-webui",
    },
  });

  const effective = resolveEffectiveUserPermissionsForUser(member);
  const appendix = buildUserSessionPromptAppendix(member, effective, { agentDir });

  assert.match(appendix, /绑定 Odoo 账号：sales@example\.com（UID #26/);
  assert.match(appendix, /只查看本人权限范围内的销售记录/);
  assert.match(appendix, /公共业务规则说明/);
  assert.match(appendix, /销售报价核对流程/);
  assert.match(appendix, /个人销售偏好设置/);
  assert.equal(appendix.includes("SECRET_PURCHASE_ONLY"), false);
  assert.equal(appendix.includes("SECRET_OTHER_USER_PREF"), false);
  assert.equal(appendix.includes("ADMIN_HISTORY_SECRET_BODY"), false);

  const adminUser = createWebUser({
    username: "rootadmin@example.com",
    displayName: "Root Admin",
    password: "admin-pass-789",
    role: "admin",
  });
  const adminEffective = resolveEffectiveUserPermissionsForUser(adminUser);
  const adminAppendix = buildUserSessionPromptAppendix(adminUser, adminEffective, { agentDir });
  assert.match(adminAppendix, /admin\/ops-history\.md/);
  assert.equal(adminAppendix.includes("ADMIN_HISTORY_SECRET_BODY"), false);
});

test("skips global startup settings persistence for member sessions", () => {
  assert.equal(shouldPersistGlobalStartupPreferences(null), true);
  assert.equal(shouldPersistGlobalStartupPreferences(undefined), true);
  assert.equal(shouldPersistGlobalStartupPreferences({ role: "admin" }), true);
  assert.equal(shouldPersistGlobalStartupPreferences({ role: "member" }), false);
});
