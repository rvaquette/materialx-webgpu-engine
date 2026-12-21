import { sceneAssetUrl } from './scene-asset-url.ts';

export interface MaterialCatalogEntry {
  /** Source MaterialX document (identifies the material in the UI and object state). */
  path: string;
  group: string;
  label: string;
  /** Precompiled package manifest applied at runtime. */
  compiled?: string;
  source?: string;
  preview?: string;
  provider?: 'ambientcg' | 'physicallybased';
  remoteId?: string;
  downloadUrl?: string;
}

/** MaterialX library documents, served from the external scene pack when one is configured. */
export function materialCatalog(sources: Iterable<string>, assetBaseUrl?: string): MaterialCatalogEntry[] {
  return [...sources].sort().map((path) => {
    const relative = path.slice(path.indexOf('/mtlx-library/') + '/mtlx-library/'.length);
    const parts = relative.split('/');
    return {
      path: sceneAssetUrl(path, assetBaseUrl),
      group: parts.slice(0, -2).join('/') || parts[0] || 'MaterialX',
      label: parts.at(-1)!.replace(/\.mtlx$/, '').replace(/_/g, ' '),
    };
  });
}

export const MATERIAL_CATALOG: readonly MaterialCatalogEntry[] = materialCatalog(
  Object.keys(import.meta.glob('/scenes/mtlx-library/**/*.mtlx', { query: '?url', import: 'default' })),
);