// Common hash routers use #/path, #!/path or #section/item. Ordinary page
// anchors and OAuth response fragments do not identify app routes.
export function hashRoute(hash: string) {
  if (!/^#(?:[!/]|[a-z][\w-]*\/)/i.test(hash)) return;
  const [fragment] = hash.slice(1).split("#", 1);
  const at = fragment.indexOf("?");
  return at < 0
    ? { path: fragment, search: "" }
    : { path: fragment.slice(0, at), search: fragment.slice(at) };
}
