import { bridgePort, type Draft, type Recording } from "../shared";
import { ask, infer, inject, replay } from "./runner";

const local = chrome.storage.local;
const session = chrome.storage.session;
const library = async (): Promise<Recording[]> =>
  ((await local.get("recordings")).recordings ?? []) as Recording[];
const draft = async (): Promise<Draft | undefined> =>
  (await session.get("draft")).draft as Draft | undefined;
let active: AbortController | undefined;
let runTab: number | undefined;
let socket: WebSocket | undefined;

async function execute(id: string) {
  if (active) throw Error("Another run is active.");
  const controller = new AbortController();
  active = controller;
  try {
    if (await draft()) throw Error("Finish the current recording first.");
    const record = (await library()).find((r) => r.id === id);
    if (!record) throw Error("Recording no longer exists.");
    await session.set({ running: record.name });
    const result = await replay(record, controller.signal, (id) => {
      runTab = id;
    });
    await local.set({ lastRun: result, ["run_" + result.runId]: result });
    return result;
  } finally {
    runTab = undefined;
    active = undefined;
    await session.remove("running");
  }
}
async function publish() {
  const recordings = (await library()).map(({ id, name }) => ({ id, name }));
  if (socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ type: "library", recordings }));
}
function connect() {
  if (socket && socket.readyState < WebSocket.CLOSING) return;
  const ws = new WebSocket("ws://127.0.0.1:" + bridgePort);
  socket = ws;
  ws.onopen = () => void publish();
  ws.onmessage = async (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === "ping") {
      ws.send('{"type":"pong"}');
      return;
    }
    if (msg.type === "cancel") {
      active?.abort();
      return;
    }
    if (msg.type !== "run") return;
    let response;
    try {
      response = { result: await execute(msg.id) };
    } catch (error) {
      response = {
        error: error instanceof Error ? error.message : "Run failed.",
      };
    }
    if (ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({ type: "result", key: msg.key, ...response }));
  };
  ws.onclose = () => {
    setTimeout(connect, 1000);
  };
}
chrome.alarms.create("bridge", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
connect();

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const handle = async () => {
    if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(""))) {
      if (msg.type === "stopRun" && sender.tab.id === runTab) {
        active?.abort();
        return;
      }
      const current = await draft();
      if (
        !current ||
        current.tabId !== sender.tab.id ||
        current.click ||
        current.issue
      )
        return;
      if (msg.type === "captured") {
        const { target } = msg.click;
        if (!target.name && !target.id && !target.testId)
          current.issue = "Target lacks a stable identity.";
        else current.click = msg.click;
      } else if (msg.type === "unsupported")
        current.issue = "This interaction is outside the one-click recording.";
      else return;
      return session.set({ draft: current });
    }
    if (!sender.url?.startsWith(chrome.runtime.getURL("")))
      throw Error("Extension panel required.");
    switch (msg.type) {
      case "record": {
        if (active || (await draft()))
          throw Error("Another operation is active.");
        const tab = await chrome.tabs.get(msg.tabId);
        const url = new URL(tab.url!);
        if (
          !/^https?:$/.test(url.protocol) ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw Error(
            "Choose a public page without URL credentials, query, or fragment for this milestone.",
          );
        await inject(msg.tabId);
        await session.set({ draft: { tabId: msg.tabId, start: url.href } });
        try {
          await ask(msg.tabId, "arm");
        } catch (e) {
          await session.remove("draft");
          throw e;
        }
        break;
      }
      case "review": {
        const current = await draft();
        if (!current?.click) throw Error("Record a click first.");
        current.check = await infer(current.tabId, current.click);
        await session.set({ draft: current });
        break;
      }
      case "save": {
        const current = await draft();
        if (!current?.click || !current.check)
          throw Error("Review the verification check first.");
        const name = String(msg.name).trim().slice(0, 60);
        if (!name) throw Error("Name the recording.");
        const recordings = await library();
        const id =
          (name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "") || "task") +
          "_" +
          crypto.randomUUID().slice(0, 8);
        recordings.push({
          id,
          name,
          start: current.start,
          click: current.click,
          check: current.check,
        });
        await local.set({ recordings });
        await session.remove("draft");
        await publish();
        break;
      }
      case "discard": {
        const d = await draft();
        if (d) await ask(d.tabId, "disarm").catch(() => {});
        await session.remove("draft");
        break;
      }
      case "run":
        return execute(msg.id);
      case "stop":
        active?.abort();
        break;
    }
  };
  handle().then(
    (value) => reply({ value }),
    (error) => reply({ error: error.message }),
  );
  return true;
});
