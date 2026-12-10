/**
 * Moving Python statements into blocks that were not there: what one level of indentation is in
 * a file, which statements can be rewritten as lines of their own, and shifting stretches of
 * source one level deeper or more, where they are or moved elsewhere.
 *
 * A shift adds its unit right after the indentation of the block it deepens, not before it, so a
 * file indented with tabs stays consistent however many shifts meet on a line. Lines that start
 * inside a string keep their text, and so do blank lines.
 */
import type { Edits } from '../edits.ts';
import { indentAt } from '../lines.ts';
import { fieldOf, isDocstring, type PyNode, statementsOf, textOf, walk } from '../tree.ts';

/** What one block adds to the indentation of its header, when it says. */
function ownUnit(source: string, block: PyNode): string | undefined {
  const [first] = statementsOf(block);
  const header = block.parent;
  if (!first || !header) return undefined;
  const inner = indentAt(source, first.start);
  const outer = indentAt(source, header.start);
  // A block on its header's line says nothing; one on lines of its own does.
  return inner.length > outer.length && inner.startsWith(outer)
    ? inner.slice(outer.length)
    : undefined;
}

/** What one block adds to the indentation of its header: four spaces if it says nothing. */
export function unitOf(source: string, block: PyNode): string {
  return ownUnit(source, block) ?? '    ';
}

/**
 * What one level of indentation is in a file, as the first of its blocks that says shows it:
 * for a block written where the file has none, such as a class at the top of the module.
 */
export function fileUnitOf(source: string, root: PyNode): string {
  let unit: string | undefined;
  walk(root, (node) => {
    if (unit === undefined && node.type === 'block') unit = ownUnit(source, node);
  });
  return unit ?? '    ';
}

/** The innermost block a node is in. */
export function blockOf(node: PyNode): PyNode | undefined {
  let at = node.parent;
  while (at && at.type !== 'block') at = at.parent;
  return at;
}

/** The function whose body a statement belongs to, if no class comes between. */
export function functionOf(statement: PyNode): PyNode | undefined {
  for (let node = statement.parent; node; node = node.parent) {
    if (node.type === 'function_definition') return node;
    if (node.type === 'class_definition' || node.type === 'lambda') return undefined;
  }
  return undefined;
}

/**
 * Whether a statement can be swapped for lines of its own: it starts its line, takes up one
 * line, and nothing but a comment follows it there.
 */
export function standsAlone(source: string, edits: Edits, statement: PyNode): boolean {
  if (!edits.startsLine(statement) || textOf(source, statement).includes('\n')) return false;
  const lineEnd = source.indexOf('\n', statement.end);
  const rest = source.slice(statement.end, lineEnd === -1 ? source.length : lineEnd);
  return /^[ \t\f]*(#.*)?$/.test(rest);
}

/** The statement a binding writes in, if it is `x = ...` or `x += ...` and nothing else. */
export function writeStatement(identifier: PyNode): PyNode | undefined {
  const write = identifier.parent;
  if (write?.type !== 'assignment' && write?.type !== 'augmented_assignment') return undefined;
  const statement = write.parent;
  return statement?.type === 'expression_statement' && statement.children.length === 1
    ? statement
    : undefined;
}

/** The statements of a function's body after its docstring. */
export function ownStatements(source: string, fn: PyNode): PyNode[] {
  const body = fieldOf(fn, 'body');
  const statements = body ? statementsOf(body) : [];
  return statements[0] && isDocstring(source, statements[0]) ? statements.slice(1) : statements;
}

/** A function that only returns something, like a pass-through layer: those stay thin. */
export function isThin(source: string, fn: PyNode): boolean {
  const statements = ownStatements(source, fn);
  return statements.length === 1 && statements[0]?.type === 'return_statement';
}

/** Puts a one-line statement first in a function's body, after its docstring. */
export function firstInBody(source: string, edits: Edits, fn: PyNode, statement: string): void {
  const body = fieldOf(fn, 'body');
  const [first] = body ? statementsOf(body) : [];
  if (!first) throw new Error('a function without a body');
  if (isDocstring(source, first)) edits.statementAfter(first, statement);
  else edits.statementBefore(first, statement);
}

/** A stretch of source to write as other text. */
export interface Replacement {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/**
 * The source from `start` to `end`, inside `container`, as it reads moved elsewhere: the
 * replacements in it made, and every line after the first that starts with the indentation
 * `from` starting with `to` instead. Blank lines and lines inside a string keep their text, and
 * so do lines inside brackets indented less, whose indentation means nothing.
 */
export function movedText(
  source: string,
  container: PyNode,
  [start, end]: readonly [number, number],
  [from, to]: readonly [string, string],
  replacements: readonly Replacement[],
): string {
  const strings: [number, number][] = [];
  walk(container, (node) => {
    if (node.type === 'string') strings.push([node.start, node.end]);
  });
  const changes = replacements.filter((change) => change.start >= start && change.end <= end);
  for (let at = source.indexOf('\n', start); at !== -1 && at < end; ) {
    const line = at + 1;
    const next = source.indexOf('\n', line);
    const text = source.slice(line, next === -1 ? source.length : next);
    const inString = strings.some(([open, close]) => open < line && line < close);
    if (text.trim() !== '' && !inString && text.startsWith(from)) {
      changes.push({ start: line, end: line + from.length, text: to });
    }
    at = next;
  }
  changes.sort((a, b) => a.start - b.start || a.end - b.end);
  let out = '';
  let done = start;
  for (const change of changes) {
    out += source.slice(done, change.start) + change.text;
    done = change.end;
  }
  return out + source.slice(done, end);
}

/** Whether every way through the statements ends in return, raise, break or continue. */
export function alwaysExits(block: PyNode): boolean {
  const last = statementsOf(block).at(-1);
  switch (last?.type) {
    case 'return_statement':
    case 'raise_statement':
    case 'break_statement':
    case 'continue_statement':
      return true;
    case 'if_statement': {
      const clauses = last.children.filter((child) => child.field === 'alternative');
      const blocks = [last, ...clauses].map(
        (part) =>
          part.children.find((c) => c.field === 'consequence' || c.field === 'body') as PyNode,
      );
      return clauses.at(-1)?.type === 'else_clause' && blocks.every(alwaysExits);
    }
    default:
      return false;
  }
}

interface Shift {
  readonly start: number;
  readonly end: number;
  /** The indentation of the block being deepened, which every statement in it starts with. */
  readonly base: string;
  readonly unit: string;
}

/** Stretches of source to move deeper, gathered first and written as edits at the end. */
export class Shifts {
  readonly #source: string;
  readonly #strings: [number, number][] = [];
  readonly #shifts: Shift[] = [];

  constructor(source: string, root: PyNode) {
    this.#source = source;
    walk(root, (node) => {
      if (node.type === 'string') this.#strings.push([node.start, node.end]);
    });
  }

  /** Moves the lines from `start`'s to `end` one level deeper inside `block`. */
  add(block: PyNode, start: number, end: number, levels = 1): void {
    const [first] = statementsOf(block);
    const base = indentAt(this.#source, first?.start ?? start);
    const unit = unitOf(this.#source, block).repeat(levels);
    this.#shifts.push({ start, end, base, unit });
  }

  /** Whether any shift moves the line that `offset` is on. */
  moves(offset: number): boolean {
    const line = lineStart(this.#source, offset);
    return this.#shifts.some((shift) => covers(this.#source, shift, line));
  }

  /** The indentation a new line at `offset` needs, given what it would have had. */
  indent(old: string, offset: number): string {
    const line = lineStart(this.#source, offset);
    const covering = this.#shifts
      .filter((shift) => covers(this.#source, shift, line))
      .sort((a, b) => b.base.length - a.base.length);
    let indent = old;
    for (const { base, unit } of covering) {
      const at = old.startsWith(base) ? base.length : 0;
      indent = indent.slice(0, at) + unit + indent.slice(at);
    }
    return indent;
  }

  /** Writes every shift as edits. */
  apply(edits: Edits): void {
    const source = this.#source;
    for (const shift of this.#shifts) {
      for (let line = lineStart(source, shift.start); line < shift.end; ) {
        const next = source.indexOf('\n', line);
        const end = next === -1 ? source.length : next;
        const text = source.slice(line, end);
        if (text.trim() !== '' && !this.#inString(line)) {
          const ws = /^[ \t\f]*/.exec(text)?.[0] ?? '';
          edits.insert(line + (ws.startsWith(shift.base) ? shift.base.length : 0), shift.unit);
        }
        if (next === -1) break;
        line = next + 1;
      }
    }
  }

  #inString(offset: number): boolean {
    return this.#strings.some(([start, end]) => start < offset && offset < end);
  }
}

function lineStart(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

function covers(source: string, shift: Shift, line: number): boolean {
  return lineStart(source, shift.start) <= line && line < shift.end;
}
