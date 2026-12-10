/**
 * Dead code that looks alive: old copies of the file's functions as function literals nothing
 * calls, `var _ = func(...) ... { ... }`, each after the function it copies, with its own names
 * made old (total becomes total_old), until the file is about twenty times its size. A method's
 * copy takes its receiver as its first parameter.
 *
 * Why it is safe: `_` declares nothing, so a copy can clash with no name, in this file or another
 * of the package. Making a function value runs none of its code, and nothing refers to `_`, so
 * the copies change no order of initialization and start no cycle. A copy stands at package
 * level, where the function it copies stands, so its free names mean the same; its own are new
 * names no other spells there.
 *
 * Left alone: generic functions and methods of generic types (a literal has no type
 * parameters), functions with anything written on one line in them, which gofmt might no
 * longer keep so with longer names, and names gofmt lines up.
 */
import { SIZE_CAP } from '../../growth.ts';
import { fillSnake } from '../../identifiers.ts';
import { walk } from '../../tree-sitter.ts';
import { isUsableGoName } from '../names.ts';
import type { Variable, VariableKind } from '../scopes.ts';
import { fieldOf, type GoNode, NAME_TYPES, namedChildren, textOf } from '../tree.ts';
import type { GoContext, GoTransform } from './types.ts';

/** Summit grows a file to twenty times the size it came in at, up to the cap. */
const GROWTH = 20;
/** Upper bound on copies per file, so a file of many tiny functions cannot take forever. */
const MOST_COPIES = 400;
/** Copies in a row that were too big, before the file counts as grown enough. */
const MOST_MISSES = 8;

/** The declarations a copy renames. */
const RENAMED: ReadonlySet<VariableKind> = new Set([
  'var',
  'const',
  'parameter',
  'result',
  'receiver',
  'label',
]);

interface Replacement {
  start: number;
  end: number;
  text: string;
}

/** The source between two offsets with the replacements inside it made. */
function textWith(source: string, start: number, end: number, all: readonly Replacement[]) {
  let text = '';
  let at = start;
  for (const r of all.filter((r) => r.start >= start && r.end <= end)) {
    text += source.slice(at, r.start) + r.text;
    at = r.end;
  }
  return text + source.slice(at, end);
}

/** Whether a parameter list gives its parameters names. */
function namesParameters(list: GoNode): boolean {
  return namedChildren(list).some((declaration) =>
    declaration.children.some((child) => child.field === 'name' && child.named),
  );
}

/** The functions and methods a copy can be made of. */
function donors(ctx: GoContext): GoNode[] {
  const { source, root } = ctx;
  return root.children.filter((fn) => {
    if (fn.type !== 'function_declaration' && fn.type !== 'method_declaration') return false;
    if (!fieldOf(fn, 'body') || fieldOf(fn, 'type_parameters')) return false;
    if (
      ctx.analysis.oneLiners.some((one) => one.node.start >= fn.start && one.node.end <= fn.end)
    ) {
      return false;
    }
    const receiver = fieldOf(fn, 'receiver');
    if (!receiver) return true;
    // A method of a generic type, `func (l *List[T])`, or one whose receiver has a name and its
    // parameters none: a literal's parameters all have names or none does.
    if (textOf(source, receiver).includes('[')) return false;
    const params = fieldOf(fn, 'parameters');
    return !(
      params &&
      namedChildren(params).length > 0 &&
      !namesParameters(params) &&
      namesParameters(receiver)
    );
  });
}

/**
 * The first old-looking version of a name that `ok` accepts, from the pools' patterns in
 * snake_case and then numbered: total_old, old_total, … total_old2, total_old3…
 */
function oldName(ctx: GoContext, name: string, ok: (candidate: string) => boolean) {
  const styles = [...new Set(ctx.pools.names.old.map((pattern) => fillSnake(pattern, name)))];
  const numbered = Array.from({ length: 20 }, (_, n) => `${styles[0] ?? name}${n + 2}`);
  return [...styles, ...numbered].find(ok);
}

/** The variables declared inside a function: its parameters, results, receiver and locals. */
function ownVariables(ctx: GoContext, fn: GoNode): Variable[] {
  return ctx.analysis.all
    .filter((scope) => scope.node.start >= fn.start && scope.node.end <= fn.end)
    .flatMap((scope) => [...scope.variables.values(), ...scope.labels.values()]);
}

/** An old copy of a function as a function literal, its own names made old. */
function copyOf(ctx: GoContext, fn: GoNode): string | undefined {
  const { source } = ctx;
  const spelled = new Set<string>();
  walk(fn, (node) => {
    if (NAME_TYPES.has(node.type)) spelled.add(textOf(source, node));
  });
  const taken = new Set<string>();
  const replacements: Replacement[] = [];
  for (const variable of ownVariables(ctx, fn)) {
    if (!RENAMED.has(variable.kind) || variable.frozen) continue;
    const old = oldName(
      ctx,
      variable.name,
      (candidate) => isUsableGoName(candidate) && !spelled.has(candidate) && !taken.has(candidate),
    );
    if (!old) continue;
    taken.add(old);
    for (const node of variable.occurrences) {
      replacements.push({ start: node.start, end: node.end, text: old });
    }
  }
  replacements.sort((a, b) => a.start - b.start);
  const params = fieldOf(fn, 'parameters');
  const body = fieldOf(fn, 'body');
  if (!params || !body) return undefined;
  const receiver = fieldOf(fn, 'receiver');
  let list = textWith(source, params.start + 1, params.end - 1, replacements);
  if (receiver) {
    let first = textWith(source, receiver.start + 1, receiver.end - 1, replacements).trim();
    if (!namesParameters(receiver) && namesParameters(params)) first = `_ ${first}`;
    // Parameters a line each stay so: `func(\n\tr *T,\n\tn int,\n)`.
    if (list.trim() === '') list = first;
    else if (list.startsWith('\n')) list = `\n\t${first},${list}`;
    else list = `${first}, ${list}`;
  }
  return `func(${list})${textWith(source, params.end, body.end, replacements)}`;
}

export const deadCode: GoTransform = {
  id: 'dead-code',
  movesLines: true,
  run(ctx) {
    const { source, rng, edits } = ctx;
    const target = Math.min(ctx.size * GROWTH, SIZE_CAP);
    const limit = Math.min(target * 1.1, SIZE_CAP);
    const all = donors(ctx);
    if (all.length === 0) return 0;
    const copies = new Map<GoNode, string | undefined>();
    const spaced = new Set<number>();
    let size = source.length;
    let made = 0;
    let misses = 0;
    for (let tries = 0; size < target && made < MOST_COPIES && tries < MOST_COPIES * 4; tries++) {
      const fn = rng.pick(all);
      if (!copies.has(fn)) copies.set(fn, copyOf(ctx, fn));
      const copy = copies.get(fn);
      const comment = rng.pick(ctx.pools.comments.stale);
      const block = `\n\n// ${comment}\nvar _ = ${copy}`;
      if (!copy || size + block.length > limit) {
        if (++misses >= MOST_MISSES) break;
        continue;
      }
      misses = 0;
      const lineEnd = source.indexOf('\n', fn.end);
      edits.insert(lineEnd === -1 ? source.length : lineEnd, block);
      // gofmt puts a blank line between a var and a func declared next to it.
      const next = lineEnd === -1 ? undefined : source[lineEnd + 1];
      if (next !== undefined && next !== '\n' && !spaced.has(lineEnd)) {
        edits.insert(lineEnd + 1, '\n');
        spaced.add(lineEnd);
      }
      size += block.length;
      made++;
    }
    return made;
  },
};
