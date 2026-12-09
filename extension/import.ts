// Treat exported JSON as external input. Parse only the fields used by replay
// and history. Image references are local to a Chrome profile and never portable.
import { z } from "zod";
import { hasTargetIdentity, type Result, type Task } from "../shared";
import {
  readRecordings,
  saveRun,
  storeImages,
  withArchiveLock,
} from "./archive";
import { credentialValue, sensitiveField, sensitiveValue } from "./evidence";
import { startUrl } from "./save";

const text = z.string().refine((s) => !credentialValue(s));
const inputValue = z.string().refine((s) => !sensitiveValue(s));
const id = z.string().regex(/^[a-zA-Z0-9_-]+$/);
const hash = z.string().regex(/^(?:[0-9a-f]{64})?$/);
const index = z.number().int().nonnegative();
const origin = z.string().refine((s) => {
  try {
    return /^https?:\/\//.test(s) && new URL(s).origin === s;
  } catch {
    return false;
  }
});
const target = z
  .object({
    role: text.refine((s) => s.length > 0),
    tag: z.optional(z.string().regex(/^[a-z][a-z0-9-]*$/)),
    name: hash,
    id: hash,
    testId: hash,
    scope: hash,
    label: text,
  })
  .refine(hasTargetIdentity);
const landmark = z.object({ role: text, identity: hash, label: text });
const state = z.object({ property: text, value: text });
const source = z.enum(["headings", "titles"]);
const segments = z.array(z.union([
  z.object({ literal: hash }),
  z.object({ format: z.enum(["integer", "uuid", "hash"]) }),
  z.object({ input: index, separator: z.enum(["", " ", "_", "-", "+"]) }),
]));
const check = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("value") }),
  z.object({ kind: z.literal("state"), state }),
  z.object({ kind: z.literal("appearance"), landmark }),
  z.object({ kind: z.literal("available"), target }),
  z.object({ kind: z.literal("linked"), input: index, source }),
  z.object({
    kind: z.literal("region"),
    id: hash,
    label: text,
    change: z.enum(["added", "removed", "replaced"]),
  }),
  z.object({
    kind: z.literal("navigation"),
    origin,
    roles: z.array(text),
    query: z.array(z.object({ key: z.string().regex(/^(?:hash:)?(?:[0-9a-f]{64})?$/), input: index })),
    text: z.array(z.object({ input: index, source })),
    segments,
    hashSegments: z.optional(segments),
  }),
]);
const screenshot = z.union([
  z.object({ reason: text }),
  z.object({
    data: z
      .string()
      .regex(/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]*={0,2}$/),
    width: z.number().positive(),
    height: z.number().positive(),
    target: z.optional(
      z.tuple([
        z.number(),
        z.number(),
        z.number().nonnegative(),
        z.number().nonnegative(),
      ]),
    ),
  }),
]);
const step = z.object({
  action: z.enum(["click", "fill", "select", "enter"]),
  target,
  check,
  initial: z.nullable(state),
  expectedErrors: z.optional(z.array(text)),
  before: z.object({ origin, pathDigest: hash, hashPathDigest: z.optional(hash), landmarks: z.array(landmark) }),
  input: z.optional(
    z.object({ variants: z.object({}), example: z.optional(inputValue), multiline: z.optional(z.boolean()) }),
  ),
  option: z.optional(hash),
  screenshot: z.optional(screenshot),
});
const recording = z
  .object({
    id,
    name: inputValue.refine((s) => s.trim().length > 0),
    description: z.optional(inputValue),
    start: z.string(),
    steps: z.array(step).min(1),
  })
  .refine((t) =>
    t.steps.every((s, i) => {
      if (
        s.action === "fill" &&
        (!s.input || sensitiveField(s.target.label) || s.check.kind !== "value")
      )
        return false;
      if (s.action === "select" && s.option === undefined) return false;
      const c = s.check;
      const links =
        c.kind === "linked"
          ? [c]
          : c.kind === "navigation"
            ? [
                ...c.text,
                ...c.query,
                ...c.segments.filter((segment) => "input" in segment),
                ...(c.hashSegments ?? []).filter((segment) => "input" in segment),
              ]
            : [];
      return links.every(
        (link) => link.input <= i && t.steps[link.input]?.action === "fill",
      );
    }),
  );
const result = z.object({
  runId: id,
  recordingId: z.optional(id),
  startedAt: z.optional(z.string().datetime()),
  finalOrigin: z.optional(origin),
  inputs: z.optional(
    z.record(z.string().regex(/^(?:0|[1-9]\d*)$/), inputValue),
  ),
  outcome: z.enum(["passed", "stopped"]),
  verifiedSteps: index,
  reason: text,
  steps: z
    .array(
      z.object({
        action: text,
        detail: text,
        outcome: z.enum(["passed", "satisfied", "stopped", "pending"]),
        screenshot: z.optional(screenshot),
      }),
    )
    .min(1),
});

export async function importArchive(file: File): Promise<string> {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw Error("The file could not be read as JSON.");
  }
  if (
    data?.format !== "show-me-once" ||
    data.version !== 1 ||
    !["recording", "run"].includes(data.kind)
  )
    throw Error("Choose a Show Me Once version 1 recording or run export.");

  let task: Task | undefined;
  if (data.kind === "recording" || data.recording != null) {
    const parsed = recording.safeParse(data.recording);
    if (!parsed.success)
      throw Error(
        "Invalid recording at " + parsed.error.issues[0].path.join(".") + ".",
      );
    task = parsed.data;
    task.start = startUrl(task.start);
  }

  let run: Result | undefined;
  if (data.kind === "run") {
    const parsed = result.safeParse(data.run);
    if (!parsed.success)
      throw Error("Invalid run metadata, steps, or screenshot.");
    const r = parsed.data;
    const verified = r.verifiedSteps;
    if (
      verified > r.steps.length ||
      (r.outcome === "passed") !== (verified === r.steps.length) ||
      r.steps.some((s, i) =>
        i < verified
          ? !["passed", "satisfied"].includes(s.outcome)
          : s.outcome !== (i === verified ? "stopped" : "pending"),
      )
    )
      throw Error("The step outcomes do not match the run result.");
    if (
      task &&
      (task.steps.length !== r.steps.length ||
        (r.recordingId && r.recordingId !== task.id) ||
        Object.keys(r.inputs ?? {}).some(
          (i) => task!.steps[Number(i)]?.action !== "fill",
        ))
    )
      throw Error("The run does not match its recording.");
    for (const step of task?.steps ?? []) {
      delete step.screenshot;
      if (step.input) delete step.input.example;
    }
    run = { ...r, recording: task };
  }

  const images = new Set(
    (run?.steps ?? task?.steps ?? []).flatMap((s) =>
      s.screenshot && "data" in s.screenshot ? [s.screenshot.data] : [],
    ),
  );
  for (const data of images) {
    const image = new Image();
    image.src = data;
    try {
      await image.decode();
    } catch {
      throw Error("A screenshot could not be decoded.");
    }
  }

  const local = chrome.storage.local;
  if (run) {
    const imported = run;
    return withArchiveLock(async () => {
      const key = "run_" + imported.runId;
      if ((await local.get(key))[key]) return "Run already in history.";
      await saveRun(imported);
      return "Imported run into Run activity.";
    });
  }
  const imported = task!;
  return withArchiveLock(async () => {
    const recordings = await readRecordings();
    if (recordings.some((r) => r.id === imported.id))
      return "Recording already in Library.";
    const entries = { recordings: [...recordings, imported] };
    storeImages(imported.steps, entries, "recording_" + imported.id);
    await local.set(entries);
    await chrome.runtime.sendMessage({ type: "libraryChanged" });
    return "Imported recording into Library.";
  });
}
