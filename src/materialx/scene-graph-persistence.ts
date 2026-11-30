import { isGeneralSceneIdentityManifest } from './scene-graph-general.ts';

export interface StoredSceneGraph {
  identity: string;
  positions: Array<[string, number, number]>;
}

export function validateStoredSceneGraph(value: unknown, source: string): asserts value is StoredSceneGraph {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Graphe de scène enregistré invalide.');
  const record = value as Record<string, unknown>;
  if (typeof record.identity !== 'string' || !Array.isArray(record.positions)) throw new Error('Graphe de scène enregistré invalide.');
  let manifest: unknown;
  try { manifest = JSON.parse(record.identity); }
  catch { throw new Error('Manifeste du graphe de scène invalide.'); }
  if (!isGeneralSceneIdentityManifest(manifest) || manifest.source !== source) {
    throw new Error('Le manifeste du graphe ne correspond pas au script.');
  }
  const ids = new Set(manifest.instructions.map(instruction => instruction.id));
  const seen = new Set<string>();
  for (const position of record.positions) {
    if (!Array.isArray(position) || position.length !== 3 || typeof position[0] !== 'string'
        || !ids.has(position[0]) || seen.has(position[0])
        || typeof position[1] !== 'number' || !Number.isFinite(position[1])
        || typeof position[2] !== 'number' || !Number.isFinite(position[2])) {
      throw new Error('Disposition du graphe de scène invalide.');
    }
    seen.add(position[0]);
  }
}
