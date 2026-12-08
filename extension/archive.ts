import { isTask, type Result, type Screenshot, type Task } from "../shared";

type Illustrated = { screenshot?: Screenshot; outcome?: string };

export async function readRecordings(): Promise<Task[]> {
  const { recordings } = await chrome.storage.local.get("recordings");
  return ((recordings ?? []) as unknown[]).filter(isTask);
}

// Storage keys of the images that steps refer to.
export const imageKeys = (steps: Illustrated[]) =>
  steps.flatMap(({ screenshot }) =>
    screenshot && "imageId" in screenshot ? [screenshot.imageId] : [],
  );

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

// Keep draft image bytes outside the smaller session-storage quota.
export async function stageImage(shot: Screenshot): Promise<Screenshot> {
  if (!("data" in shot)) return shot;
  const { data, ...geometry } = shot;
  const imageId = "draft_image_" + crypto.randomUUID();
  try {
    await chrome.storage.local.set({ [imageId]: data });
    return { ...geometry, imageId };
  } catch {
    return { reason: "Chrome could not store this recording image." };
  }
}

export async function embedImages(steps: Illustrated[]) {
  const images = await chrome.storage.local.get(imageKeys(steps));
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
  } else if (recording)
    await embedImages(recording.steps.filter((step) => step.screenshot));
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

// The panel imports files directly so even image-heavy archives don't have to
// cross Chrome's runtime message channel. Both writers take the same lock.
export function withArchiveLock<T>(write: () => Promise<T>) {
  return navigator.locks.request("show-me-once-archive", write);
}

export async function saveRun(run: Result) {
  const entries = { lastRun: run, ["run_" + run.runId]: run };
  storeImages(run.steps ?? [], entries, "run_" + run.runId);
  await chrome.storage.local.set(entries);
  await trimRunHistory(run.runId);
}

// Saved runs other than `latest`, newest first.
export async function olderRuns(latest: string) {
  const keys = (await chrome.storage.local.getKeys()).filter(
    (key) => key.startsWith("run_") && key !== "run_" + latest,
  );
  const runs = Object.values(await chrome.storage.local.get(keys)) as Result[];
  return runs.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));
}

async function trimRunHistory(latest: string) {
  const expired = (await olderRuns(latest)).slice(19);
  await chrome.storage.local.remove(
    expired.flatMap((run) => ["run_" + run.runId, ...imageKeys(run.steps ?? [])]),
  );
}
