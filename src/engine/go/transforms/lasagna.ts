/**
 * Lasagna, Go's way: calls go through layers that only pass them on, `total` -> `realTotal` ->
 * `totalImpl` -> `total`, and different callers enter at different layers, so none of them looks
 * safe to delete.
 *
 * Why it is safe:
 * - A layer is a function declared right after the one it serves, with its parameters and
 *   results: it calls the next one down with every argument it was given, the last one variadic
 *   as `xs...`, and returns what that returns. Its parameters are named, and none of them is
 *   named like the function it calls. Its name is spelled nowhere in the package
 *   (`top-level.ts`).
 * - Only direct calls of the file, `total(x)`, are redirected, and none that a `defer` makes: a
 *   deferred function that calls `recover` stops a panic only if it was deferred itself. A
 *   function value, `apply(total)`, stays the function; so do calls in another file.
 * - A function that may come round to itself (`calls.ts`) gets no layers, which would be one
 *   more frame at every level of its recursion. Nor does a test helper that calls `Helper()`,
 *   whose failures `testing` would report at the layer that called it.
 *
 * Left alone: methods, generic functions, exported functions, `main`, functions with a directive
 * above them, or with a signature over several lines, and functions written on one line among
 * others, whose bodies gofmt lines up; calls in a function with a directive, and calls on a line
 * gofmt lines up with its neighbours, which a longer name would move.
 */
import { shareOf } from '../../growth.ts';
import { fillName } from '../../identifiers.ts';
import { isUsableGoName } from '../names.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, type GoNode } from '../tree.ts';
import { declarationAround, hasDirective, mayResize } from './blocks.ts';
import { callsHelper, recursiveFunctions } from './calls.ts';
import { namedParameters, type Signature, signatureOf } from './signatures.ts';
import { bindTopLevel, topLevelWords } from './top-level.ts';
import type { GoContext, GoTransform } from './types.ts';

/** A function that may get layers, and the calls of it they may take over. */
interface Target {
  readonly fn: GoNode;
  readonly variable: Variable;
  readonly signature: Signature;
  readonly calls: readonly GoNode[];
}

/** The direct calls of a function that a layer may take: not deferred, nor where it may not grow. */
function takenCalls(ctx: GoContext, variable: Variable): GoNode[] {
  return variable.occurrences.filter((name) => {
    const call = name.parent;
    if (call?.type !== 'call_expression' || fieldOf(call, 'function') !== name) return false;
    if (call.parent?.type === 'defer_statement' || !mayResize(ctx, name)) return false;
    const around = declarationAround(name);
    return !(around && hasDirective(ctx.source, around));
  });
}

/** The functions of the file that may get layers. */
function targets(ctx: GoContext): Target[] {
  const { source, analysis } = ctx;
  const recursive = recursiveFunctions(ctx);
  return ctx.root.children.flatMap((fn): Target[] => {
    const name = fn.type === 'function_declaration' ? fieldOf(fn, 'name') : undefined;
    const variable = name && analysis.variableAt.get(name);
    if (!variable || variable.declaration !== name || variable.scope !== analysis.package)
      return [];
    if (!isUsableGoName(variable.name) || recursive.has(fn)) return [];
    const signature = signatureOf(ctx, fn);
    if (!signature || hasDirective(source, fn) || callsHelper(source, fn)) return [];
    // Layers after a function written on one line would part it from the one below, whose
    // bodies gofmt lines up.
    const last = analysis.lines.lineOf(fn.end);
    if (analysis.cells.has(last) && analysis.cells.has(last + 1)) return [];
    const calls = takenCalls(ctx, variable);
    return calls.length > 0 ? [{ fn, variable, signature, calls }] : [];
  });
}

/** Names for layers of a function, in the order they are tried. */
function layerNames(ctx: GoContext, name: string): string[] {
  const patterns = ctx.rng.shuffle(ctx.pools.names.layers).map((p) => fillName(p, name));
  const suffixed = ctx.rng.shuffle(ctx.pools.suffixes).map((suffix) => name + suffix);
  return [...patterns, ...suffixed].filter(isUsableGoName);
}

export const lasagna: GoTransform = {
  id: 'lasagna',
  movesLines: true,
  run(ctx) {
    const words = topLevelWords(ctx);
    if (!words) return 0;
    const { source, rng, edits } = ctx;
    const odds = ctx.tuning.lasagna;
    const chance = odds.layer * shareOf(source.length, 0.3);
    let changes = 0;
    for (const { fn, variable, signature, calls } of targets(ctx)) {
      if (!rng.chance(chance)) continue;
      const depth = odds.fewest + rng.int(2);
      const candidates = layerNames(ctx, variable.name);
      const names: string[] = [];
      for (let i = 0; i < depth; i++) {
        const name = bindTopLevel(ctx, words, candidates);
        if (name) names.push(name);
      }
      const chain = new Set([variable.name, ...names]);
      const fresh = rng.pick(ctx.pools.names.godParams);
      const parameters = namedParameters(signature, fresh, chain);
      if (names.length === 0 || !parameters) continue;
      const { declared, passed } = parameters;
      const returns = signature.returns ? ` ${signature.returns}` : '';
      // names[0] calls the function, each later layer calls the one before it.
      const layers = names.map((name, i) => {
        const next = i === 0 ? variable.name : (names[i - 1] as string);
        const call = `${next}(${passed})`;
        return `\n\nfunc ${name}${declared}${returns} {\n\t${returns ? 'return ' : ''}${call}\n}`;
      });
      const lineEnd = source.indexOf('\n', fn.end);
      edits.insert(lineEnd === -1 ? source.length : lineEnd, layers.join(''));
      calls.forEach((call, i) => {
        const name = i === 0 ? (names.at(-1) as string) : rng.pick(names);
        edits.replace(call.start, call.end, name);
      });
      changes += names.length;
    }
    return changes;
  },
};
