import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const help = read('./HelpSettings.tsx'), css = read('./HelpSettings.module.css');
test('help is native, project-independent and mounted in the shared settings panel', () => {
 assert.match(read('../lib/settings-navigation.ts'), /"help"/);
 const panel=read('./SettingsPanel.tsx');
 assert.match(panel,/id: "help", label: "帮助", requiresProject: false/);
 assert.match(panel,/sectionHost\("help", <HelpSettings/);
});
test('help uses the real favicon renderer and explains combinations without inventing success', () => {
 assert.match(help,/buildTabFaviconSvg\(engine, item.status\)/);
 for(const text of ['白圈 + 白点','黄圈 + 白点','灰色虚线圈','原有 AWP Logo','全部已读后白点消失','已结束不等于任务验收通过','优先于白圈显示']) assert.ok(help.includes(text));
 assert.doesNotMatch(help,/fetch\(|setInterval\(|localStorage/);
});
test('three equal-width tabs have accessible keyboard navigation and contained wrapping', () => {
 for(const label of ['标签通知','图片功能','特殊操作']) assert.ok(help.includes(label));
 for(const attribute of ['role="tablist"','role="tabpanel"','aria-selected','aria-controls','ArrowLeft','ArrowRight','Home','End']) assert.ok(help.includes(attribute));
 assert.match(css,/repeat\(3,minmax\(0,1fr\)\)/);
 assert.match(css,/overflow-wrap:anywhere/);
});
