/**
 * Arrow code, as the JavaScript transform writes it: an early return grows an else that holds
 * the rest of its block, `if a and b:` becomes an if inside an if, and `return a if c else b` or
 * `x = a if c else b` becomes an if/else, so every function gets deeper. Python has no block
 * scope, so moving statements into an else changes nothing but their indentation.
 *
 * Everything is decided first and written last: a statement may sit in a stretch that another
 * change moves deeper, and the lines this transform writes take that depth from the shifts.
 */
import type { Rng } from '../../random.ts';
import { indentAt } from '../lines.ts';
import { fieldOf, namedChildren, type PyNode, statementsOf, textOf, walk } from '../tree.ts';
import { alwaysExits, blockOf, functionOf, Shifts, standsAlone, unitOf } from './blocks.ts';
import type { PyContext, PyTransform } from './types.ts';

/** CPython refuses more than 100 levels of indentation; nesting stops well short of that. */
const MAX_DEPTH = 60;

/** A line to write once every shift is known. */
type Pending = () => void;

function depthOf(node: PyNode): number {
  let depth = 0;
  for (let at = node.parent; at; at = at.parent) if (at.type === 'block') depth++;
  return depth;
}

/** An if with no elif or else whose body always leaves the block. */
function isGuard(statement: PyNode): boolean {
  const body = fieldOf(statement, 'consequence');
  return (
    statement.type === 'if_statement' &&
    !statement.children.some((child) => child.field === 'alternative') &&
    body !== undefined &&
    alwaysExits(body)
  );
}

/**
 * Every guard of a block but the last statement gets an else holding the statements after it,
 * so each guard adds a level. Returns the guards it nested.
 */
function nestGuards(ctx: PyContext, block: PyNode, shifts: Shifts, pending: Pending[]): PyNode[] {
  const statements = statementsOf(block);
  const nested: PyNode[] = [];
  const room = MAX_DEPTH - depthOf(block);
  for (const [i, guard] of statements.entries()) {
    const rest = statements.slice(i + 1);
    const last = rest.at(-1);
    if (!last || !isGuard(guard) || nested.length >= room) continue;
    shifts.add(block, (rest[0] as PyNode).start, last.end);
    nested.push(guard);
    pending.push(() => {
      const indent = shifts.indent(indentAt(ctx.source, guard.start), guard.start);
      ctx.edits.insert(guard.end, `\n${indent}else:`);
    });
  }
  return nested;
}

/** The operands of `a and b and c`, left to right. */
function andOperands(condition: PyNode): PyNode[] {
  const operator = fieldOf(condition, 'operator');
  const left = fieldOf(condition, 'left');
  const right = fieldOf(condition, 'right');
  if (condition.type !== 'boolean_operator' || operator?.type !== 'and' || !left || !right) {
    return [condition];
  }
  return [...andOperands(left), right];
}

/**
 * `if a and b:` becomes `if a:` with `if b:` inside it. Without an elif or else this is the same:
 * `and` tests each operand once, in order, as the nested ifs do.
 */
function splitCondition(ctx: PyContext, statement: PyNode, shifts: Shifts, pending: Pending[]) {
  const condition = fieldOf(statement, 'condition');
  const body = fieldOf(statement, 'consequence');
  if (!condition || !body || statement.children.some((c) => c.field === 'alternative')) return 0;
  if (textOf(ctx.source, condition).includes('\n')) return 0;
  const [first, ...more] = andOperands(condition);
  if (!first || more.length === 0 || depthOf(statement) + more.length > MAX_DEPTH) return 0;
  const colon = statement.children.find((c) => !c.named && c.type === ':' && c.end <= body.start);
  if (!colon) return 0;
  const ownLines = ctx.edits.startsLine(body);
  const outer = blockOf(statement);
  const unit = ownLines || !outer ? unitOf(ctx.source, body) : unitOf(ctx.source, outer);
  if (ownLines) shifts.add(body, body.start, body.end, more.length);
  ctx.edits.replace(condition.start, condition.end, textOf(ctx.source, first));
  pending.push(() => {
    const indent = shifts.indent(indentAt(ctx.source, statement.start), statement.start);
    const headers = more.map((operand, k) => {
      return `\n${indent}${unit.repeat(k + 1)}if ${textOf(ctx.source, operand)}:`;
    });
    ctx.edits.insert(colon.end, headers.join(''));
  });
  return more.length;
}

/** `return a if c else b`, or `x = a if c else b` with a plain name, as its parts. */
function ternaryOf(source: string, statement: PyNode) {
  let value: PyNode | undefined;
  let lead: string;
  if (statement.type === 'return_statement') {
    value = namedChildren(statement)[0];
    lead = 'return ';
  } else {
    const [assignment, ...others] = namedChildren(statement);
    const left = assignment && fieldOf(assignment, 'left');
    if (assignment?.type !== 'assignment' || others.length || left?.type !== 'identifier') return;
    if (fieldOf(assignment, 'type')) return;
    value = fieldOf(assignment, 'right');
    lead = `${textOf(source, left)} = `;
  }
  if (value?.type !== 'conditional_expression') return;
  const [then, test, otherwise] = namedChildren(value);
  if (!then || !test || !otherwise) return;
  return { lead, then, test, otherwise };
}

/** The statement as an if/else. The test is evaluated first, then one branch, as before. */
function unfoldTernary(ctx: PyContext, statement: PyNode, shifts: Shifts, rng: Rng): Pending[] {
  const { source } = ctx;
  if (!functionOf(statement) || !standsAlone(source, ctx.edits, statement)) return [];
  const parts = ternaryOf(source, statement);
  const block = blockOf(statement);
  if (!parts || !block || !rng.chance(ctx.tuning.arrowCode.ternary)) return [];
  return [
    () => {
      const indent = shifts.indent(indentAt(source, statement.start), statement.start);
      const unit = unitOf(source, block);
      const text = (node: PyNode) => textOf(source, node);
      const lines = [
        `if ${text(parts.test)}:`,
        `${indent}${unit}${parts.lead}${text(parts.then)}`,
        `${indent}else:`,
        `${indent}${unit}${parts.lead}${text(parts.otherwise)}`,
      ];
      ctx.edits.replace(statement.start, statement.end, lines.join('\n'));
    },
  ];
}

export const arrowCode: PyTransform = {
  id: 'arrow-code',
  run(ctx) {
    const { source, root, rng } = ctx;
    const shifts = new Shifts(source, root);
    const pending: Pending[] = [];
    const guards = new Set<PyNode>();
    const blocks: PyNode[] = [];
    const ifs: PyNode[] = [];
    const statements: PyNode[] = [];
    walk(root, (node) => {
      if (node.type === 'block' && functionOf(node)) blocks.push(node);
      if (node.type === 'if_statement' && functionOf(node)) ifs.push(node);
      if (node.type === 'return_statement' || node.type === 'expression_statement') {
        statements.push(node);
      }
    });
    let changes = 0;
    for (const block of blocks) {
      for (const guard of nestGuards(ctx, block, shifts, pending)) {
        guards.add(guard);
        changes++;
      }
    }
    // A guard's else belongs to the whole test, so a guard keeps its test in one piece.
    for (const statement of ifs) {
      if (!guards.has(statement) && rng.chance(ctx.tuning.arrowCode.splitIf)) {
        changes += splitCondition(ctx, statement, shifts, pending);
      }
    }
    for (const statement of statements) {
      const unfold = unfoldTernary(ctx, statement, shifts, rng);
      pending.push(...unfold);
      changes += unfold.length;
    }
    for (const write of pending) write();
    shifts.apply(ctx.edits);
    return changes;
  },
};
