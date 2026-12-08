import {
  isTask,
  manualStepDelay,
  type Draft,
  type KnownInput,
  type Message,
  type Step,
  type Task,
  type Values,
} from "../shared";
import { agentTool } from "../agent-tools";
import { RunQueue } from "./run-queue";
import { startBridge, type Progress } from "./bridge";
import { inferStep } from "./checks";
import { sensitiveValue } from "./evidence";
import { ask, inject, replay } from "./runner";
import { startUrl, toTask } from "./save";

import { storeImages, trimRunHistory } from "./archive";

const local = chrome.storage.local;
const session = chrome.storage.session;
const library = async (): Promise<Task[]> =>
  (((await local.get("recordings")).recordings ?? []) as unknown[]).filter(
    isTask,
  );
const draft = async (): Promise<Draft | undefined> =>
  (await session.get("draft")).draft as Draft | undefined;
const queue = new RunQueue();
let runTab: number | undefined;

async function execute(
  id: string,
  values: Values,
  { controller = new AbortController(), progress, delay = 0 }: {
    controller?: AbortController;
    progress?: Progress;
    delay?: number;
  } = {},
) {
  if (queue.busy) progress?.(0);
  return queue.add(controller, async () => {
    // Record setup publishes its draft only after the recorder is armed.
    await writes;
    if (await draft()) throw Error("Finish the current recording first.");
    // Read again at execution time: a waiting recording may have been deleted.
    const task = (await library()).find((r) => r.id === id);
    if (!task) throw Error("Recording no longer exists.");
    if (
      task.steps.some(
        (step, i) =>
          step.action === "fill" &&
          (typeof values?.[i] !== "string" || sensitiveValue(values[i])),
      )
    )
      throw Error("Supply a non-sensitive value for each input.");
    controller.signal.throwIfAborted();
    try {
      await session.set({ running: task.name });
      const result = await replay(
        task,
        controller.signal,
        (tab) => {
          runTab = tab;
        },
        values,
        delay,
        progress,
      );
      const entries: Record<string, unknown> = { lastRun: result, ["run_" + result.runId]: result };
      storeImages(result.steps ?? [], entries, result.runId);
      await local.set(entries);
      await trimRunHistory(result.runId);
      return result;
    } finally {
      runTab = undefined;
      await session.remove("running");
    }
  });
}

const bridge = startBridge({
  tools: async () =>
    (await library()).filter((task) => !sensitiveValue(task.name)).map(agentTool),
  run: (id, values, controller, progress) =>
    execute(id, values, { controller, progress }),
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

// Registered at document_start while recording, so clicks made right after a
// navigation are not lost while the script is injected.
const RECORDER = "recorder";
async function startRecorderScript() {
  await stopRecorderScript();
  await chrome.scripting.registerContentScripts([
    {
      id: RECORDER,
      js: ["page.js"],
      matches: ["http://*/*", "https://*/*"],
      runAt: "document_start",
      persistAcrossSessions: false,
    },
  ]);
}
const stopRecorderScript = () =>
  chrome.scripting
    .unregisterContentScripts({ ids: [RECORDER] })
    .catch(() => {});

const knownInputs = (d: Draft): KnownInput[] =>
  d.steps.flatMap((s) =>
    s.action === "fill" && s.input
      ? [
          {
            digest: s.input.echo ?? "",
            words: s.input.words ?? 0,
            label: s.target.label || "input",
            hidden: !d.share,
          },
        ]
      : [],
  );
const recording = (d: Draft | undefined, tabId?: number): d is Draft =>
  !!d && d.tabId === tabId && !d.reviewed && !d.issue;
const arm = (d: Draft) =>
  ask(d.tabId, "arm", { share: d.share, inputs: knownInputs(d) });

chrome.webNavigation.onCommitted.addListener(async (event) => {
  if (event.frameId === 0 && recording(await draft(), event.tabId))
    await inject(event.tabId).catch(() => {});
});

let writes = Promise.resolve();
function enqueue(fn: () => Promise<void>) {
  const job = writes.then(fn);
  writes = job.catch(() => {});
  return job;
}

function addStep(d: Draft, msg: Message) {
  const step: Step = msg.step;
  if (!step.target.name && !step.target.id && !step.target.testId) {
    d.issue = "This control has no name or stable attribute to find it again.";
    return;
  }
  // The page replaced the field mid-typing; the new capture supersedes it.
  if (msg.replacesPrevious && d.steps.at(-1)?.action === "fill") d.steps.pop();
  const last = d.steps.at(-1);
  if (last) {
    const { before, target } = step;
    last.check = inferStep(d.steps, before, msg.previousState, target);
  }
  d.steps.push(step);
}

async function fromPage(msg: Message, tab: chrome.tabs.Tab) {
  if (msg.type === "stopRun" && tab.id === runTab) return queue.stop();
  if (msg.type === "documentReady") {
    const current = await draft();
    if (recording(current, tab.id)) await arm(current);
    return;
  }
  return enqueue(async () => {
    const current = await draft();
    if (!recording(current, tab.id)) return;
    if (msg.type === "unsupported")
      current.issue = msg.reason || "Unsupported interaction.";
    if (msg.type === "captured") addStep(current, msg);
    await session.set({ draft: current });
  });
}

async function fromPanel(msg: Message) {
  switch (msg.type) {
    case "connect":
      bridge.wake();
      return;
    case "record":
      return enqueue(async () => {
        if (queue.busy || (await draft()))
          throw Error("Another operation is active.");
        const tab = await chrome.tabs.get(msg.tabId);
        const fresh: Draft = {
          tabId: msg.tabId,
          start: startUrl(tab.url!),
          steps: [],
          share: !!msg.share,
        };
        try {
          await startRecorderScript();
          await inject(msg.tabId);
          await arm(fresh);
          await session.set({ draft: fresh });
        } catch (e) {
          await ask(msg.tabId, "disarm").catch(() => {});
          await stopRecorderScript();
          throw e;
        }
      });
    case "review": {
      const current = await draft();
      if (!current) throw Error("No active recording.");
      await ask(current.tabId, "flush");
      return enqueue(async () => {
        const d = (await draft())!;
        if (d.issue) throw Error(d.issue);
        const last = d.steps.at(-1);
        if (!last) {
          await arm(d);
          throw Error("Perform an action first.");
        }
        const after = await ask(d.tabId, "snapshot");
        const probe = await ask(d.tabId, "probe", { target: last.target });
        last.check = inferStep(d.steps, after, probe.state);
        d.reviewed = true;
        await session.set({ draft: d });
        await stopRecorderScript();
      });
    }
    case "save": {
      const current = await draft();
      const unchecked = current?.steps.some((s) => !s.check);
      if (!current?.reviewed || current.issue || unchecked)
        throw Error("Review the verification check first.");
      const name = String(msg.name).trim().slice(0, 60);
      if (!name) throw Error("Name the recording.");
      if (sensitiveValue(name)) throw Error("Use a name without secrets.");
      const recordings = await library();
      const task = toTask(current, name, msg.withheld ?? []);
      const description = String(msg.description ?? "")
        .trim()
        .slice(0, 240);
      if (description && sensitiveValue(description))
        throw Error("Use a description without secrets.");
      if (description) task.description = description;
      recordings.push(task);
      await local.set({ recordings });
      await session.remove("draft");
      return bridge.publish();
    }
    case "discard": {
      const d = await draft();
      if (d) await ask(d.tabId, "disarm").catch(() => {});
      await session.remove("draft");
      return stopRecorderScript();
    }
    case "delete": {
      const tasks = await library();
      const removed = tasks.find((r) => r.id === msg.id);
      await local.set({ recordings: tasks.filter((r) => r.id !== msg.id) });
      const keys = removed?.steps.flatMap(({ screenshot }) =>
        screenshot && "imageId" in screenshot ? [screenshot.imageId] : []);
      if (keys?.length) await local.remove(keys);
      return bridge.publish();
    }
    case "run": {
      const { stepDelayMs } = await local.get("stepDelayMs");
      return execute(msg.id, msg.values ?? {}, {
        delay: manualStepDelay(stepDelayMs),
      });
    }
    case "stop":
      queue.stop();
      return;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const panel = sender.url?.startsWith(chrome.runtime.getURL(""));
  const handled = panel
    ? fromPanel(msg)
    : sender.tab
      ? fromPage(msg, sender.tab)
      : Promise.reject(Error("Unknown sender."));
  handled.then(
    (value) => reply({ value }),
    (error) => reply({ error: error.message }),
  );
  return true;
});
