// What a recording keeps once saved: no credentials in its address, no page
// observations beyond what replay needs, and no withheld example values.
import type { Draft, Step, Task } from "../shared";
import { credentialValue, sensitiveField, sensitiveValue } from "./evidence";
import { hashRoute } from "./hash-route";

const credentialParam =
  /token|secret|passw|auth|session|signature|api_?key|nonce|^(sig|sid|key|code|otp|state)$/i;

function scrubQuery(query: string) {
  const params = new URLSearchParams(query);
  const keys = new Set<string>();
  for (const [key, value] of params)
    if (credentialParam.test(key) || sensitiveValue(value)) keys.add(key);
  if (!keys.size) return query;
  for (const key of keys) params.delete(key);
  return params.size ? "?" + params.toString() : "";
}

function safeStartHash(hash: string) {
  const route = hashRoute(hash);
  if (!route) return "";
  const parts = route.path.replace(/^!/, "").split("/").filter(Boolean);
  for (const [index, part] of parts.entries()) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      throw Error("Invalid route in the starting URL.");
    }
    const flow = /^(?:reset|recover|invite|verify|oauth|auth|session|signature)([-_].*)?$/i.exec(decoded);
    // A bare action can be a public screen. Its suffix or following segment can carry a code.
    if ((flow && (flow[1] || index < parts.length - 1)) ||
        /[=&?#/;]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded) ||
        sensitiveField(decoded) || sensitiveValue(decoded))
      throw Error("Choose a starting route without credentials or token-like values.");
  }
  return route.path + scrubQuery(route.search);
}

// Drops query parameters that look like credentials, and a fragment that is
// not a client-side route.
export function startUrl(href: string) {
  const url = new URL(href);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw Error("Choose a public http(s) page without credentials in its address.");
  url.search = scrubQuery(url.search);
  url.hash = safeStartHash(url.hash);
  for (const part of (url.pathname + "/" + url.hash).split("/")) {
    let decoded = part;
    try { decoded = decodeURIComponent(part); } catch { /* use the literal segment */ }
    if (credentialValue(decoded))
      throw Error("Choose a starting URL without credentials.");
  }
  return url.href;
}

function scrubber(steps: Step[], withheld: number[]) {
  const removed = steps.flatMap((s, i) =>
    withheld.includes(i) && s.input?.example
      ? [
          {
            pattern: new RegExp(
              s.input.example.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
              "gi",
            ),
            label: "{" + (s.target.label || "input") + "}",
          },
        ]
      : [],
  );
  return (text: string) =>
    removed.reduce((out, r) => out.replace(r.pattern, r.label), text);
}

export function toTask(draft: Draft, name: string, withheld: number[]): Task {
  const scrub = scrubber(draft.steps, withheld);
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || "task";
  const steps = draft.steps.map((step, i): Step => {
    const { origin, pathDigest, hashPathDigest } = step.before;
    const saved: Step = {
      ...step,
      // Full page observations are only needed while learning the checks.
      before: { origin, pathDigest, hashPathDigest, landmarks: [] },
      target: { ...step.target, label: scrub(step.target.label) },
    };
    if (saved.screenshot && withheld.some(index => index <= i))
      saved.screenshot = {
        reason: "Screenshot withheld after its input was excluded at review.",
      };
    const check = saved.check;
    if (check?.kind === "appearance")
      saved.check = {
        ...check,
        landmark: { ...check.landmark, label: scrub(check.landmark.label) },
      };
    if (check?.kind === "available")
      saved.check = {
        ...check,
        target: { ...check.target, label: scrub(check.target.label) },
      };
    if (saved.input) {
      saved.input = {
        variants: {},
        ...(saved.input.multiline && { multiline: true }),
        ...(!withheld.includes(i) && { example: saved.input.example }),
      };
    }
    return saved;
  });
  return {
    id: slug.slice(0, 40) + "_" + crypto.randomUUID().slice(0, 8),
    name,
    start: draft.start,
    steps,
  };
}
