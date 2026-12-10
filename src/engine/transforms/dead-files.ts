/**
 * Forgotten backup files: copies of files, named the way copies end up named (math - Copy.js,
 * math.old.js, New folder/math.js, math.js.orig) with a note on top, that nothing imports. Their
 * own imports still point where they should, so tools that read every file find nothing broken.
 */
import * as t from '@babel/types';
import { cloneFile } from '../ast.ts';
import { extensionOf, layoutOf, stemOf } from '../project/layout.ts';
import { dirname } from '../project/paths.ts';
import {
  isRelative,
  moduleRefs,
  resolveFrom,
  retarget,
  specifierFor,
} from '../project/specifiers.ts';
import type { ProjectTransform } from './types.ts';

function copyPath(path: string, pattern: string): string {
  const file = path.slice(path.lastIndexOf('/') + 1);
  const name = pattern.includes('{file}')
    ? pattern.replace('{file}', file)
    : pattern.replace('{name}', stemOf(path)) + extensionOf(path);
  return dirname(path) ? `${dirname(path)}/${name}` : name;
}

export const deadFiles: ProjectTransform = {
  id: 'dead-files',
  plan(ctx) {
    const share = ctx.tuning.deadFiles;
    const layout = layoutOf(ctx);
    return {
      anchors: share ? ctx.units.flatMap((u) => (u.input === undefined ? [] : [u.input])) : [],
      apply(anchor, rng) {
        const unit = ctx.units.find((u) => u.input === anchor);
        if (!unit || !layout.copyable(unit) || !rng.chance(share)) return 0;
        // The drawn pattern first, then the others in order.
        const { copies } = ctx.pools.files;
        const drawn = rng.int(copies.length);
        const order = copies.map((_, i) => copies[(drawn + i) % copies.length] as string);
        const path = layout.firstFree(
          order.map((pattern) => copyPath(unit.path, pattern)),
          unit.path,
        );
        if (!path) return 0;

        const copy = cloneFile(unit.file);
        for (const { literal } of moduleRefs(copy).refs) {
          if (!isRelative(literal.value)) continue;
          const target = resolveFrom(ctx.paths, unit.path, literal.value);
          if (target) retarget(literal, specifierFor(dirname(path), target, literal.value));
        }
        const [first] = copy.program.body;
        if (first) t.addComment(first, 'leading', ` ${rng.pick(ctx.pools.files.copyNotes)}`, true);
        ctx.add(path, copy, anchor);
        return 1;
      },
    };
  },
};
