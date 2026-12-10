import {
  createReadToolDefinition,
  createWriteToolDefinition,
  defineTool,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { readOmpFeaturesConfig } from "./omp-features-config";
import { isVirtualUri, readVirtualUri, writeVirtualUri } from "./virtual-uri-router";

export const VIRTUAL_URI_EXTENSION_NAME = "pi-web-omp-virtual-uris";

export interface CreateVirtualUriExtensionOptions {
  agentDir?: string;
  cwd: string;
}

export function createVirtualUriExtension(options: CreateVirtualUriExtensionOptions): InlineExtension {
  return {
    name: VIRTUAL_URI_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      const baseRead = createReadToolDefinition(options.cwd);
      const baseWrite = createWriteToolDefinition(options.cwd);

      pi.registerTool(defineTool({
        ...baseRead,
        description: `${baseRead.description}\nAlso supports virtual URIs: conflict:// (list/inspect git merge conflicts) and agent://<id|swarm/id> (read subagent or Swarm node outputs).`,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          const targetPath = typeof params?.path === "string" ? params.path : "";
          const cfg = readOmpFeaturesConfig(options.agentDir).virtualUris;
          if (cfg.enabled && isVirtualUri(targetPath)) {
            const text = await readVirtualUri(options.cwd || ctx.cwd, targetPath, {
              agentDir: options.agentDir,
            });
            return {
              content: [{ type: "text", text }],
              details: undefined,
            };
          }
          return baseRead.execute(toolCallId, params, signal, onUpdate, ctx);
        },
      }));

      pi.registerTool(defineTool({
        ...baseWrite,
        description: `${baseWrite.description}\nAlso supports resolving git conflicts by writing "@ours", "@theirs", "@base", or custom code to conflict://<N>.`,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          const targetPath = typeof params?.path === "string" ? params.path : "";
          const cfg = readOmpFeaturesConfig(options.agentDir).virtualUris;
          if (cfg.enabled && isVirtualUri(targetPath)) {
            const message = await writeVirtualUri(
              options.cwd || ctx.cwd,
              targetPath,
              typeof params?.content === "string" ? params.content : "",
              { agentDir: options.agentDir },
            );
            return {
              content: [{ type: "text", text: message }],
              details: undefined,
            };
          }
          return baseWrite.execute(toolCallId, params, signal, onUpdate, ctx);
        },
      }));
    },
  };
}
