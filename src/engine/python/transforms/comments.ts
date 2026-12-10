/**
 * Comments that mislead, as the JavaScript transform writes them: a banner at the top, a
 * description of some other function above a function, TODOs years past their date, warnings
 * not to touch, and the old version of a line kept commented out above it. Every comment gets a
 * line of its own, at the indentation of the statement below it. Python files also get lines of
 * their own, and docstrings that describe some other function.
 */
import type { Rng } from '../../random.ts';
import { fieldOf, isDocstring, type PyNode, statementsOf, textOf, walk } from '../tree.ts';
import type { PyTransform } from './types.ts';

/** An encoding declaration, which only counts on the first two lines (PEP 263). */
const CODING = /^[ \t\f]*#.*?coding[:=][ \t]*[-_.a-zA-Z0-9]+/;

/** Where the banner goes: after a shebang and an encoding declaration, which must come first. */
function bannerOffset(source: string): number {
  const [first = '', second = ''] = source.split('\n', 2);
  const lines = CODING.test(second) && /^[ \t\f]*(#|$)/.test(first) ? 2 : 0;
  const skipped = lines || (first.startsWith('#!') || CODING.test(first) ? 1 : 0);
  let offset = 0;
  for (let i = 0; i < skipped; i++) offset = source.indexOf('\n', offset) + 1;
  return offset;
}

function banner(lines: readonly string[]): string {
  const rule = `# ${'='.repeat(36)}\n`;
  return rule + lines.map((line) => `#   ${line}\n`).join('') + rule;
}

/** Whether the line above the one a node starts on is a comment already. */
function hasCommentAbove(source: string, node: PyNode): boolean {
  const lineStart = source.lastIndexOf('\n', node.start - 1) + 1;
  if (lineStart === 0) return false;
  const above = source.slice(source.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1);
  return above.trimStart().startsWith('#');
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
  statement: PyNode,
  rng: Rng,
  tenfold: number,
): [PyNode, string] | undefined {
  let found: [PyNode, string] | undefined;
  walk(statement, (node) => {
    if (found) return;
    const text = textOf(source, node);
    if ((node.type === 'integer' || node.type === 'float') && !/[jJ]$/.test(text)) {
      const value = Number(text.replaceAll('_', ''));
      // Times ten leaves 0 alone, so zero always goes up by one.
      found = [node, String(value !== 0 && rng.chance(tenfold) ? value * 10 : value + 1)];
    } else if (!node.named && node.parent && SWAPS[text] !== undefined) {
      const operator =
        node.parent.type === 'binary_operator' || node.parent.type === 'comparison_operator';
      if (operator) found = [node, SWAPS[text] as string];
    }
  });
  return found;
}

/** A slightly different copy of a statement, as if it were the previous version. */
function olderVersion(
  source: string,
  statement: PyNode,
  rng: Rng,
  tenfold: number,
): string[] | undefined {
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

/** A line of a pool as a docstring, ended the way its language ends a sentence. */
function docstring(line: string): string {
  const stop = /\p{Script=Han}/u.test(line) ? '。' : '.';
  return `"""${line}${stop}"""`;
}

/** Whether a statement sits in a block inside some function. */
function inFunction(statement: PyNode): boolean {
  if (statement.parent?.type !== 'block') return false;
  for (let node: PyNode | undefined = statement.parent; node; node = node.parent) {
    if (node.type === 'function_definition') return true;
  }
  return false;
}

export const comments: PyTransform = {
  id: 'comments',
  blindToScope: true,
  run(ctx) {
    const { rng, source, root, edits } = ctx;
    const odds = ctx.tuning.comments;
    const c = ctx.pools.comments;
    const misleading = [...c.misleading, ...ctx.pyPools.misleading];
    const asides = [...c.stale, ...c.doNotTouch, ...c.magic, ...ctx.pyPools.asides];
    let changes = 0;

    if (root.children.some((child) => child.named && child.type !== 'comment')) {
      edits.insert(bannerOffset(source), banner(rng.pick(c.banners)));
      changes++;
    }

    walk(root, (node) => {
      if (node.type !== 'function_definition') return;
      const carrier = node.parent?.type === 'decorated_definition' ? node.parent : node;
      if (hasCommentAbove(source, carrier)) return;
      let line: string;
      if (rng.chance(odds.misleading)) line = rng.pick(misleading);
      else if (rng.chance(odds.aside)) line = rng.pick(asides);
      else return;
      if (edits.commentAbove(carrier, [line])) changes++;
    });

    // Before the comments on statements, so that a new docstring comes first in its body.
    // Unless something could read them, or the file reaches its functions in ways nobody can follow.
    if (!ctx.analysis.docsRead && ctx.analysis.blind === undefined) {
      walk(root, (node) => {
        if (node.type !== 'function_definition') return;
        const body = fieldOf(node, 'body');
        const [first] = body ? statementsOf(body) : [];
        if (!first || isDocstring(source, first) || !rng.chance(odds.docstring)) return;
        edits.statementBefore(first, docstring(rng.pick(misleading)));
        changes++;
      });
    }

    walk(root, (node) => {
      // Definitions carry comments of their own; this is for the statements between them.
      if (!node.type.endsWith('_statement') || !inFunction(node)) return;
      if (hasCommentAbove(source, node) || !edits.startsLine(node)) return;
      const roll = rng.next();
      let lines: string[];
      if (roll < odds.statementAside) {
        lines = [rng.pick(asides)];
      } else if (roll < odds.statementAside + odds.olderVersion) {
        const older = olderVersion(source, node, rng, odds.tenfold);
        if (!older) return;
        lines = [rng.pick(c.oldCode), ...older];
      } else {
        return;
      }
      if (edits.commentAbove(node, lines)) changes++;
    });

    return changes;
  },
};
