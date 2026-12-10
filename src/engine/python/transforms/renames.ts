/**
 * The Python renames, each the counterpart of a JavaScript one with the same name and odds:
 * names that lie, names that say nothing, and spelling accidents in clashing styles.
 */
import { joinSnake, splitName } from '../../identifiers.ts';
import { lies, oppositeName } from '../../lies.ts';
import { restyleName } from '../../restyle.ts';
import { isUsablePythonName } from '../names.ts';
import { allVariables, isFunctionVariable, mayRename, renameTo } from './bindings.ts';
import type { PyTransform } from './types.ts';

/**
 * A made-up function name in the style of the real one: snake_case, unless the real one is
 * camelCase, and with its leading underscores, which say it is private.
 */
function inStyleOf(name: string, made: string): string {
  const split = splitName(name);
  if (!split.snake && split.words.length > 1) return made;
  return joinSnake(split.prefix, splitName(made).words);
}

/**
 * Names that lie. Words with an opposite are flipped, so `is_enabled` holds the disabled state.
 * Functions get the name of some other job entirely.
 */
export const renameLying: PyTransform = {
  id: 'rename-lying',
  run(ctx) {
    let changes = 0;
    for (const variable of allVariables(ctx)) {
      if (!mayRename(variable)) continue;
      const name = ctx.book.bareName(variable.name);
      const opposite = oppositeName(name);
      const candidates =
        opposite && ctx.rng.chance(ctx.tuning.renameLying.opposite)
          ? [opposite]
          : isFunctionVariable(variable) && ctx.rng.chance(ctx.tuning.renameLying.lie)
            ? lies(name, ctx.rng, ctx.pools.names).map((lie) => inStyleOf(name, lie))
            : [];
      if (candidates.length && renameTo(variable, candidates, ctx)) changes++;
    }
    return changes;
  },
};

/**
 * Variables and parameters get names that say nothing: tmp2, data_new2, flag, xx. Functions are
 * left to the other renames, and so are names an earlier rename chose.
 */
export const renameMeaningless: PyTransform = {
  id: 'rename-meaningless',
  run(ctx) {
    let changes = 0;
    for (const variable of allVariables(ctx)) {
      if (ctx.renamed.has(variable.name) || isFunctionVariable(variable)) continue;
      if (!mayRename(variable) || !ctx.rng.chance(ctx.tuning.renameMeaningless)) continue;
      const { meaningless } = ctx.pools.names;
      const picks = Array.from({ length: 6 }, () => ctx.rng.pick(meaningless));
      const fallback = `${ctx.rng.pick(meaningless)}${2 + ctx.rng.int(8)}`;
      if (renameTo(variable, [...picks, fallback], ctx)) changes++;
    }
    return changes;
  },
};

/**
 * Spelling accidents and clashing styles: recieve, get_yong_hu_list, yhm, maxPrice next to
 * min_price, handle_v2_final_最终版.
 */
export const renameStyle: PyTransform = {
  id: 'rename-style',
  run(ctx) {
    let changes = 0;
    for (const variable of allVariables(ctx)) {
      if (!mayRename(variable)) continue;
      const isFunction = isFunctionVariable(variable);
      const { renameStyle } = ctx.tuning;
      if (!ctx.rng.chance(isFunction ? renameStyle.function : renameStyle.other)) continue;
      const rules = { prefixable: !isFunction, usable: isUsablePythonName };
      const candidates = restyleName(ctx.book.bareName(variable.name), rules, ctx.pools, ctx.rng);
      if (candidates.length && renameTo(variable, candidates, ctx)) changes++;
    }
    return changes;
  },
};
