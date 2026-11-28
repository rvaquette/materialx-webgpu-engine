import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTEXT = {
  raster: 'A single unconnected numeric node with recorded defaults drives emission_color of a standard surface on one triangle. The raster pixel matched a standalone GPU evaluation at one point; this does not establish MaterialX fidelity or other graphs.',
  materialxPathTracing: 'A single unconnected numeric node with recorded defaults drives emission_color of a standard surface on one triangle. One path-traced ray matched a standalone GPU evaluation at one point; this does not establish MaterialX fidelity or other graphs.',
};
const PROBE_TYPES = new Set(['float', 'color3', 'color4', 'vector2', 'vector3', 'vector4']);

/** Merge only the exact, successful renderer probes; retain all other unknowns. */
export function backendMatrix(inventory, reports) {
  const definitions = new Map(inventory.definitions.map(definition => [definition.nodedef, definition]));
  const eligible = new Set(inventory.definitions.filter(definition =>
    definition.origin === 'library' && definition.cpuProbe?.status === 'evaluated'
      && definition.outputs?.length === 1 && PROBE_TYPES.has(definition.outputs[0].type),
  ).map(definition => definition.nodedef));
  const byBackend = {};
  for (const [backend, report] of Object.entries(reports)) {
    if (!(backend in CONTEXT)) throw new Error(`Unknown probe backend: ${backend}`);
    const probes = new Map();
    for (const result of report.results) {
      if (!definitions.has(result.nodedef) || !eligible.has(result.nodedef) || probes.has(result.nodedef)) {
        throw new Error(`Unknown or duplicated ${backend} probe: ${result.nodedef}`);
      }
      if (!['matched', 'different', 'error'].includes(result.status)) {
        throw new Error(`Invalid ${backend} probe status: ${result.status}`);
      }
      probes.set(result.nodedef, result);
    }
    if (report.complete && probes.size !== eligible.size) {
      throw new Error(`Incomplete ${backend} probe report marked complete: ${probes.size}/${eligible.size}.`);
    }
    byBackend[backend] = probes;
  }
  return {
    reference: inventory.reference,
    scope: 'Conditional per-backend evidence; neither successful rendering nor a matching GPU probe establishes official MaterialX equivalence.',
    reports: Object.fromEntries(Object.entries(reports).map(([backend, report]) => [backend, {
      complete: report.complete, count: report.results.length, browser: report.browser, adapter: report.adapter,
    }])),
    definitions: inventory.definitions.map(definition => {
      const base = inventory.compatibilityCases[definition.compatibility];
      if (!base) throw new Error(`Missing compatibility case for ${definition.nodedef}.`);
      const backends = Object.fromEntries(Object.entries(base.backends).map(([backend, status]) => {
        const probe = byBackend[backend]?.get(definition.nodedef);
        const qualified = status === 'unknown' && probe?.status === 'matched';
        return [backend, {
          status: qualified ? 'partial' : status,
          condition: qualified ? CONTEXT[backend] : base.condition,
          evidence: qualified ? [`docs/generated/materialx-${backend === 'raster' ? 'raster' : 'pathtracing'}-probes.json`] : base.evidence,
          ...(probe ? { probe } : {}),
        }];
      }));
      return { nodedef: definition.nodedef, origin: definition.origin, backends };
    }),
  };
}

async function loadReport(file) {
  let report;
  try {
    report = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  if (!Array.isArray(report.results) || typeof report.complete !== 'boolean' || !report.sources) {
    throw new Error(`Invalid probe report: ${file}`);
  }
  for (const [source, expected] of Object.entries(report.sources)) {
    const actual = createHash('sha256').update(await readFile(source)).digest('hex');
    if (actual !== expected) throw new Error(`Stale probe report ${file}: ${source} changed.`);
  }
  return report;
}

async function main() {
  const inventory = JSON.parse(await readFile('docs/generated/materialx-nodedefs.json', 'utf8'));
  const reports = {};
  for (const [backend, file] of Object.entries({
    raster: 'docs/generated/materialx-raster-probes.json',
    materialxPathTracing: 'docs/generated/materialx-pathtracing-probes.json',
  })) {
    const report = await loadReport(file);
    if (report) reports[backend] = report;
    else console.warn(`${backend}: no renderer probe report; retaining the inventory status.`);
  }
  const matrix = backendMatrix(inventory, reports);
  const output = 'docs/generated/materialx-backends.json';
  await writeFile(output, `${JSON.stringify(matrix, null, 2)}\n`);
  console.log(`Wrote ${matrix.definitions.length} conditional backend entries to ${output}.`);
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) await main();
