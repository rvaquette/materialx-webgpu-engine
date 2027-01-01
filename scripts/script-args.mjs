// `--arg name=value` of `npm run script`: scripts read the values through `args`. The browser cannot
// read local paths, so folders and files given as values are served read-only by the Vite server.
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const ARGS_ROUTE = '/__mx-args';
const LIST_DEPTH = 2;
const TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json',
};

/** Splits `name=value` pairs; a value naming an existing path (with a separator) becomes a URL. */
export async function parseScriptArgs(pairs, cwd = process.cwd()) {
  const args = {};
  const mounts = [];
  for (const pair of pairs) {
    const equals = pair.indexOf('=');
    if (equals <= 0) throw new Error(`--arg expects name=value, got "${pair}".`);
    const name = pair.slice(0, equals);
    const value = pair.slice(equals + 1);
    args[name] = value;
    if (!isAbsolute(value) && !/[\\/]/.test(value)) continue;
    const path = resolve(cwd, value);
    const info = await stat(path).catch(() => undefined);
    if (!info) continue;
    const route = `${ARGS_ROUTE}/${mounts.length}`;
    mounts.push(path);
    args[name] = info.isDirectory() ? route : `${route}/${encodeURIComponent(basename(path))}`;
  }
  return { args, mounts };
}

async function listFiles(directory, prefix, depth) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isFile()) files.push(prefix + entry.name);
    else if (entry.isDirectory() && depth > 0) {
      files.push(...await listFiles(join(directory, entry.name), `${prefix}${entry.name}/`, depth - 1));
    }
  }
  return files;
}

/** Middleware mounted on ARGS_ROUTE: `/<index>/<path>` serves a file, a folder answers its file list. */
export function argsHandler(mounts) {
  return async (request, response) => {
    try {
      const [index, ...parts] = decodeURIComponent(request.url.split('?')[0]).split('/').filter(Boolean);
      const mount = mounts[Number(index)];
      if (!mount) throw new Error('unknown argument');
      // A file mount is requested as /<index>/<file name>.
      const isFile = (await stat(mount)).isFile();
      const path = isFile ? mount : resolve(mount, ...parts);
      const inside = relative(mount, path);
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('outside the argument folder');
      const info = await stat(path);
      if (info.isDirectory()) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ files: (await listFiles(path, '', LIST_DEPTH)).map(file => `${basename(path)}/${file}`) }));
        return;
      }
      response.setHeader('content-type', TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream');
      response.setHeader('content-length', info.size);
      if (request.method === 'HEAD') response.end();
      else createReadStream(path).pipe(response);
    } catch {
      response.statusCode = 404;
      response.end();
    }
  };
}
