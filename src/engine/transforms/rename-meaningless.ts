import { allBindings, bookFor, isFunctionBinding, renameTo } from './shared/bindings.ts';
import { rulesFor } from './shared/scope-rules.ts';
import type { Transform } from './types.ts';

/**
 * Variables and parameters get names that say nothing: tmp2, data_new2, flag, xx.
 * Functions and classes are left to the other rename transforms.
 */
export const renameMeaningless: Transform = {
  id: 'rename-meaningless',
  textual: true,
  run(ctx) {
    const { program } = ctx;
    const book = bookFor(ctx);
    const rules = rulesFor(ctx);
    let changes = 0;
    for (const binding of allBindings(program)) {
      if (ctx.renamed.has(binding.identifier) || isFunctionBinding(binding)) continue;
      if (binding.path.isClassDeclaration() || binding.path.isClassExpression()) continue;
      if (!rules.mayRename(binding) || !ctx.rng.chance(ctx.tuning.renameMeaningless)) continue;
      const { meaningless } = ctx.pools.names;
      const picks = Array.from({ length: 6 }, () => ctx.rng.pick(meaningless));
      const fallback = `${ctx.rng.pick(meaningless)}${2 + ctx.rng.int(8)}`;
      if (renameTo(binding, [...picks, fallback], book, ctx)) changes++;
    }
    return changes;
  },
};
