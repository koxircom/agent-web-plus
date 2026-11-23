import test from 'node:test';import assert from 'node:assert/strict';
import {isCompleteSvgCode,svgDownloadName} from './svg-code-preview.ts';
test('detects only complete SVG payloads without changing incomplete streamed code',()=>{
 assert.equal(isCompleteSvgCode('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'),true);
 assert.equal(isCompleteSvgCode('  <svg width="10">\n</svg>\n'),true);
 assert.equal(isCompleteSvgCode('<svg><rect'),false);assert.equal(isCompleteSvgCode('<svgx></svg>'),false);assert.equal(isCompleteSvgCode('before <svg></svg>'),false);assert.equal(isCompleteSvgCode('<svg></svg> trailing'),false);
});
test('download names cannot contain path separators or bidi controls and have svg suffix',()=>{
 assert.equal(svgDownloadName('<svg><title>  示例 / 图形  </title></svg>',1),'示例-图形.svg');
 assert.equal(svgDownloadName('<svg><title>../../evil\\a</title></svg>',1),'evil-a.svg');
 assert.equal(svgDownloadName('<svg/>',123),'svg-diagram-123.svg');
 assert.equal(svgDownloadName('<svg><title>already.svg</title></svg>',1),'already.svg');
 assert(!svgDownloadName('<svg><title>ab\u202Ecd</title></svg>',1).includes('\u202E'));
});
