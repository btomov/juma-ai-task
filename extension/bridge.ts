import { bridgePorts, type Result, type Values } from "../shared";
import type { AgentTool } from "../agent-tools";

export type Progress = (verified: number, total?: number) => void;
type Bridge = {
  tools: () => Promise<AgentTool[]>;
  run: (
    id: string,
    values: Values,
    options: { controller: AbortController; progress: Progress; stepDelayMs?: number },
  ) => Promise<Result>;
};

export function startBridge({ tools, run }: Bridge) {
  const sockets = new Map<number, WebSocket>();
  const failures = new Map<number, number>();
  async function publish(to = [...sockets.values()]) {
    const peers = to.filter((ws) => ws.readyState === WebSocket.OPEN);
    if (!peers.length) return;
    const message = JSON.stringify({
      type: "library",
      recordings: await tools(),
    });
    for (const ws of peers)
      if (ws.readyState === WebSocket.OPEN) ws.send(message);
  }
  function connect(port: number) {
    const current = sockets.get(port);
    if (current && current.readyState < WebSocket.CLOSING) return;
    const ws = new WebSocket("ws://127.0.0.1:" + port);
    sockets.set(port, ws);
    const calls = new Map<string, AbortController>();
    function send(message: object) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    }
    ws.onopen = () => void publish([ws]);
    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "ping") {
        failures.delete(port);
        return send({ type: "pong" });
      }
      if (typeof msg.key !== "string") return;
      if (msg.type === "cancel") return calls.get(msg.key)?.abort();
      if (msg.type !== "run" || calls.has(msg.key)) return;
      const controller = new AbortController();
      calls.set(msg.key, controller);
      try {
        const result = await run(msg.id, msg.values, {
          controller,
          stepDelayMs: msg.stepDelayMs,
          progress: (verified, total) =>
            send({ type: "progress", key: msg.key, verified, total }),
        });
        const {
          runId,
          recordingId,
          outcome,
          verifiedSteps,
          reason,
          finalOrigin,
        } = result;
        send({
          type: "result",
          key: msg.key,
          result: {
            runId,
            recordingId,
            outcome,
            verifiedSteps,
            totalSteps: result.steps?.length,
            reason,
            finalOrigin,
          },
        });
      } catch (error) {
        send({
          type: "result",
          key: msg.key,
          error: error instanceof Error ? error.message : "Run cancelled.",
        });
      } finally {
        calls.delete(msg.key);
      }
    };
    ws.onclose = () => {
      for (const controller of calls.values()) controller.abort();
      if (sockets.get(port) !== ws) return;
      sockets.delete(port);
      const count = (failures.get(port) ?? 0) + 1;
      failures.set(port, count);
      if (count <= 3) setTimeout(() => connect(port), 1000);
    };
  }
  const wake = () => bridgePorts.forEach(connect);
  chrome.alarms.create("bridge", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "bridge") wake();
  });
  chrome.runtime.onStartup.addListener(wake);
  wake();
  return { publish, wake };
}
