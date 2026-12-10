/**
 * The global bag, as the JavaScript transform fills it: parameters and locals move into the
 * module's bag, `G["total"]`, `G["items"]`, so nothing says where a value comes from.
 *
 * Each function saves the fields it uses on entry and puts them back in a `finally`, so a nested
 * call, recursion included, never sees or clobbers its caller's values. That is exact for code
 * that runs one call to completion before its caller resumes, and each thread has a bag of its
 * own (`bag.ts`), so calls in other threads never meet: coroutines, generators and variables
 * other scopes see, closures' included, stay as they were.
 *
 * Where a local used to be released when the function ended, the bag lets go of it in the
 * `finally`, a moment earlier, and at once where an exception's traceback would have kept it. So
 * only values nobody can see go are moved: arguments, which the parameter still holds, and
 * numbers, strings, bools and None. A local that is not a parameter must be given its value at
 * the top level of the body before anything reads it, so no read finds the bag's stale value
 * where the local would have been unbound.
 */
import { shareOf } from '../../growth.ts';
import { fillSnake } from '../../identifiers.ts';
import { indentAt } from '../lines.ts';
import type { Scope, Variable } from '../scopes.ts';
import { fieldOf, hasToken, type PyNode, textOf, walk } from '../tree.ts';
import { bagFor } from './bag.ts';
import { isThin, ownStatements, Shifts, unitOf } from './blocks.ts';
import { bindsPlainly, isPrivateLocal, numericLocals, scopeOf } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/** Containers of a function that run its body at once, as a class body or a comprehension does. */
const NESTED = new Set(['function_definition', 'lambda', 'class_definition']);

/** Whether the function's own body yields, which makes it a generator. */
function yieldsItself(fn: PyNode): boolean {
  let found = false;
  const visit = (node: PyNode) => {
    if (found || (node !== fn && NESTED.has(node.type))) return;
    if (node.type === 'yield') found = true;
    else for (const child of node.children) visit(child);
  };
  visit(fn);
  return found;
}

/**
 * Plain synchronous functions with a body of its own lines after the docstring and more in it
 * than a return: no generators, coroutines, or decorators that might mind.
 */
function owners(ctx: PyContext): PyNode[] {
  const found: PyNode[] = [];
  walk(ctx.root, (node) => {
    if (node.type !== 'function_definition' || hasToken(node, 'async')) return;
    if (node.parent?.type === 'decorated_definition' || yieldsItself(node)) return;
    const [first] = ownStatements(ctx.source, node);
    if (!first || !ctx.edits.startsLine(first) || isThin(ctx.source, node)) return;
    found.push(node);
  });
  return found;
}

/** The statement a plain assignment to the identifier stands in, `x = ...`. */
function assignmentStatement(identifier: PyNode): PyNode | undefined {
  const assignment = identifier.parent;
  const statement = assignment?.parent;
  return assignment?.type === 'assignment' && fieldOf(assignment, 'left') === identifier
    ? statement
    : undefined;
}

/**
 * Whether every read finds the variable bound: a parameter, or a local whose first binding is a
 * statement at the top of the body that nothing before its end reads it in.
 */
function boundBeforeRead(variable: Variable, body: PyNode): boolean {
  if (variable.bindings.some(({ kind }) => kind === 'parameter')) return true;
  const first = variable.bindings[0]?.node;
  const statement = first && assignmentStatement(first);
  if (!statement || statement.parent !== body) return false;
  return variable.occurrences.every((node) => node === first || node.start >= statement.end);
}

/** The quotes of the strings an occurrence stands in, as an f-string's field. */
function enclosingQuotes(source: string, node: PyNode): Set<string> {
  const quotes = new Set<string>();
  for (let at = node.parent; at; at = at.parent) {
    if (at.type !== 'string') continue;
    const quote = /^[A-Za-z]*(["'])/.exec(textOf(source, at))?.[1];
    if (quote) quotes.add(quote);
  }
  return quotes;
}

/**
 * The quote a field of the variable can be written with everywhere it occurs: inside an
 * f-string, Python before 3.12 does not let it use the f-string's own.
 */
function quoteFor(source: string, variable: Variable): string | undefined {
  const used = new Set<string>();
  for (const node of variable.occurrences) {
    for (const quote of enclosingQuotes(source, node)) used.add(quote);
  }
  return ['"', "'"].find((quote) => !used.has(quote));
}

/** One function's move into the bag. */
interface Plan {
  readonly fn: PyNode;
  readonly scope: Scope;
  readonly moved: { variable: Variable; quote: string; save: string }[];
}

/** Names for a local that keeps a variable's value, to put it back: old_total, _total… */
function saveNames(ctx: PyContext, key: string): string[] {
  return ctx.pools.names.saved.map((pattern) => fillSnake(pattern, key));
}

/** Picks the variables of one function that go into the bag, and names their saved values. */
function choose(ctx: PyContext, fn: PyNode, numbers: Set<Variable>): Plan | undefined {
  const scope = scopeOf(ctx, fn);
  const body = fieldOf(fn, 'body');
  if (!scope || !body) return undefined;
  const moved: Plan['moved'] = [];
  for (const variable of scope.variables.values()) {
    if (!ctx.rng.chance(ctx.tuning.globalBag.variable) || variable.fixed) continue;
    if (!isPrivateLocal(ctx, variable) || !bindsPlainly(ctx, variable, numbers)) continue;
    if (!boundBeforeRead(variable, body)) continue;
    const quote = quoteFor(ctx.source, variable);
    const save = saveNames(ctx, variable.name).find((name) => ctx.book.take(scope, name));
    if (quote && save) moved.push({ variable, quote, save });
  }
  return moved.length ? { fn, scope, moved } : undefined;
}

/** Writes one function's move: every use a field, the saves first and the restores last. */
function moveIntoBag(ctx: PyContext, plan: Plan, bag: string, shifts: Shifts): void {
  const { source, edits } = ctx;
  const body = fieldOf(plan.fn, 'body') as PyNode;
  const [first] = ownStatements(source, plan.fn) as [PyNode];
  const unit = unitOf(source, body);
  // The indentation of the body's own lines once every shift, this function's last, is made.
  const deeper = shifts.indent(indentAt(source, first.start), first.start);
  const level = deeper.slice(0, deeper.length - unit.length);
  const field = (name: string, quote = '"') => `${bag}[${quote}${name}${quote}]`;

  for (const { variable, quote } of plan.moved) {
    const parameter = variable.bindings.find(({ kind }) => kind === 'parameter')?.node;
    for (const node of variable.occurrences) {
      if (node !== parameter) edits.replace(node.start, node.end, field(variable.name, quote));
    }
  }
  const saves = plan.moved.map(({ variable, save }) => `${save} = ${bag}.get("${variable.name}")`);
  const entries = plan.moved
    .filter(({ variable }) => variable.bindings.some(({ kind }) => kind === 'parameter'))
    .map(({ variable }) => `${unit}${field(variable.name)} = ${variable.name}`);
  const opening = [...saves, 'try:', ...entries].map((line) => `${line}\n${level}`).join('');
  edits.insert(first.start, opening);
  const restores = plan.moved.map(({ variable, save }) => `${field(variable.name)} = ${save}`);
  const closing = ['finally:', ...restores.map((line) => `${unit}${line}`)];
  const end = source.indexOf('\n', body.end);
  edits.insert(
    end === -1 ? source.length : end,
    closing.map((line) => `\n${level}${line}`).join(''),
  );
}

export const globalBag: PyTransform = {
  id: 'global-bag',
  run(ctx) {
    const numbers = numericLocals(ctx);
    const chance = ctx.tuning.globalBag.function * shareOf(ctx.source.length, 0.4);
    const plans: Plan[] = [];
    // Inner functions first, so a body's closing lines go in before those of a body around it.
    for (const fn of owners(ctx).reverse()) {
      if (!ctx.rng.chance(chance)) continue;
      const plan = choose(ctx, fn, numbers);
      if (plan) plans.push(plan);
    }
    const bag = plans.length ? bagFor(ctx) : undefined;
    if (!bag) return 0;
    const shifts = new Shifts(ctx.source, ctx.root);
    for (const { fn } of plans) {
      const body = fieldOf(fn, 'body') as PyNode;
      const [first] = ownStatements(ctx.source, fn) as [PyNode];
      shifts.add(body, first.start, body.end);
    }
    for (const plan of plans) moveIntoBag(ctx, plan, bag, shifts);
    shifts.apply(ctx.edits);
    return plans.reduce((changes, plan) => changes + plan.moved.length, 0);
  },
};
