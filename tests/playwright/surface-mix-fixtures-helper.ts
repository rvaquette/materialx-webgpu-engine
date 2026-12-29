import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MaterialXCore, type MaterialXModuleFactory } from '../../src/materialx/wasm.ts';
import { MaterialXLibraries, defaultLibrarySources } from '../../src/materialx/libraries.ts';
import { loadMaterialXDocuments } from '../../src/materialx/document-source.ts';
import { createGraphMaterialCompiler } from '../../src/render/graph-material-compiler.ts';

const coreRoot = process.env['MX_CORE_DIR']
  ?? 'D:\\WebGL2\\MaterialX\\MaterialX-rva\\javascript\\build\\installed\\JavaScript\\MaterialX';
const libraryRoot = process.env['MX_LIB_ROOT'] ?? join('vendor', 'materialx', 'libraries');
const module = await import(/* @vite-ignore */ pathToFileURL(join(coreRoot, 'JsMaterialXCore.js')).href) as { default: MaterialXModuleFactory };
const core = new MaterialXCore(await module.default());
const libraries = new MaterialXLibraries(core);
await libraries.load({ sources: defaultLibrarySources(libraryRoot), fetchText: async path => readFileSync(path, 'utf8') });
const names = ['mixedoutput', 'mixedoutput2'];
const texts = new Map(names.map(name => [name,
  readFileSync(join('scenes', 'mtlx-library', 'TestSuite', 'pbrlib', 'multioutput', `${name}.mtlx`), 'utf8')]));
const documents = await loadMaterialXDocuments({ core, libraries, texts });
try {
  const graphs = [];
  for (const name of names) {
    const build = await createGraphMaterialCompiler({ documents }).compile({
      assetPath: name, materialName: `${name}_material`, referencedPrimPath: '/material', boundPrims: [],
    });
    if (!build?.graph) throw new Error(`Could not compile ${name}`);
    graphs.push({ terminals: build.graph.terminals, nodes: [...build.graph.nodes] });
  }
  console.log(JSON.stringify(graphs));
} finally {
  documents.delete();
  libraries.delete();
}
