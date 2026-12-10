/**
 * Files in odd places: an internal file moves a folder or two down, under names that say nothing
 * about it or say something wrong, and every import of it follows. Only files the layout rules
 * let move, so nothing that finds them by name or path is left behind.
 */
import { extensionOf, type Layout, layoutOf, numbered, stemOf } from '../project/layout.ts';
import { dirname, joinParts } from '../project/paths.ts';
import { isRelative, resolveFrom, retarget, specifierFor } from '../project/specifiers.ts';
import type { Rng } from '../random.ts';
import type { ProjectContext, ProjectTransform, ProjectUnit } from './types.ts';

/** Numbered names tried after the drawn one is taken. */
const VARIANTS = 5;

/**
 * A folder or two further down, under a name from the pool or its own. A name with a part
 * of its own before the extension, as in user.entity.js, keeps it: tools may look for that part.
 */
function destination(unit: ProjectUnit, ctx: ProjectContext, layout: Layout, rng: Rng) {
  const { folders, names } = ctx.pools.files;
  const deeper = rng.chance(ctx.tuning.moveFiles.deeper);
  const folder = joinParts(rng.pick(folders), deeper ? rng.pick(folders) : '');
  const renamed = rng.chance(ctx.tuning.moveFiles.renamed);
  const name = rng.pick(names);
  const stem = stemOf(unit.path);
  const path = joinParts(
    dirname(unit.path),
    folder,
    (renamed && !stem.includes('.') ? name : stem) + extensionOf(unit.path),
  );
  return layout.firstFree(numbered(path, VARIANTS), unit.path);
}

/** Points the other files' imports of the file at its new place. */
function followImports(unit: ProjectUnit, to: string, ctx: ProjectContext, layout: Layout): void {
  for (const [other, { refs }] of layout.refs) {
    if (other === unit) continue;
    for (const { literal } of refs) {
      if (resolveFrom(ctx.paths, other.path, literal.value) !== unit.path) continue;
      retarget(literal, specifierFor(dirname(other.path), to, literal.value));
      ctx.changed(other);
    }
  }
}

/** Points every import of the file at its new place, and its own imports at theirs. */
function follow(unit: ProjectUnit, to: string, ctx: ProjectContext, layout: Layout): void {
  followImports(unit, to, ctx, layout);
  const from = unit.path;
  for (const { literal } of layout.refs.get(unit)?.refs ?? []) {
    if (!isRelative(literal.value)) continue;
    const target = resolveFrom(ctx.paths, from, literal.value);
    if (target === undefined) continue;
    retarget(literal, specifierFor(dirname(to), target === from ? to : target, literal.value));
  }
}

export const moveFiles: ProjectTransform = {
  id: 'move-files',
  plan(ctx) {
    const share = ctx.tuning.moveFiles.move;
    const layout = layoutOf(ctx);
    return {
      anchors: share ? ctx.units.flatMap((u) => (u.input === undefined ? [] : [u.input])) : [],
      apply(anchor, rng) {
        const unit = ctx.units.find((u) => u.input === anchor);
        if (!unit || !layout.movable(unit) || !rng.chance(share)) return 0;
        const to = destination(unit, ctx, layout, rng);
        if (!to) return 0;
        follow(unit, to, ctx, layout);
        ctx.move(unit, to);
        return 1;
      },
    };
  },
};
