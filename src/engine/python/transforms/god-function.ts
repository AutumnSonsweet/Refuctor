/**
 * The do-everything function: several module-level functions move into one,
 * `do_all(mode, a, b, c, flag)`, as branches of an if chain picked by a number. The originals
 * stay behind as one-line calls into it, so imports and every other use keep working, and some
 * callers call do_all directly with a magic number, None for the positions their job ignores,
 * and flags nobody reads.
 *
 * Each body keeps what its names mean: do_all sits among the functions at the top of the module,
 * parameters become do_all's positions, and the bodies' own locals stay apart because no body
 * binds a name another spells. Only plain functions move: not async, not generators, nothing
 * reaching into the function object, positional parameters without defaults that the body never
 * binds again (the original's frame keeps them, so they must not be let go sooner), no `global`
 * of their own, and nothing that may recurse by any way at all (`calls.ts`), as every level would
 * go through do_all and use more stack. A call goes to do_all directly only after the function's
 * definition, where the function surely exists, and only if it gives exactly its arguments, one
 * by one. Each call of do_all then runs a body that cannot recurse, which the call graph is told
 * (`PyContext.merged`), as the bodies' calls of each other would look like recursion there.
 */
import { snakeCase } from '../../identifiers.ts';
import type { Scope, Variable } from '../scopes.ts';
import { fieldOf, hasToken, namedChildren, type PyNode, textOf, walk } from '../tree.ts';
import { movedText, ownStatements, type Replacement, unitOf } from './blocks.ts';
import { innermostScope, scopeOf } from './facts.ts';
import {
  directCalls,
  enclosingFunction,
  isGenerator,
  isOpened,
  type ModuleFunction,
  moduleFunctions,
} from './module-functions.ts';
import type { PyContext, PyTransform } from './types.ts';

/** A function whose body can move into a branch of do_all. */
interface Mergeable extends ModuleFunction {
  readonly body: PyNode;
  readonly statements: PyNode[];
  /** Its parameters, in order. */
  readonly params: Variable[];
  /** The names its own scope binds, besides its parameters. */
  readonly declared: Set<string>;
  /** Every name written anywhere in it. */
  readonly spelled: Set<string>;
}

/** Whether a parameter list has only plain positional names, typed or not. */
function plainParameters(fn: PyNode): boolean {
  const parameters = fieldOf(fn, 'parameters');
  return namedChildren(parameters as PyNode).every((item) => {
    if (item.type === 'typed_parameter') return namedChildren(item)[0]?.type === 'identifier';
    return ['identifier', 'positional_separator', 'comment'].includes(item.type);
  });
}

/** Whether the function declares a name global or nonlocal in its own scope. */
function declaresOuter(ctx: PyContext, fn: PyNode): boolean {
  let found = false;
  walk(fn, (node) => {
    const declaration = node.type === 'global_statement' || node.type === 'nonlocal_statement';
    found ||= declaration && innermostScope(ctx, node) === fn;
  });
  return found;
}

function mergeable(ctx: PyContext, target: ModuleFunction): Mergeable | undefined {
  const { fn, variable } = target;
  const scope = scopeOf(ctx, fn) as Scope;
  const body = fieldOf(fn, 'body');
  const statements = ownStatements(ctx.source, fn);
  if (!body || !statements[0] || !ctx.edits.startsLine(statements[0])) return;
  if (ctx.analysis.mayRecurse(fn) || hasToken(fn, 'async') || isGenerator(fn)) return;
  if (isOpened(variable, ctx.source) || !plainParameters(fn) || declaresOuter(ctx, fn)) return;
  const params: Variable[] = [];
  const declared = new Set<string>();
  for (const local of scope.variables.values()) {
    const [binding, ...rest] = local.bindings;
    if (binding?.kind !== 'parameter') declared.add(local.name);
    else if (rest.length === 0) params.push(local);
    else return;
  }
  params.sort((a, b) => (a.bindings[0]?.node.start ?? 0) - (b.bindings[0]?.node.start ?? 0));
  const spelled = new Set<string>();
  walk(fn, (node) => {
    if (node.type === 'identifier') spelled.add(textOf(ctx.source, node));
  });
  return { ...target, body, statements, params, declared, spelled };
}

/** No body binds a name another spells: in one function they would share it. */
function compatible(a: Mergeable, b: Mergeable): boolean {
  for (const name of a.declared) if (b.spelled.has(name)) return false;
  for (const name of b.declared) if (a.spelled.has(name)) return false;
  return true;
}

function pickGroup(group: Mergeable[], ctx: PyContext): Mergeable[] {
  const { most } = ctx.tuning.godFunction;
  const chosen: Mergeable[] = [];
  for (const candidate of ctx.rng.shuffle(group)) {
    if (chosen.length < most && chosen.every((c) => compatible(c, candidate)))
      chosen.push(candidate);
  }
  return chosen.sort((a, b) => a.fn.start - b.fn.start);
}

interface Shape {
  readonly name: string;
  readonly selector: string;
  readonly positions: string[];
  readonly flags: string[];
}

/** The first of the names the module leaves free, numbered if none is. */
function takeFirst(ctx: PyContext, candidates: readonly string[]): string {
  const module = ctx.analysis.module;
  for (const name of candidates) if (ctx.book.take(module, name)) return name;
  const base = candidates[0] ?? 'arg';
  for (let i = 2; ; i++) if (ctx.book.take(module, `${base}${i}`)) return `${base}${i}`;
}

function shapeFor(ctx: PyContext, width: number): Shape | undefined {
  const { rng, book } = ctx;
  const module = ctx.analysis.module;
  const { godSelectors, godParams, godFlags } = ctx.pools.names;
  const name = book.bind(module, rng.shuffle(ctx.pools.godNames).map(snakeCase));
  const selector = rng
    .shuffle(godSelectors)
    .map(snakeCase)
    .find((n) => book.take(module, n));
  if (!name || !selector) return undefined;
  const style = rng.pick(godParams);
  const positions = Array.from({ length: width }, (_, i) =>
    takeFirst(ctx, [style[i] ?? `${style[0]}${i}`]),
  );
  const count = 1 + rng.int(ctx.tuning.godFunction.flags);
  const flags = rng
    .shuffle(godFlags)
    .map(snakeCase)
    .filter((n) => book.isFree(module, n))
    .slice(0, count);
  for (const flag of flags) book.take(module, flag);
  return { name, selector, positions, flags };
}

/** What follows a job's own arguments: None for the positions it leaves, then the flags. */
function padding(own: number, shape: Shape, flags: readonly boolean[]): string[] {
  const nones = Array.from({ length: shape.positions.length - own }, () => 'None');
  return [...nones, ...flags.map((flag) => (flag ? 'True' : 'False'))];
}

/**
 * Sends a direct call to do_all with the job's number, if it comes after the function is defined
 * and outside every function that moves, and gives exactly one plain argument per parameter.
 */
function redirect(
  ctx: PyContext,
  call: PyNode,
  target: Mergeable,
  job: { code: number; shape: Shape; flags: boolean[]; moved: ReadonlySet<PyNode> },
): void {
  const args = fieldOf(call.parent as PyNode, 'arguments');
  if (call.start < target.fn.end || enclosingFunction(call, job.moved)) return;
  if (args?.type !== 'argument_list') return;
  const given = namedChildren(args).filter((arg) => arg.type !== 'comment');
  if (given.length !== target.params.length) return;
  const plain = (arg: PyNode) =>
    !['keyword_argument', 'list_splat', 'dictionary_splat'].includes(arg.type);
  if (!given.every(plain) || !ctx.rng.chance(ctx.tuning.godFunction.call)) return;
  const rest = padding(given.length, job.shape, job.flags);
  const last = given.at(-1);
  ctx.edits.replace(call.start, call.end, job.shape.name);
  if (last) {
    ctx.edits.insert(args.start + 1, `${job.code}, `);
    ctx.edits.insert(last.end, rest.map((arg) => `, ${arg}`).join(''));
  } else {
    ctx.edits.insert(args.start + 1, [String(job.code), ...rest].join(', '));
  }
}

export const godFunction: PyTransform = {
  id: 'god-function',
  run(ctx) {
    const { source, rng, edits } = ctx;
    const odds = ctx.tuning.godFunction;
    const group = moduleFunctions(ctx).flatMap((target) => mergeable(ctx, target) ?? []);
    if (group.length < 2 || !rng.chance(odds.merge)) return 0;
    const chosen = pickGroup(group, ctx);
    if (chosen.length < 2) return 0;
    const width = Math.max(...chosen.map((c) => c.params.length));
    const shape = shapeFor(ctx, width);
    if (!shape) return 0;

    const codes = rng
      .shuffle(Array.from({ length: chosen.length + 3 }, (_, i) => i + 1))
      .slice(0, chosen.length);
    const moved = new Set(chosen.map(({ fn }) => fn));
    const unit = unitOf(source, (chosen[0] as Mergeable).body);
    const branches: string[] = [];
    chosen.forEach((target, i) => {
      const code = codes[i] as number;
      const { body, statements, params } = target;
      const first = statements[0] as PyNode;
      // The body reads do_all's positions in place of its parameters.
      const renames: Replacement[] = params.flatMap((param, p) =>
        param.occurrences
          .filter((node) => node !== param.bindings[0]?.node)
          .map((node) => ({
            start: node.start,
            end: node.end,
            text: shape.positions[p] as string,
          })),
      );
      const text = movedText(source, target.fn, [first.start, body.end], ['', unit], renames);
      branches.push(`${unit}${i === 0 ? 'if' : 'elif'} ${shape.selector} == ${code}:`);
      branches.push(`${unit}${unitOf(source, body)}${text}`);

      // What is left of the function: one call into do_all with its own parameters.
      const flags = shape.flags.map(() => rng.chance(odds.flag));
      const own = params.map((p) => p.name);
      const args = [String(code), ...own, ...padding(own.length, shape, flags)];
      edits.replace(first.start, body.end, `return ${shape.name}(${args.join(', ')})`);
      const job = { code, shape, flags, moved };
      for (const call of directCalls(target.variable)) redirect(ctx, call, target, job);
    });

    const header = [shape.selector, ...shape.positions, ...shape.flags].join(', ');
    const definition = [`def ${shape.name}(${header}):`, ...branches].join('\n');
    edits.insert((chosen[0] as Mergeable).fn.start, `${definition}\n\n\n`);
    ctx.merged.add(shape.name);
    return chosen.length;
  },
};
