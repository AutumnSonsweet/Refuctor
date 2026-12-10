/**
 * Calls that throw their result away, as the JavaScript transform writes them: `copy.deepcopy(n)`
 * right after a local that only holds numbers is first written, as if someone meant to copy it
 * once, and `json.loads("{}")` first thing in a function.
 *
 * Copying an int or a float gives the same object back and cannot fail, and the literals always
 * parse. The numbers never go through JSON: an int of more than 4300 digits cannot be written
 * out as text. The modules are imports the head of the file has, or gets when the name occurs
 * nowhere in the file.
 */
import type { Variable } from '../scopes.ts';
import { type PyNode, textOf, walk } from '../tree.ts';
import { firstInBody, writeStatement } from './blocks.ts';
import { numericLocals, scopeOf } from './facts.ts';
import { moduleForFunctions } from './head.ts';
import type { PyContext, PyTransform } from './types.ts';

const COPIES = ['deepcopy', 'copy'];

/** JSON texts that always parse. */
const LITERALS = ['"{}"', '"[]"', '"null"', '"0"', '"true"', `'""'`];

/**
 * A module of the standard library for functions to call, looked up the first time it is asked:
 * the name a function's scope calls it by, or undefined if the scope cannot reach it.
 */
function lazyModule(
  ctx: PyContext,
  name: string,
): (scope: Variable['scope']) => string | undefined {
  let module: ReturnType<typeof moduleForFunctions> | null = null;
  return (scope) => {
    if (module === null) module = moduleForFunctions(ctx, name);
    return module?.usable(scope) ? module.name : undefined;
  };
}

export const discardedCalls: PyTransform = {
  id: 'discarded-calls',
  run(ctx) {
    const { source, rng, edits } = ctx;
    const copy = lazyModule(ctx, 'copy');
    const json = lazyModule(ctx, 'json');
    let changes = 0;

    for (const variable of numericLocals(ctx)) {
      const [first] = variable.bindings;
      const statement = first && writeStatement(first.node);
      if (!statement || !rng.chance(ctx.tuning.discardedCalls.onNumber)) continue;
      const method = rng.pick(COPIES);
      const copyModule = copy(variable.scope);
      if (!copyModule) continue;
      edits.statementAfter(statement, `${copyModule}.${method}(${textOf(source, first.node)})`);
      changes++;
    }

    const functions: PyNode[] = [];
    walk(ctx.root, (node) => {
      if (node.type === 'function_definition') functions.push(node);
    });
    for (const fn of functions) {
      const scope = scopeOf(ctx, fn);
      if (!scope || !rng.chance(ctx.tuning.discardedCalls.onFunction)) continue;
      const literal = rng.pick(LITERALS);
      const jsonModule = json(scope);
      if (!jsonModule) continue;
      firstInBody(source, edits, fn, `${jsonModule}.loads(${literal})`);
      changes++;
    }
    return changes;
  },
};
