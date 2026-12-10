import { isUsableName } from '../names.ts';
import { restyleName } from '../restyle.ts';
import { allBindings, bookFor, isFunctionBinding, renameTo } from './shared/bindings.ts';
import { rulesFor } from './shared/scope-rules.ts';
import type { Transform } from './types.ts';

/**
 * Spelling accidents and clashing styles: recieve, lenght, getYongHuList, yhm, strName,
 * handle_v2_final_最终版, with camelCase and snake_case side by side.
 */
export const renameStyle: Transform = {
  id: 'rename-style',
  textual: true,
  run(ctx) {
    const { program } = ctx;
    const book = bookFor(ctx);
    const rules = rulesFor(ctx);
    let changes = 0;
    for (const binding of allBindings(program)) {
      if (!rules.mayRename(binding)) continue;
      const isFunction = isFunctionBinding(binding);
      const odds = ctx.tuning.renameStyle;
      if (!ctx.rng.chance(isFunction ? odds.function : odds.other)) continue;
      const form = {
        prefixable: !isFunction && !binding.path.isClassDeclaration(),
        usable: isUsableName,
      };
      const candidates = restyleName(binding.identifier.name, form, ctx.pools, ctx.rng);
      if (candidates.length && renameTo(binding, candidates, book, ctx)) changes++;
    }
    return changes;
  },
};
