// A snapshot of what a page shows, compared before and after each action to
// learn a step's check while recording and to verify it on replay.
import type {
  KnownInput,
  Landmark,
  Observation,
  Region,
  Route,
} from "../shared";
import {
  all,
  clean,
  identify,
  name,
  readable,
  role,
  stableId,
  visible,
} from "./dom";
import { digest, normalized, targetKey, template, words } from "./evidence";
import { hashRoute } from "./hash-route";

const landmarks = [
  "main", "nav", "form", "aside", "dialog", "h1", "h2", "h3", "h4", "h5", "h6",
  ...["heading", "status", "alert", "dialog", "main", "region", "navigation"]
    .map((r) => `[role=${r}]`),
].join(",");
const documentId = crypto.randomUUID();

const pathFormat = (part: string) =>
  /^\d+$/.test(part)
    ? "integer"
    : /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(part)
      ? "uuid"
      : /^[a-f0-9]{16,}$/i.test(part)
        ? "hash"
        : "";

function pathParts(path: string) {
  return path.split("/").map((part) => {
    let decoded = part;
    try {
      decoded = decodeURIComponent(part);
    } catch {}
    return {
      digest: digest(decoded),
      folded: digest(normalized(decoded)),
      format: pathFormat(decoded),
    };
  });
}

function route(fragment: ReturnType<typeof hashRoute>): Route {
  const query = Array.from(
    new URLSearchParams(location.search),
    ([key, value]) => [digest(key), digest(normalized(value))],
  );
  if (fragment !== undefined) {
    for (const [key, value] of new URLSearchParams(fragment.search))
      query.push(["hash:" + digest(key), digest(normalized(value))]);
  }
  return {
    parts: pathParts(location.pathname),
    ...(fragment && { hashParts: pathParts(fragment.path) }),
    query: Object.fromEntries(query),
    location: digest(location.href),
    document: documentId,
    headings: all("h1,[role=heading][aria-level='1']")
      .filter(visible)
      .flatMap((el) => words(el.textContent ?? "")),
    titles: words(document.title),
  };
}

function landmark(el: Element, inputs: KnownInput[]): Landmark {
  const r = role(el);
  const text = name(el) || el.id || "";
  let identity = template(text, inputs, () => "{input}");
  // Alerts often carry counts (“3 items added”); a new count is not a new
  // message.
  if (r === "alert" || r === "status") identity = identity.replace(/\d+/g, "#");
  return { role: r, identity: digest(identity), label: readable(text, inputs) };
}

function regions(): Region[] {
  const seen = new Map<string, number>();
  return all("ul,ol,table,[role=list],[role=table],[role=grid],[role=feed]")
    .filter(visible)
    .map((el) => {
      const kind = el.matches("table,[role=table],[role=grid]")
        ? "Table"
        : "List";
      const classes = Array.from(el.classList)
        .filter((c) => /^[a-z][a-z_-]{2,30}$/i.test(c))
        .sort()
        .join(".");
      const area = el.parentElement?.closest(
        "main,nav,aside,header,footer,form,dialog",
      )?.localName;
      const base = [kind, stableId(el), name(el), classes, area].join("|");
      // Lists with the same signature are told apart by their order.
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const items = el.querySelectorAll(
        kind === "Table"
          ? "tr,[role=row]"
          : "li,[role=listitem],[role=article]",
      );
      return {
        id: digest(base + "|" + n),
        kind,
        items: Array.from(items)
          .filter(visible)
          .map((item) => digest(clean(item.textContent))),
      };
    });
}

export function snapshot(inputs: KnownInput[] = [], controls?: string[]): Observation {
  const fragment = hashRoute(location.hash);
  const errorText: Record<string, string> = {};
  const marks = all(landmarks)
    .filter(visible)
    .map((el) => landmark(el, inputs));
  for (const mark of marks)
    if (mark.role === "alert" && mark.label)
      errorText[mark.identity] = `The page reported “${mark.label}”.`;
  const invalid = all("[aria-invalid=true]")
    .filter(visible)
    .map((el) => {
      const key = targetKey(identify(el));
      const label = readable(name(el), inputs);
      if (label) errorText[key] = `The page marked “${label}” as invalid.`;
      return key;
    });
  return {
    origin: location.origin,
    pathDigest: digest(location.pathname),
    hashPathDigest: digest(fragment?.path ?? ""),
    route: route(fragment),
    regions: regions(),
    invalid,
    errorText,
    controls,
    landmarks: marks,
  };
}
