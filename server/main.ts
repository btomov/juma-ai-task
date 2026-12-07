import { createHash, randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import manifest from "../extension/manifest.json";
import { bridgePort } from "../shared";

const extensionId = createHash("sha256")
  .update(Buffer.from(manifest.key, "base64"))
  .digest("hex")
  .slice(0, 32)
  .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
const server = new Server(
  { name: "show-me-once", version: manifest.version },
  { capabilities: { tools: { listChanged: true } } },
);
const bridge = new WebSocketServer({
  host: "127.0.0.1",
  port: bridgePort,
  maxPayload: 128_000,
  verifyClient: ({
    origin,
    req,
  }: {
    origin: string;
    req: import("node:http").IncomingMessage;
  }) =>
    origin === "chrome-extension://" + extensionId &&
    req.headers.host === "127.0.0.1:" + bridgePort,
});
let peer: WebSocket | undefined;
let records: { id: string; name: string }[] = [];
let ready = false;
type Reply = { error?: string; result?: { outcome: string; reason: string } };
const pending = new Map<string, (response: Reply) => void>();
bridge.on("error", () => {
  console.error(
    "Could not start the local extension bridge. Check for an existing server.",
  );
  process.exit(1);
});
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
    if (msg.type === "library") {
      records = msg.recordings;
      ready = true;
      void server.sendToolListChanged().catch(() => {});
    }
    if (msg.type === "result") pending.get(msg.key)?.(msg);
  });
  ws.on("close", () => {
    peer = undefined;
    ready = false;
    records = [];
    for (const done of pending.values())
      done({ error: "Extension disconnected." });
    void server.sendToolListChanged().catch(() => {});
  });
});
const heartbeat = setInterval(() => peer?.send('{"type":"ping"}'), 20000);
server.setRequestHandler(ListToolsRequestSchema, async () => {
  for (let i = 0; i < 60 && !ready; i++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  return {
    tools: records.map((r) => ({
      name: r.id,
      description:
        "Replay and verify the saved browser recording “" + r.name + "”.",
      inputSchema: {
        type: "object" as const,
        properties: {},
        additionalProperties: false,
      },
    })),
  };
});
server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
  const error = (text: string) => ({
    isError: true,
    content: [{ type: "text" as const, text }],
  });
  if (!peer || !records.some((r) => r.id === req.params.name))
    return error("Recording unavailable.");
  if (Object.keys(req.params.arguments ?? {}).length)
    return error("This recording takes no arguments.");
  if (pending.size) return error("Another run is active.");
  const key = randomUUID();
  const socket = peer;
  const response = await new Promise<Reply>((resolve) => {
    const finish = (reply: Reply) => {
      clearTimeout(timer);
      extra.signal.removeEventListener("abort", cancel);
      pending.delete(key);
      resolve(reply);
    };
    const cancel = () => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: "cancel", key }));
      finish({ error: "Run cancelled." });
    };
    // Longer than the runner's own deadlines, which end a stuck run with a reason first.
    const timer = setTimeout(cancel, 300000);
    extra.signal.addEventListener("abort", cancel, { once: true });
    pending.set(key, finish);
    socket.send(JSON.stringify({ type: "run", key, id: req.params.name }));
  });
  if (!response.result) return error(response.error ?? "Missing result.");
  return {
    isError: response.result.outcome !== "passed",
    content: [{ type: "text", text: JSON.stringify(response.result) }],
  };
});
process.stdin.on("end", () => {
  clearInterval(heartbeat);
  peer?.terminate();
  bridge.close();
});
server.connect(new StdioServerTransport()).catch(() => process.exit(1));
