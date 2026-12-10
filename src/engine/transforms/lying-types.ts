import * as t from '@babel/types';
import { replaceIn } from '../ast.ts';
import { bookFor } from './shared/bindings.ts';
import { isKeywordType, type KeywordType, typeSlots } from './shared/type-slots.ts';
import type { Transform } from './types.ts';

/** What an alias pretends to hold, by the type it is. */
const PRETENCES: Record<KeywordType['type'], readonly string[]> = {
  TSNumberKeyword: ['List', 'Map', 'Name', 'Text', 'Callback', 'Flags'],
  TSStringKeyword: ['Count', 'Total', 'Amount', 'Flag', 'Index', 'Size'],
  TSBooleanKeyword: ['Name', 'Text', 'Count', 'List', 'Id', 'Amount'],
};

const isImport = (node: t.Node) =>
  t.isImportDeclaration(node) || t.isTSImportEqualsDeclaration(node);

/**
 * Type aliases that lie: `type UserList = number;`, and a share of the file's numbers, strings
 * and booleans written as one, so a price reads as a list of users. An alias is the very type it
 * names, so tsc sees no difference, and at run time types are gone. Only where a type may change
 * its spelling at all (see typeSlots); the alias takes a name nothing in the file spells, nor any
 * other script's top level, so it hides nothing and nothing hides it.
 */
export const lyingTypes: Transform = {
  id: 'lying-types',
  run(ctx) {
    if (!ctx.typed) return 0;
    const slots = typeSlots(ctx.file, isKeywordType);
    if (slots.length === 0) return 0;
    const { scope } = ctx.program;
    const book = bookFor(ctx);
    const aliases = new Map<KeywordType['type'], t.TSTypeAliasDeclaration>();
    let changes = 0;
    for (const { node, parent } of slots) {
      if (!ctx.rng.chance(ctx.tuning.lyingTypes)) continue;
      let alias = aliases.get(node.type);
      if (!alias) {
        const candidates = Array.from(
          { length: 4 },
          () => ctx.rng.pick(ctx.pools.names.lieNouns) + ctx.rng.pick(PRETENCES[node.type]),
        );
        const id = t.identifier(book.takeFirst(scope, candidates));
        ctx.fixed.add(id);
        alias = t.tsTypeAliasDeclaration(id, null, t.cloneNode(node, true, true));
        aliases.set(node.type, alias);
      }
      replaceIn(parent, node, t.tsTypeReference(t.identifier(alias.id.name)));
      changes++;
    }
    const { body } = ctx.file.program;
    let at = 0;
    while (at < body.length && isImport(body[at] as t.Node)) at++;
    body.splice(at, 0, ...aliases.values());
    return changes;
  },
};
