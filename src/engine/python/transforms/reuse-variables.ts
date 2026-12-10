/**
 * Variable reuse: once a local is done with, the next one moves into it, so the same `total`
 * holds a sum first and a label later.
 *
 * Only straight-line code at one block level of a function: the first local is bound by
 * `total = ...` and used up to some statement of the block, and the second is bound by
 * `label = ...` at a later statement of the same block and used only from there on, so neither
 * is read where the other is meant. Both are private locals that no string names, given only
 * numbers, strings, bools or None by plain `=`: one name now lets go of the first value sooner
 * and, in a loop, of the second, and values like these have no finalizer to notice.
 */
import type { Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, statementsOf, walk } from '../tree.ts';
import { bindsPlainly, isPrivateLocal, numericLocals } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/** A local bound first by one of a block's statements and used up to a later one. */
interface Slot {
  readonly variable: Variable;
  /** Index of the last statement of the block that uses it. */
  readonly last: number;
}

/** The index of the block's statement that holds the node, or -1 if none does. */
function indexIn(block: PyNode, statements: readonly PyNode[], node: PyNode): number {
  let at: PyNode | undefined = node;
  while (at && at.parent !== block) at = at.parent;
  return at ? statements.indexOf(at) : -1;
}

/** The name a statement binds if it is `name = value` and nothing else, no annotation. */
function plainTarget(statement: PyNode): PyNode | undefined {
  const [assignment, ...rest] = namedChildren(statement);
  if (statement.type !== 'expression_statement' || assignment?.type !== 'assignment') return;
  const left = fieldOf(assignment, 'left');
  const right = fieldOf(assignment, 'right');
  if (rest.length || fieldOf(assignment, 'type') || !right || right.type === 'assignment') return;
  return left?.type === 'identifier' ? left : undefined;
}

/**
 * The local the block's statement at `index` binds first, if every other use of it comes in a
 * later statement of the block, which reads it only once it is bound.
 */
function slotAt(
  ctx: PyContext,
  block: PyNode,
  statements: readonly PyNode[],
  index: number,
  numbers: Set<Variable>,
): Slot | undefined {
  const target = plainTarget(statements[index] as PyNode);
  const variable = target && ctx.analysis.variableAt.get(target);
  if (!variable || variable.fixed || !isPrivateLocal(ctx, variable)) return;
  if (variable.bindings.some(({ kind }) => kind !== 'assignment')) return;
  if (!bindsPlainly(ctx, variable, numbers)) return;
  let last = index;
  for (const node of variable.occurrences) {
    if (node === target) continue;
    const at = indexIn(block, statements, node);
    if (at <= index) return;
    last = Math.max(last, at);
  }
  return { variable, last };
}

export const reuseVariables: PyTransform = {
  id: 'reuse-variables',
  run(ctx) {
    const blocks: PyNode[] = [];
    walk(ctx.root, (node) => {
      if (node.type === 'block') blocks.push(node);
    });
    const numbers = numericLocals(ctx);
    let changes = 0;
    for (const block of blocks) {
      const statements = statementsOf(block);
      let open: Slot | undefined;
      for (let i = 0; i < statements.length; i++) {
        if (open && i <= open.last) continue;
        const next = slotAt(ctx, block, statements, i, numbers);
        if (!next) continue;
        if (!open || !ctx.rng.chance(ctx.tuning.reuseVariables)) {
          open = next;
          continue;
        }
        const keep = open.variable.name;
        for (const node of next.variable.occurrences) ctx.edits.replace(node.start, node.end, keep);
        open = { ...open, last: next.last };
        changes++;
      }
    }
    return changes;
  },
};
