import { lies, oppositeName } from '../lies.ts';
import { allBindings, bookFor, isFunctionBinding, renameTo } from './shared/bindings.ts';
import { rulesFor } from './shared/scope-rules.ts';
import type { Transform } from './types.ts';

/**
 * Names that lie. Words with an opposite are flipped wherever they appear, so `isEnabled`
 * holds the disabled state. Functions get the name of some other job entirely.
 */
export const renameLying: Transform = {
  id: 'rename-lying',
  textual: true,
  run(ctx) {
    const { program } = ctx;
    const book = bookFor(ctx);
    const rules = rulesFor(ctx);
    let changes = 0;
    for (const binding of allBindings(program)) {
      if (!rules.mayRename(binding)) continue;
      const name = binding.identifier.name;
      const opposite = oppositeName(name);
      const candidates =
        opposite && ctx.rng.chance(ctx.tuning.renameLying.opposite)
          ? [opposite]
          : isFunctionBinding(binding) && ctx.rng.chance(ctx.tuning.renameLying.lie)
            ? lies(name, ctx.rng, ctx.pools.names)
            : [];
      if (candidates.length && renameTo(binding, candidates, book, ctx)) changes++;
    }
    return changes;
  },
};
