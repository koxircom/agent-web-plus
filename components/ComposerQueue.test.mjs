import assert from "node:assert/strict";
import test from "node:test";
import {createJiti} from "jiti";
import {readFileSync} from "node:fs";
const jiti=createJiti(import.meta.url,{jsx:{runtime:"automatic"},tsconfigPaths:true});
const React=await jiti.import("react");
const {renderToStaticMarkup}=await jiti.import("react-dom/server");
const {ComposerQueue}=await jiti.import("./ComposerQueue.tsx");
test("first render uses icon-only inline queue controls with hover tooltip metadata",()=>{
 const html=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"fixture",queuedMessages:{steering:["优先任务"],followUp:["后续任务"]}}));
 assert.match(html,/data-pi-native-queue="true"/);
 assert.match(html,/优先任务/); assert.match(html,/后续任务/);
 assert.match(html,/pi-enh-queue-undo/);
 assert.equal((html.match(/pi-enh-queue-promote/g)||[]).length,1,"only follow-up row shows promote button");
 assert.match(html,/data-tooltip="引导"/);
 assert.match(html,/data-tooltip="撤销"/);
 assert.match(html,/data-tooltip="删除"/);
 assert.doesNotMatch(html,/>引导<|>撤销<|>立即发送<|>停止</);
 assert.doesNotMatch(html,/pi-enh-queue-more/);
 assert.doesNotMatch(html,/pi-enh-queue-header|待处理|全部编辑/);
 assert.doesNotMatch(html,/>steer<|>follow-up<|pi-enh-native-queue-hidden/);
});
test("queue rows and the goal slot share one outer frame while the queue stays scrollable",()=>{
 const html=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"fixture",queuedMessages:{steering:[],followUp:["排队任务"]},goalVisible:true}));
 assert.match(html,/chat-composer-stack-frame/);
 assert.match(html,/pi-enh-queue-list chat-composer-stack-list/);
 assert.match(html,/data-pi-native-goal-row="true"/);
 assert.match(html,/aria-label="排队消息和进行中的目标"/);
 assert.ok(html.indexOf('class="chat-composer-stack-frame"') < html.indexOf("pi-enh-queue-list"));
 assert.ok(html.indexOf("pi-enh-queue-list") < html.indexOf("data-pi-native-goal-row"),"goal slot follows the queue list");
 const css=readFileSync(new URL("./ComposerQueue.css",import.meta.url),"utf8");
 assert.match(css,/\.chat-composer-stack-frame[^}]*border: 1px solid/);
 assert.match(css,/\.chat-composer-stack-frame[^}]*border-bottom: 0/);
 assert.match(css,/\.chat-composer-stack-frame[^}]*border-radius: 14px 14px 0 0/);
 assert.match(css,/\.chat-composer-stack-frame[^}]*margin-bottom: 0/);
 assert.match(css,/\.chat-composer-stack-list[^}]*overflow-y: auto/);
 assert.match(css,/data-has-queue="true"[^}]*\.chat-composer-goal-host:not\(:empty\)[^}]*border-top: 1px solid/);
 assert.doesNotMatch(readFileSync(new URL("../app/composer.css",import.meta.url),"utf8"),/chat-composer-goal-host[^}]*border-top/);
 const empty=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"fixture",queuedMessages:{steering:[],followUp:[]}}));
 assert.doesNotMatch(empty,/chat-composer-stack-frame/);
 assert.match(empty,/hidden=""/);
});
test("pending steering uses the same final row with its image preserved",()=>{
 const html=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"fixture",queuedMessages:{steering:[],followUp:[]},pending:{kind:"steering",text:"",images:[{data:"aW1n",mimeType:"image/png"}]}}));
 assert.match(html,/pi-enh-queue-row/);assert.match(html,/data:image\/png;base64,aW1n/);
 assert.doesNotMatch(html,/data-pi-native-queue-submission|>steer</);
});
test("enhancement adapter cannot hide, scan or rebuild React queue nodes",()=>{
 const source=readFileSync(new URL("../enhancements/modules/05-composer-and-input-workflow.js",import.meta.url),"utf8");
 assert.doesNotMatch(source,/pi-enh-native-queue-hidden|pi:native-queue-snapshot|pi:native-queue-action|loadComposerQueueTokens/);
});

test("reference row uses sort handles, quiet thumbnails and icon-only inline actions without overflow", () => {
 const html=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"fixture",queuedMessages:{steering:[],followUp:["one","two"]}}));
 assert.match(html,/拖动排序第 1 条排队消息/);
 assert.match(html,/立即引导第 1 条排队消息/);
 assert.match(html,/撤销第 1 条排队消息/);
 assert.match(html,/删除第 1 条排队消息/);
 assert.doesNotMatch(html,/pi-enh-queue-more|更多操作：第 1 条排队消息/);
 assert.doesNotMatch(html,/pi-enh-queue-number|pi-enh-queue-edit|pi-enh-queue-img-label/);
 const css=readFileSync(new URL("./ComposerQueue.css",import.meta.url),"utf8");
 assert.doesNotMatch(css,/234, 179|translateY|pi-enh-queue-img-label/);
 assert.doesNotMatch(css,/pi-enh-queue-header|pi-enh-queue-recall/);
 assert.doesNotMatch(css,/\.pi-enh-queue-row\s*\{[^}]*transition\s*:\s*[^;}]*\b(?:all|height|margin|max-height)\b/);
 assert.match(css,/touch-action: none/);
 assert.match(css,/\.pi-enh-queue-tooltip[^}]*border-radius: 9999px/);
 assert.match(css,/\.pi-enh-queue-actions button[^}]*border-radius: 9999px/);
});
test("composer adapters follow the semantic native host after refresh", () => {
 const input=readFileSync(new URL("./ChatInput.tsx",import.meta.url),"utf8");
 assert.match(input,/data-pi-native-composer-host="true"/);
 for(const name of ["03-session-cache-and-sync-engine", "04-sidebar-and-session-management", "05-composer-and-input-workflow", "06-chat-view-and-tool-cards", "07-kernel-scheduler-and-observers"]){
  const source=readFileSync(new URL(`../enhancements/modules/${name}.js`,import.meta.url),"utf8");
  assert.doesNotMatch(source,/closest\??\.?\(\??["']fieldset|querySelector\??\.?\(\??["']fieldset/);
  assert.match(source,/Retired in v1\.22\.0|data-pi-native-composer-host/);
 }
});

test("Codex reuses the native queue action structure and service",()=>{
 const html=renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"codex:fixture",executionEngine:"codex",queuedMessages:{steering:[],followUp:["one","two"]}}));
 for(const name of ["pi-enh-queue-sort","pi-enh-queue-promote","pi-enh-queue-undo","pi-enh-queue-delete"])assert.ok(html.includes(name),name);
 assert.doesNotMatch(html,/pi-enh-queue-more/);
 const source=readFileSync(new URL("../hooks/useComposerQueueBridge.ts",import.meta.url),"utf8");
 assert.doesNotMatch(source,/startsWith\("codex:"\)/);
});


test("shared queue density compresses whitespace while preserving text and controls",()=>{
 const css=readFileSync(new URL("./ComposerQueue.css",import.meta.url),"utf8");
 const row=css.match(/\.pi-enh-queue-row \{[^}]*min-height:[^}]*\}/)?.[0];
 assert.match(row,/min-height: 35px/);assert.match(row,/padding: 2px 8px/);
 assert.match(css,/padding: 3px 6px; margin: 0; border: 0; border-radius: 0/);
 assert.match(css,/width: 28px; height: 28px/);assert.match(css,/font-size: 13px/);
 assert.match(css,/\.pi-enh-queue-row \{ gap: 4px; padding: 2px 6px; \}/);
 assert.doesNotMatch(css,/\[data-[^\]]*(?:codex|engine)|\.codex[^}]*queue/);
 const render=engine=>renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:"same-fixture",executionEngine:engine,queuedMessages:{steering:[],followUp:["相同任务","相同后续任务"]}}));
 assert.equal(render("pi"),render("codex"));
 assert.equal(render("pi"),render("acp"));
});

test('weak-network accepted backups remain visible across empty snapshots and deduplicate by identity only',()=>{
 const retained=[{requestId:'one',sessionId:'codex:fixture',message:'相同原文',streamingBehavior:'followUp',status:'accepted',createdAt:1,images:[{data:'eA==',mimeType:'image/png'}]},{requestId:'two',sessionId:'codex:fixture',message:'相同原文',streamingBehavior:'followUp',status:'uncertain',createdAt:2}];
 const render=queue=>renderToStaticMarkup(React.createElement(ComposerQueue,{sessionId:'codex:fixture',executionEngine:'codex',queuedMessages:queue,retainedSubmissions:retained}));
 const empty=render({steering:[],followUp:[]});assert.match(empty,/data-retained-request-id="one"/);assert.match(empty,/data-retained-request-id="two"/);assert.match(empty,/data:image\/png;base64,eA==/);
 const matched=render({steering:[],followUp:['相同原文'],requestIds:{steering:[],followUp:['one']}});assert.doesNotMatch(matched,/data-retained-request-id="one"/);assert.match(matched,/data-retained-request-id="two"/);assert.equal((matched.match(/相同原文/g)||[]).length>=2,true);
});
