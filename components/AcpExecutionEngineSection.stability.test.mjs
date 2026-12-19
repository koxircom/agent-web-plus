import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const root = process.cwd();

test("Antigravity settings & upgrade controls isolate callback props via refs to avoid fetch loops", () => {
  const sec = readFileSync(path.join(root, "components/AcpExecutionEngineSection.tsx"), "utf8");
  const ctrl = readFileSync(path.join(root, "components/AcpCliUpgradeControl.tsx"), "utf8");
  const rctrl = readFileSync(path.join(root, "components/RuntimePackageUpgradeControl.tsx"), "utf8");

  assert.match(sec, /onStatusChangeRef/);
  assert.doesNotMatch(sec, /\}, \[onStatusChange\]\);/);
  assert.match(ctrl, /onStatusUpdateRef/);
  assert.doesNotMatch(ctrl, /\}, \[onStatusUpdate\]\);/);
  assert.match(rctrl, /onStatusUpdateRef/);
  assert.doesNotMatch(rctrl, /\[meta\.endpoint, meta\.label, onStatusUpdate\]/);
});

test("ExecutionEngineSwitcher renders logo-only trigger via EngineMarkIcon and compact SVG lockup menu", () => {
  const sw = readFileSync(path.join(root, "components/ExecutionEngineSwitcher.tsx"), "utf8");
  assert.match(sw, /EngineMarkIcon/);
  assert.match(sw, /EngineBrandLockup/);
  assert.match(sw, /renderLabel=\{renderAgentTriggerLogo\}/);
  assert.match(sw, /renderOptionLabel=\{renderAgentMenuOption\}/);
  assert.match(sw, /compactMenu/);
});
