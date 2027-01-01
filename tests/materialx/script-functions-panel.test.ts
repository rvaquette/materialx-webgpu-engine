import { describe, expect, it } from 'vitest';
import { SCRIPT_GLOBALS } from '../../src/materialx/script-api.ts';
import { SCRIPT_FUNCTION_REFERENCES } from '../../src/materialx/script-functions-panel.ts';

describe('script function reference', () => {
  it('documents every engine function once, with a description and example', () => {
    const names = SCRIPT_FUNCTION_REFERENCES.map(entry => entry.name);
    expect(names.length).toBe(new Set(names).size);
    expect([...names].sort()).toEqual([...SCRIPT_GLOBALS].filter(name => name !== '__mx' && name !== 'Math').sort());
    for (const entry of SCRIPT_FUNCTION_REFERENCES) {
      expect(entry.description).not.toBe('');
      // `args` is a value, not a function.
      expect(entry.example).toContain(`${entry.name}${entry.name === 'args' ? '.' : '('}`);
    }
  });
});
