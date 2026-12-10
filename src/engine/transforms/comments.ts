import * as t from '@babel/types';
import { printNode, walk } from '../ast.ts';
import type { Rng } from '../random.ts';
import type { Tuning } from '../tuning.ts';
import type { Transform } from './types.ts';

/**
 * Every comment is a line comment on its own line. fuck-u-code counts a code line with a trailing
 * comment as a comment line, and a file made of those scores a perfect 100.
 */
function addLines(node: t.Node, lines: readonly string[]): void {
  // addComments puts the batch before any comments already there, in the order given.
  t.addComments(
    node,
    'leading',
    lines.map((line) => ({ type: 'CommentLine', value: line ? ` ${line}` : '' })),
  );
}

function banner(lines: readonly string[]): string[] {
  const rule = '='.repeat(36);
  return [rule, ...lines.map((line) => `  ${line}`), rule];
}

const SWAPS: Readonly<Record<string, t.BinaryExpression['operator']>> = {
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '<': '<=',
  '<=': '<',
  '>': '>=',
  '>=': '>',
  '===': '!==',
  '!==': '===',
};

/** A slightly different copy of a statement, as if it were the previous version. */
function olderVersion(statement: t.Statement, rng: Rng, tenfold: number): string[] | undefined {
  const copy = t.cloneNode(statement, true, true);
  let changed = false;
  t.traverseFast(copy, (node) => {
    if (changed) return;
    if (t.isNumericLiteral(node)) {
      // Times ten leaves 0 alone, so zero always goes up by one.
      node.value = node.value !== 0 && rng.chance(tenfold) ? node.value * 10 : node.value + 1;
      node.extra = undefined;
      changed = true;
    } else if (t.isBinaryExpression(node) && SWAPS[node.operator]) {
      node.operator = SWAPS[node.operator] as t.BinaryExpression['operator'];
      changed = true;
    }
  });
  if (!changed) return undefined;
  const code = printNode(copy, { comments: false });
  const lines = code.split('\n');
  return lines.length <= 6 && code !== printNode(statement, { comments: false })
    ? lines
    : undefined;
}

/** The statement that carries a function's comments: the declaration or its variable. */
function carrierOf(fn: t.Function, ancestors: readonly t.Node[]): t.Statement | undefined {
  if (t.isFunctionDeclaration(fn)) return fn;
  const [declaration, declarator] = ancestors.slice(-2);
  if (t.isVariableDeclarator(declarator) && t.isVariableDeclaration(declaration))
    return declaration;
  return undefined;
}

const SKIP = new Set([
  'FunctionDeclaration',
  'ClassDeclaration',
  'EmptyStatement',
  'BlockStatement',
]);

/** A statement of a function body without comments, and not a function itself. */
function commentable(node: t.Node, ancestors: readonly t.Node[]): node is t.Statement {
  if (!t.isStatement(node) || SKIP.has(node.type) || !t.isBlockStatement(ancestors.at(-1)))
    return false;
  if (!ancestors.some((a) => t.isFunction(a)) || node.leadingComments?.length) return false;
  return !(t.isVariableDeclaration(node) && node.declarations.some((d) => t.isFunction(d.init)));
}

/** The comment a statement gets, if the roll gives it one: an aside or its older version. */
function statementComment(
  statement: t.Statement,
  rng: Rng,
  odds: Tuning['comments'],
  asides: readonly string[],
  oldCode: readonly string[],
): string[] | undefined {
  const roll = rng.next();
  if (roll < odds.statementAside) return [rng.pick(asides)];
  if (roll >= odds.statementAside + odds.olderVersion) return undefined;
  const older = olderVersion(statement, rng, odds.tenfold);
  return older && [rng.pick(oldCode), ...older];
}

/**
 * Comments that mislead: a description of some other function, TODOs years past their date,
 * warnings not to touch, admissions that nobody knows why it works, and the old version of a
 * line kept commented out above it. Plus a banner at the top of the file.
 */
export const comments: Transform = {
  id: 'comments',
  blindToScope: true,
  textual: true,
  run(ctx) {
    const { rng } = ctx;
    const odds = ctx.tuning.comments;
    const c = ctx.pools.comments;
    const asides = [...c.stale, ...c.doNotTouch, ...c.magic];
    const { program } = ctx.file;
    let changes = 0;

    const first = program.body[0];
    if (first) {
      addLines(first, banner(rng.pick(c.banners)));
      changes++;
    }

    // Comments change no scope, so plain walks of the nodes do.
    const commented = new WeakSet<t.Node>();
    walk(program, (node, ancestors) => {
      if (!t.isFunction(node)) return;
      const carrier = carrierOf(node, ancestors);
      if (!carrier || commented.has(carrier) || carrier.leadingComments?.length) return;
      commented.add(carrier);
      if (rng.chance(odds.misleading)) addLines(carrier, [rng.pick(c.misleading)]);
      else if (rng.chance(odds.aside)) addLines(carrier, [rng.pick(asides)]);
      else return;
      changes++;
    });

    walk(program, (node, ancestors) => {
      if (!commentable(node, ancestors) || commented.has(node)) return;
      const lines = statementComment(node, rng, odds, asides, c.oldCode);
      if (!lines) return;
      addLines(node, lines);
      commented.add(node);
      changes++;
    });
    return changes;
  },
};
