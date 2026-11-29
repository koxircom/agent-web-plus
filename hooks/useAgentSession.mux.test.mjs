import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd(), "server-only": "next/dist/compiled/server-only/empty.js" },
  interopDefault: true,
});

const { AgentEventConnection } = await jiti.import("../lib/agent-event-connection.ts");
const {
  ClientEventMux,
  createMultiplexedAgentEventSource,
  resetSharedClientEventMuxForTesting,
} = await jiti.import("../lib/client-event-mux.ts");

class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.onmessage = null;
    this.onerror = null;
    this.onopen = null;
    this.closed = false;
  }
  emitJson(payload, lastEventId = "") {
    if (this.closed) return;
    this.onmessage?.({ data: JSON.stringify(payload), lastEventId });
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

test.afterEach(() => {
  resetSharedClientEventMuxForTesting();
});

test("useAgentSession wires createMultiplexedAgentEventSource and TerminalPanel wires subscribeTerminalViaMux", async () => {
  const hookSource = await readFile(new URL("./useAgentSession.ts", import.meta.url), "utf8");
  const panelSource = await readFile(new URL("../components/TerminalPanel.tsx", import.meta.url), "utf8");

  assert.match(hookSource, /from "@\/lib\/client-event-mux"/);
  assert.match(hookSource, /createSource:\s*\(sid\)\s*=>\s*trackEventSource\("agent",\s*createMultiplexedAgentEventSource\(sid\),\s*sid\)/);
  assert.match(panelSource, /subscribeTerminalViaMux/);
  assert.match(panelSource, /fallbackToBatchPoll:\s*false/);
});

test("AgentEventConnection completes handshake and receives swarm_panel_open & fallback events via createMultiplexedAgentEventSource", async () => {
  const created = [];
  const mux = new ClientEventMux({
    enableBroadcastSharing: false,
    heartbeatTimeoutMs: 0,
    createEventSource: (url) => {
      const es = new FakeEventSource(url);
      created.push(es);
      return es;
    },
  });

  const delivered = [];
  const conn = new AgentEventConnection({
    createSource: (sid) => createMultiplexedAgentEventSource(sid, { mux }),
    onEvent: (event) => delivered.push(event),
    shouldMaintain: () => true,
    readinessTimeoutMs: 2000,
    reconnectDelayMs: 50,
    heartbeatTimeoutMs: 5000,
  });

  const ensurePromise = conn.ensureConnected("sess-hook-1");
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(created.length, 1);
  created[0].emitJson({ type: "event", seq: 1, channel: "agent:sess-hook-1", data: { type: "connected", isStreaming: false } }, "1");
  await ensurePromise;

  assert.equal(conn.snapshot().state, "connected");
  assert.equal(conn.snapshot().readyState, 1);

  created[0].emitJson({ type: "event", seq: 2, channel: "agent:sess-hook-1", data: { type: "agent_start" } }, "2");
  created[0].emitJson({ type: "event", seq: 3, channel: "agent:sess-hook-1", data: { type: "swarm_panel_open", swarmId: "sw-hook" } }, "3");
  created[0].emitJson({ type: "event", seq: 4, channel: "agent:sess-hook-1", data: { type: "agent_end" } }, "4");

  assert.deepEqual(delivered.map((e) => e.type), [
    "connected",
    "agent_start",
    "swarm_panel_open",
    "agent_end",
  ]);

  conn.close("unmount");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(created[0].closed, true);
  mux.dispose();
});
