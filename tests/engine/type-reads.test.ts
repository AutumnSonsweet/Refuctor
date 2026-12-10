/**
 * Whether a name a file declares stays read once a parameter's type annotation is gone, as tsc
 * counts reads where it refuses names nobody reads. Each file declares `f`, whose last parameter's
 * annotation goes.
 */
import type * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { parse, programPath } from '../../src/engine/ast.ts';
import { TypeReads } from '../../src/engine/transforms/shared/type-reads.ts';

/** Whether taking away the annotation of f's last parameter leaves a name unread. */
function leaves(code: string, gone: (program: t.Program) => t.Node[] = () => []): boolean {
  const parsed = parse(code, 'ts');
  if (!parsed.ok) throw new Error(parsed.error.message);
  const program = programPath(parsed.file);
  let f: t.FunctionDeclaration | undefined;
  program.traverse({
    FunctionDeclaration(path) {
      if (path.node.id?.name === 'f') f = path.node;
    },
  });
  const last = f?.params.at(-1) as t.Identifier | undefined;
  if (!last?.typeAnnotation) throw new Error('no annotation on f');
  return new TypeReads(program).leavesUnread(last.typeAnnotation, new Set(gone(program.node)));
}

describe('what a type annotation is the last to read', () => {
  it('finds a name read nowhere else', () => {
    expect(leaves(`import type { Todo } from './t';\nexport function f(x: Todo) {}`)).toBe(true);
    expect(leaves(`interface Todo { id: number }\nexport function f(x: Todo) {}`)).toBe(true);
    expect(leaves(`class Money { n = 1 }\nexport function f(x: Money) {}`)).toBe(true);
    expect(leaves(`export function f(a: number, x: typeof a) { return x; }`)).toBe(true);
  });

  it('does not count a declaration reading itself', () => {
    expect(leaves(`interface Tree { kids: Tree[] }\nexport function f(x: Tree) {}`)).toBe(true);
    const money = `class Money { n = 1; plus(o: Money): Money { return o; } }`;
    expect(leaves(`${money}\nexport function f(x: Money) {}`)).toBe(true);
  });

  it('finds a name read in another type, as a value or by an export', () => {
    expect(
      leaves(
        `import type { Todo } from './t';\nexport const y: Todo[] = [];\nexport function f(x: Todo) {}`,
      ),
    ).toBe(false);
    expect(
      leaves(`type Id = number;\nexport type Pair = [Id, Id];\nexport function f(x: Id) {}`),
    ).toBe(false);
    expect(
      leaves(
        `class Money { n = 1 }\nexport const m = new Money();\nexport function f(x: Money) {}`,
      ),
    ).toBe(false);
    expect(
      leaves(`const cfg = { a: 1 };\nexport const k = cfg.a;\nexport function f(x: typeof cfg) {}`),
    ).toBe(false);
    expect(leaves(`export interface Todo { id: number }\nexport function f(x: Todo) {}`)).toBe(
      false,
    );
    expect(
      leaves(`interface Todo { id: number }\nexport type { Todo };\nexport function f(x: Todo) {}`),
    ).toBe(false);
  });

  it('counts reading what an enum or a namespace holds, but nothing else, as reading it', () => {
    expect(leaves(`enum S { A, B }\nexport const s = S.A;\nexport function f(x: S) {}`)).toBe(
      false,
    );
    expect(leaves(`enum S { A, B }\nexport const s = S[0];\nexport function f(x: S) {}`)).toBe(
      false,
    );
    const units = `namespace Units { export const cm = 1; export type Cm = number; }`;
    expect(leaves(`${units}\nexport const k = Units.cm;\nexport function f(x: Units.Cm) {}`)).toBe(
      false,
    );
    // Its own members read the enum from inside it.
    expect(leaves(`enum S { A = 1, B = S.A }\nexport function f(x: S) {}`)).toBe(true);
    // The global Event, not the interface.
    const event = `interface Event { id: number }\nexport const p = Event.prototype;`;
    expect(leaves(`${event}\nexport function f(x: Event) {}`)).toBe(true);
  });

  it('lets a name the file does not declare be', () => {
    expect(leaves(`export function f(x: HTMLElement) {}`)).toBe(false);
    // The Event inside g is read in g, and f's is the DOM's.
    const local = `export function g() { interface Event { id: number } const e: Event = { id: 1 }; return e; }`;
    expect(leaves(`${local}\nexport function f(x: Event) {}`)).toBe(false);
  });

  it('counts a read inside another declaration of the name, or in an annotation gone, as none', () => {
    // g's Event is its own, so the top-level one is read by f alone.
    const shadow = `interface Event { id: number }\nexport function g() { interface Event { n: number } const e: Event = { n: 1 }; return e; }`;
    expect(leaves(`${shadow}\nexport function f(x: Event) {}`)).toBe(true);
    // The Event outside g is the DOM's, so g's own is read by f alone.
    const inner = `export function g() { interface Event { id: number } function f(x: Event) {} return f; }`;
    expect(leaves(`${inner}\nexport const e: Event | undefined = undefined;`)).toBe(true);
    const twice = `interface Todo { id: number }\nexport function g(y: Todo) { return y; }\nexport function f(x: Todo) {}`;
    expect(leaves(twice)).toBe(false);
    const gParam = (program: t.Program) => {
      const g = (program.body[1] as t.ExportNamedDeclaration).declaration as t.FunctionDeclaration;
      return [(g.params[0] as t.Identifier).typeAnnotation as t.Node];
    };
    expect(leaves(twice, gParam)).toBe(true);
  });
});
