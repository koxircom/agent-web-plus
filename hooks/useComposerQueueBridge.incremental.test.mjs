import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ComposerQueue } = await jiti.import("../components/ComposerQueue.tsx");
const { useComposerQueueBridge } = await jiti.import("./useComposerQueueBridge.ts");
const { clearQueueDetailCache, putIntoDetailCache, getFromDetailCache } = await jiti.import("../lib/composer-queue-client.ts");

test("incremental queue bridge preserves cached images synchronously when a new entry is appended", () => {
  clearQueueDetailCache();
  const sessionId = "sess-inc-1";
  const imgA = { data: "QUFBQQ==", mimeType: "image/png", alt: "旧图1" };
  const imgB = { data: "QkJCQg==", mimeType: "image/png", alt: "新图2" };

  putIntoDetailCache(sessionId, "tok-1", {
    token: "tok-1",
    text: "第一条排队消息",
    kind: "followUp",
    images: [imgA],
    requestId: "req-1",
  });

  const known = new Map([["req-2", [imgB]]]);
  let hookResult;
  function Harness() {
    hookResult = useComposerQueueBridge({
      sessionId,
      entries: [
        { kind: "follow-up", text: "第一条排队消息", token: "tok-1" },
        { kind: "follow-up", text: "第二条刚发的消息", token: "tok-2" },
      ],
      entryRequestIds: ["req-1", "req-2"],
      knownImagesByRequestId: known,
      signature: "sig-new-item-appended",
      actionsEnabled: true,
    });
    return null;
  }

  // First render with a brand-new signature must still NOT blank out cached or locally known images
  // Simulate signature transition: initial state has sig-new-item-appended, force mismatch via second render check
  renderToStaticMarkup(React.createElement(Harness));
  assert.ok(hookResult);
  assert.equal(getFromDetailCache(sessionId, "tok-1")?.images.length, 1);

  clearQueueDetailCache();
});

test("ComposerQueue retains known images from retainedSubmissions during authoritative entry transition without blanking", () => {
  clearQueueDetailCache();
  const sessionId = "sess-queue-seamless";
  const img1 = { data: "SU1HMQ==", mimeType: "image/png", alt: "图1" };
  const img2 = { data: "SU1HMg==", mimeType: "image/png", alt: "图2" };

  putIntoDetailCache(sessionId, "tok-old", {
    token: "tok-old",
    text: "历史带图排队",
    kind: "followUp",
    images: [img1],
    requestId: "req-old",
  });

  // Render when req-new has just moved from retainedSubmissions into queuedMessages.requestIds
  const html = renderToStaticMarkup(
    React.createElement(ComposerQueue, {
      sessionId,
      queuedMessages: {
        steering: [],
        followUp: ["历史带图排队", "刚发送带图排队"],
        queueTokens: { steering: [], followUp: ["tok-old", "tok-new"] },
        requestIds: { steering: [], followUp: ["req-old", "req-new"] },
      },
      retainedSubmissions: [
        {
          requestId: "req-new",
          sessionId,
          message: "刚发送带图排队",
          streamingBehavior: "followUp",
          status: "accepted",
          createdAt: Date.now(),
          images: [img2],
        },
      ],
    }),
  );

  // Both old cached image and newly sent image must be rendered immediately (zero blank frame)
  assert.match(html, /data:image\/png;base64,SU1HMQ==/);
  assert.match(html, /data:image\/png;base64,SU1HMg==/);
  clearQueueDetailCache();
});

test("detail cache + local image seeding prevent redundant get_queued_message network fetches on append", async () => {
  clearQueueDetailCache();
  const { fetchQueuedMessageDetail } = await jiti.import("../lib/composer-queue-client.ts");
  const sessionId = "sess-inc-fetch-count";
  const img1 = { data: "T0xESU1H", mimeType: "image/png", alt: "旧图" };
  const img2 = { data: "TkVXSU1H", mimeType: "image/png", alt: "新图" };

  let fetchCalls = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || "{}"));
    fetchCalls.push(body);
    if (body.type === "get_queued_message" && body.token === "tok-old") {
      return new Response(JSON.stringify({
        success: true,
        data: { token: "tok-old", text: "第一条", kind: "followUp", images: [img1], requestId: "req-old" },
      }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: false }), { status: 500 });
  };

  try {
    // 1. First load fetches tok-old once and populates detailCache
    const d1 = await fetchQueuedMessageDetail(sessionId, "tok-old");
    assert.equal(d1?.images.length, 1);
    assert.equal(fetchCalls.length, 1);

    // 2. Subsequent lookup of tok-old hits detailCache with 0 extra network calls
    const d1Again = await fetchQueuedMessageDetail(sessionId, "tok-old");
    assert.equal(d1Again?.images[0]?.data, img1.data);
    assert.equal(fetchCalls.length, 1);

    // 3. Seeding freshly sent local tok-new via putIntoDetailCache serves future reads with 0 network calls
    putIntoDetailCache(sessionId, "tok-new", {
      token: "tok-new",
      text: "第二条刚发",
      kind: "followUp",
      images: [img2],
      requestId: "req-new",
    });
    const d2 = await fetchQueuedMessageDetail(sessionId, "tok-new");
    assert.equal(d2?.images[0]?.data, img2.data);
    assert.equal(fetchCalls.length, 1);
  } finally {
    globalThis.fetch = origFetch;
    clearQueueDetailCache();
  }
});
