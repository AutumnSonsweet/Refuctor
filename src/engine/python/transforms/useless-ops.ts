/**
 * Operations that do nothing, as the JavaScript transform writes them: `x = x * 1` after a local
 * that only holds numbers is written, and statements wrapped in checks on a parameter whose
 * branches are the same: `if p is not None:` with the statement under it, and again under `else:`.
 */
import type { Rng } from '../../random.ts';
import { indentAt } from '../lines.ts';
import type { Variable } from '../scopes.ts';
import { isDocstring, type PyNode, textOf, walk } from '../tree.ts';
import { blockOf, functionOf, standsAlone, unitOf, writeStatement } from './blocks.ts';
import { isBuiltin, numericLocals, scopeOf, staysBound } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/** Ways to write a number back to itself that keep it exactly as it was, -0.0 and NaN included. */
const IDENTITIES: ((x: string) => string)[] = [
  (x) => `${x} = ${x} * 1`,
  (x) => `${x} = ${x} - 0`,
  (x) => `${x} = +${x}`,
  (x) => `${x} *= 1`,
  (x) => `${x} -= 0`,
];

/** Checks that a parameter is not None, three ways of saying the same thing. */
function noneChecks(ctx: PyContext): ((p: string) => string)[] {
  const checks = [(p: string) => `${p} is not None`, (p: string) => `not ${p} is None`];
  if (isBuiltin(ctx, 'type')) checks.push((p) => `type(${p}) is not type(None)`);
  return checks;
}

const MAX_GUARDED_LENGTH = 200;

/** The parameters of the statement's own function that it reads, which nothing ever unbinds. */
function paramsReadBy(ctx: PyContext, statement: PyNode): string[] {
  const fn = functionOf(statement);
  const scope = fn && scopeOf(ctx, fn);
  if (!scope) return [];
  // Each parameter as the statement spells it.
  const read = new Map<Variable, string>();
  walk(statement, (node) => {
    const variable = node.type === 'identifier' ? ctx.analysis.variableAt.get(node) : undefined;
    if (variable?.scope !== scope || read.has(variable) || !staysBound(variable)) return;
    read.set(variable, textOf(ctx.source, node));
  });
  return [...read.values()];
}

/** The statement under `depth` checks, the same statement in every branch. */
function guarded(ctx: PyContext, statement: PyNode, param: string, rng: Rng): string {
  const text = textOf(ctx.source, statement);
  const unit = unitOf(ctx.source, blockOf(statement) as PyNode);
  const checks = rng.shuffle(noneChecks(ctx)).slice(0, 1 + rng.int(3));
  let lines = [text];
  for (const check of checks) {
    const inner = lines.map((line) => `${unit}${line}`);
    lines = [`if ${check(param)}:`, ...inner, 'else:', ...inner];
  }
  const indent = indentAt(ctx.source, statement.start);
  return lines.map((line, i) => (i === 0 ? line : `${indent}${line}`)).join('\n');
}

export const uselessOps: PyTransform = {
  id: 'useless-ops',
  run(ctx) {
    const { source, root, rng, edits } = ctx;
    const odds = ctx.tuning.uselessOps;
    let changes = 0;

    const written = new Set<PyNode>();
    for (const variable of numericLocals(ctx)) {
      let added = 0;
      for (const { node } of variable.bindings) {
        const statement = writeStatement(node);
        if (!statement || added >= odds.most || !rng.chance(odds.identity)) continue;
        edits.statementAfter(statement, rng.pick(IDENTITIES)(textOf(source, node)));
        written.add(statement);
        added++;
        changes++;
      }
    }

    const candidates: { statement: PyNode; param: string }[] = [];
    walk(root, (node) => {
      if (node.type !== 'expression_statement' && node.type !== 'return_statement') return;
      if (written.has(node) || !blockOf(node) || isDocstring(source, node)) return;
      if (textOf(source, node).length > MAX_GUARDED_LENGTH) return;
      if (!standsAlone(source, edits, node)) return;
      const params = paramsReadBy(ctx, node);
      if (params.length > 0) candidates.push({ statement: node, param: rng.pick(params) });
    });
    for (const { statement, param } of candidates) {
      if (!rng.chance(odds.guard)) continue;
      edits.replace(statement.start, statement.end, guarded(ctx, statement, param, rng));
      changes++;
    }
    return changes;
  },
};
