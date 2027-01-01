import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'acorn';

test('example scripts do not export files by default', () => {
  const directory = new URL('../examples/scripts/', import.meta.url);
  for (const name of readdirSync(directory).filter(name => name.endsWith('.js'))) {
    const source = readFileSync(new URL(name, directory), 'utf8');
    const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true });
    const visit = (node, requested = false) => {
      if (!node || typeof node !== 'object') return;
      // `if (args.…)` exports only on an explicit command-line request.
      if (node.type === 'IfStatement' && node.test.type === 'MemberExpression' && node.test.object.name === 'args') {
        visit(node.consequent, true);
        visit(node.alternate, requested);
        return;
      }
      if (!requested && node.type === 'CallExpression' && node.callee.type === 'Identifier') {
        assert.ok(!['save', 'capture', 'video'].includes(node.callee.name), `${name}: active ${node.callee.name}()`);
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(child => visit(child, requested));
        else if (value && typeof value === 'object') visit(value, requested);
      }
    };
    visit(ast);
  }
});
