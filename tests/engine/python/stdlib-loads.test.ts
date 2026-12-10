import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { loadedBy } from '../../../src/engine/python/stdlib.ts';
import { python } from '../../helpers/python.ts';

/**
 * What `import module` loads here, by top-level name, with site or without, but for what no file
 * could stand in for: the modules built into the interpreter.
 */
function measured(module: string, site: boolean): string[] {
  const script = [
    'import sys',
    'before = set(sys.modules)',
    `import ${module}`,
    "loaded = {m.split('.')[0] for m in set(sys.modules) - before}",
    "print(' '.join(sorted(loaded - set(sys.builtin_module_names))))",
  ].join('\n');
  const flags = site ? ['-I'] : ['-I', '-S'];
  const out = execFileSync(python as string, [...flags, '-c', script], { encoding: 'utf8' });
  return out.trim().split(/\s+/);
}

describe.skipIf(!python)('what an import of the standard library loads', () => {
  it.each(['json', 'copy', 'threading'])('is all listed for %s', (module) => {
    const listed = new Set(loadedBy(module));
    for (const site of [true, false])
      expect(measured(module, site).filter((name) => !listed.has(name))).toEqual([]);
    expect(loadedBy('textwrap')).toEqual(['textwrap']);
  });
});

describe('what an import of the standard library loads on a Python not measured here', () => {
  it('lists the modules 3.10 and 3.14 split out, read from their source', () => {
    // 3.10 reads regular expressions with the sre_ modules; 3.14's warnings is _py_warnings.
    expect(loadedBy('json')).toEqual(expect.arrayContaining(['sre_compile', 'sre_parse']));
    expect(loadedBy('threading')).toEqual(expect.arrayContaining(['_contextvars', '_py_warnings']));
  });
});
