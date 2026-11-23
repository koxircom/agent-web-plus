import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const css=readFileSync(new URL('./enhancements.css',import.meta.url),'utf8');
const block=css.match(/\.pi-enh-annotation-comment\s*\{([^}]+)\}/)?.[1];
test('optional comment font is 15 percent larger and its single-line box is centered',()=>{
  assert.ok(block);
  const font=Number(block.match(/font-size:\s*([\d.]+)px/)[1]);
  assert.ok(Math.abs(font/12-1.15)<1e-12);
  assert.match(block,/min-height:\s*38px/);
  assert.match(block,/line-height:\s*20px/);
  assert.match(block,/padding:\s*9px 3px/);
  assert.equal(9+20+9,38);
  assert.match(css,/\.pi-enh-annotation-comment\s*\{ font-size: 18\.4px; line-height: 26px; padding-block: 6px;/);
  assert.ok(Math.abs(18.4/16-1.15)<1e-12);
  assert.equal(6+26+6,38);
  const globals=readFileSync(new URL('./globals.css',import.meta.url),'utf8');
  assert.match(globals,/textarea:not\(\.pi-enh-annotation-comment\)/);
  assert.doesNotMatch(css,/\.pi-enh-annotation-comment\s*\{\s*padding-block:\s*3px/);
});
test('multiline editing and the existing compact action slot are preserved',()=>{
  assert.match(block,/max-height:\s*220px/);
  assert.match(block,/resize:\s*none/);
  assert.match(css,/\.pi-enh-annotation-editor\s*\{[^}]*align-items:\s*center/);
  assert.match(css,/\.pi-enh-annotation-save\s*\{[^}]*width:\s*32px; height:\s*32px/);
});
