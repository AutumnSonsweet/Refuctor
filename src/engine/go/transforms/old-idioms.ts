/**
 * Go as it was written before the language or its programmers moved on: `interface{}` for `any`,
 * `i += 1` and `i = i + 1` for `i++`, a three-part loop for `range 10`, `var x int = 0` for
 * `x := 0`, a C programmer's `break` at the end of a case, and a `return` at the end of a
 * function that returns nothing.
 *
 * Why each is safe:
 * - `any` is an alias of `interface{}`, where neither the file nor its package has an `any` of
 *   its own.
 * - `i++` is `i += 1` is `i = i + 1` for a variable, which `i` names here.
 * - `for i := range n` with a constant n counts i from 0 to n-1 as `for i := 0; i < n; i++` does,
 *   each iteration with its own i (Go 1.22, which range over an integer needs too), as long as
 *   nothing in the body changes i: only the three-part loop would see that.
 * - `var x T = v` declares what `x := v` does when v is an untyped constant whose default type is
 *   T, and T is Go's own type of that name.
 * - A case ends where its last statement does, and `break` ends it there too. Only after a
 *   statement that may end normally: after one that never does, go vet calls the break
 *   unreachable.
 * - Falling off the end of a function that returns nothing is a `return`, under the same rule.
 */
import { Claims } from '../../text/claims.ts';
import { walk } from '../../tree-sitter.ts';
import { isMultiline } from '../lines.ts';
import { isChanged, type Variable } from '../scopes.ts';
import { fieldOf, type GoNode, namedChildren, textOf } from '../tree.ts';
import { FUNCTIONS, isStatement, mayResize, standsAlone } from './blocks.ts';
import { isPredeclared } from './predeclared.ts';
import type { GoContext, GoTransform } from './types.ts';

/** Statements that may end normally, and are never a terminating statement in Go's sense. */
const ORDINARY = new Set([
  'expression_statement',
  'assignment_statement',
  'inc_statement',
  'dec_statement',
  'short_var_declaration',
  'send_statement',
  'go_statement',
  'defer_statement',
  'var_declaration',
  'const_declaration',
  'type_declaration',
]);

const CASES = new Set(['expression_case', 'type_case', 'default_case', 'communication_case']);

/** The default type of each kind of untyped constant. */
const DEFAULT_TYPES: Readonly<Record<string, string>> = {
  int_literal: 'int',
  float_literal: 'float64',
  imaginary_literal: 'complex128',
  rune_literal: 'rune',
  interpreted_string_literal: 'string',
  raw_string_literal: 'string',
};

/** Whether a statement is one after which code can be reached. */
function endsNormally(source: string, statement: GoNode): boolean {
  if (!ORDINARY.has(statement.type)) return false;
  if (statement.type !== 'expression_statement') return true;
  // A call of the predeclared panic never returns.
  const call = namedChildren(statement)[0];
  const callee = call?.type === 'call_expression' ? fieldOf(call, 'function') : undefined;
  return !(callee?.type === 'identifier' && textOf(source, callee) === 'panic');
}

/** `i++` as `i += 1` or `i = i + 1`. */
function longStep(ctx: GoContext, node: GoNode): string | undefined {
  const [operand, ...rest] = namedChildren(node);
  if (!operand || rest.length || operand.type !== 'identifier') return undefined;
  const name = textOf(ctx.source, operand);
  const sign = node.type === 'inc_statement' ? '+' : '-';
  return ctx.rng.chance(ctx.tuning.oldIdioms.addAssign)
    ? `${name} ${sign}= 1`
    : `${name} = ${name} ${sign} 1`;
}

/** `for i := range 10` as a three-part loop, with an index of its own for `for range 10`. */
function countedLoop(ctx: GoContext, loop: GoNode, clause: GoNode): string | undefined {
  const { source } = ctx;
  const right = fieldOf(clause, 'right');
  if (right?.type !== 'int_literal') return undefined;
  const left = fieldOf(clause, 'left');
  const bound = textOf(source, right);
  if (!left) {
    const scope = ctx.analysis.all.find((s) => s.node === loop);
    const index = scope && ctx.book.bind(scope, ctx.goPools.names.indexes);
    return index && `${index} := 0; ${index} < ${bound}; ${index}++`;
  }
  const names = namedChildren(left);
  const declares = clause.children.some((child) => !child.named && textOf(source, child) === ':=');
  const [name] = names;
  if (names.length !== 1 || !declares || name?.type !== 'identifier') return undefined;
  const variable = ctx.analysis.variableAt.get(name);
  if (!variable || isChanged(variable)) return undefined;
  const index = textOf(source, name);
  return `${index} := 0; ${index} < ${bound}; ${index}++`;
}

/** `x := 0` as `var x int = 0`. */
function typedDeclaration(ctx: GoContext, statement: GoNode): string | undefined {
  const { source } = ctx;
  const [left, right] = [fieldOf(statement, 'left'), fieldOf(statement, 'right')];
  const names = left ? namedChildren(left) : [];
  const values = right ? namedChildren(right) : [];
  const [name] = names;
  const [value] = values;
  if (names.length !== 1 || values.length !== 1 || !name || !value) return undefined;
  const type = DEFAULT_TYPES[value.type];
  const variable: Variable | undefined = ctx.analysis.variableAt.get(name);
  if (!type || !isPredeclared(ctx, type) || variable?.declaration !== name) return undefined;
  if (isMultiline(source, value)) return undefined;
  return `var ${textOf(source, name)} ${type} = ${textOf(source, value)}`;
}

/** The last statement of a case, or of the body of a function that returns nothing. */
function lastStatements(source: string, root: GoNode): GoNode[] {
  const found: GoNode[] = [];
  walk(root, (node) => {
    let list: GoNode | undefined;
    if (CASES.has(node.type)) list = node;
    else if (FUNCTIONS.has(node.type) && !fieldOf(node, 'result')) list = fieldOf(node, 'body');
    const statements = list ? namedChildren(list).filter(isStatement) : [];
    const last = statements.at(-1);
    if (last && list && isMultiline(source, list)) found.push(last);
  });
  return found;
}

/** Where each idiom could go: `any` types, `i++` steps, loops and `x := v` declarations. */
interface Sites {
  anys: GoNode[];
  steps: GoNode[];
  loops: GoNode[];
  declarations: GoNode[];
}

function sitesOf(ctx: GoContext): Sites {
  const { source } = ctx;
  const sites: Sites = { anys: [], steps: [], loops: [], declarations: [] };
  walk(ctx.root, (node) => {
    const name = node.type === 'type_identifier' ? textOf(source, node) : '';
    if (name === 'any' && !ctx.analysis.variableAt.has(node)) sites.anys.push(node);
    if (node.type === 'inc_statement' || node.type === 'dec_statement') sites.steps.push(node);
    if (node.type === 'for_statement') sites.loops.push(node);
    if (node.type === 'short_var_declaration' && isStatement(node)) sites.declarations.push(node);
  });
  return sites;
}

/** `any` as `interface{}`, where `any` is Go's own. */
function spellAnys(ctx: GoContext, claims: Claims, anys: readonly GoNode[]): number {
  if (!isPredeclared(ctx, 'any')) return 0;
  let changes = 0;
  for (const node of anys) {
    if (!ctx.rng.chance(ctx.tuning.oldIdioms.any) || !mayResize(ctx, node)) continue;
    if (!claims.take(node.start, node.end)) continue;
    ctx.edits.replace(node.start, node.end, 'interface{}');
    changes++;
  }
  return changes;
}

/** Each loop over `range` of a constant as a three-part loop. */
function countLoops(ctx: GoContext, claims: Claims, loops: readonly GoNode[]): number {
  let changes = 0;
  for (const loop of loops) {
    const clause = loop.children.find((child) => child.type === 'range_clause');
    if (!clause || !mayResize(ctx, clause) || !ctx.rng.chance(ctx.tuning.oldIdioms.countedLoop))
      continue;
    const text = countedLoop(ctx, loop, clause);
    if (text === undefined || !claims.take(clause.start, clause.end)) continue;
    ctx.edits.replace(clause.start, clause.end, text);
    changes++;
  }
  return changes;
}

/** Each statement the draws pick, as `make` writes it out, where nothing else claimed it. */
function rewrite(
  ctx: GoContext,
  claims: Claims,
  statements: readonly GoNode[],
  odds: number,
  make: (ctx: GoContext, statement: GoNode) => string | undefined,
): number {
  let changes = 0;
  for (const statement of statements) {
    if (!mayResize(ctx, statement) || !ctx.rng.chance(odds)) continue;
    const text = make(ctx, statement);
    if (text === undefined || !claims.take(statement.start, statement.end)) continue;
    ctx.edits.replace(statement.start, statement.end, text);
    changes++;
  }
  return changes;
}

/** A `break` after a case's last statement, and a `return` after a function's. */
function spellEnds(ctx: GoContext, claims: Claims): number {
  const { source } = ctx;
  const odds = ctx.tuning.oldIdioms;
  let changes = 0;
  for (const last of lastStatements(source, ctx.root)) {
    const inCase = last.parent !== undefined && CASES.has(last.parent.type);
    if (!endsNormally(source, last) || !standsAlone(source, last)) continue;
    if (!mayResize(ctx, last) || !ctx.rng.chance(inCase ? odds.caseBreak : odds.finalReturn))
      continue;
    if (!claims.take(last.end, last.end)) continue;
    if (ctx.edits.statementAfter(last, inCase ? 'break' : 'return')) changes++;
  }
  return changes;
}

export const oldIdioms: GoTransform = {
  id: 'old-idioms',
  movesLines: true,
  run(ctx) {
    const odds = ctx.tuning.oldIdioms;
    const claims = new Claims();
    const sites = sitesOf(ctx);
    let changes = spellAnys(ctx, claims, sites.anys);
    changes += countLoops(ctx, claims, sites.loops);
    changes += rewrite(ctx, claims, sites.steps, odds.step, longStep);
    changes += rewrite(ctx, claims, sites.declarations, odds.typed, typedDeclaration);
    changes += spellEnds(ctx, claims);
    return changes;
  },
};
