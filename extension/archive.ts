import type { Result, Screenshot, Task } from "../shared";

type Illustrated = { screenshot?: Screenshot; outcome?: string };

// Store images separately so listing tools, rendering the panel and updating
// the last-run pointer never copy a library of encoded images.
export function storeImages(
  steps: Illustrated[],
  entries: Record<string, unknown>,
  owner: string,
) {
  const keys = new Map<string, string>();
  for (const step of steps) {
    const shot = step.screenshot;
    if (!shot || !("data" in shot)) continue;
    const { data, ...geometry } = shot;
    let key = keys.get(data);
    if (!key) {
      key = "image_" + owner + "_" + keys.size;
      keys.set(data, key);
      entries[key] = data;
    }
    step.screenshot = { ...geometry, imageId: key };
  }
}

async function embedImages(steps: Illustrated[]) {
  const keys = steps.flatMap(({ screenshot }) =>
    screenshot && "imageId" in screenshot ? [screenshot.imageId] : [],
  );
  const images = await chrome.storage.local.get(keys);
  for (const step of steps) {
    const shot = step.screenshot;
    if (!shot)
      step.screenshot = {
        reason:
          step.outcome === "pending"
            ? "This step did not run."
            : "No screenshot was captured for this step.",
      };
    if (!shot || !("imageId" in shot)) continue;
    const { imageId, ...geometry } = shot;
    step.screenshot =
      typeof images[imageId] === "string"
        ? { ...geometry, data: images[imageId] }
        : { reason: "The stored image is unavailable." };
  }
}

export async function downloadArchive(task?: Task, result?: Result) {
  const recording = structuredClone(result?.recording ?? task ?? null);
  const run = result && structuredClone(result);
  if (run) {
    delete run.recording;
    await embedImages(run.steps ?? []);
    if (recording) {
      for (const step of recording.steps) {
        delete step.screenshot;
        if (step.input) delete step.input.example;
      }
    }
  } else if (recording) await embedImages(recording.steps.filter((step) => step.screenshot));
  const kind = run ? "run" : "recording";
  const archive = { format: "show-me-once", version: 1, kind, recording, run };
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(archive)], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download =
    (recording?.id ?? "recording") +
    (run ? "-" + run.runId : "") +
    "." +
    kind +
    ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function trimRunHistory(latest: string) {
  const local = chrome.storage.local;
  const keys = typeof local.getKeys === "function" ? await local.getKeys() : Object.keys(await local.get(null));
  const runKeys = keys.filter((key) => key.startsWith("run_") && key !== "run_" + latest);
  if (runKeys.length < 20) return;
  const runs = Object.values(await local.get(runKeys)) as Result[];
  runs.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
  const expired = runs.slice(19).flatMap((run) => [
    "run_" + run.runId,
    ...(run.steps ?? []).flatMap(({ screenshot }) =>
      screenshot && "imageId" in screenshot ? [screenshot.imageId] : []),
  ]);
  await local.remove(expired);
}
