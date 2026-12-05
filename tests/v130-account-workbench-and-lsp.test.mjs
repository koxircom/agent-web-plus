import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const repoRoot = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, moduleCache: false });

const {
  classifySkillCategory,
  computeGroupBaselinePermissions,
  normalizeSparseOverrides,
  resolveSkillCatalogItems,
} = await jiti.import("../lib/skill-presets.ts");

const {
  createPermissionGroup,
  createWebUser,
  listSanitizedWebUsers,
  updatePermissionGroup,
  updateWebUser,
} = await jiti.import("../lib/web-users.ts");

test("resolveSkillCatalogItems merges >24 installed skills + preset IDs with zero truncation", () => {
  const installed = Array.from({ length: 35 }, (_, idx) => ({
    name: `custom-skill-${String(idx + 1).padStart(2, "0")}`,
    description: idx % 2 === 0 ? `第 ${idx + 1} 项工作区已安装技能说明` : "",
  }));

  const assignedGroups = [
    {
      id: "grp_sales",
      name: "销售岗位",
      description: "",
      allowedRoots: [],
      allowedModels: [],
      allowedSkills: ["webui-safe-business-rules", "odoo18-customer-quotation-import"],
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
  ];

  const items = resolveSkillCatalogItems({
    availableSkills: installed,
    assignedGroups,
    selectedSkills: ["odoo18-stock-warehouse-ops"],
  });

  // 35 installed + 3 preset IDs not in installed = 38 total, zero 24-item slice loss
  assert.equal(items.length, 38);

  const safeRule = items.find((i) => i.name === "webui-safe-business-rules");
  assert.ok(safeRule);
  assert.deepEqual(safeRule.inheritedFromGroups, ["销售岗位"]);
  assert.equal(safeRule.installed, false);
  assert.equal(safeRule.effectiveEnabled, true);
  assert.ok(safeRule.description.includes("安全红线"));

  const warehouse = items.find((i) => i.name === "odoo18-stock-warehouse-ops");
  assert.ok(warehouse);
  assert.equal(warehouse.personalSelected, true);
  assert.equal(warehouse.inheritedFromGroups.length, 0);
  assert.equal(warehouse.category, "odoo");
  assert.equal(classifySkillCategory("clash-network-repair"), "dev");
});

test("sparse 3-state permission overrides preserve group inheritance and cascade group edits", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "awp-v130-perms-"));
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = tmpDir;

  try {
    const grp = createPermissionGroup({
      name: "测试销售组",
      description: "测试继承级联",
      knowledgeScopes: ["public", "dept:sales"],
      allowedSkills: ["webui-safe-business-rules"],
      permissions: {
        allowTerminal: false,
        allowFileWrite: false,
        allowGit: false,
        allowSkillsView: true,
        allowPersonalMemory: true,
        allowWriteTools: false,
      },
    });

    const user = createWebUser({
      username: "member.cascade",
      displayName: "Cascade Tester",
      password: "Password123!",
      role: "member",
      groupIds: [grp.id],
      permissions: normalizeSparseOverrides({}),
    });

    assert.deepEqual(user.permissions, {});
    assert.equal(user.effectivePermissions.permissions.allowWriteTools, false);

    // Group update cascades automatically to members keeping sparse {} override
    updatePermissionGroup(grp.id, {
      permissions: { ...grp.permissions, allowWriteTools: true },
    });
    const afterCascade = listSanitizedWebUsers().find((u) => u.id === user.id);
    assert.equal(afterCascade?.effectivePermissions.permissions.allowWriteTools, true);

    // Explicit member deny overrides group allow without touching sibling keys
    updateWebUser(user.id, {
      permissions: normalizeSparseOverrides({ allowWriteTools: false }),
    });
    const afterDeny = listSanitizedWebUsers().find((u) => u.id === user.id);
    assert.deepEqual(afterDeny?.permissions, { allowWriteTools: false });
    assert.equal(afterDeny?.effectivePermissions.permissions.allowWriteTools, false);
    assert.equal(afterDeny?.effectivePermissions.permissions.allowSkillsView, true);

    // Clearing sparse override restores group inheritance
    updateWebUser(user.id, { permissions: {} });
    const afterClear = listSanitizedWebUsers().find((u) => u.id === user.id);
    assert.equal(afterClear?.effectivePermissions.permissions.allowWriteTools, true);

    const baseline = computeGroupBaselinePermissions([grp.id], [
      { ...grp, permissions: { ...grp.permissions, allowWriteTools: true } },
    ]);
    assert.equal(baseline.allowWriteTools, true);
  } finally {
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("UI components avoid 24-item slice truncation and never leak effectivePermissions into edit state", () => {
  const usersTab = readFileSync(path.join(repoRoot, "components/account-permissions/UsersTab.tsx"), "utf8");
  const skillsPicker = readFileSync(path.join(repoRoot, "components/account-permissions/SkillsCardPicker.tsx"), "utf8");

  assert.equal(usersTab.includes("effectivePermissions?.permissions"), false);
  assert.equal(usersTab.includes("effectivePermissions.permissions"), false);
  assert.equal(skillsPicker.includes(".slice(0, 24)"), false);
});


const { discoverAdminSkillsCatalog, parseSkillFrontmatter } = await jiti.import("../lib/admin-skills-catalog.ts");
import { mkdirSync, writeFileSync } from "node:fs";

test("discoverAdminSkillsCatalog parses single-line and multiline SKILL.md frontmatter across roots while skipping hidden dirs", () => {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), "awp-v130-cat-"));
  try {
    mkdirSync(path.join(tmpHome, ".pi", "skills", "skill-alpha"), { recursive: true });
    mkdirSync(path.join(tmpHome, ".pi", "skills", ".system", "hidden-sys"), { recursive: true });
    mkdirSync(path.join(tmpHome, ".pi", "agent", "skills", "skill-beta"), { recursive: true });

    writeFileSync(
      path.join(tmpHome, ".pi", "skills", "skill-alpha", "SKILL.md"),
      "---\nname: skill-alpha\ndescription: \"Alpha skill single line description\"\n---\n# Alpha\n",
    );
    writeFileSync(
      path.join(tmpHome, ".pi", "skills", ".system", "hidden-sys", "SKILL.md"),
      "---\nname: hidden-sys\ndescription: should skip\n---\n",
    );
    writeFileSync(
      path.join(tmpHome, ".pi", "agent", "skills", "skill-beta", "SKILL.md"),
      "---\nname: skill-beta\ndescription: >\n  Beta multiline description\n  continued cleanly\n---\n# Beta\n",
    );

    const parsed = parseSkillFrontmatter("---\nname: demo\ndescription: |\n  line1\n  line2\n---\n");
    assert.equal(parsed.name, "demo");
    assert.equal(parsed.description, "line1 line2");

    const list = discoverAdminSkillsCatalog({ homeDir: tmpHome });
    assert.deepEqual(
      list.map((s) => s.name),
      ["skill-alpha", "skill-beta"],
    );
    assert.equal(list[0].description, "Alpha skill single line description");
    assert.equal(list[1].description, "Beta multiline description continued cleanly");
  } finally {
    rmSync(tmpHome, { recursive: true, force: true });
  }
});
