/**
 * Lasagna: calls go through layers that only pass them on, `total` -> `_total` -> `real_total`
 * -> `total`, and different callers enter at different layers, so none of them looks safe to
 * delete.
 *
 * Only direct calls `f(...)` are redirected, to functions defined right after f that call the
 * next one down with every argument they were given, so f is called as it was. A layer copies
 * f's parameters only where every call it takes over binds to them, so it cannot fail there;
 * otherwise it takes `*args, **kwargs`, and a call that does not fit fails in f, under f's name,
 * as it did. A function that may recurse by any way at all (`calls.ts`) gets no layers, as
 * every level of the recursion would go through them and use more stack; and calls that run
 * before the layers exist stay direct.
 */
import { shareOf } from '../../growth.ts';
import { fillName, fillSnake } from '../../identifiers.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, namedChildren, type PyNode, textOf } from '../tree.ts';
import { unitOf } from './blocks.ts';
import { scopeOf } from './facts.ts';
import {
  copiesExactly,
  directCalls,
  gapAfter,
  lineEnd,
  type ModuleFunction,
  moduleFunctions,
} from './module-functions.ts';
import type { PyContext, PyTransform } from './types.ts';

type Kind = NonNullable<Variable['bindings'][number]['parameter']>['kind'];

/** A parameter as a call binds to it. */
interface Parameter {
  readonly name: string;
  readonly kind: Kind;
  /** Whether it has a default. */
  readonly optional: boolean;
}

/** The function's parameters, in order. */
function parametersOf(ctx: PyContext, fn: PyNode): Parameter[] {
  const scope = scopeOf(ctx, fn);
  const found: { node: PyNode; parameter: Parameter }[] = [];
  for (const variable of scope?.variables.values() ?? []) {
    for (const { node, kind, parameter } of variable.bindings) {
      if (kind !== 'parameter' || !parameter) continue;
      const type = node.parent?.type;
      const optional = type === 'default_parameter' || type === 'typed_default_parameter';
      found.push({ node, parameter: { name: variable.name, kind: parameter.kind, optional } });
    }
  }
  return found.sort((a, b) => a.node.start - b.node.start).map(({ parameter }) => parameter);
}

/**
 * Whether a call surely binds to the parameters: no `*` or `**` arguments, no more positional
 * ones than there is room for, every keyword one a parameter it may name and not given twice,
 * and every parameter without a default given.
 */
function fits(source: string, call: PyNode, parameters: readonly Parameter[]): boolean {
  const args = fieldOf(call, 'arguments');
  let positional = args?.type === 'generator_expression' ? 1 : 0;
  const named = new Set<string>();
  for (const arg of args?.type === 'argument_list' ? namedChildren(args) : []) {
    if (arg.type === 'list_splat' || arg.type === 'dictionary_splat') return false;
    const name = arg.type === 'keyword_argument' ? fieldOf(arg, 'name') : undefined;
    if (name) named.add(textOf(source, name));
    else if (arg.type !== 'comment') positional++;
  }
  const ordered = parameters.filter((p) => p.kind === 'positional-only' || p.kind === 'positional');
  const has = (kind: Kind) => parameters.some((p) => p.kind === kind);
  if (positional > ordered.length && !has('args')) return false;
  for (const name of named) {
    const index = ordered.findIndex((p) => p.name === name && p.kind === 'positional');
    const keyword = parameters.some((p) => p.name === name && p.kind === 'keyword-only');
    if (index >= 0 ? index < positional : !keyword && !has('kwargs')) return false;
  }
  return parameters.every((p) => {
    if (p.optional || p.kind === 'args' || p.kind === 'kwargs') return true;
    if (p.kind === 'keyword-only') return named.has(p.name);
    const index = ordered.indexOf(p);
    return index < positional || (p.kind === 'positional' && named.has(p.name));
  });
}

/** The arguments a layer with the function's own parameters passes on. */
function passedOn(parameters: readonly Parameter[]): string {
  return parameters
    .map(({ name, kind }) => {
      if (kind === 'args') return `*${name}`;
      if (kind === 'kwargs') return `**${name}`;
      return kind === 'keyword-only' ? `${name}=${name}` : name;
    })
    .join(', ');
}

/** Names for layers of the function, in the style of its name, in the order they are tried. */
function layerNames(name: string, ctx: PyContext): string[] {
  const camel = !name.includes('_') && /[a-z][A-Z]/.test(name);
  const patterns = ctx.rng
    .shuffle(ctx.pools.names.layers)
    .map((p) => (camel ? fillName(p, name) : fillSnake(p, name)));
  return [...patterns, ...ctx.rng.shuffle(ctx.pools.suffixes).map((s) => name + s)];
}

/** Up to `depth` names for layers of a function, bound in the module. */
function bindLayers(ctx: PyContext, original: string, depth: number): string[] {
  const names: string[] = [];
  for (const candidate of layerNames(ctx.book.bareName(original), ctx)) {
    if (names.length === depth) break;
    const name = ctx.book.bind(ctx.analysis.module, [candidate]);
    if (name) names.push(name);
  }
  return names;
}

/** Whether the node runs only once something calls the function or lambda it is in. */
function runsLater(node: PyNode): boolean {
  for (let at = node.parent; at; at = at.parent) {
    const body =
      at.type === 'function_definition' || at.type === 'lambda' ? fieldOf(at, 'body') : undefined;
    if (body && body.start <= node.start && node.end <= body.end) return true;
  }
  return false;
}

/** The calls layers may take over: all but those at the top of the module before the layers are defined. */
function laterCalls({ variable, fn }: ModuleFunction): PyNode[] {
  return directCalls(variable).filter((node) => node.start >= fn.end || runsLater(node));
}

export const lasagna: PyTransform = {
  id: 'lasagna',
  run(ctx) {
    const { source, rng, edits } = ctx;
    const odds = ctx.tuning.lasagna;
    const chance = odds.layer * shareOf(source.length, 0.3);
    const targets = moduleFunctions(ctx).filter(({ fn }) => !ctx.analysis.mayRecurse(fn));
    let changes = 0;
    for (const target of targets) {
      const calls = laterCalls(target);
      if (calls.length === 0 || !rng.chance(chance)) continue;
      const original = target.variable.name;
      const copy = rng.chance(odds.copy);
      const names = bindLayers(ctx, original, odds.fewest + rng.int(3));
      // A parameter named like a layer or the function would hide it from the layer's body.
      const chain = new Set([original, ...names]);
      // What a layer that takes any arguments calls them, if the names are free.
      const pair = ctx.pyPools.names.passAlong.find((both) =>
        both.every((name) => !chain.has(name)),
      );
      if (names.length === 0 || !pair) continue;
      const parameters = parametersOf(ctx, target.fn);
      const copied =
        copy &&
        copiesExactly(target.fn) &&
        parameters.every((p) => !chain.has(p.name)) &&
        calls.every((call) => fits(source, call.parent as PyNode, parameters));
      const { header, passed } = copied
        ? {
            header: textOf(source, fieldOf(target.fn, 'parameters') as PyNode),
            passed: passedOn(parameters),
          }
        : { header: `(*${pair[0]}, **${pair[1]})`, passed: `*${pair[0]}, **${pair[1]}` };
      const unit = unitOf(source, fieldOf(target.fn, 'body') as PyNode);
      const end = lineEnd(source, target.fn.end);
      const gap = gapAfter(source, end);
      // names[0] calls the function, each later layer calls the one before it.
      names.forEach((name, i) => {
        const next = i === 0 ? original : (names[i - 1] as string);
        edits.insert(end, `${gap}def ${name}${header}:\n${unit}return ${next}(${passed})`);
      });
      calls.forEach((call, i) => {
        const name = i === 0 ? (names.at(-1) as string) : rng.pick(names);
        edits.replace(call.start, call.end, name);
      });
      changes += names.length;
    }
    return changes;
  },
};
