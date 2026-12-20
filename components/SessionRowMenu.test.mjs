import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const readOptional = rel => { const u = new URL(rel, import.meta.url); return fs.existsSync(u) ? fs.readFileSync(u, 'utf8') : ''; };
const menu = read('./SessionRowMenu.tsx');
const row = read('./SessionSidebar.tsx');
const m02 = readOptional('../enhancements/modules/02-plugin-registry-and-settings-schema.js');
const m04 = readOptional('../enhancements/modules/04-sidebar-and-session-management.js');
const m05 = readOptional('../enhancements/modules/05-composer-and-input-workflow.js');
test('native menu owns rendering and legacy menu/control creators have exited', () => {
  assert.match(menu, /createPortal\(/);
  assert.match(row, /useTouchContextMenu\(openContextMenu/);
  assert.doesNotMatch(row, /dispatchSessionRowContextMenu|pi-enh-session-overflow|data-pi-native-session-pin/);
  assert.doesNotMatch(m04, /function showSessionOverflowMenu|function syncSessionPinArchiveControls|pi-web:session-row-contextmenu/);
  assert.doesNotMatch(m05, /function syncSessionBatchTriggerButton|function ensureBatchCheckboxOnRow|function openBatchDeleteModal/);
});
test('T3 runtime override is removed, and no new CSS/DOM guards replace it', () => {
  assert.doesNotMatch(m02, /T3 Code 极简美学重塑|\.pi-enh-session-row-host\[style\*="var\(--bg-selected\)"\]/);
  assert.doesNotMatch(menu, /MutationObserver|setInterval|createElement\("style"|innerHTML/);
});
test('menu keeps only requested sharing and confirms each destructive target separately', () => {
  assert.doesNotMatch(menu, /copy-id|copy-path|copy-prompt|copy-cwd|复制会话 ID|复制会话文件完整路径|复制 Agent 接力提示词|复制项目工作目录/);
  assert.match(menu, /复制会话链接/);
  assert.match(menu, /confirmation !== kind/);
  assert.match(menu, /SESSION_MENU_DELETE_CONFIRM_MS/);
  assert.match(menu, /EXECUTE_BATCH_DELETE_SESSIONS/);
  assert.match(menu, /setConfirmation\(null\)/);
  assert.match(menu, /\[batchIdsKey, batch\.active, view, archiveCheckNeeded\]/);
  assert.match(menu, /item\("multi-select", "多选"/);
  assert.match(menu, /item\("exit-multi-select", "退出多选"/);
  assert.doesNotMatch(row, /批量选择会话/);
  assert.match(row, /data-pi-native-batch-bar="true"/);
  assert.match(menu, /批量操作 · 所选/);
});
test('touch release guard covers all menu actions without delaying keyboard activation', () => {
  assert.match(menu, /onClickCapture=\{event =>/);
  assert.match(menu, /onPointerDownCapture=\{\(\) => \{ releaseGuard\.current = null/);
  assert.match(menu, /event\.detail === 0/);
  assert.match(menu, /pointerId === guard\.pointerId/);
  assert.match(menu, /releaseGuard\.current = \{ pointerId: openingPointerId/);
  assert.match(menu, /if \(!armed \|\| event\.pointerId !== openingPointerId\) return;\s*armed = false/);
  assert.doesNotMatch(menu, /root\.current\?\.contains\(event\.target as Node\)/);
  assert.doesNotMatch(menu, /Date\.now\(\) - mountedAt/);
});
test('viewport changes refit the menu, and copy-link closes immediately without extra menu banner', () => {
  assert.match(menu, /window\.visualViewport/);
  assert.match(menu, /viewport\?\.addEventListener\("resize", fitMain\)/);
  assert.match(menu, /viewport\?\.addEventListener\("resize", fitChildren\)/);
  assert.match(menu, /main\.scrollHeight \+ main\.offsetHeight - main\.clientHeight/);
  assert.match(menu, /child\.scrollHeight \+ child\.offsetHeight - child\.clientHeight/);
  assert.doesNotMatch(menu, /getBoundingClientRect\(\)/);
  assert.match(menu, /syncKey: `\$\{batch\.active \? 1 : 0\}`/);
  assert.doesNotMatch(menu, /syncKey: `\$\{view\}:\$\{batch\.active/);
  assert.doesNotMatch(menu, /position\.x, position\.y/);
  assert.doesNotMatch(menu, /const resize = \(\) => onClose\(\)/);
  assert.match(menu, /item\("copy-link", "复制会话链接", "link", \(\) => void perform\(async \(\) => \{ await copyText\(`\$\{location\.origin\}\/\?session=\$\{encodeURIComponent\(id\)\}`\); return true; \}, true\)\)/);
  assert.doesNotMatch(menu, /链接已复制|setFeedback\(|setTimeout\(onClose, 900\)/);
});

test('menu removes disk reload and places single delete after rename', () => {
  assert.doesNotMatch(menu, /从磁盘重载/);
  const single = menu.slice(menu.indexOf('{group("常用"'), menu.indexOf('{group("整理"'));
  assert(single.indexOf('item("rename"') >= 0);
  assert(single.indexOf('item("delete"') > single.indexOf('item("rename"'));
  assert.match(single, /confirmDelete\("single"\)/);
  assert.match(menu, /role="group" aria-label=\{label\}\>\{children\}/);
  assert.match(menu, /\{batch\.active && <div className="pi-native-session-menu-header"/);
});

test('concise menu removes verbose paragraphs and explicitly confirms native child deletion',()=>{
 assert.doesNotMatch(menu,/下列批量操作只作用于|归档仅移出当前列表，保留会话及用量记录/);
 assert.doesNotMatch(menu,/confirmation && <div/);
 assert.match(menu,/确认永久删除（不可撤销）/);
 assert.match(menu,/aria-label=/);
 assert.match(menu,/删除含子会话（不可撤销）/);
 assert.match(menu,/const DELETE_CONFIRM_MIN_ARM_MS = 180;/);
 assert.match(menu,/performance.now\(\) - deleteArmedAt.current < DELETE_CONFIRM_MIN_ARM_MS/);
 assert.doesNotMatch(menu,/event.detail > 1/);
 assert.match(menu,/正在删除…/);
 assert.match(menu,/event.repeat/);
 assert.doesNotMatch(menu,/return executionEngine === "codex" \|\| ids.some/);
 assert.match(menu,/setCodexNativeUnread/);
 assert.match(menu,/toggleBatchUnread/);
 assert.match(menu,/尚不能锁定完整子会话范围，可先归档/);
 assert.match(menu,/isSyntheticDeleteFixtureId\(id\) && !await readSyntheticDeleteCapability/);
 assert.match(menu,/setConfirmation\(null\); try \{ loadTags\(\)/);
 assert.match(menu,/setDeletingKind\(kind\);\s*setConfirmation\(null\);\s*onArchiveStarted\?\.\(id\);/);
});

test('instant session delete removes row optimistically on confirm and restores on backend failure', () => {
  const actions = read('../lib/session-row-menu-actions.ts');
  const sessionDeleteSrc = read('../lib/session-delete.ts');
  const sessionReaderSrc = read('../lib/session-reader.ts');

  assert.match(actions, /export const SESSION_OPTIMISTIC_DELETE_EVENT = "pi-web:session-delete-optimistic"/);
  assert.match(actions, /export function dispatchOptimisticSessionDelete\(/);
  assert.match(menu, /dispatchOptimisticSessionDelete\(\[id\], true\);[\s\S]*onClose\(\);/);
  assert.match(menu, /dispatchOptimisticSessionDelete\(\[id\], false\)/);
  assert.match(menu, /dispatchOptimisticSessionDelete\(ids, true\);[\s\S]*onClose\(\);/);
  assert.match(row, /SESSION_OPTIMISTIC_DELETE_EVENT/);
  assert.match(row, /optimisticDeletingIds/);
  assert.match(row, /notifySessionDeleted:[\s\S]*setAllSessions\(/);
  assert.match(sessionReaderSrc, /export function getCachedParentSessionPath\(/);
  assert.match(sessionDeleteSrc, /getCachedParentSessionPath\(childPath\)/);
});

test('touch/mobile session rows disable native HTML5 drag-to-share ghost during long-press context menu', () => {
  const css = read('../app/globals.css');
  assert.match(row, /setAllowNativeDrag\(!isMobileSessionRenameDisabled\(\)\)/);
  assert.match(row, /const rowDraggable = allowNativeDrag[\s\S]*&& !menuPoint[\s\S]*&& openMenuSessionId !== session\.id;/);
  assert.match(row, /draggable=\{rowDraggable\}/);
  assert.match(row, /lastPointerTypeRef\.current === "touch"[\s\S]*event\.preventDefault\(\);[\s\S]*event\.stopPropagation\(\);/);
  assert.match(css, /\.pi-native-session-row\[draggable="false"\][\s\S]*-webkit-user-drag:\s*none;/);
  assert.match(css, /@media \(pointer: coarse\), \(hover: none\)[\s\S]*\.pi-native-session-row,[\s\S]*-webkit-user-drag:\s*none;/);
});
