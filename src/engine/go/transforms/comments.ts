/**
 * Comments that mislead, as the JavaScript transform writes them: a banner at the top, a
 * description of some other function above a function, TODOs years past their date, warnings not
 * to touch, and the old version of a line kept commented out above it. Every comment gets a line
 * of its own, at the indentation of the statement below it, and starts with `// `, so none is a
 * directive; nor does any line read like one to some tool, as `// +build` and `// nolint` do.
 *
 * gofmt leaves the result as it is:
 * - The banner goes after the package clause, with a blank line on either side. Before it, it
 *   would join the package's documentation, or end up above a `//go:build` line, which only
 *   counts above the package clause and before any other comment.
 * - A function gets a doc comment only if it has none and a blank line above: gofmt rewrites doc
 *   comments, puts a function's directives last in its doc comment, and puts a blank line
 *   between a declaration and the doc comment of the next.
 * - No comment goes right below a line that ends in one, where it would join that comment, or
 *   into a group of declarations.
 * - An example function gets none: its output, `// Output:`, must stay the last comment of its
 *   body, or `go test` stops checking it.
 */
import type { Rng } from '../../random.ts';
import { textOf, walk } from '../../tree-sitter.ts';
import type { GoNode } from '../tree.ts';
import { fieldOf } from '../tree.ts';
import { holdsVerbatim, isStatement } from './blocks.ts';
import type { GoContext, GoTransform } from './types.ts';

/** The functions and methods a file declares, which comments go above and into. */
const DECLARED = new Set(['function_declaration', 'method_declaration']);

function banner(lines: readonly string[]): string {
  const rule = `// ${'='.repeat(36)}\n`;
  return rule + lines.map((line) => `//   ${line}\n`).join('') + rule;
}

/**
 * Where the banner goes, and how: on the line after the package clause, with a blank line before
 * and after it. Undefined when there is nothing after the package clause to stand above.
 */
function bannerSpot(source: string, root: GoNode): { at: number; blankAfter: boolean } | undefined {
  const clause = root.children.find((child) => child.type === 'package_clause');
  const declarations = root.children.filter(
    (child) => child.named && child.type !== 'comment' && child !== clause,
  );
  if (!clause || declarations.length === 0) return undefined;
  const lineEnd = source.indexOf('\n', clause.end);
  if (lineEnd === -1) return undefined;
  return { at: lineEnd + 1, blankAfter: source[lineEnd + 1] !== '\n' };
}

/**
 * Whether a comment ends the line above the one a node starts on, on a line of its own or after
 * code: a comment put in between would join it.
 */
function hasCommentAbove(ctx: GoContext, node: GoNode): boolean {
  const { lines, commented } = ctx.analysis;
  const line = lines.lineOf(node.start);
  if (line === 0) return false;
  if (commented.has(line - 1)) return true;
  const { source } = ctx;
  const lineStart = source.lastIndexOf('\n', node.start - 1) + 1;
  const above = source.slice(source.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1).trim();
  return above.startsWith('//') || above.endsWith('*/');
}

/**
 * Whether the line above a declaration is blank. A doc comment goes only there: gofmt puts a blank
 * line between a declaration and the doc comment of the next.
 */
function blankAbove(source: string, node: GoNode): boolean {
  const lineStart = source.lastIndexOf('\n', node.start - 1) + 1;
  if (lineStart === 0) return false;
  const above = source.slice(source.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1);
  return above.trim() === '';
}

/** An example function, whose comments `go test` reads: by its name or by its output comment. */
function isExample(source: string, fn: GoNode): boolean {
  const name = fieldOf(fn, 'name');
  if (name && textOf(source, name).startsWith('Example')) return true;
  let output = false;
  walk(fn, (node) => {
    if (node.type === 'comment' && /^\/\/\s*(Unordered output|Output):/i.test(textOf(source, node)))
      output = true;
  });
  return output;
}

const SWAPS: Readonly<Record<string, string>> = {
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '==': '!=',
  '!=': '==',
};

/**
 * The first number or operator of a statement that the old version had different. `tenfold`:
 * the odds a number was ten times as big rather than one more.
 */
function firstChange(
  source: string,
  statement: GoNode,
  rng: Rng,
  tenfold: number,
): [GoNode, string] | undefined {
  let found: [GoNode, string] | undefined;
  walk(statement, (node) => {
    if (found) return;
    const text = textOf(source, node);
    if (node.type === 'int_literal' || node.type === 'float_literal') {
      const value = Number(text.replaceAll('_', ''));
      if (!Number.isFinite(value)) return;
      // Times ten leaves 0 alone, so zero always goes up by one.
      found = [node, String(value !== 0 && rng.chance(tenfold) ? value * 10 : value + 1)];
    } else if (node.field === 'operator' && node.parent?.type === 'binary_expression') {
      const swap = SWAPS[text];
      if (swap !== undefined) found = [node, swap];
    }
  });
  return found;
}

/**
 * A slightly different copy of a statement, as if it were the previous version. None of a
 * statement that holds a raw string or block comment over several lines: their lines are text as
 * written, not code, and as comments might read as directives or end in spaces gofmt takes away.
 */
function olderVersion(
  source: string,
  statement: GoNode,
  rng: Rng,
  tenfold: number,
): string[] | undefined {
  if (holdsVerbatim(source, statement)) return undefined;
  const change = firstChange(source, statement, rng, tenfold);
  if (!change) return undefined;
  const [node, text] = change;
  const older =
    source.slice(statement.start, node.start) + text + source.slice(node.end, statement.end);
  const indent = source.slice(source.lastIndexOf('\n', statement.start - 1) + 1, statement.start);
  const lines = older
    .split('\n')
    .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line));
  return lines.length <= 6 ? lines : undefined;
}

/** The statements of the file's functions that may get a comment above them. */
function commentable(ctx: GoContext): GoNode[] {
  const { source, root, edits } = ctx;
  const found: GoNode[] = [];
  for (const fn of root.children) {
    if (!DECLARED.has(fn.type) || isExample(source, fn)) continue;
    walk(fn, (node) => {
      if (!isStatement(node) || node.type === 'labeled_statement') return;
      if (edits.startsLine(node) && !hasCommentAbove(ctx, node)) found.push(node);
    });
  }
  return found;
}

export const comments: GoTransform = {
  id: 'comments',
  movesLines: true,
  run(ctx) {
    const { rng, source, root, edits } = ctx;
    const odds = ctx.tuning.comments;
    const c = ctx.pools.comments;
    const misleading = [...c.misleading, ...ctx.goPools.misleading];
    const asides = [...c.stale, ...c.doNotTouch, ...c.magic, ...ctx.goPools.asides];
    let changes = 0;

    const spot = bannerSpot(source, root);
    if (spot) {
      edits.insert(spot.at, `\n${banner(rng.pick(c.banners))}${spot.blankAfter ? '\n' : ''}`);
      changes++;
    }

    for (const fn of root.children) {
      if (!DECLARED.has(fn.type) || !blankAbove(source, fn)) continue;
      let line: string;
      if (rng.chance(odds.misleading)) line = rng.pick(misleading);
      else if (rng.chance(odds.aside)) line = rng.pick(asides);
      else continue;
      if (edits.commentAbove(fn, [line])) changes++;
    }

    for (const node of commentable(ctx)) {
      const roll = rng.next();
      let lines: string[];
      if (roll < odds.statementAside) {
        lines = [rng.pick(asides)];
      } else if (roll < odds.statementAside + odds.olderVersion) {
        const older = olderVersion(source, node, rng, odds.tenfold);
        if (!older) continue;
        lines = [rng.pick(c.oldCode), ...older];
      } else {
        continue;
      }
      if (edits.commentAbove(node, lines)) changes++;
    }

    return changes;
  },
};
