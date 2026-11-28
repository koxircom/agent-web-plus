import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function extract(path, predicate) {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.JS);
  let result; function walk(node) { if (predicate(node)) result = node.getText(file); ts.forEachChild(node, walk); } walk(file);
  assert.ok(result, `missing function in ${path}`); return result;
}
function compile(text, scope) {
  const js = ts.transpileModule(`(${text})`, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  return new Function(...Object.keys(scope), `return ${js}`)(...Object.values(scope));
}
const clickCode=extract('./ImagePreview.tsx', n => ts.isVariableDeclaration(n) && n.name.getText()==='handleClick' && n.initializer)?.replace(/^handleClick\s*=\s*/, '');
const helperCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n => ts.isFunctionDeclaration(n) && n.name?.text==='openNativeHistoryImage');
const captureCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n => ts.isFunctionDeclaration(n) && n.name?.text==='handleImageClick');

test('non-message-provider activation retains legacy compatibility and disabled fallback', () => {
  let enabled=true, opens=0, fallback=0, received;
  const image={}; const gallery={items:[{src:'first',alt:'one'},{src:'second',alt:'two'}],initialIndex:1};
  const helper=compile(helperCode,{isPluginEnabled:()=>enabled,isEligibleDblClickImage:x=>x===image,isHistoryMessageImageTarget:x=>x===image,collectGalleryImages:()=>gallery,openComposerImageZoomModal:(...args)=>{opens++;received=args}});
  const trigger={closest:()=>({}),querySelector:()=>image};
  const click=compile(clickCode,{setFailed:()=>{},window:{__PI_ENH_OPEN_HISTORY_IMAGE__:helper},triggerRef:{current:trigger},isNativeOwner:false,historyContext:undefined,isEnhancementPluginEnabled:()=>enabled,setMode:()=>{},setOpen:()=>fallback++,src:'second',alt:'two',editContext:null,onEditSave:null,galleryContext:null});
  click(); assert.equal(opens,1);assert.equal(fallback,0);assert.equal(received[0],'second');assert.equal(received[3],gallery);assert.deepEqual(received[4],{autoEdit:false,allowAddToConversation:true,dblClickPreview:true});
  enabled=false;click();assert.equal(opens,1);assert.equal(fallback,1);
});

test('legacy capture yields native message images and preserves other image handling', () => {
 let prevented=0, opened=0;
 const button={getAttribute:()=> 'true'},image={closest:()=>button};
 const capture=compile(captureCode,{isPluginEnabled:()=>true,isNativeFilePanelImagePreviewTarget:()=>false,isNativeImagePreviewTrigger:()=>true,unwrapNativeImagePreviewTarget:()=>image,isEligibleDblClickImage:()=>true,isHistoryMessageImageTarget:()=>true,collectGalleryImages:()=>({items:[{src:'one',alt:'one'}],initialIndex:0}),openComposerImageZoomModal:()=>opened++});
 capture({target:image,preventDefault:()=>prevented++,stopPropagation:()=>prevented++});assert.equal(prevented,0);assert.equal(opened,0);
 button.getAttribute=()=>null;capture({target:image,preventDefault:()=>prevented++,stopPropagation:()=>prevented++});assert.equal(prevented,2);assert.equal(opened,1);
});

test('legacy image hover synchronization yields to native history and still handles legacy images', () => {
 const syncCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n=>ts.isFunctionDeclaration(n)&&n.name?.text==='syncImageDblClickPreview');
 const hoverCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n=>ts.isFunctionDeclaration(n)&&n.name?.text==='handleImageMouseOver');
 const removeCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n=>ts.isFunctionDeclaration(n)&&n.name?.text==='removeImageDblClickPreview');
 const ownerCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n=>ts.isFunctionDeclaration(n)&&n.name?.text==='isNativeHistoryImagePreviewTarget');
 const historyCode=extract('../enhancements/modules/05-composer-and-input-workflow.js', n=>ts.isFunctionDeclaration(n)&&n.name?.text==='isHistoryMessageImageTarget');
 const history=compile(historyCode,{}),owner=compile(ownerCode,{isHistoryMessageImageTarget:history});
 function image(native){const attrs=new Map(native?[['title','原生标题']]:[]),classes=new Set(native?['pi-enh-dblclick-zoomable']:[]);return {attrs,classes,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)},closest(selector){if(selector.includes('data-pi-native-history-image'))return native?{}:null;if(selector.includes('data-message-role'))return {};return null;},hasAttribute:k=>attrs.has(k),getAttribute:k=>attrs.get(k)??null,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k)};}
 const native=image(true),legacy=image(false),doc={querySelectorAll:()=>[native,legacy]};
 const scope={document:doc,isPluginEnabled:()=>true,announceImageDblClickPreviewPreference:()=>{},isNativeFilePanelImagePreviewTarget:()=>false,isNativeHistoryImagePreviewTarget:owner,isEligibleDblClickImage:()=>true,isHistoryMessageImageTarget:history};
 compile(syncCode,scope)();
 assert.equal(native.attrs.get('title'),'原生标题');assert.equal(legacy.attrs.get('title'),'单击全屏预览');
 const hover=compile(hoverCode,{...scope,isNativeImagePreviewTrigger:()=>false,unwrapNativeImagePreviewTarget:x=>x});hover({target:native});
 assert.equal(native.attrs.get('title'),'原生标题');
 compile(removeCode,{...scope,activeZoomDialog:null,closeComposerImageZoomModal:()=>{}})();
 assert.equal(native.classes.has('pi-enh-dblclick-zoomable'),true);assert.equal(native.attrs.get('title'),'原生标题');
 assert.equal(legacy.classes.has('pi-enh-dblclick-zoomable'),false);assert.equal(legacy.attrs.has('title'),false);
});
