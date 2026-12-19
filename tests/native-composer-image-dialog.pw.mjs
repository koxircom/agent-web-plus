import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const bundle = await build({
  stdin: {
    contents: `import React from 'react'; import {createRoot} from 'react-dom/client';
      import {NativeComposerImageDialog} from './components/NativeComposerImageDialog';
      function Fixture(){const [open,setOpen]=React.useState(true);const ref=React.useRef(null);
        const items=[0,1].map(i=>({src:'data:image/png;base64,'+i,alt:'图片'+i,editContext:{replace:async r=>{window.saved=[i,r.data];return true}}}));
        return <><button ref={ref}>触发</button>{open&&<NativeComposerImageDialog items={items} initialIndex={0} triggerRef={ref} onClose={()=>setOpen(false)}/>}</>}
      createRoot(document.getElementById('root')).render(<Fixture/>);`,
    resolveDir: repo, loader: "tsx",
  }, bundle: true, write: false, platform: "browser", format: "iife",
  plugins: [{ name: "fixture", setup(build) {
    build.onResolve({ filter: /NativeImageAnnotationEditor$/ }, () => ({ path: "editor", namespace: "fixture" }));
    build.onResolve({ filter: /NativeComposerImageDialog\.module\.css$/ }, () => ({ path: "css", namespace: "fixture" }));
    build.onLoad({ filter: /.*/, namespace: "fixture" }, args => args.path === "css"
      ? { contents: "export default new Proxy({}, {get: (_,key)=>key})", loader: "js" }
      : { contents: `import React from 'react'; export function NativeImageAnnotationEditor(p){const [dirty,setDirty]=React.useState(false),[prompt,setPrompt]=React.useState(false),last=React.useRef(p.exitRequest);
          React.useEffect(()=>{if(last.current!==p.exitRequest){last.current=p.exitRequest;dirty?setPrompt(true):p.onCancel()}},[p.exitRequest]);
          return <div><button onClick={()=>{setDirty(true);p.onDirtyChange(true)}}>修改</button><button onClick={p.onCancel}>取消</button><button onClick={()=>p.onSave({data:'synthetic',mimeType:'image/png',previewUrl:'data:image/png;base64,AA=='})}>保存</button>{prompt&&<><button onClick={p.onCancel}>丢弃</button><button onClick={()=>{setPrompt(false);p.onContinue()}}>继续编辑</button></>}</div>}`, loader: "tsx", resolveDir: repo });
  }}],
});

test("continuing an edit clears an earlier navigation request", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole("button", { name: "修改" }).click();
    await page.getByRole("button", { name: "下一张截图" }).click();
    await page.getByRole("button", { name: "继续编辑" }).click();
    await page.getByRole("button", { name: "取消" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  } finally { await browser.close(); }
});

test("mobile back preserves dirty edits until a decision", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole("button", { name: "修改" }).click();
    await page.evaluate(() => window.history.back());
    await page.getByRole("button", { name: "继续编辑" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 1);
    assert.equal(await page.evaluate(() => Boolean(window.history.state?.__awpImageDialog)), true);
    await page.getByRole("button", { name: "丢弃" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  } finally { await browser.close(); }
});

test("gallery keeps dirty edits until a navigation is confirmed", async () => {
  const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    assert.equal(await page.getByRole("status").innerText(), "1 / 2");
    await page.getByRole("button", { name: "修改" }).click();
    await page.getByRole("button", { name: "下一张截图" }).click();
    assert.equal(await page.getByRole("status").innerText(), "1 / 2");
    await page.getByRole("button", { name: "丢弃" }).click();
    assert.equal(await page.getByRole("status").innerText(), "2 / 2");
    await page.getByRole("button", { name: "保存" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(() => window.saved), [1, "synthetic"]);
  } finally { await browser.close(); }
});
