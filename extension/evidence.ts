import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { Target } from "../shared";
export const digest = (s: string) =>
  s ? bytesToHex(sha256(new TextEncoder().encode(s))) : "";
export const normalized = (s: string) =>
  s.trim().replace(/\s+/gu, " ").toLowerCase();
export function variants(value: string) {
  const text = normalized(value);
  return Object.fromEntries(
    [" ", "_", "-", "+"].map((sep) => [sep, digest(text.replace(/ /g, sep))]),
  );
}
export function sensitiveValue(value: string) {
  return /(?:-----BEGIN .*PRIVATE KEY|\b(?:sk[-_]|gh[pousr]_|AKIA)[A-Za-z0-9_-]{10,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|[a-zA-Z0-9_+/=-]{36,})/.test(
    value,
  );
}
export const targetKey = (t: Target) =>
  JSON.stringify([t.role, t.name, t.id, t.testId, t.scope]);
export function words(text: string): string[] {
  const parts = normalized(text).split(" ").slice(0, 40);
  const out = new Set<string>();
  for (let i = 0; i < parts.length; i++)
    for (let end = i + 1; end <= Math.min(i + 12, parts.length); end++)
      out.add(digest(parts.slice(i, end).join(" ")));
  return [...out];
}
