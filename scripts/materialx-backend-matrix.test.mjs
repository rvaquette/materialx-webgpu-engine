import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { backendMatrix } from './materialx-backend-matrix.mjs';

describe('MaterialX backend matrix', () => {
  const inventory = {
    reference: 'test',
    compatibilityCases: {
      unknown: { backends: { raster: 'unknown', materialxPathTracing: 'unknown', disney: 'unknown', cpuBake: 'partial' }, condition: 'CPU only', evidence: ['cpu'] },
      known: { backends: { raster: 'approximated', materialxPathTracing: 'partial', disney: 'unknown', cpuBake: 'partial' }, condition: 'known limitation', evidence: ['known'] },
    },
    definitions: [
      { nodedef: 'a', origin: 'library', compatibility: 'unknown', cpuProbe: { status: 'evaluated' }, outputs: [{ type: 'float' }] },
      { nodedef: 'b', origin: 'library', compatibility: 'known', cpuProbe: { status: 'evaluated' }, outputs: [{ type: 'float' }] },
      { nodedef: 'c', origin: 'library', compatibility: 'unknown', cpuProbe: { status: 'evaluated' }, outputs: [{ type: 'float' }] },
      { nodedef: 'texture', origin: 'library', compatibility: 'unknown', cpuProbe: { status: 'skipped' }, outputs: [{ type: 'color3' }] },
    ],
  };
  const report = results => ({ complete: false, browser: 'test', adapter: {}, results });

  it('qualifies only matched renderer contexts and preserves existing conditions', () => {
    const matrix = backendMatrix(inventory, {
      raster: report([{ nodedef: 'a', status: 'matched' }, { nodedef: 'b', status: 'matched' }, { nodedef: 'c', status: 'different' }]),
      materialxPathTracing: report([{ nodedef: 'a', status: 'error', message: 'failure' }]),
    });
    assert.equal(matrix.definitions[0].backends.raster.status, 'partial');
    assert.match(matrix.definitions[0].backends.raster.condition, /does not establish MaterialX fidelity/);
    assert.equal(matrix.definitions[0].backends.materialxPathTracing.status, 'unknown');
    assert.equal(matrix.definitions[0].backends.disney.status, 'unknown');
    assert.equal(matrix.definitions[1].backends.raster.status, 'approximated');
    assert.equal(matrix.definitions[1].backends.raster.condition, 'known limitation');
    assert.equal(matrix.definitions[2].backends.raster.status, 'unknown');
  });

  it('rejects duplicate, unknown and invalid results', () => {
    assert.throws(() => backendMatrix(inventory, { raster: report([{ nodedef: 'a', status: 'matched' }, { nodedef: 'a', status: 'matched' }]) }), /duplicated/);
    assert.throws(() => backendMatrix(inventory, { raster: report([{ nodedef: 'missing', status: 'matched' }]) }), /Unknown/);
    assert.throws(() => backendMatrix(inventory, { raster: report([{ nodedef: 'a', status: 'pass' }]) }), /Invalid/);
    assert.throws(() => backendMatrix(inventory, { raster: report([{ nodedef: 'texture', status: 'matched' }]) }), /Unknown/);
    assert.throws(() => backendMatrix(inventory, { invalid: report([]) }), /Unknown probe backend/);
  });

  it('rejects a complete report that omits an eligible variant', () => {
    assert.throws(() => backendMatrix(inventory, {
      raster: { ...report([{ nodedef: 'a', status: 'matched' }]), complete: true },
    }), /Incomplete raster probe report marked complete/);
    assert.doesNotThrow(() => backendMatrix(inventory, {
      raster: { ...report(['a', 'b', 'c'].map(nodedef => ({ nodedef, status: 'matched' }))), complete: true },
    }));
  });
});
