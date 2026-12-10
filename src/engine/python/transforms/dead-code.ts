/**
 * Dead code that looks alive: copies of other functions under feature flags that have been off
 * for years, `ENABLE_2017_PROMO = False` first in a function and `if ENABLE_2017_PROMO:` blocks
 * further down, each defining an old copy of some function, until the file is about twenty times
 * its size.
 *
 * The flag is a new local set to False, so no block ever runs, and a copy only has to compile
 * where it lands. Each brings its own `def`, so its `return`, `yield` and `await` stay its own,
 * and its names get an old-looking twist: total becomes total_old. In the function it lands in,
 * only the flag and the copy's name are new locals, both names nothing there spells; what the
 * copy reads from around it may make a local a closure's cell, which changes nothing it does.
 * Copies come only from functions whose header cannot touch the function they land in, as a
 * `yield`, `await` or `:=` in a default would, and that need nothing of where they were: no
 * `nonlocal`, no `super()`, no decorators.
 */
import { SIZE_CAP } from '../../growth.ts';
import { fillSnake } from '../../identifiers.ts';
import { indentAt } from '../lines.ts';
import type { Scope } from '../scopes.ts';
import {
  fieldOf,
  isDocstring,
  namedChildren,
  type PyNode,
  statementsOf,
  textOf,
  walk,
} from '../tree.ts';
import { movedText, type Replacement, unitOf } from './blocks.ts';
import { innermostScope, scopeOf } from './facts.ts';
import type { PyContext, PyTransform } from './types.ts';

/**
 * Summit grows a file to twenty times the size it came in at, up to the cap, counting what the
 * transforms before it added.
 */
const GROWTH = 20;
/** Upper bound on blocks per file, so a file of many tiny functions cannot take forever. */
const MOST_BLOCKS = 400;
/** Copies in a row that were too big, before the file counts as grown enough. */
const MOST_MISSES = 8;

/** A function a block can go into, and where. */
interface Host {
  readonly fn: PyNode;
  readonly scope: Scope;
  readonly body: PyNode;
  /** The statements a block can go before: those after the docstring and any `global`. */
  readonly spots: PyNode[];
  /** The indentation of its body, and what a block adds to it. */
  readonly indent: string;
  readonly unit: string;
}

/** Where the function's last `global` or `nonlocal` of its own ends, or 0 if it has none. */
function declarationsEnd(ctx: PyContext, fn: PyNode): number {
  let end = 0;
  walk(fn, (node) => {
    const declares = node.type === 'global_statement' || node.type === 'nonlocal_statement';
    if (declares && innermostScope(ctx, node) === fn) end = Math.max(end, node.end);
  });
  return end;
}

/**
 * Functions with a body on lines of their own, and the statements a block can go before. A copy's
 * defaults are read in the function it lands in, so blocks go after the last `global` there:
 * a name read before its declaration does not compile.
 */
function hosts(ctx: PyContext): Host[] {
  const out: Host[] = [];
  walk(ctx.root, (fn) => {
    const body = fn.type === 'function_definition' ? fieldOf(fn, 'body') : undefined;
    const statements = body ? statementsOf(body) : [];
    const scope = scopeOf(ctx, fn);
    if (!body || !scope || !statements[0] || !ctx.edits.startsLine(statements[0])) return;
    const own = isDocstring(ctx.source, statements[0]) ? statements.slice(1) : statements;
    const declared = declarationsEnd(ctx, fn);
    const spots = own.filter((s) => s.start > declared && ctx.edits.startsLine(s));
    const indent = indentAt(ctx.source, statements[0].start);
    if (spots.length) out.push({ fn, scope, body, spots, indent, unit: unitOf(ctx.source, body) });
  });
  return out;
}

/** Expressions in a header that would change the function the copy lands in. */
const REACHING = new Set(['yield', 'await', 'named_expression']);

/**
 * Functions a copy can be made of: undecorated, on lines of their own, with nothing in their
 * header that reaches into the function around it, and needing nothing of where they were.
 */
function donors(ctx: PyContext): PyNode[] {
  const out: PyNode[] = [];
  walk(ctx.root, (fn) => {
    const body = fn.type === 'function_definition' ? fieldOf(fn, 'body') : undefined;
    const [first] = body ? statementsOf(body) : [];
    if (!first || !ctx.edits.startsLine(first) || fn.parent?.type === 'decorated_definition') {
      return;
    }
    let ok = true;
    for (const part of [fieldOf(fn, 'parameters'), fieldOf(fn, 'return_type')]) {
      if (part) walk(part, (node) => (ok &&= !REACHING.has(node.type)));
    }
    walk(fn, (node) => {
      const name = node.type === 'identifier' ? textOf(ctx.source, node) : '';
      ok &&= node.type !== 'nonlocal_statement' && name !== 'super' && name !== '__class__';
    });
    if (ok) out.push(fn);
  });
  return out;
}

/**
 * The first old-looking version of the name `ok` accepts, from the pools' patterns in snake_case
 * and then the first of them numbered: total_old, old_total, … total_old2, total_old3…
 */
function oldName(
  ctx: PyContext,
  name: string,
  ok: (candidate: string) => boolean,
): string | undefined {
  const styles = [...new Set(ctx.pools.names.old.map((pattern) => fillSnake(pattern, name)))];
  const numbered = Array.from({ length: 20 }, (_, n) => `${styles[0] ?? name}${n + 2}`);
  return [...styles, ...numbered].find(ok);
}

/**
 * The donor as it reads in a block of the host: its name and its own variables made old, its
 * lines as deep as the block's body. Each new name is one the host leaves free. An import of the
 * donor's keeps its module: `import json` becomes `import json as json_old`. A donor with an
 * `import a.b`, which binds a name no `as` can make old, is not copied.
 */
function copyOf(ctx: PyContext, donor: PyNode, host: Host): string | undefined {
  const spelled = new Set<string>();
  walk(donor, (node) => {
    if (node.type === 'identifier') spelled.add(textOf(ctx.source, node));
  });
  const fresh = (name: string) =>
    oldName(ctx, ctx.book.bareName(name), (candidate) => {
      if (spelled.has(candidate) || !ctx.book.take(host.scope, candidate)) return false;
      spelled.add(candidate);
      return true;
    });
  const name = fieldOf(donor, 'name') as PyNode;
  const copy = fresh(textOf(ctx.source, name));
  if (!copy) return undefined;
  const renames: Replacement[] = [{ start: name.start, end: name.end, text: copy }];
  for (const variable of scopeOf(ctx, donor)?.variables.values() ?? []) {
    // The module paths `import json` and `from os import path` name, `json` and `path`.
    const paths = new Set(
      variable.bindings.flatMap(({ kind, node }) =>
        kind === 'import' && node.parent?.type === 'dotted_name' ? [node] : [],
      ),
    );
    if ([...paths].some((node) => namedChildren(node.parent as PyNode).length > 1)) {
      return undefined;
    }
    const old = fresh(variable.name);
    if (!old) return undefined;
    for (const node of variable.occurrences) {
      const text = paths.has(node) ? `${textOf(ctx.source, node)} as ${old}` : old;
      renames.push({ start: node.start, end: node.end, text });
    }
  }
  const from = indentAt(ctx.source, donor.start);
  const to = host.indent + host.unit;
  return movedText(ctx.source, donor, [donor.start, donor.end], [from, to], renames);
}

export const deadCode: PyTransform = {
  id: 'dead-code',
  run(ctx) {
    const { source, rng, edits, book } = ctx;
    const target = Math.min(ctx.size * GROWTH, SIZE_CAP);
    const limit = Math.min(target * 1.1, SIZE_CAP);
    let size = source.length;
    const allHosts = hosts(ctx);
    const allDonors = donors(ctx);
    if (allHosts.length === 0 || allDonors.length === 0) return 0;
    const flags = new Map<Host, string>();
    const flagged = new Set<Host>();
    const seen = new Map<PyNode, number>();
    let blocks = 0;
    let misses = 0;
    for (let tries = 0; size < target && blocks < MOST_BLOCKS && tries < MOST_BLOCKS * 4; tries++) {
      const host = rng.pick(allHosts);
      // A donor seen too big for what is left stays too big.
      const room = limit - size;
      const choices = allDonors.filter((donor) => (seen.get(donor) ?? 0) <= room);
      const donor = choices.length > 0 ? rng.pick(choices) : undefined;
      const flag =
        flags.get(host) ?? rng.shuffle(ctx.pools.flags).find((f) => book.take(host.scope, f));
      if (flag) flags.set(host, flag);
      const copy = donor && flag && copyOf(ctx, donor, host);
      if (!donor || !flag || !copy) {
        if (++misses >= MOST_MISSES) break;
        continue;
      }
      const block = `if ${flag}:\n${host.indent}${host.unit}${copy}`;
      const grows = block.length + 1 + host.indent.length;
      seen.set(donor, grows);
      if (size + grows > limit) {
        if (++misses >= MOST_MISSES) break;
        continue;
      }
      misses = 0;
      if (!flagged.has(host)) {
        const [first] = statementsOf(host.body) as [PyNode];
        const line = `${flag} = False`;
        const comment = `# ${rng.pick(ctx.pools.comments.stale)}`;
        if (isDocstring(source, first)) {
          edits.insert(first.end, `\n${host.indent}${comment}\n${host.indent}${line}`);
        } else {
          edits.insert(first.start, `${comment}\n${host.indent}${line}\n${host.indent}`);
        }
        flagged.add(host);
        size += comment.length + line.length + 2 * (host.indent.length + 1);
      }
      const spot = rng.pick(host.spots);
      edits.insert(spot.start, `${block}\n${host.indent}`);
      size += grows;
      blocks++;
    }
    return blocks;
  },
};
