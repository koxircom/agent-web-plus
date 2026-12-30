"use strict";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseArgs } = require("util");

const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

const CLI_OPTIONS = {
  port: { type: "string", short: "p" },
  hostname: { type: "string", short: "H" },
  "no-open": { type: "boolean" },
  help: { type: "boolean", short: "h" },
};

function isEnabled(value) {
  return typeof value === "string" && TRUE_VALUES.has(value.trim().toLowerCase());
}

function normalizePort(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) {
    throw new Error("Port must be a non-negative integer.");
  }

  const port = Number(value);
  if (!Number.isSafeInteger(port) || port > 65535) {
    throw new Error("Port must be between 0 and 65535.");
  }

  return String(port);
}

function getHelpText(command = "agent-web") {
  if (command === "agent-web") return `用法：agent-web [选项]

启动 Agent Web Plus。

选项：
  -p, --port <端口>          服务端口（默认 30141，可用 PORT 指定）
  -H, --hostname <地址>      监听地址（默认 127.0.0.1）
      --no-open             不自动打开浏览器
  -h, --help                显示帮助

数据与配置：
  默认数据目录为 ~/.pi/agent。
  PI_CODING_AGENT_DIR        自定义数据目录（Pi Agent 运行时变量）
  AGENT_WEB_DATA_DIR         同一数据目录的别名
  两个目录变量同时设置时必须指向同一目录。
  AGENT_WEB_PASSWORD         启用浏览器密码登录与 API Basic Auth
  AGENT_WEB_ALLOWED_HOSTS    额外允许的代理/自定义主机名，逗号分隔
  AGENT_WEB_HOSTNAME         默认监听地址
  AGENT_WEB_NO_OPEN          设为 1/true/yes/on 时禁用自动打开浏览器
  AGENT_WEB_SKIP_VERSION_CHECK  设为 1 时禁用版本更新检查
  AGENT_WEB_IDLE_TIMEOUT_MS  会话空闲超时毫秒数（0 表示禁用，默认 600000）
`;

  return `Usage: agent-web [options]

Start the Agent Web Plus server.

Options:
  -p, --port <port>          Server port (default: 30141, or PORT)
  -H, --hostname <host>      Bind hostname (default: 127.0.0.1, or AGENT_WEB_HOSTNAME)
      --no-open              Do not open a browser automatically
  -h, --help                 Show this help message and exit

Environment:
  PORT                       Default port when --port is omitted
  AGENT_WEB_HOSTNAME         Default hostname when --hostname is omitted
  AGENT_WEB_NO_OPEN          Set to 1/true/yes/on to disable browser open
  AGENT_WEB_PASSWORD         Enable browser password login and API Basic Auth
  AGENT_WEB_ALLOWED_HOSTS    Extra exact proxy/custom hostnames, comma-separated
  AGENT_WEB_SKIP_VERSION_CHECK  Set to 1 to disable update checks
  AGENT_WEB_IDLE_TIMEOUT_MS  Session idle timeout in ms (0 disables; default 600000)
`;
}

function parseLaunchOptions(args = process.argv.slice(2), env = process.env) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args,
      options: CLI_OPTIONS,
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const err = new Error(`${message}\nUse --help to see available options.`);
    err.code = "ERR_PARSE_ARGS_UNKNOWN_OPTION";
    throw err;
  }

  if (values.help) {
    return { help: true };
  }

  if (positionals.length > 0) {
    throw new Error(
      `Unexpected argument(s): ${positionals.join(" ")}\nUse --help to see available options.`,
    );
  }

  return {
    help: false,
    port: normalizePort(values.port ?? env.PORT ?? env.AGENT_WEB_PORT ?? env.PI_WEB_PORT ?? "30141"),
    hostname: values.hostname ?? env.AGENT_WEB_HOSTNAME ?? env.PI_WEB_HOSTNAME ?? "127.0.0.1",
    openBrowser: !values["no-open"] && !isEnabled(env.AGENT_WEB_NO_OPEN ?? env.PI_WEB_NO_OPEN),
  };
}

module.exports = { parseLaunchOptions, getHelpText };
