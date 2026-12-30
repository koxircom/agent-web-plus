import { currentDemoLocale } from "./locale";

/** Message for actions that need a real Agent Web Plus server. */
export function demoOnlyMessage(): string {
  return currentDemoLocale() === "zh"
    ? "这是静态演示，此操作需要真实的 Agent Web Plus 服务。运行 agent-web 即可完整体验。"
    : "This is a static demo, so this action needs a real Agent Web Plus server. Run agent-web to try it for real.";
}
