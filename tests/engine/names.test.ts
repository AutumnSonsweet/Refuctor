import type { Binding, NodePath, Scope } from '@babel/traverse';
import type * as t from '@babel/types';
import { describe, expect, it, vi } from 'vitest';
import { parse, print, programPath } from '../../src/engine/ast.ts';
import { oppositeName } from '../../src/engine/lies.ts';
import { isUsableName, NameBook, renameBinding } from '../../src/engine/names.ts';
import { TypeUses } from '../../src/engine/typescript.ts';

function load(code: string): { file: t.File; program: NodePath<t.Program> } {
  const parsed = parse(code, 'js');
  if (!parsed.ok) throw new Error(parsed.error.message);
  return { file: parsed.file, program: programPath(parsed.file) };
}

/** The first binding of that name, from the outside in. */
function bindingOf(program: NodePath<t.Program>, name: string): Binding {
  let found = program.scope.getOwnBinding(name);
  program.traverse({
    Scopable(path) {
      found ??= path.scope.getOwnBinding(name);
    },
  });
  if (!found) throw new Error(`no binding ${name}`);
  return found;
}

function scopeOf(program: NodePath<t.Program>, fn: string): Scope {
  const binding = bindingOf(program, fn);
  return (binding.path as NodePath<t.FunctionDeclaration>).scope;
}

const run = (code: string): unknown => new Function(`${code}\nreturn main();`)();

describe('renameBinding', () => {
  it('renames every use, assignment and shorthand and keeps behaviour', () => {
    const code = `function main() {
  let total = 1;
  total += 2;
  total++;
  const box = { total };
  let other;
  ({ total, other = total } = { total: total * 10 });
  const [first = total] = [];
  return [total, box, other, first];
}`;
    const { file, program } = load(code);
    renameBinding(bindingOf(program, 'total'), 'sum');
    const out = print(file);
    expect(out).not.toMatch(/\blet total\b|[^.\w]total\b(?!:)/);
    expect(run(out)).toEqual(run(code));
  });

  it('keeps the exported name of an exported declaration', () => {
    const { file, program } = load(
      'export let total = 1;\nexport function bump() {\n  return ++total;\n}',
    );
    renameBinding(bindingOf(program, 'total'), 'sum');
    expect(print(file)).toMatch(/sum as total/);
  });

  it('splits exports itself, without walking the scope, and keeps every name exported', () => {
    const { file, program } = load(
      'export const a = 1, b = a;\nexport default function main() {\n  return b;\n}',
    );
    const walk = vi.spyOn(program.scope.constructor.prototype as Scope, 'rename');
    for (const [old, name] of [
      ['a', 'first'],
      ['b', 'second'],
      ['main', 'entry'],
    ] as const)
      renameBinding(bindingOf(program, old), name);
    expect(walk).not.toHaveBeenCalled();
    walk.mockRestore();
    expect(print(file)).toBe(`const first = 1,
  second = first;
export { first as a, second as b };
function entry() {
  return second;
}
export { entry as default };`);
  });

  it('exports the function, not a parameter of the same name', () => {
    const { file, program } = load(
      'export function limit(value, limit) {\n  return value < limit;\n}',
    );
    renameBinding(bindingOf(program, 'limit'), 'bound');
    expect(print(file)).toBe(`function bound(value, limit) {
  return value < limit;
}
export { bound as limit };`);
  });

  it('renames an exported value and an interface of its name together, as Babel does', () => {
    const parsed = parse(
      `export interface Node {
  kind: string;
}
export const Node = {
  is(n: unknown): n is Node {
    return true;
  }
};
const other: Node = { kind: 'a' };`,
      'ts',
    );
    if (!parsed.ok) throw new Error(parsed.error.message);
    const program = programPath(parsed.file);
    renameBinding(bindingOf(program, 'Node'), 'Shape', new TypeUses(program));
    expect(print(parsed.file)).toBe(`export interface Shape {
  kind: string;
}
const Shape = {
  is(n: unknown): n is Shape {
    return true;
  }
};
export { Shape as Node };
const other: Shape = {
  kind: 'a'
};`);
  });
});

describe('NameBook', () => {
  const code = `function outer() {
  const data = 1;
  function inner() {
    return data + temp;
  }
  return inner();
}
function sibling() {
  return 2;
}`;

  it('refuses names that could capture or hide another', () => {
    const { program } = load(code);
    const book = new NameBook();
    const outer = scopeOf(program, 'outer');
    const inner = scopeOf(program, 'inner');
    // Spelled inside the scope, as a binding or a global.
    expect(book.isFree(outer, 'data')).toBe(false);
    expect(book.isFree(outer, 'temp')).toBe(false);
    expect(book.isFree(inner, 'data')).toBe(false);
    // Reserved words, globals and the bag's names, those of both pages.
    for (const name of ['class', 'arguments', 'Math', 'console', 'G', 'common', 'gongyong'])
      expect(isUsableName(name), name).toBe(false);
    expect(book.isFree(outer, 'result')).toBe(true);
  });

  it('hands out a name once per scope, but again in a sibling', () => {
    const { program } = load(code);
    const book = new NameBook();
    const outer = scopeOf(program, 'outer');
    expect(book.take(outer, 'result')).toBe(true);
    expect(book.take(outer, 'result')).toBe(false);
    expect(book.take(scopeOf(program, 'sibling'), 'result')).toBe(true);
    expect(book.takeFirst(outer, ['result', 'data'])).toBe('result2');
  });

  it('keeps the top level of a script clear of names other files use', () => {
    const { program } = load(code);
    const globals = new Set(['shared']);
    const book = new NameBook(globals);
    expect(book.isFree(program.scope, 'shared')).toBe(false);
    expect(book.isFree(scopeOf(program, 'sibling'), 'shared')).toBe(true);
    expect(book.take(program.scope, 'fresh')).toBe(true);
    expect(globals.has('fresh')).toBe(true);
  });

  it('keeps the top level of a script clear of the names a browser has as globals', () => {
    const { program } = load(code);
    const book = new NameBook(new Set());
    for (const name of ['top', 'name', 'status', 'closed', 'onload'])
      expect(book.isFree(program.scope, name), name).toBe(false);
    expect(book.isFree(scopeOf(program, 'sibling'), 'top')).toBe(true);
  });
});

describe('oppositeName', () => {
  it('flips words that have an opposite, or negates a boolean-looking name', () => {
    expect(oppositeName('maxPrice')).toBe('minPrice');
    expect(oppositeName('is_admin')).toBe('is_not_admin');
    expect(oppositeName('isAdmin')).toBe('isNotAdmin');
    expect(oppositeName('hasItems')).toBe('hasNoItems');
    expect(oppositeName('isNotReady')).toBeUndefined();
    expect(oppositeName('banana')).toBeUndefined();
  });
});
