import {
  inputName,
  type Landmark,
  type Navigation,
  type Observation,
  type PathPart,
  type Segment,
  type State,
  type Step,
  type Target,
  type Values,
  type Verification,
} from "../shared";
import { targetKey, variants } from "./evidence";

export const occurrences = (obs: Observation, item: Landmark) =>
  obs.landmarks.filter(
    (x) => x.role === item.role && x.identity === item.identity,
  ).length;
export function errors(obs: Observation) {
  return [
    ...(obs.invalid ?? []),
    ...obs.landmarks.filter((x) => x.role === "alert").map((x) => x.identity),
  ];
}
export function regionChange(
  before: Observation,
  after: Observation,
  id: string,
) {
  const first = before.regions?.filter((x) => x.id === id);
  const last = after.regions?.filter((x) => x.id === id);
  if (first?.length !== 1 || last?.length !== 1) return;
  const a = first[0].items,
    b = last[0].items;
  if (b.length > a.length) return "added" as const;
  if (b.length < a.length) return "removed" as const;
  if (a.some((v, i) => v !== b[i])) return "replaced" as const;
}
export function inferStep(
  steps: Step[],
  after: Observation,
  state?: State | null,
  next?: Target,
): Verification | undefined {
  const step = steps.at(-1)!;
  step.expectedErrors = errors(after).filter(
    (err) => !errors(step.before).includes(err),
  );
  if (step.check) return step.check;
  const before = step.before;
  const inputs = steps.flatMap((s, input) =>
    s.input ? [{ input, signatures: s.input.variants }] : [],
  );
  if (
    before.route &&
    after.route &&
    (before.route.document !== after.route.document ||
      before.route.location !== after.route.location)
  ) {
    const route = after.route;
    const segmentFor = (part: PathPart): Segment => {
      const links = inputs.filter(
        (i) => part.folded && Object.values(i.signatures).includes(part.folded),
      );
      if (links.length === 1) {
        const { input, signatures } = links[0];
        const seps = Object.keys(signatures).filter(
          (s) => signatures[s] === part.folded,
        );
        return { input, separator: seps.length === 1 ? seps[0] : "" };
      }
      return part.format ? { format: part.format } : { literal: part.digest };
    };
    const text = inputs.flatMap(({ input, signatures }) =>
      (["headings", "titles"] as const)
        .filter(
          (source) =>
            signatures[" "] && route[source].includes(signatures[" "]),
        )
        .map((source) => ({ input, source })),
    );
    const query = Object.entries(route.query).flatMap(([key, value]) => {
      const links = inputs.filter((i) => value && i.signatures[" "] === value);
      return links.length === 1 ? [{ key, input: links[0].input }] : [];
    });
    return {
      kind: "navigation",
      origin: after.origin,
      segments: route.parts.map(segmentFor),
      hashSegments: (route.hashParts ?? []).map(segmentFor),
      query,
      text,
      roles: [
        ...new Set(
          after.landmarks
            .map((x) => x.role)
            .filter((x) => ["main", "navigation", "heading"].includes(x)),
        ),
      ],
    };
  }
  if (
    state &&
    step.initial?.property === state.property &&
    step.initial.value !== state.value
  )
    return { kind: "state", state };
  for (const { input, signatures } of inputs)
    for (const source of ["headings", "titles"] as const) {
      const value = signatures[" "];
      if (
        value &&
        !before.route?.[source].includes(value) &&
        after.route?.[source].includes(value)
      )
        return { kind: "linked", source, input };
    }
  const added = after.landmarks.filter(
    (x) => !occurrences(before, x) && occurrences(after, x) === 1,
  );
  if (added.length === 1) return { kind: "appearance", landmark: added[0] };
  const regions = (before.regions ?? []).flatMap((r) => {
    const change = regionChange(before, after, r.id);
    return change ? [{ id: r.id, label: r.kind, change }] : [];
  });
  if (regions.length === 1) return { kind: "region", ...regions[0] };
  if (next && before.controls && after.controls) {
    const key = targetKey(next);
    if (!before.controls.includes(key) && after.controls.filter(item => item === key).length === 1)
      return { kind: "available", target: next };
  }
}
// The recording never showed how this site writes spaces in a path, so an
// input with spaces cannot be compared against that path segment.
const unseparated = (segment: Segment, values: Values) =>
  "input" in segment &&
  !segment.separator &&
  /\s/.test(values[segment.input]?.trim() ?? "");
export const skipsSpacedSegment = (check: Navigation, values: Values) =>
  [...check.segments, ...(check.hashSegments ?? [])].some((segment) => unseparated(segment, values));

// Explains why the page after the action is not the recorded destination;
// returns "" when it is.
export function destinationMismatch(
  check: Navigation,
  before: Observation,
  after: Observation,
  values: Values,
  steps: Step[],
): string {
  const route = after.route;
  const typed = (input: number) => variants(values[input] ?? "");
  const named = (input: number) => inputName(steps[input], input);
  if (!route) return "The page did not finish loading.";
  if (
    route.document === before.route?.document &&
    route.location === before.route?.location
  )
    return "The page did not navigate.";
  if (after.origin !== check.origin)
    return "The page navigated to a different site.";
  if (route.parts.length !== check.segments.length)
    return "The page path has a different shape from the recorded route.";
  if (check.hashSegments && (route.hashParts?.length ?? 0) !== check.hashSegments.length)
    return "The page fragment has a different route from the recording.";
  const missing = check.roles.find(
    (role) => !after.landmarks.some((x) => x.role === role),
  );
  if (missing) return `The page has no ${missing} landmark.`;
  const query = check.query.find(
    (x) => route.query[x.key] !== typed(x.input)[" "],
  );
  if (query) return `The page address does not contain ${named(query.input)}.`;
  const text = check.text.find(
    (x) => !route[x.source].includes(typed(x.input)[" "]),
  );
  if (text) {
    const where = text.source === "headings" ? "heading" : "title";
    return `The page ${where} does not contain ${named(text.input)}.`;
  }
  const linkedElsewhere = (input: number) =>
    check.text.some((x) => x.input === input) ||
    check.query.some((x) => x.input === input);
  const differs = (segments: Segment[], parts: PathPart[]) => segments.findIndex((segment, i) => {
    const part = parts[i];
    if ("literal" in segment) return part.digest !== segment.literal;
    if ("format" in segment) return part.format !== segment.format;
    if (unseparated(segment, values)) return !linkedElsewhere(segment.input);
    return part.folded !== typed(segment.input)[segment.separator || " "];
  });
  for (const [where, segments, parts] of [
    ["path", check.segments, route.parts],
    ["fragment", check.hashSegments ?? [], route.hashParts ?? []],
  ] as const) {
    const index = differs(segments, parts);
    if (index >= 0) {
      const segment = segments[index];
      return "input" in segment
        ? `The page ${where} does not contain ${named(segment.input)}.`
        : `The page ${where} differs from the recorded route at part ${index}.`;
    }
  }
  return "";
}
