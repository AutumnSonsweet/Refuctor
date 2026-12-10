/**
 * Puts back the names of the functions the renames touched, in a file that reads function names:
 * `handler.__name__`, `func.__qualname__`, `%(funcName)s` in a log format. A renamed function
 * keeps its first name for callers anyway, bound right after its definition; this puts the name
 * back where Python itself keeps it, so what those reads see is what they saw before.
 *
 * One helper at the top of the module does it, called right after each definition, before
 * anything can get hold of the function: it sets `__name__` and `__qualname__`, and gives the
 * function a copy of its code with the old names in it, which tracebacks, frames, logging and
 * profilers read. The functions defined inside it are made from that code, so they come out with
 * their old names too, without a cost when they run. For the functions in a method the call goes
 * in the class body, right after the method, and runs once as the class is made; the method keeps
 * its own name, and only its code changes. A copy of a function (`clone-functions.ts`) gets the
 * first name of the function it copies. Python 3.10 has no `co_qualname`: there the
 * qualified names of inner functions are strings among the code's constants, which it rewrites.
 * Python 3.14 gives an annotated function an `__annotate__` function named after it, renamed too.
 */
import { heldBy } from '../hazards.ts';
import type { Scope, Variable } from '../scopes.ts';
import type { PyNode } from '../tree.ts';
import { fileUnitOf } from './blocks.ts';
import { addLinesToHead } from './head.ts';
import type { PyContext } from './types.ts';

/**
 * The helper's body, after its `def` line: Python 3.10 to 3.14 alike. It takes the builtins it
 * calls from `builtins` itself, as the module may bind any of those names to something else.
 * Written with four spaces a level, which `indented` turns into the file's own.
 */
const BODY = [
  '    from builtins import getattr, hasattr, isinstance, len, max, str, tuple, type',
  '    top = fn.__qualname__',
  '    def old(qual):',
  '        found = [new for new in names if qual == new or qual.startswith(new + ".")]',
  '        best = max(found, key=len, default=None)',
  '        return qual if best is None else names[best] + qual[len(best):]',
  '    def redo(code, qual):',
  '        consts = []',
  '        for const in code.co_consts:',
  '            if isinstance(const, type(code)):',
  '                inner = getattr(const, "co_qualname", None)',
  '                local = ".<locals>." if code.co_flags & 2 else "."',
  '                const = redo(const, inner or qual + local + const.co_name)',
  '            elif isinstance(const, str) and const.startswith(top + ".<locals>."):',
  '                const = old(const)',
  '            consts.append(const)',
  '        changes = {"co_consts": tuple(consts), "co_name": old(qual).rsplit(".", 1)[-1]}',
  '        if hasattr(code, "co_qualname"):',
  '            changes["co_qualname"] = old(qual)',
  '        return code.replace(**changes)',
  '    fn.__code__ = redo(fn.__code__, top)',
  '    fn.__qualname__ = old(top)',
  '    fn.__name__ = fn.__qualname__.rsplit(".", 1)[-1]',
  '    if getattr(fn, "__annotate__", None) is not None:',
  '        fn.__annotate__.__qualname__ = old(top) + ".__annotate__"',
  '    return fn',
];

/** The lines, with each four spaces they start with made one `unit`. */
function indented(lines: readonly string[], unit: string): string[] {
  return lines.map((line) => {
    const text = line.trimStart();
    return unit.repeat((line.length - text.length) / 4) + text;
  });
}

/** `"total": "get_total"`, a Python dict entry. JSON's strings are Python's for these names. */
const entry = ([now, before]: readonly [string, string]) =>
  `${JSON.stringify(now)}: ${JSON.stringify(before)}`;

/**
 * The outermost function of a qualified name, `Shop.total` or `get_total`, as the module holds
 * it, through the classes it is in: its one `def`, and how the code right after it reaches the
 * function, a module-level one by its name.
 */
function topFunction(ctx: PyContext, top: string): { definition: PyNode; access: string } {
  const parts = top.split('.');
  let scope: Scope = ctx.analysis.module;
  for (const [i, part] of parts.entries()) {
    const variable: Variable | undefined = scope.variables.get(part);
    const [binding, ...rest] = variable?.bindings ?? [];
    if (!variable || !binding?.definition || rest.length > 0) break;
    if (i === parts.length - 1) {
      if (binding.kind !== 'function') break;
      const atTop = scope.kind === 'module';
      if (atTop && binding.definition.parent?.type === 'decorated_definition') break;
      const access = atTop ? part : heldBy(ctx.source, ctx.analysis, variable);
      if (access) return { definition: binding.definition, access };
      break;
    }
    const inner = ctx.analysis.all.find((s) => s.node === binding.definition);
    if (binding.kind !== 'class' || !inner) break;
    scope = inner;
  }
  throw new Error(`no plain definition of ${top}`);
}

/**
 * Writes the helper and its calls for every function in `ctx.keptNames`, and returns how many
 * names it puts back. A call goes right after the definition of the outermost function, in the
 * module or in the body of its class, and runs once. Throws when it cannot put back every name,
 * as the file then must not keep any of the renames.
 */
export function keepNames(ctx: PyContext): number {
  const module = ctx.analysis.module;
  const byTop = new Map<string, [string, string][]>();
  for (const pair of ctx.keptNames) {
    const top = pair[0].split('.<locals>.')[0] as string;
    // The function's own name first, then those of the functions inside it.
    const pairs = byTop.get(top) ?? [];
    byTop.set(top, pair[0] === top ? [pair, ...pairs] : [...pairs, pair]);
  }
  const helper = ctx.book.bind(module, ctx.pyPools.names.keepName);
  if (!helper) throw new Error('no name left for the helper');
  for (const [top, pairs] of byTop) {
    const { definition, access } = topFunction(ctx, top);
    ctx.edits.statementAfter(definition, `${helper}(${access}, {${pairs.map(entry).join(', ')}})`);
  }
  const note = `# ${ctx.rng.pick(ctx.pyPools.keptNamesNote)}`;
  // Indented as the file is, with tabs in a file of tabs.
  const body = indented(BODY, fileUnitOf(ctx.source, ctx.root));
  addLinesToHead(ctx, [note, `def ${helper}(fn, names):`, ...body]);
  return ctx.keptNames.size;
}
