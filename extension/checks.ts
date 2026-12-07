import type {
  Observation,
  Step,
  State,
  Verification,
  Landmark,
  Navigation,
  Target,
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
    const segments = route.parts.map((part) => {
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
    });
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
      segments,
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
  if (
    next &&
    !before.controls?.includes(targetKey(next)) &&
    after.controls?.includes(targetKey(next))
  )
    return { kind: "available", target: next };
}
export function destination(
  check: Navigation,
  before: Observation,
  after: Observation,
  values: Record<string, string>,
) {
  const route = after.route;
  if (
    !route ||
    (route.document === before.route?.document &&
      route.location === before.route?.location) ||
    after.origin !== check.origin ||
    route.parts.length !== check.segments.length
  )
    return false;
  if (
    !check.roles.every((role) => after.landmarks.some((x) => x.role === role))
  )
    return false;
  const linked = (input: number) => variants(values[input] ?? "");
  if (!check.query.every((x) => route.query[x.key] === linked(x.input)[" "]))
    return false;
  if (!check.text.every((x) => route[x.source].includes(linked(x.input)[" "])))
    return false;
  return check.segments.every((segment, i) => {
    const part = route.parts[i];
    if ("literal" in segment) return part.digest === segment.literal;
    if ("format" in segment) return part.format === segment.format;
    if (!segment.separator && /\s/.test(values[segment.input]?.trim()))
      return (
        check.text.some((x) => x.input === segment.input) ||
        check.query.some((x) => x.input === segment.input)
      );
    return part.folded === linked(segment.input)[segment.separator || " "];
  });
}
