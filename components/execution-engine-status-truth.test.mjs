import test from "node:test";
import assert from "node:assert/strict";
import {createJiti} from "jiti";
const jiti=createJiti(import.meta.url,{jsx:{runtime:"automatic"},tsconfigPaths:true});
const React=await jiti.import("react");
const {renderToStaticMarkup}=await jiti.import("react-dom/server");
const {ExecutionEngineSwitcher}=await jiti.import("./ExecutionEngineSwitcher.tsx");
const {I18nProvider}=await jiti.import("../hooks/useI18n.tsx");
for(const engine of ["pi","codex"]) {
 test(engine+" disconnected status does not promise recovery or resend",()=>{
 const html=renderToStaticMarkup(React.createElement(I18nProvider,null,React.createElement(ExecutionEngineSwitcher,{engine,connected:false,codexEnabled:true,version:"fixture"})));
 assert.match(html,/状态待确认/); assert.match(html,/不会自动重发/); assert.doesNotMatch(html,/连接恢复中|正在恢复连接|data-version=/);
 });
 test(engine+" healthy status keeps version",()=>{
 const html=renderToStaticMarkup(React.createElement(I18nProvider,null,React.createElement(ExecutionEngineSwitcher,{engine,connected:true,codexEnabled:true,version:"fixture"})));
 assert.match(html,/已连接/);assert.match(html,/data-version="fixture"/);assert.doesNotMatch(html,/状态待确认/);
 });
}
