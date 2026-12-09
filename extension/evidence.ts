import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import type { KnownInput, Target } from "../shared";

// Synchronous, because content scripts compare evidence inside event handlers.
export const digest = (s: string) =>
  s ? bytesToHex(sha256(new TextEncoder().encode(s))) : "";
export const normalized = (s: string) =>
  s.trim().replace(/\s+/gu, " ").toLowerCase();
const trimPunctuation = (s: string) =>
  s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
export function variants(value: string) {
  const text = normalized(value);
  return Object.fromEntries(
    [" ", "_", "-", "+"].map((sep) => [sep, digest(text.replace(/ /g, sep))]),
  );
}
// Echoes of values shorter than three characters would match ordinary words,
// so those are not templated.
export function knownInput(
  value: string,
  label: string,
  hidden: boolean,
): KnownInput {
  const text = normalized(value);
  return {
    digest: text.length >= 3 ? digest(text) : "",
    words: text ? text.split(" ").length : 0,
    label,
    hidden,
  };
}
const secretField = new RegExp(
  "(?:^|[^a-z])(?:password|passcode|passwd|secret|token|otp|api[\\s_-]?key" +
    "|cvv|cvc|one-time-code|credit[\\s_-]?card)(?:$|[^a-z])" +
    "|(?:^|\\s)cc-(?:number|csc|exp|name)",
  "i",
);
export function sensitiveField(label: string) {
  return secretField.test(label.replace(/([a-z])([A-Z])/g, "$1 $2"));
}
const keyPrefix = "sk[-_]|gh[pousr]_|AKIA";
const credential = new RegExp(
  "-----BEGIN .*PRIVATE KEY" +
    `|\\b(?:${keyPrefix})[A-Za-z0-9_-]{10,}` +
    "|\\beyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+",
);
// Cheap test for text that could hold a credential. It matches a fragment of
// every pattern above, so text without a match needs no full scan.
export const credentialHint = new RegExp(`PRIVATE KEY|${keyPrefix}|eyJ`);
export function credentialValue(value: string) {
  return credential.test(value);
}
export function sensitiveValue(value: string) {
  return credentialValue(value) || /[a-zA-Z0-9_+/=-]{36,}/.test(value);
}
export const targetKey = (t: Target) =>
  JSON.stringify([t.role, t.name, t.id, t.testId, t.scope, ...(t.tag ? [t.tag] : [])]);
// Digests of every phrase of up to 12 words, with and without surrounding
// punctuation, so “Results for "Milky Way"” contains the phrase milky way.
export function words(text: string): string[] {
  const parts = normalized(text).split(" ").slice(0, 40);
  const out = new Set<string>();
  for (let i = 0; i < parts.length; i++)
    for (let end = i + 1; end <= Math.min(i + 12, parts.length); end++) {
      const phrase = parts.slice(i, end).join(" ");
      out.add(digest(phrase));
      const bare = trimPunctuation(phrase);
      if (bare && bare !== phrase) out.add(digest(bare));
    }
  return [...out];
}
// Replaces echoes of known inputs in page text, e.g. “Added Dune to cart” →
// “Added {input} to cart”, so evidence survives a changed input.
export function template(
  text: string,
  inputs: KnownInput[],
  placeholder: (input: KnownInput) => string,
) {
  const usable = inputs.filter((i) => i.digest && i.words);
  if (!usable.length) return text;
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 60) return text;
  const out: string[] = [];
  for (let i = 0; i < tokens.length; ) {
    let matched = 0;
    for (const input of usable) {
      if (i + input.words > tokens.length) continue;
      const raw = tokens.slice(i, i + input.words).join(" ");
      const phrase = normalized(raw);
      if (digest(phrase) === input.digest) {
        out.push(placeholder(input));
      } else if (digest(trimPunctuation(phrase)) === input.digest) {
        const lead = raw.match(/^[^\p{L}\p{N}]*/u)![0];
        const tail = raw.match(/[^\p{L}\p{N}]*$/u)![0];
        out.push(lead + placeholder(input) + tail);
      } else continue;
      matched = input.words;
      break;
    }
    if (matched) i += matched;
    else out.push(tokens[i++]);
  }
  return out.join(" ");
}
