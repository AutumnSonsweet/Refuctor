import type { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { renameBinding } from '../names.ts';
import { OUTSIDE_DECORATORS, TypeUses } from '../typescript.ts';
import { spelled } from './shared/functions.ts';
import { undefinedIn } from './shared/nodes.ts';
import { numericBindings } from './shared/numeric.ts';
import { rulesFor } from './shared/scope-rules.ts';
import type { Transform, TransformContext } from './types.ts';

/** A `let` or `const` statement declaring one plain name, at the top level of a block. */
interface Slot {
  statement: NodePath<t.VariableDeclaration>;
  binding: Binding;
  /** Index of the last statement of the block that uses the variable. */
  last: number;
}

/** The index of the block's statement that contains the path, or -1. */
function statementIndex(path: NodePath, block: NodePath<t.BlockStatement>): number {
  const top = path.find((p) => p.parentPath?.node === block.node);
  return top && typeof top.key === 'number' ? top.key : -1;
}

/**
 * The variable declared by the block's statement at `index`, if every use of it comes in a later
 * statement of the block, outside any nested function, and a `const` is never assigned (that
 * throws, and must keep throwing).
 */
function slotAt(
  block: NodePath<t.BlockStatement>,
  statements: readonly NodePath<t.Statement>[],
  index: number,
): Slot | undefined {
  const statement = statements[index];
  if (!statement?.isVariableDeclaration() || statement.node.kind === 'var') return undefined;
  if (statement.node.declarations.length !== 1) return undefined;
  const id = (statement.node.declarations[0] as t.VariableDeclarator).id;
  if (!t.isIdentifier(id)) return undefined;
  const binding = block.scope.getBinding(id.name);
  if (!binding || binding.identifier !== id) return undefined;
  if (statement.node.kind === 'const' && binding.constantViolations.length > 0) return undefined;
  const fn = block.getFunctionParent()?.node;
  let last = index;
  for (const use of [...binding.referencePaths, ...binding.constantViolations]) {
    if (use.getFunctionParent()?.node !== fn) return undefined;
    const at = statementIndex(use, block);
    // A use in its own declaration or before it is a temporal dead zone error.
    if (at <= index) return undefined;
    last = Math.max(last, at);
  }
  return { statement, binding, last };
}

function declaratorOf(slot: Slot): t.VariableDeclarator {
  return slot.statement.node.declarations[0] as t.VariableDeclarator;
}

/**
 * The names a block's statements spell from some statement on, read once for the block, so the
 * question costs the same however long the block is. Statements drop out as the scan passes them,
 * each with the names it spelled when read: a statement a reuse changes is always passed before
 * the next question, which keeps the counts right.
 */
class SpelledFrom {
  private readonly sets: Set<string>[];
  private readonly counts = new Map<string, number>();
  private start = 0;

  constructor(statements: readonly t.Statement[]) {
    this.sets = statements.map((statement) => spelled(statement));
    for (const set of this.sets)
      for (const name of set) this.counts.set(name, (this.counts.get(name) ?? 0) + 1);
  }

  /** Whether a statement from `index` on spells the name. Each index is at least the last one. */
  has(index: number, name: string): boolean {
    for (; this.start < index; this.start++)
      for (const passed of this.sets[this.start] ?? [])
        this.counts.set(passed, (this.counts.get(passed) ?? 0) - 1);
    return (this.counts.get(name) ?? 0) > 0;
  }
}

/**
 * Whether TypeScript gives a variable the type `number` and no narrower one: a `let`, or a
 * `const` computed by arithmetic or a call. `const n = 1` has the type `1`, which a `let` widens.
 */
function typedAsNumber(slot: Slot): boolean {
  const init = declaratorOf(slot).init;
  if (slot.statement.node.kind === 'let') return true;
  return (
    t.isBinaryExpression(init) ||
    t.isCallExpression(init) ||
    (t.isUnaryExpression(init) && !t.isNumericLiteral(init.argument))
  );
}

/**
 * Whether TypeScript lets `next` move into `open`: the variable keeps its first type, so both
 * must say the same type, or neither says one and both only hold numbers. `next` must start with
 * a value, as `undefined` may not fit that type, and its name must be one TypeScript lets change.
 */
function sameType(open: Slot, next: Slot, numbers: Set<Binding>, ctx: TransformContext): boolean {
  if (!declaratorOf(next).init || !rulesFor(ctx).mayRename(next.binding)) return false;
  const kept = (declaratorOf(open).id as t.Identifier).typeAnnotation;
  const moved = (declaratorOf(next).id as t.Identifier).typeAnnotation;
  if (kept || moved) return Boolean(kept && moved && t.isNodesEquivalent(kept, moved));
  return [open, next].every((slot) => numbers.has(slot.binding) && typedAsNumber(slot));
}

/**
 * Variable reuse: once a variable is no longer needed, the next one moves into it. The same
 * `temp` holds a price first and an index later.
 *
 * Only straight-line code at one block level: the first variable's last use comes before the
 * second's declaration, neither is seen by a nested function, and the first name does not occur
 * from the second declaration on, so nothing there can mean something else by it. TypeScript
 * also wants both variables to have the same type.
 */
export const reuseVariables: Transform = {
  id: 'reuse-variables',
  run(ctx) {
    const { program } = ctx;
    const blocks: NodePath<t.BlockStatement>[] = [];
    program.traverse({
      ...OUTSIDE_DECORATORS,
      BlockStatement(path) {
        if (path.getFunctionParent()) blocks.push(path);
      },
    });
    const numbers = ctx.typed ? numericBindings(program) : new Set<Binding>();
    let changes = 0;
    for (const block of blocks) changes += reuseIn(block, numbers, ctx);
    return changes;
  },
};

/** Reuses variables in one block, and says how many moved. */
function reuseIn(
  block: NodePath<t.BlockStatement>,
  numbers: Set<Binding>,
  ctx: TransformContext,
): number {
  // Reuses replace statements one for one, so the paths stay where they are.
  const statements = block.get('body');
  const later = new SpelledFrom(block.node.body);
  let open: Slot | undefined;
  let changes = 0;
  for (let i = 0; i < block.node.body.length; i++) {
    if (open && i <= open.last) continue;
    const next = slotAt(block, statements, i);
    if (!next) continue;
    if (!open || !mayMove(open, next, i, later, numbers, ctx)) {
      open = next;
      continue;
    }
    moveInto(open, next, block, ctx);
    open = { ...open, last: next.last };
    changes++;
  }
  return changes;
}

/**
 * Whether `next`, declared at statement `i`, moves into `open`: its name is not spelt from there
 * on, TypeScript lets it, and the roll says so, drawn last.
 */
function mayMove(
  open: Slot,
  next: Slot,
  i: number,
  later: SpelledFrom,
  numbers: Set<Binding>,
  ctx: TransformContext,
): boolean {
  const keep = open.binding.identifier.name;
  return (
    !later.has(i, keep) &&
    (!ctx.typed || sameType(open, next, numbers, ctx)) &&
    ctx.rng.chance(ctx.tuning.reuseVariables)
  );
}

/** `let keep = …; … const next = v;` becomes `let keep = …; … keep = v;`. */
function moveInto(
  open: Slot,
  next: Slot,
  block: NodePath<t.BlockStatement>,
  ctx: TransformContext,
): void {
  const keep = open.binding.identifier.name;
  // { next } becomes { next: keep }. The scope now lists keep's binding as next's, which only
  // the loop in reuseIn reads, and it looks up new declarations only.
  renameBinding(next.binding, keep, ctx.typed ? new TypeUses(next.binding.scope.path) : undefined);
  const declarator = declaratorOf(next);
  const value = declarator.init ?? undefinedIn(block.scope);
  next.statement.replaceWith(
    t.expressionStatement(t.assignmentExpression('=', t.identifier(keep), value)),
  );
  open.statement.node.kind = 'let';
}
