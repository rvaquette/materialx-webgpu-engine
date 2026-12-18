// Checks shared by user WGSL snippets spliced into engine shaders (implicit fields, grid simulations).

/** User WGSL limit (implicit fields, simulations and sound shaders). */
export const MAX_USER_WGSL_LENGTH = 262144;

export function stripWgslComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, '');
}

export function wgslTopLevelDeclarations(code: string): string[] {
  const names: string[] = [];
  let depth = 0;
  const pattern = /[{}]|\b(fn|const|struct|alias|override|var)\b(?:\s*<[^>]*>)?\s+([A-Za-z_]\w*)/g;
  for (let match = pattern.exec(code); match; match = pattern.exec(code)) {
    if (match[0] === '{') depth++;
    else if (match[0] === '}') depth--;
    else if (depth === 0) names.push(match[2]!);
  }
  return names;
}

/** Rejects resources, attributes, directives, unbalanced braces and duplicate top-level names; returns those names. */
export function checkUserWgsl(code: string, label: string): string[] {
  if (code.includes('@')) throw new SyntaxError(`${label} WGSL cannot use attributes (@group, @binding, entry points...).`);
  if (/\b(enable|requires|diagnostic)\b/.test(code) || /\bvar\s*<\s*(storage|uniform|workgroup|handle)/.test(code)) {
    throw new SyntaxError(`${label} WGSL cannot declare directives or resource variables.`);
  }
  let depth = 0;
  for (const char of code) {
    if (char === '{') depth++;
    else if (char === '}' && --depth < 0) break;
  }
  if (depth !== 0) throw new SyntaxError(`${label} WGSL has unbalanced braces.`);
  const names = wgslTopLevelDeclarations(code);
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new SyntaxError(`${label} WGSL declares '${duplicate}' twice.`);
  return names;
}
