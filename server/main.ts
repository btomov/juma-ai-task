import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import manifest from "../extension/manifest.json";
import { bridgePorts } from "../shared";
import { delayKey, delaySeconds, runArguments, type AgentTool } from "../agent-tools";

const extensionId = createHash("sha256")
  .update(Buffer.from(manifest.key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const server = new Server(
  { name: "show-me-once", version: manifest.version },
  {
    capabilities: { tools: { listChanged: true } },
    instructions: "Saved browser recordings are MCP tools. If a requested recording is missing at startup, call list_recordings to wait for the browser and find its tool name.",
  },
);
const discovery = {
  name: "list_recordings",
  description: "Find a saved browser task or demo by name. Waits for the extension to connect and returns the available recording tool names.",
  inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
};
// Imported recordings can have arbitrary IDs, including the discovery tool's name.
const toolName = (id: string) => /^_*list_recordings$/.test(id) ? "_" + id : id;
const http = createServer((_req, res) => {
  res.writeHead(404);
  res.end();
});
const bridge = new WebSocketServer({
  server: http,
  maxPayload: 1_048_576,
  verifyClient: ({
    origin,
    req,
  }: {
    origin: string;
    req: import("node:http").IncomingMessage;
  }) =>
    origin === "chrome-extension://" + extensionId &&
    req.headers.host === "127.0.0.1:" + req.socket.localPort,
});
let slot = 0;
bridge.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE" && ++slot < bridgePorts.length) {
    http.listen(bridgePorts[slot], "127.0.0.1");
    return;
  }
  console.error(
    "Could not start the local extension bridge: " + (e.code ?? "socket error"),
  );
  process.exit(1);
});

type Outcome = {
  runId: string;
  recordingId: string;
  outcome: "passed" | "stopped";
  verifiedSteps: number;
  totalSteps: number;
  reason: string;
  finalOrigin?: string;
};
type Reply = { error?: string; result?: Outcome };
type Pending = {
  finish: (reply: Reply) => void;
  progress: (verified: number, total?: number) => void;
};
const pending = new Map<string, Pending>();
let peer: WebSocket | undefined;
let records: AgentTool[] = [];
let ready = false;
let closing = false;
bridge.on("connection", (ws) => {
  if (peer) {
    ws.close();
    return;
  }
  peer = ws;
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "library") {
      records = Array.isArray(msg.recordings) ? msg.recordings : [];
      ready = true;
      void server.sendToolListChanged().catch(() => {});
    }
    if (msg.type === "result") pending.get(msg.key)?.finish(msg);
    if (msg.type === "progress")
      pending.get(msg.key)?.progress(msg.verified, msg.total);
  });
  ws.on("error", () => ws.terminate());
  ws.on("close", () => {
    peer = undefined;
    ready = false;
    records = [];
    for (const request of pending.values())
      request.finish({ error: "Extension disconnected." });
    if (!closing) void server.sendToolListChanged().catch(() => {});
  });
});
http.listen(bridgePorts[slot], "127.0.0.1");
const heartbeat = setInterval(() => {
  if (peer?.readyState === WebSocket.OPEN) peer.send('{"type":"ping"}');
}, 20000);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [discovery, ...records.map((tool) => ({
      name: toolName(tool.id),
      description: tool.description,
      inputSchema: {
        type: "object" as const,
        properties: {
          ...Object.fromEntries(tool.parameters.map((p) => [
            p.key,
            {
              type: "string",
              description:
                "Value for “" + p.label + "” at step " + (p.step + 1) + ".",
            },
          ])),
          [delayKey]: {
            type: "number",
            enum: delaySeconds,
            description: "Seconds to pause between steps for this run. Omit to use the extension’s Library setting.",
          },
        },
        required: tool.parameters.map((p) => p.key),
        additionalProperties: false,
      },
    }))],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const error = (text: string) => ({
    isError: true,
    content: [{ type: "text" as const, text }],
  });
  if (req.params.name === discovery.name) {
    // The extension's alarm reconnects every 30 seconds if its worker was idle.
    const deadline = Date.now() + 35000;
    while (!ready && !closing && !extra.signal.aborted && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 100));
    if (!ready)
      return error("The browser extension has not connected. Open its side panel and try list_recordings again.");
    const listing = records.map((r) => ({ name: toolName(r.id), description: r.description }));
    return { content: [{ type: "text", text: JSON.stringify(listing) }] };
  }
  const tool = records.find((r) => toolName(r.id) === req.params.name);
  const socket = peer;
  if (socket?.readyState !== WebSocket.OPEN || !tool)
    return error("Recording unavailable.");
  let args: ReturnType<typeof runArguments>;
  try {
    args = runArguments(tool, req.params.arguments ?? {});
  } catch (e) {
    return error(e instanceof Error ? e.message : "Invalid tool arguments.");
  }
  const key = randomUUID();
  const response = await new Promise<Reply>((resolve) => {
    function finish(reply: Reply) {
      clearTimeout(timer);
      extra.signal.removeEventListener("abort", cancel);
      pending.delete(key);
      resolve(reply);
    }
    function stop(message: string) {
      if (socket?.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: "cancel", key }));
      finish({ error: message });
    }
    const cancel = () => stop("Run cancelled.");
    // Includes queue time. An expired request must never launch a tab later.
    const timer = setTimeout(
      () => stop("Run exceeded the five-minute request deadline."),
      300000,
    );
    if (extra.signal.aborted) {
      cancel();
      return;
    }
    extra.signal.addEventListener("abort", cancel, { once: true });
    const token = req.params._meta?.progressToken;
    pending.set(key, {
      finish,
      progress: (verified, total) => {
        if (token !== undefined)
          void extra
            .sendNotification({
              method: "notifications/progress",
              params: {
                progressToken: token,
                progress: verified,
                total,
                message:
                  total === undefined
                    ? "Waiting for the current browser run."
                    : verified + " of " + total + " steps verified",
              },
            })
            .catch(() => {});
      },
    });
    socket.send(
      JSON.stringify({ type: "run", key, id: tool.id, ...args }),
      (err) => {
        if (err && pending.has(key))
          finish({ error: "Could not reach the extension." });
      },
    );
  });
  if (!response.result) return error(response.error ?? "Missing run result.");
  const result = response.result;
  return {
    isError: result.outcome !== "passed",
    structuredContent: { ...result },
    content: [{ type: "text", text: JSON.stringify(result) }],
  };
});

process.stdin.on("end", () => {
  closing = true;
  clearInterval(heartbeat);
  peer?.terminate();
  bridge.close();
  http.close();
});
server.connect(new StdioServerTransport()).catch(() => process.exit(1));
