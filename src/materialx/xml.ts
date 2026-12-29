/**
 * MaterialX Core accepts qualified node categories without XML namespace
 * declarations. Bind those prefixes for the browser DOM parser while preserving
 * their qualified names for Core.
 */
export function parseMaterialXXml(xml: string): Document {
  const parser = new DOMParser();
  const original = parser.parseFromString(xml, 'application/xml');
  if (!original.querySelector('parsererror')) return original;

  const tagPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<\/?[A-Za-z_][\w.:-]*(?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?\s*\/?>/g;
  const normalized = xml.replace(tagPattern, token => {
    if (/^<[/!?]/.test(token)) return token;
    const attributes = [...token.matchAll(/\s+([A-Za-z_][\w.:-]*)\s*=\s*(["'])([\s\S]*?)\2/g)];
    if (!attributes.some(attribute => attribute[1] === 'type' && attribute[3] === 'filename')) return token;
    const value = attributes.find(attribute => attribute[1] === 'value');
    if (!value) return token;
    return token.slice(0, value.index) + value[0].replace(/<UDIM>/gi, '&lt;UDIM&gt;') + token.slice(value.index + value[0].length);
  });
  if (normalized !== xml) {
    const parsed = parser.parseFromString(normalized, 'application/xml');
    if (!parsed.querySelector('parsererror')) return parsed;
  }
  const tokens = [...normalized.matchAll(tagPattern)];
  const root = tokens.find(match => !/^<[/!?]/.test(match[0]));
  if (!root || !/^<materialx(?=[\s/>])/.test(root[0])) return original;

  const prefixes = new Set<string>();
  const includePrefixes = new Set<string>();
  for (const [token] of tokens) {
    if (/^<!|^<\?/.test(token)) continue;
    const tag = /^<\/?([A-Za-z_][\w.-]*):([A-Za-z_][\w.-]*)/.exec(token);
    if (tag) {
      prefixes.add(tag[1]!);
      if (tag[2] === 'include') includePrefixes.add(tag[1]!);
    }
    const unquoted = token.replace(/"[^"]*"|'[^']*'/g, '""');
    for (const match of unquoted.matchAll(/\s([A-Za-z_][\w.-]*):[A-Za-z_][\w.-]*(?=\s*=)/g)) {
      if (match[1] !== 'xmlns') prefixes.add(match[1]!);
    }
  }
  const rootAttributes = root[0].replace(/"[^"]*"|'[^']*'/g, '""');
  for (const match of rootAttributes.matchAll(/\sxmlns:([A-Za-z_][\w.-]*)(?=\s*=)/g)) prefixes.delete(match[1]!);
  prefixes.delete('xml');
  // An unbound XInclude-like element must not silently become an ordinary node.
  for (const prefix of includePrefixes) prefixes.delete(prefix);
  if (!prefixes.size) return original;

  const declarations = [...prefixes].map(prefix => ` xmlns:${prefix}="urn:materialx:namespace:${prefix}"`).join('');
  const position = root.index! + '<materialx'.length;
  const parsed = parser.parseFromString(normalized.slice(0, position) + declarations + normalized.slice(position), 'application/xml');
  return parsed.querySelector('parsererror') ? original : parsed;
}
