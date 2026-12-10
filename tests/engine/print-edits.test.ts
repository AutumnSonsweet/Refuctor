import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { describe, expect, it } from 'vitest';
import { liftExportComments, parse, programPath } from '../../src/engine/ast.ts';
import { refuctor } from '../../src/engine/index.ts';
import { renameBinding } from '../../src/engine/names.ts';
import { editsOf } from '../../src/engine/print-edits.ts';
import type { Syntax } from '../../src/engine/types.ts';

function load(code: string, syntax: Syntax = 'js'): t.File {
  const parsed = parse(code, syntax);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.file;
}

/** Every binding of the file, from the outside in. */
function bindingsOf(file: t.File): Binding[] {
  const program = programPath(file);
  const found = new Set<Binding>(Object.values(program.scope.bindings));
  program.traverse({
    Scopable(path: NodePath<t.Scopable>) {
      for (const binding of Object.values(path.scope.bindings)) found.add(binding);
    },
  });
  return [...found];
}

/** Renames bindings as the intern level does, then writes the changes into the source. */
function renamed(code: string, names: Record<string, string>, syntax: Syntax = 'js') {
  const file = load(code, syntax);
  for (const binding of bindingsOf(file)) {
    const name = names[binding.identifier.name];
    if (name) renameBinding(binding, name);
  }
  return editsOf(code, file, syntax);
}

const line = (value: string): t.CommentLine => ({ type: 'CommentLine', value }) as t.CommentLine;

/** The first statement of the file that passes the test, at any depth. */
function statement(file: t.File, test: (node: t.Statement) => boolean): t.Statement {
  let found: t.Statement | undefined;
  t.traverseFast(file, (node) => {
    if (!found && t.isStatement(node) && test(node)) found = node;
  });
  if (!found) throw new Error('no such statement');
  return found;
}

describe('the edits of renames, written into the source', () => {
  it('keep the layout, the quotes and the comments the source had', () => {
    const code =
      "const  items = [ ];   // odd\nfunction add(item) {\n\titems.push( item ); return 'ok'\n}\n";
    expect(renamed(code, { items: 'list', item: 'x' })).toBe(
      "const  list = [ ];   // odd\nfunction add(x) {\n\tlist.push( x ); return 'ok'\n}\n",
    );
  });

  it('spell out a shorthand property when the name it stands for changes', () => {
    const code = 'const { a, b = 1 } = o;\nf({ a, b });\n';
    expect(renamed(code, { a: 'x', b: 'y' })).toBe(
      'const { a: x, b: y = 1 } = o;\nf({ a: x, b: y });\n',
    );
  });

  it('spell out an import and an export of one name in two', () => {
    const code = "import { a } from 'm';\nconst b = a;\nexport { b };\n";
    expect(renamed(code, { a: 'x', b: 'y' })).toBe(
      "import { a as x } from 'm';\nconst y = x;\nexport { y as b };\n",
    );
  });

  it('take a declaration out of its export, which keeps its name', () => {
    const code = 'export function f() {}\n\nexport default class C {}\nexport let n = 0; n++;\n';
    expect(renamed(code, { f: 'g', C: 'D', n: 'm' })).toBe(
      'function g() {}\nexport { g as f };\n\nclass D {}\nexport { D as default };\nlet m = 0; export { m as n }; m++;\n',
    );
    // A comment between `export` and the declaration stays with the declaration.
    expect(renamed('export /*@__NO_SIDE_EFFECTS__*/ function f() {}\n', { f: 'g' })).toBe(
      '/*@__NO_SIDE_EFFECTS__*/ function g() {}\nexport { g as f };\n',
    );
  });

  it('read and write names the source spells with escapes, JSX names and typed parameters', () => {
    expect(renamed('const caf\\u00e9 = 1, \\u0062 = 2;\nlog(café, b);\n', { café: 'x' })).toBe(
      'const x = 1, \\u0062 = 2;\nlog(x, b);\n',
    );
    expect(
      renamed('const Box = () => <Item data-x="1" />;\nfunction Item() {}\n', { Item: 'Thing' }),
    ).toBe('const Box = () => <Thing data-x="1" />;\nfunction Thing() {}\n');
    expect(renamed('function f(value: number) { return value; }\n', { value: 'n' }, 'ts')).toBe(
      'function f(n: number) { return n; }\n',
    );
  });
});

describe('comments a transform added, written into the source', () => {
  it('go on lines of their own, with the line breaks and indentation of the source', () => {
    const code = 'if (x) {\r\n\t\t// old\r\n\t\tgo();\r\n}\r\n';
    const file = load(code);
    const call = statement(file, (node) => t.isExpressionStatement(node));
    t.addComments(call, 'leading', [line(' new'), line(' newer')]);
    expect(editsOf(code, file, 'js')).toBe(
      'if (x) {\r\n\t\t// new\r\n\t\t// newer\r\n\t\t// old\r\n\t\tgo();\r\n}\r\n',
    );
  });

  it('go right above the node when the transform put them after its comments', () => {
    const code = '// old\nfunction f() {}\n';
    const file = load(code);
    file.program.body[0]?.leadingComments?.push(line(' new'));
    expect(editsOf(code, file, 'js')).toBe('// old\n// new\nfunction f() {}\n');
  });

  it('go above the export a declaration stands in', () => {
    const code = '/** Adds. */\nexport function add(a, b) {\n  return a + b;\n}\n';
    const file = load(code);
    const declaration = (file.program.body[0] as t.ExportNamedDeclaration).declaration as t.Node;
    t.addComments(declaration, 'leading', [line(' new')]);
    liftExportComments(file);
    expect(editsOf(code, file, 'js')).toBe(
      '/** Adds. */\n// new\nexport function add(a, b) {\n  return a + b;\n}\n',
    );
  });
});

describe('statements a transform added after the last of the program', () => {
  it('are printed at the end, with the line breaks of the source', () => {
    const code = 'var a = 1;\r\nuse(a);';
    const file = load(code);
    const alias = t.variableDeclaration('var', [
      t.variableDeclarator(t.identifier('b'), t.identifier('a')),
    ]);
    t.addComment(alias, 'leading', ' alias', true);
    file.program.body.push(alias);
    expect(editsOf(code, file, 'js')).toBe('var a = 1;\r\nuse(a);\r\n// alias\r\nvar b = a;');
  });
});

describe('changes with no place in the source, which leave the file to the printer', () => {
  it('a comment above a node that shares its line', () => {
    const code = 'a(); b();\n';
    const file = load(code);
    t.addComments(file.program.body[1] as t.Statement, 'leading', [line(' new')]);
    expect(editsOf(code, file, 'js')).toBeUndefined();
  });

  it('a comment after a node, and a line comment of two lines', () => {
    const code = 'a();\nb();\n';
    const after = load(code);
    t.addComments(after.program.body[0] as t.Statement, 'trailing', [line(' new')]);
    expect(editsOf(code, after, 'js')).toBeUndefined();
    const twoLines = load(code);
    t.addComments(twoLines.program.body[1] as t.Statement, 'leading', [line(' one\n two')]);
    expect(editsOf(code, twoLines, 'js')).toBeUndefined();
  });

  it('a node a transform made inside the program', () => {
    const code = 'f(1);\ng();\n';
    const file = load(code);
    const call = (file.program.body[0] as t.ExpressionStatement).expression as t.CallExpression;
    call.arguments[0] = t.numericLiteral(2);
    expect(editsOf(code, file, 'js')).toBeUndefined();
  });

  it('a text that does not read back as the tree', () => {
    const code = 'const a = 1;\n';
    const file = load(code);
    const declarator = (file.program.body[0] as t.VariableDeclaration).declarations[0];
    (declarator?.id as t.Identifier).name = 'in';
    expect(editsOf(code, file, 'js')).toBeUndefined();
    // Values, operators and kinds the edits never write: the text reads back otherwise.
    for (const change of [
      (s: t.VariableDeclaration) => Object.assign(s.declarations[0]?.init as t.Node, { value: 2 }),
      (s: t.VariableDeclaration) => Object.assign(s, { kind: 'let' }),
    ]) {
      const changed = load(code);
      change(changed.program.body[0] as t.VariableDeclaration);
      expect(editsOf(code, changed, 'js')).toBeUndefined();
    }
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the code under test holds a template.
    const sum = 'f(a + b, `x${a}y`);\n';
    for (const change of [
      (call: t.CallExpression) => Object.assign(call.arguments[0] as t.Node, { operator: '-' }),
      (call: t.CallExpression) =>
        Object.assign((call.arguments[1] as t.TemplateLiteral).quasis[1] as t.Node, {
          value: { raw: 'z', cooked: 'z' },
        }),
    ]) {
      const changed = load(sum);
      change((changed.program.body[0] as t.ExpressionStatement).expression as t.CallExpression);
      expect(editsOf(sum, changed, 'js')).toBeUndefined();
    }
    expect(editsOf(sum, load(sum), 'js')).toBe(sum);
  });
});

describe('the intern level', () => {
  it('keeps the layout of JavaScript as it was', () => {
    const code =
      'const  items = [ ];   // odd\nexport function add(item,qty) {\n  items.push({ item, qty })\n  return items.length\n}\n';
    for (const seed of [1, 2, 3]) {
      const result = refuctor(code, { level: 'intern', seed, locale: 'en' });
      if (!result.ok) throw new Error(result.error.message);
      expect(result.code).toMatch(/^const {2}\w+ = \[ \]; {3}\/\/ odd$/m);
      expect(result.code).toMatch(/^ {2}\w+\.push\(\{ item: \w+, qty: \w+ \}\)$/m);
      expect(result.code).toContain('export { ');
    }
  });
});
