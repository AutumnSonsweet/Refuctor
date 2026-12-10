/**
 * The changes of transforms that only rename and comment, written into the source's own text
 * instead of a printed tree: the layout, the quotes and every comment the file had stay as they
 * were. The tree the transforms changed still says what changed, as every node they kept has the
 * place it had in the source:
 * - a name that differs from the text at its place is written there, and the forms a rename
 *   spells out in full where the source had one name for two: `{ total }` as `{ total: sum }`,
 *   `{ total = 0 }` as `{ total: sum = 0 }`, `export { total }` as `export { sum as total }` and
 *   `import { total }` as `import { total as sum }`;
 * - a declaration a rename took out of its `export` loses the word, and the `export { … }` that
 *   took its place goes on a line of its own after it, or right after it when code follows it on
 *   its line;
 * - a comment a transform added above a node goes on lines of its own above the node, before the
 *   comments the source had above it when the transform put it before them, and only above a
 *   node that starts its line, where a line comment cannot swallow code;
 * - statements a transform added after the last of the program, the aliases a rename leaves at
 *   the top of a classic script, are printed and put at the end.
 * Anything else a transform made, which has no place in the source, leaves the file to the
 * printer. So does an edited text that does not read back as the same program: node for node,
 * the same types, names and values, places and comments aside.
 */
import * as t from '@babel/types';
import { parse, printNode } from './ast.ts';
import { type Lines, TextEdits } from './text/edits.ts';
import type { Syntax } from './types.ts';

/** A line break, as JavaScript reads them. */
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;
const LINE_BREAK_HERE = /\r\n|[\n\r\u2028\u2029]/y;
/** The white space at the start of a line, the byte order mark included. */
const INDENT = /^[ \t\v\f\u00a0\ufeff]*/;
/** The words of an `export` that a declaration stood in, right before the declaration. */
const EXPORT = /\bexport\s+(?:default\s+)?$/;
/** What may follow a declaration on its last line, for a statement to go on the next. */
const LINE_REST = /^[ \t]*(?:\/\/.*)?$/;

const isLineBreak = (c: number) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029;

/** Where the line of an offset starts: after the last line break before it. */
function lineStart(source: string, offset: number): number {
  let i = offset;
  while (i > 0 && !isLineBreak(source.charCodeAt(i - 1))) i--;
  return i;
}

/** Where the line of an offset ends: at the line break after it, or at the end of the source. */
function lineEnd(source: string, offset: number): number {
  let i = offset;
  while (i < source.length && !isLineBreak(source.charCodeAt(i))) i++;
  return i;
}

const lines: Lines = {
  indentAt(source, offset) {
    const before = source.slice(lineStart(source, offset), offset);
    return (INDENT.exec(before)?.[0] ?? '').replaceAll('\ufeff', '');
  },
  startsLine(source, offset) {
    const before = source.slice(lineStart(source, offset), offset);
    return INDENT.exec(before)?.[0].length === before.length;
  },
};

/** The line break that ends the line of an offset; for the last line, the source's first one. */
function lineBreakAt(source: string, offset: number): string {
  LINE_BREAK_HERE.lastIndex = lineEnd(source, offset);
  return LINE_BREAK_HERE.exec(source)?.[0] ?? LINE_BREAK.exec(source)?.[0] ?? '\n';
}

/** An identifier as the source spells it, escapes and all. */
const IDENTIFIER =
  /(?:[$_\p{ID_Start}]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\})(?:[$\p{ID_Continue}]|\u200c|\u200d|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\})*/uy;
/** A JSX name as the source spells it, which may hold dashes and no escapes. */
const JSX_NAME = /[$_\p{ID_Start}](?:[$\p{ID_Continue}-]|\u200c|\u200d)*/uy;
const ESCAPE = /\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})/g;

/** A name as the source has it at an offset: how long it is, and what it reads as. */
interface Spelled {
  readonly length: number;
  readonly name: string;
}

function spelledAt(source: string, offset: number, jsx: boolean): Spelled | undefined {
  const pattern = jsx ? JSX_NAME : IDENTIFIER;
  pattern.lastIndex = offset;
  const text = pattern.exec(source)?.[0];
  if (text === undefined) return undefined;
  const name = text.replace(ESCAPE, (_, braced?: string, plain?: string) =>
    String.fromCodePoint(Number.parseInt(braced ?? plain ?? '', 16)),
  );
  return { length: text.length, name };
}

/** Whether the node or comment was in the source: what a transform made has no place there. */
const placed = (node: t.Node | t.Comment): boolean => typeof node.start === 'number';

const allPlaced = (comments: readonly t.Comment[] | null | undefined) =>
  comments?.every(placed) ?? true;

const nameOf = (node: t.Node): string | undefined =>
  t.isIdentifier(node) || t.isJSXIdentifier(node) ? node.name : undefined;

/** Thrown for a change that has no place in the source: the printer takes the file. */
class Unplaced extends Error {}

class SourceEdits extends TextEdits {
  /** Statements a transform put after the last of the program, to be printed there. */
  readonly added: t.Statement[] = [];
  /** Names an edit of the node that holds them writes. */
  readonly #paired = new WeakSet<t.Node>();
  /** Declarations taken out of their `export`, and where the `export` stood. */
  readonly #unexported = new WeakMap<t.Node, number>();

  constructor(source: string) {
    super(source, lines);
  }

  /** The edits a node needs, and those of everything under it. */
  visit(node: t.Node): void {
    if (!placed(node)) throw new Unplaced(node.type);
    this.comments(node);
    this.names(node);
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const slot: unknown = node[key as keyof t.Node];
      if (Array.isArray(slot)) this.visitList(slot, t.isProgram(node) && key === 'body');
      else if (slot) this.visit(slot as t.Node);
    }
  }

  /**
   * The nodes of a list. Of the ones a transform made, it takes the `export { … }` a rename put
   * after a declaration it took out of its `export`, and, in the program's own list, the
   * statements after its last.
   */
  private visitList(list: readonly (t.Node | null)[], program: boolean): void {
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      if (!node) continue;
      if (placed(node)) {
        const next = list[i + 1];
        if (next && !placed(next) && this.unexport(node, next)) i++;
        this.visit(node);
      } else if (program && list.slice(i).every((n) => n && !placed(n))) {
        this.added.push(...(list.slice(i) as t.Statement[]));
        return;
      } else throw new Unplaced(node.type);
    }
  }

  /**
   * A declaration a rename took out of its `export`, and the `export { … }` it put after it:
   * `export` comes off the declaration, and the new export goes on the line after its last, or
   * right after it when code follows it there.
   */
  private unexport(declaration: t.Node, next: t.Node): boolean {
    if (!t.isDeclaration(declaration) || !t.isExportNamedDeclaration(next) || next.source) {
      return false;
    }
    const { source } = this;
    const end = declaration.end as number;
    // A comment between `export` and the declaration, `/*@__NO_SIDE_EFFECTS__*/`, stays with it.
    let start = declaration.start as number;
    for (const comment of [...(declaration.leadingComments ?? [])].reverse()) {
      const after = comment.end as number;
      if (placed(comment) && after <= start && !source.slice(after, start).trim()) {
        start = comment.start as number;
      }
    }
    const words = EXPORT.exec(source.slice(Math.max(0, start - 100), start))?.[0];
    const at = start - (words?.length ?? 0);
    if (words === undefined || !lines.startsLine(source, at) || !commentsPlaced(next)) return false;
    this.replace(at, start, '');
    this.#unexported.set(declaration, at);
    const last = lineEnd(source, end);
    const lineBreak = lineBreakAt(source, last);
    const text = printNode(next).replaceAll('\n', lineBreak);
    // Where code follows the declaration on its line, the export goes right after the declaration.
    if (LINE_REST.test(source.slice(end, last))) {
      this.insert(last, `${lineBreak}${lines.indentAt(source, at)}${text}`);
    } else this.insert(end, ` ${text}`);
    return true;
  }

  /** A name that is not the one the source spells there, and the forms one name stood for two. */
  private names(node: t.Node): void {
    if (t.isObjectProperty(node) && !node.computed) {
      const value = t.isAssignmentPattern(node.value) ? node.value.left : node.value;
      this.pair(node.key, value, (key, local) => `${key}: ${local}`);
    } else if (t.isExportSpecifier(node)) {
      this.pair(node.local, node.exported, (local, exported) => `${local} as ${exported}`);
    } else if (t.isImportSpecifier(node)) {
      this.pair(node.imported, node.local, (imported, local) => `${imported} as ${local}`);
    } else if ((t.isIdentifier(node) || t.isJSXIdentifier(node)) && !this.#paired.has(node)) {
      this.rename(node, node.name, t.isJSXIdentifier(node));
    }
  }

  /** Two names the source spelt as one, at one place: both written out when they now differ. */
  private pair(first: t.Node, second: t.Node, both: (a: string, b: string) => string): void {
    const [a, b] = [nameOf(first), nameOf(second)];
    if (a === undefined || b === undefined || !placed(first) || first.start !== second.start) {
      return;
    }
    this.#paired.add(first);
    this.#paired.add(second);
    this.rename(first, a === b ? a : both(a, b), false);
  }

  /** Writes the text in place of the name the source spells where the node starts. */
  private rename(node: t.Node, text: string, jsx: boolean): void {
    const start = node.start as number;
    const spelled = spelledAt(this.source, start, jsx);
    if (spelled === undefined) throw new Unplaced(`no name at ${start}`);
    if (spelled.name !== text) this.replace(start, start + spelled.length, text);
  }

  /**
   * The comments a transform put above a node: on lines of their own, each before the next of
   * the source's comments above the node that starts its line, or else where the node's line
   * starts.
   */
  private comments(node: t.Node): void {
    if (!allPlaced(node.trailingComments) || !allPlaced(node.innerComments)) {
      throw new Unplaced('a comment after or inside a node');
    }
    const start = this.#unexported.get(node) ?? (node.start as number);
    const leading = node.leadingComments ?? [];
    leading.forEach((comment, i) => {
      if (placed(comment)) return;
      if (comment.type === 'CommentLine' && LINE_BREAK.test(comment.value)) {
        throw new Unplaced('a line comment of two lines');
      }
      const next = leading
        .slice(i + 1)
        .find(
          (c) =>
            placed(c) &&
            (c.start as number) < start &&
            lines.startsLine(this.source, c.start as number),
        );
      const at = next?.start ?? start;
      if (!lines.startsLine(this.source, at)) throw new Unplaced('a comment on a shared line');
      const text = comment.type === 'CommentLine' ? `//${comment.value}` : `/*${comment.value}*/`;
      this.insert(at, `${text}${lineBreakAt(this.source, at)}${lines.indentAt(this.source, at)}`);
    });
  }
}

/** Whether every comment a node holds was in the source. */
function commentsPlaced(node: t.Node): boolean {
  return (
    allPlaced(node.leadingComments) &&
    allPlaced(node.trailingComments) &&
    allPlaced(node.innerComments)
  );
}

/**
 * A field that tells nothing the names under it do not: a rename spells out a shorthand property
 * in full, and the names in it are compared all the same.
 */
const IGNORED = new Set(['shorthand']);

/** What stands for a slot with no node: an empty one, a hole in a list (`[, a]`), an empty list. */
const NONE = { type: 'None' } as unknown as t.Node;

/** The fields Babel gives each type of node, but for the nodes under it and those ignored. */
const FIELDS = new Map<string, readonly string[]>();

function fieldsOf(type: string, children: readonly string[]): readonly string[] {
  let fields = FIELDS.get(type);
  if (!fields) {
    fields = Object.keys(t.NODE_FIELDS[type] ?? {}).filter(
      (key) => !children.includes(key) && !IGNORED.has(key),
    );
    FIELDS.set(type, fields);
  }
  return fields;
}

/**
 * What a node means beyond its type and the nodes under it: the values of its fields. A field
 * left out reads as `false`, and an `export` or `import` of a value as one that does not say:
 * a parser spells those out and a transform need not.
 */
function meaningOf(node: t.Node, children: readonly string[]): string {
  let meaning: string = node.type;
  for (const key of fieldsOf(node.type, children)) {
    const value: unknown = node[key as keyof t.Node];
    if (value == null || value === false || typeof value === 'object') continue;
    if ((key === 'exportKind' || key === 'importKind') && value === 'value') continue;
    meaning += ` ${key}=${String(value)}`;
  }
  // A template's text is the one value a node keeps in an object of its own.
  if (t.isTemplateElement(node)) meaning += ` raw=${node.value.raw}`;
  return meaning;
}

/** The nodes right under a node, in order, with NONE for each slot or list that is empty. */
function nodesUnder(node: t.Node, children: readonly string[]): t.Node[] {
  const below: t.Node[] = [];
  for (const key of children) {
    const slot: unknown = node[key as keyof t.Node];
    if (!Array.isArray(slot)) below.push((slot as t.Node | null | undefined) ?? NONE);
    else if (slot.length === 0) below.push(NONE);
    else for (const child of slot) below.push(child ?? NONE);
  }
  return below;
}

/** Every node under the root, parents first, as its meaning, one entry each. */
function* fingerprint(root: t.Node): Generator<string> {
  const stack: t.Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as t.Node;
    const children = t.VISITOR_KEYS[node.type] ?? [];
    yield meaningOf(node, children);
    const below = nodesUnder(node, children);
    for (let i = below.length - 1; i >= 0; i--) stack.push(below[i] as t.Node);
  }
}

/** Whether the text reads as the same program as the tree, places and comments aside. */
function readsAs(code: string, syntax: Syntax, file: t.File): boolean {
  const parsed = parse(code, syntax);
  if (!parsed.ok) return false;
  // Both trees walked in step, which keeps no list of either.
  const expected = fingerprint(file.program);
  for (const entry of fingerprint(parsed.file.program)) {
    if (entry !== expected.next().value) return false;
  }
  return expected.next().done === true;
}

/** The code with statements printed after its last line, on lines of their own. */
function withAdded(code: string, added: readonly t.Statement[]): string {
  const lineBreak = LINE_BREAK.exec(code)?.[0] ?? '\n';
  const text = added
    .map((statement) => printNode(statement).replaceAll('\n', lineBreak))
    .join(lineBreak);
  const ends = code === '' || isLineBreak(code.charCodeAt(code.length - 1));
  return ends ? `${code}${text}${lineBreak}` : `${code}${lineBreak}${text}`;
}

/**
 * The source with the changes the tree holds made in its text, for a tree that only renaming and
 * commenting transforms changed; undefined when a change has no place in the source, or the text
 * would not read as the tree does.
 */
export function editsOf(source: string, file: t.File, syntax: Syntax): string | undefined {
  const edits = new SourceEdits(source);
  let code: string;
  try {
    edits.visit(file.program);
    // Edits that overlap, two changes where the source has room for one, throw too.
    code = edits.apply();
  } catch (error) {
    if (error instanceof Unplaced || (error instanceof Error && /overlap/.test(error.message))) {
      return undefined;
    }
    throw error;
  }
  if (edits.added.length > 0) code = withAdded(code, edits.added);
  return readsAs(code, syntax, file) ? code : undefined;
}
