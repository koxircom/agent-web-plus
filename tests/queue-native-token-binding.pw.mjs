// Controlled browser integration for native queue item identity.
// The real ComposerQueue and useComposerQueueBridge run against a local fixture;
// no prompt, production service, or user session is involved.
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const { chromium } = require("playwright");
const root = fileURLToPath(new URL("..", import.meta.url));
const TEXT = "合成同文原生排队项";
const RED = pngPixel(240, 20, 30).toString("base64");
const BLUE = pngPixel(20, 40, 240).toString("base64");

function pngPixel(r, g, b) {
  const crc32 = (buffer) => {
    let crc = 0xffffffff;
    for (const byte of buffer) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };
  const chunk = (name, data) => {
    const type = Buffer.from(name);
    const crcInput = Buffer.concat([type, data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(crcInput));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, type, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const pixels = deflateSync(Buffer.from([0, r, g, b, 255])); // filter byte + one opaque pixel
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", pixels), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const bundle = await build({
  stdin: {
    resolveDir: root,
    loader: "tsx",
    contents: `
      import React, { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { ComposerQueue } from "@/components/ComposerQueue";
      const initial = {
        steering: [], followUp: [${JSON.stringify(TEXT)}, ${JSON.stringify(TEXT)}],
        requestIds: { steering: [], followUp: ["same-client-id", "same-client-id"] },
        queueTokens: { steering: [], followUp: ["native-A", "native-B"] },
      };
      function Fixture() {
        const [engine, setEngine] = useState("codex");
        const [queuedMessages, setQueuedMessages] = useState(initial);
        window.__QUEUE_NATIVE_TOKEN_FIXTURE__ = { setEngine, setQueuedMessages };
        return <ComposerQueue sessionId="synthetic-queue-token-binding" executionEngine={engine}
          queuedMessages={queuedMessages} syncStatus="ready"
          onRestoreRecall={async () => true} />;
      }
      createRoot(document.getElementById("root")).render(<Fixture />);
    `,
  },
  bundle: true,
  write: false,
  loader: { ".css": "empty" },
  outfile: "queue-native-token-binding.js",
  format: "iife",
  alias: { "@": root },
  define: { "process.env.NODE_ENV": '"development"' },
});

let origin;
let browser;
let promptPosts = 0;
const pageErrors = [];
const s = {
  actionTokens: ["native-A", "native-B"],
  mutations: [],
  queueReads: 0,
  detailReads: [],
};
const payloads = new Map([
  ["native-A", { data: RED, mimeType: "image/png", alt: "image-A-red" }],
  ["native-B", { data: BLUE, mimeType: "image/png", alt: "image-B-blue" }],
]);
const json = (res, data, status = 200) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(data));
};
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname === "/bundle.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end(bundle.outputFiles[0].text);
    }
    const match = url.pathname.match(/^\/api\/agent\/([^/]+)$/);
    if (match && req.method === "POST") {
      const bodyText = await readBody(req);
      const body = JSON.parse(bodyText);
      if (body.type === "prompt") {
        promptPosts++;
        return json(res, { error: "Prompt dispatch forbidden in this test" }, 403);
      }
      if (body.type === "get_queue_actions") {
        s.queueReads++;
        return json(res, { success: true, data: {
          version: 2, reorder: true, steering: [],
          followUp: s.actionTokens.map((token) => ({ token, text: token.startsWith("pi-") ? "Pi legacy row" : TEXT, imageCount: payloads.has(token) ? 1 : 0 })),
        } });
      }
      if (body.type === "get_queued_message") {
        s.detailReads.push(body.token);
        const image = payloads.get(body.token);
        if (!image) return json(res, { error: "Unknown synthetic queue token" }, 404);
        return json(res, { success: true, data: {
          version: 2, token: body.token, text: TEXT, kind: "followUp", images: [image],
        } });
      }
      if (["promote_queued_message", "delete_queued_message", "recall_queued_message", "reorder_queued_message"].includes(body.type)) {
        s.mutations.push({ ...body });
        return json(res, { success: true, data: { version: 2, token: body.token } });
      }
      return json(res, { success: true, data: {} });
    }
    if (req.method === "GET" && url.pathname === "/") {
      res.setHeader("content-type", "text/html");
      return res.end('<!doctype html><html><head><style>html,body,#root{min-height:100%;margin:0}#root{display:flex;flex-direction:column}</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>');
    }
    if (url.pathname === "/favicon.ico") { res.statusCode = 204; return res.end(); }
    return json(res, { error: "unmatched fixture request" }, 404);
  } catch (error) {
    pageErrors.push(error instanceof Error ? error.stack || error.message : String(error));
    return json(res, { error: "fixture failure" }, 500);
  }
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function projection(tokens, { requestIds = ["same-client-id", "same-client-id"] } = {}) {
  return {
    steering: [],
    followUp: [TEXT, TEXT].slice(0, tokens.length),
    requestIds: { steering: [], followUp: requestIds.slice(0, tokens.length) },
    queueTokens: { steering: [], followUp: tokens },
  };
}

async function setProjection(page, tokens, engine = "codex") {
  await page.evaluate(({ nextTokens, nextEngine }) => {
    const fixture = window.__QUEUE_NATIVE_TOKEN_FIXTURE__;
    fixture.setEngine(nextEngine);
    if (nextEngine === "pi") {
      fixture.setQueuedMessages({ steering: [], followUp: ["Pi legacy row"] });
    } else {
      const ids = nextTokens.map((token) => token ?? null);
      fixture.setQueuedMessages({
        steering: [], followUp: ["合成同文原生排队项", "合成同文原生排队项"].slice(0, ids.length),
        requestIds: { steering: [], followUp: ids.map(() => "same-client-id") },
        queueTokens: { steering: [], followUp: ids },
      });
    }
  }, { nextTokens: tokens, nextEngine: engine });
}

const waitForQueueRead = (page) => page.waitForResponse((response) => {
  const request = response.request();
  return request.method() === "POST"
    && new URL(response.url()).pathname.endsWith("/synthetic-queue-token-binding")
    && request.postDataJSON()?.type === "get_queue_actions";
});

const waitForMutation = (page, type) => page.waitForResponse((response) => {
  const request = response.request();
  return request.method() === "POST"
    && new URL(response.url()).pathname.endsWith("/synthetic-queue-token-binding")
    && request.postDataJSON()?.type === type;
});

try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.stack || error.message));
  page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text()); });
  await page.goto(origin, { waitUntil: "domcontentloaded" });

  const rowImages = () => page.locator(".pi-enh-queue-row").evaluateAll((rows) => rows.map((row) => {
    const image = row.querySelector(".pi-enh-queue-thumb");
    return { alt: image?.getAttribute("alt") ?? null, src: image?.getAttribute("src") ?? null };
  }));
  await page.waitForFunction(() => typeof window.__QUEUE_NATIVE_TOKEN_FIXTURE__?.setQueuedMessages === "function");
  await page.waitForFunction(() => [...document.querySelectorAll(".pi-enh-queue-promote")].length === 2
    && [...document.querySelectorAll(".pi-enh-queue-promote")].every((button) => !button.disabled), {}, { timeout: 12000 });
  assert.deepEqual(await rowImages(), [
    { alt: "image-A-red", src: `data:image/png;base64,${RED}` },
    { alt: "image-B-blue", src: `data:image/png;base64,${BLUE}` },
  ], "same-text rows must display the image detail for their aligned native token");

  // Change only token order in the UI projection; text and repeated client ID stay the same.
  s.actionTokens = ["native-B", "native-A"];
  const swapRead = waitForQueueRead(page);
  await setProjection(page, ["native-B", "native-A"]);
  await swapRead;
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll(".pi-enh-queue-row")];
    return rows.length === 2
      && rows[0].querySelector(".pi-enh-queue-thumb")?.getAttribute("alt") === "image-B-blue"
      && rows[1].querySelector(".pi-enh-queue-thumb")?.getAttribute("alt") === "image-A-red"
      && [...document.querySelectorAll(".pi-enh-queue-promote")].every((button) => !button.disabled);
  }, {}, { timeout: 12000 });
  assert.deepEqual(await rowImages(), [
    { alt: "image-B-blue", src: `data:image/png;base64,${BLUE}` },
    { alt: "image-A-red", src: `data:image/png;base64,${RED}` },
  ], "token-only reorder must refetch and rebind row details");
  const promoteRead = waitForMutation(page, "promote_queued_message");
  await page.locator(".pi-enh-queue-row").nth(0).locator(".pi-enh-queue-promote").click();
  await promoteRead;
  assert.equal(s.mutations.at(-1)?.token, "native-B", "the first reordered row must operate on token B");

  // Same text and same client IDs, but the projection and action API disagree about identity order.
  s.mutations.length = 0;
  s.actionTokens = ["native-B", "native-A"];
  const mismatchReads = s.queueReads;
  const mismatchRead = waitForQueueRead(page);
  await setProjection(page, ["native-A", "native-B"]);
  await mismatchRead;
  await page.waitForFunction(() => [...document.querySelectorAll(".pi-enh-queue-promote")].length === 2
    && [...document.querySelectorAll(".pi-enh-queue-promote")].every((button) => button.disabled), {}, { timeout: 12000 });
  assert.ok(s.queueReads > mismatchReads, "the mismatch scenario must read get_queue_actions");
  assert.equal(s.mutations.length, 0, "identity-order mismatch must disable operations without mutation");

  // A Codex row without a native token cannot be bound by duplicate text alone.
  s.actionTokens = ["native-A", "native-B"];
  const missingReads = s.queueReads;
  const missingRead = waitForQueueRead(page);
  await setProjection(page, [null, "native-B"]);
  await missingRead;
  await page.waitForFunction(() => [...document.querySelectorAll(".pi-enh-queue-promote")].length === 2
    && [...document.querySelectorAll(".pi-enh-queue-promote")].every((button) => button.disabled), {}, { timeout: 12000 });
  assert.ok(s.queueReads > missingReads, "the missing-token scenario must read get_queue_actions");
  assert.equal(s.mutations.length, 0, "a Codex row missing its native token must not mutate the queue");

  // Pi retains the legacy text-only projection contract and remains actionable.
  s.actionTokens = ["pi-native-row"];
  const piReads = s.queueReads;
  const piRead = waitForQueueRead(page);
  await setProjection(page, [], "pi");
  await piRead;
  await page.waitForFunction(() => [...document.querySelectorAll(".pi-enh-queue-promote")].length === 1
    && !document.querySelector(".pi-enh-queue-promote").disabled, {}, { timeout: 12000 });
  assert.ok(s.queueReads > piReads, "Pi scenario must bind against the action snapshot");
  const piMutation = waitForMutation(page, "promote_queued_message");
  await page.locator(".pi-enh-queue-promote").click();
  await piMutation;
  assert.deepEqual(s.mutations.map((row) => [row.type, row.token]), [["promote_queued_message", "pi-native-row"]],
    "Pi's tokenless projection remains operable through its verified text/index fallback");
  assert.equal(promptPosts, 0, "queue identity checks must never dispatch a prompt");
  assert.deepEqual(pageErrors, [], "the real component and hook must render without browser errors");

  console.log(JSON.stringify({
    status: "passed",
    cases: {
      initialTokenImageAlignment: true,
      tokenOnlyReorderRebound: true,
      reorderedRowOperatedExactToken: "native-B",
      projectionApiTokenOrderMismatchDisabled: true,
      missingCodexTokenDisabled: true,
      piLegacyTokenlessActionable: true,
      promptPosts,
      mutations: s.mutations,
      nativeQueueReads: s.queueReads,
      nativeDetailTokens: s.detailReads,
      pageErrors: pageErrors.length,
    },
  }, null, 2));
  await context.close();
} finally {
  if (browser) await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
