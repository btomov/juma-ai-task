import {
  bridgePort,
  type Draft,
  stepsOf,
  manualStepDelay,
  type Saved,
  type Step,
} from "../shared";
import { ask, inject, replay } from "./runner";

import { inferStep } from "./checks";
import { sensitiveValue } from "./evidence";
const local = chrome.storage.local;
const session = chrome.storage.session;
const library = async (): Promise<Saved[]> =>
  ((await local.get("recordings")).recordings ?? []) as Saved[];
const draft = async (): Promise<Draft | undefined> =>
  (await session.get("draft")).draft as Draft | undefined;
let active: AbortController | undefined;
let runTab: number | undefined;
let socket: WebSocket | undefined;

async function execute(id: string, values: Record<string, string> = {}, stepDelayMs = 0) {
  if (active) throw Error("Another run is active.");
  const controller = new AbortController();
  active = controller;
  try {
    if (await draft()) throw Error("Finish the current recording first.");
    const record = (await library()).find((r) => r.id === id);
    if (!record) throw Error("Recording no longer exists.");
    for (const [i, step] of stepsOf(record).entries()) {
      if (
        step.action === "fill" &&
        (typeof values[i] !== "string" || sensitiveValue(values[i]))
      )
        throw Error("Supply a non-sensitive value for each input.");
    }
    await session.set({ running: record.name });
    const result = await replay(
      record,
      controller.signal,
      (id) => {
        runTab = id;
      },
      values,
      stepDelayMs,
    );
    await local.set({ lastRun: result, ["run_" + result.runId]: result });
    return result;
  } finally {
    runTab = undefined;
    active = undefined;
    await session.remove("running");
  }
}
async function publish() {
  const recordings = (await library())
    .filter((r) => !stepsOf(r).some((s) => s.action === "fill"))
    .map(({ id, name }) => ({ id, name }));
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

let writes = Promise.resolve();
function enqueue(fn: () => Promise<void>) {
  const job = writes.then(fn);
  writes = job.catch(() => {});
  return job;
}
chrome.webNavigation.onCommitted.addListener(async (event) => {
  if (event.frameId !== 0) return;
  const current = await draft();
  if (current?.tabId === event.tabId && !current.reviewed && !current.issue)
    await inject(event.tabId).catch(() => {});
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const handle = async () => {
    if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(""))) {
      if (msg.type === "stopRun" && sender.tab.id === runTab) {
        active?.abort();
        return;
      }
      if (msg.type === "documentReady") {
        const current = await draft();
        if (
          current &&
          current.tabId === sender.tab.id &&
          !current.reviewed &&
          !current.issue
        )
          await ask(current.tabId, "arm", {
            share: current.share,
            hasInputs: current.steps.some((s) => s.action === "fill"),
          });
        return;
      }
      return enqueue(async () => {
        const current = await draft();
        if (
          !current ||
          current.tabId !== sender.tab!.id ||
          current.reviewed ||
          current.issue
        )
          return;
        if (msg.type === "unsupported")
          current.issue = msg.reason || "Unsupported interaction.";
        if (msg.type === "captured") {
          const step: Step = msg.step;
          if (!step.target.name && !step.target.id && !step.target.testId)
            current.issue = "Target lacks a stable identity.";
          else {
            const last = current.steps.at(-1);
            if (last)
              last.check = inferStep(
                current.steps,
                step.before,
                msg.previousState,
                step.target,
              );
            current.steps.push(step);
          }
        }
        await session.set({ draft: current });
      });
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
        await session.set({
          draft: {
            tabId: msg.tabId,
            start: url.href,
            steps: [],
            share: !!msg.share,
          },
        });
        try {
          await ask(msg.tabId, "arm", { share: !!msg.share });
        } catch (e) {
          await session.remove("draft");
          throw e;
        }
        break;
      }
      case "review": {
        const current = await draft();
        if (!current) throw Error("No active recording.");
        await ask(current.tabId, "flush");
        await enqueue(async () => {
          const d = (await draft())!;
          if (d.issue) throw Error(d.issue);
          const last = d.steps.at(-1);
          if (!last) {
            await ask(d.tabId, "arm", { share: d.share });
            throw Error("Perform an action first.");
          }
          const after = await ask(d.tabId, "snapshot");
          const probe = await ask(d.tabId, "probe", { target: last.target });
          last.check = inferStep(d.steps, after, probe.state);
          d.reviewed = true;
          await session.set({ draft: d });
        });
        break;
      }
      case "save": {
        const current = await draft();
        if (
          !current?.reviewed ||
          current.issue ||
          current.steps.some((s) => !s.check)
        )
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
        const removed = current.steps.flatMap((s, i) =>
          msg.withheld?.includes(i) && s.input?.example
            ? [s.input.example.toLowerCase()]
            : [],
        );
        const scrub = (s: string) =>
          removed.some((v) => s.toLowerCase().includes(v)) ? "" : s;
        recordings.push({
          id,
          name,
          start: current.start,
          steps: current.steps.map((step, i) => {
            // Full page observations are needed only while learning the checks.
            const saved = {
              ...step,
              before: {
                origin: step.before.origin,
                pathDigest: step.before.pathDigest,
                landmarks: [],
              },
            };
            saved.target = {
              ...saved.target,
              label: scrub(saved.target.label),
            };
            if (saved.check?.kind === "appearance")
              saved.check = {
                ...saved.check,
                landmark: {
                  ...saved.check.landmark,
                  label: scrub(saved.check.landmark.label),
                },
              };
            if (saved.check?.kind === "available")
              saved.check = {
                ...saved.check,
                target: {
                  ...saved.check.target,
                  label: scrub(saved.check.target.label),
                },
              };
            if (saved.input)
              saved.input = {
                variants: {},
                ...(msg.withheld?.includes(i)
                  ? {}
                  : { example: saved.input.example }),
              };
            return saved;
          }),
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
        return execute(msg.id, msg.values, manualStepDelay((await local.get("stepDelayMs")).stepDelayMs));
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
