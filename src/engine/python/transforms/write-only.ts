/**
 * Side effects nobody reads, as the JavaScript transform writes them: functions count their calls,
 * keep the last value of a local or set a flag in the global bag, `G["total.last_sum"] = sum`.
 * Nothing reads them, but proving that takes a search of every file, so nobody dares delete them.
 *
 * The keys have a dot, which no variable name has, so they never meet the bag's variables. A
 * write reads a local right after a plain assignment at the top of the function's body gave it a
 * number, a string, a bool or None: the bag keeps what it holds alive, which nobody notices of
 * those, while a file or a generator kept open would run its cleanup late.
 */
import { shareOf } from '../../growth.ts';
import { snakeCase } from '../../identifiers.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, statementsOf, textOf, walk } from '../tree.ts';
import { bagFor } from './bag.ts';
import { firstInBody, isThin, ownStatements } from './blocks.ts';
import { isPlainValue, numericLocals } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/**
 * The name a plain `name = value` statement assigns, when the value is one the bag may keep:
 * a number, a string, a bool or None.
 */
function plainlyAssigned(
  ctx: PyContext,
  statement: PyNode,
  numbers: Set<Variable>,
): string | undefined {
  const [assignment, ...rest] = namedChildren(statement);
  if (statement.type !== 'expression_statement' || assignment?.type !== 'assignment' || rest.length)
    return undefined;
  const left = fieldOf(assignment, 'left');
  const right = fieldOf(assignment, 'right');
  if (left?.type !== 'identifier' || !right || !isPlainValue(ctx, right, numbers)) return undefined;
  return textOf(ctx.source, left);
}

export const writeOnly: PyTransform = {
  id: 'write-only',
  run(ctx) {
    const { source, rng, edits } = ctx;
    const functions: PyNode[] = [];
    walk(ctx.root, (node) => {
      if (node.type !== 'function_definition' || isThin(source, node)) return;
      // tree-sitter misreads `def f() -> int: G["k"] = 1`, so bodies on the header line stay.
      const [first] = statementsOf(fieldOf(node, 'body') as PyNode);
      if (first && edits.startsLine(first)) functions.push(node);
    });
    const numbers = numericLocals(ctx);
    const odds = ctx.tuning.writeOnly;
    const scale = shareOf(source.length, 0.1);
    // The pools' names are camelCase, the keys snake_case like the locals: callCount, call_count.
    const counters = ctx.pools.names.counters.map(snakeCase);
    const marks = ctx.pools.names.marks.map(snakeCase);
    let changes = 0;
    for (const fn of functions.reverse()) {
      if (!rng.chance(odds.function * scale)) continue;
      const statements = ownStatements(source, fn);
      const kept: { after: PyNode; name: string }[] = [];
      for (const statement of [...statements].reverse()) {
        if (!rng.chance(odds.last)) continue;
        const name = plainlyAssigned(ctx, statement, numbers);
        if (name) kept.push({ after: statement, name });
      }
      const last = statements.at(-1);
      const mark = last?.type === 'return_statement' && rng.chance(odds.mark) && rng.pick(marks);
      const counter = rng.chance(odds.counter) && rng.pick(counters);
      if (kept.length === 0 && !mark && !counter) continue;

      const bag = bagFor(ctx);
      if (!bag) return changes;
      const owner = textOf(source, fieldOf(fn, 'name') as PyNode);
      const key = (name: string) => `"${owner}.${name}"`;
      for (const { after, name } of kept) {
        edits.statementAfter(after, `${bag}[${key(`last_${name}`)}] = ${name}`);
      }
      if (mark) edits.statementBefore(last as PyNode, `${bag}[${key(mark)}] = True`);
      if (counter) {
        const count = key(counter);
        firstInBody(source, edits, fn, `${bag}[${count}] = ${bag}.get(${count}, 0) + 1`);
      }
      changes += kept.length + (mark ? 1 : 0) + (counter ? 1 : 0);
    }
    return changes;
  },
};
