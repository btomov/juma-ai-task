import { bridgePort, type Result, type Task } from "../shared";

type Tool = Pick<Task, "id" | "name">;
type Bridge = {
  tools: () => Promise<Tool[]>;
  run: (id: string) => Promise<Result>;
  cancel: () => void;
};

// The extension dials the local MCP server: nothing can connect to a service
// worker.
export function startBridge({ tools, run, cancel }: Bridge) {
  let socket: WebSocket | undefined;
  let failures = 0;

  async function publish() {
    if (socket?.readyState === WebSocket.OPEN)
      socket.send(
        JSON.stringify({ type: "library", recordings: await tools() }),
      );
  }
  function connect() {
    if (socket && socket.readyState < WebSocket.CLOSING) return;
    const ws = new WebSocket("ws://127.0.0.1:" + bridgePort);
    socket = ws;
    ws.onopen = () => {
      failures = 0;
      void publish();
    };
    ws.onmessage = async (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "ping") return ws.send('{"type":"pong"}');
      if (msg.type === "cancel") return cancel();
      if (msg.type !== "run") return;
      let response;
      try {
        response = { result: await run(msg.id) };
      } catch (error) {
        const message = error instanceof Error ? error.message : "Run failed.";
        response = { error: message };
      }
      if (ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "result", key: msg.key, ...response }));
    };
    // Retry quickly after a server restart; otherwise wait for the 30-second
    // alarm instead of filling the console with refused connections.
    ws.onclose = () => {
      if (++failures <= 3) setTimeout(connect, 1000);
    };
  }

  chrome.alarms.create("bridge", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener(connect);
  chrome.runtime.onStartup.addListener(connect);
  connect();
  return publish;
}
