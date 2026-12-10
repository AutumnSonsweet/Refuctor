/**
 * The Go renames, each the counterpart of a JavaScript one with the same name and odds: names
 * that lie, names that say nothing, and spelling accidents in clashing styles. Go code gets a
 * few of its own: an `err` that reads `ok` when it is set, and a receiver called `this` or
 * `self`, as programmers who came from other languages write.
 */
import { lies, oppositeName } from '../../lies.ts';
import { restyleName } from '../../restyle.ts';
import { isUsableGoName } from '../names.ts';
import { allVariables, isFunctionVariable, mayRename, renameTo } from './bindings.ts';
import type { GoTransform } from './types.ts';

/**
 * Names that lie. Common Go names get their opposite (`err` becomes `ok`), words with an opposite
 * are flipped (`isEnabled` holds the disabled state), and function values get the name of some
 * other job entirely.
 */
export const renameLying: GoTransform = {
  id: 'rename-lying',
  run(ctx) {
    let changes = 0;
    for (const variable of allVariables(ctx)) {
      if (!mayRename(variable)) continue;
      const { name } = variable;
      const told = ctx.goPools.names.lies.get(name);
      const opposite = oppositeName(name);
      const candidates =
        told && ctx.rng.chance(ctx.tuning.renameLying.told)
          ? told
          : opposite && ctx.rng.chance(ctx.tuning.renameLying.opposite)
            ? [opposite]
            : isFunctionVariable(variable) && ctx.rng.chance(ctx.tuning.renameLying.lie)
              ? lies(name, ctx.rng, ctx.pools.names)
              : [];
      if (candidates.length && renameTo(variable, candidates, ctx)) changes++;
    }
    return changes;
  },
};

/**
 * Variables, parameters and labels get names that say nothing: tmp2, dataNew2, flag, xx.
 * Function values are left to the other renames, and so are names an earlier rename chose.
 */
export const renameMeaningless: GoTransform = {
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
 * Spelling accidents and clashing styles: recieve, yongHuList, yhm, max_price next to minPrice,
 * handle_v2_final_最终版. A receiver may become `this`, `self` or `me` instead.
 */
export const renameStyle: GoTransform = {
  id: 'rename-style',
  run(ctx) {
    let changes = 0;
    for (const variable of allVariables(ctx)) {
      if (!mayRename(variable)) continue;
      const isFunction = isFunctionVariable(variable);
      const { renameStyle } = ctx.tuning;
      if (!ctx.rng.chance(isFunction ? renameStyle.function : renameStyle.other)) continue;
      let candidates: string[];
      if (variable.kind === 'receiver' && ctx.rng.chance(ctx.tuning.renameStyle.receiver)) {
        candidates = ctx.rng.shuffle([...ctx.goPools.names.receivers]);
      } else {
        const rules = { prefixable: !isFunction, usable: isUsableGoName };
        candidates = restyleName(variable.name, rules, ctx.pools, ctx.rng);
      }
      if (candidates.length && renameTo(variable, candidates, ctx)) changes++;
    }
    return changes;
  },
};
