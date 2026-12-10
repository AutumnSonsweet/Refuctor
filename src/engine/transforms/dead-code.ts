import traverse, { type Binding, type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import { print, printNode } from '../ast.ts';
import { SIZE_CAP } from '../growth.ts';
import { fillName } from '../identifiers.ts';
import { type NameBook, renameBinding } from '../names.ts';
import {
  containsDecorator,
  isThisParameter,
  OUTSIDE_DECORATORS,
  TypeUses,
  typeNames,
} from '../typescript.ts';
import { bookFor } from './shared/bindings.ts';
import { callContext, spelled } from './shared/functions.ts';
import type { Transform, TransformContext } from './types.ts';

type Fn = NodePath<t.Function>;

/** Summit grows a file to twenty times its size, up to the cap. */
const GROWTH = 20;
/** Upper bound on blocks per file, so a file of many tiny functions cannot take forever. */
const MOST_BLOCKS = 400;
/** Copies in a row that were too big, before the file counts as grown enough. */
const MOST_MISSES = 8;

/** How many columns the host's body statements are indented by when printed. */
function indentOf(host: Fn): number {
  let depth = 1;
  for (let p: NodePath | null = host.parentPath; p; p = p.parentPath) {
    if (p.isBlockStatement() || p.isClassBody() || p.isObjectExpression() || p.isSwitchCase())
      depth++;
  }
  return depth * 2;
}

function hosts(program: NodePath<t.Program>): Fn[] {
  const out: Fn[] = [];
  program.traverse({
    ...OUTSIDE_DECORATORS,
    Function(path) {
      if (t.isBlockStatement(path.node.body)) out.push(path);
    },
  });
  return out;
}

/**
 * Functions whose body can be pasted into a function of the same kind: no `super`, and no
 * decorator, which the copy would hold again.
 */
function donors(program: NodePath<t.Program>): Fn[] {
  const out: Fn[] = [];
  const decorated = containsDecorator(program.node);
  program.traverse({
    ...OUTSIDE_DECORATORS,
    Function(path) {
      const fn = path.node;
      if (!t.isBlockStatement(fn.body) || fn.body.body.length === 0) return;
      if (
        !(
          t.isFunctionDeclaration(fn) ||
          t.isFunctionExpression(fn) ||
          t.isArrowFunctionExpression(fn)
        )
      )
        return;
      if (callContext(fn).sup || (decorated && containsDecorator(fn))) return;
      out.push(path);
    },
  });
  return out;
}

/** No sloppy code in strict code: everything else the copy needs comes with its own function. */
function fits(donor: Fn, host: Fn, strict: (fn: Fn) => boolean): boolean {
  return !strict(host) || strict(donor);
}

/** What a TypeScript donor's copy needs from around it to type-check: names of values and types. */
interface Needs {
  /** Each value the copy reads from outside it, with the binding it means, if any. */
  values: Map<string, Binding | undefined>;
  types: Set<string>;
}

/** A parameter TypeScript knows the type of: annotated, or given a default to infer it from. */
function isTyped(param: t.Node): boolean {
  return t.isAssignmentPattern(param) || Boolean('typeAnnotation' in param && param.typeAnnotation);
}

/**
 * What a TypeScript donor's copy needs from where it lands, or undefined when it cannot have it.
 * The copy declares the donor's parameters again with their types, so every one must have a
 * type; and it cannot know what `this` is.
 */
function needsOf(donor: Fn): Needs | undefined {
  const { node } = donor;
  if (callContext(node).self || isThisParameter(node.params[0])) return undefined;
  if (!node.params.every(isTyped)) return undefined;
  const ownTypes = typeNames(node);
  const needs: Needs = { values: new Map(), types: new Set() };
  const value = (path: NodePath, name: string) => {
    const binding = path.scope.getBinding(name);
    if (!declaredIn(binding, donor)) needs.values.set(name, binding);
  };
  const type = (id: t.Identifier | undefined) => {
    if (id && !ownTypes.has(id.name)) needs.types.add(id.name);
  };
  donor.traverse({
    ReferencedIdentifier(path) {
      if (path.isIdentifier()) value(path, path.node.name);
    },
    TSTypeQuery(path) {
      const id = leftmostOf(path.node.exprName);
      if (id) value(path, id.name);
    },
    TSTypeReference(path) {
      type(leftmostOf(path.node.typeName));
    },
    'TSClassImplements|TSInterfaceHeritage'(
      path: NodePath<t.TSClassImplements | t.TSInterfaceHeritage>,
    ) {
      type(leftmostOf(path.node.expression));
    },
  });
  return needs;
}

/** Whether the function, or a scope inside it, declares the binding. */
function declaredIn(binding: Binding | undefined, fn: Fn): boolean {
  return (
    binding !== undefined && (binding.scope.path === fn || binding.scope.path.isDescendant(fn))
  );
}

/**
 * Adds what a copy of the donor needs to what the host needs, and to what every donor around the
 * host needs, as the copy goes into all of them: what the copy reads is the same binding at the
 * host as at the donor, or it would not have landed there. Returns the donors that grew.
 */
function bring(donor: Fn, host: Fn, needs: ReadonlyMap<t.Node, Needs | undefined>): t.Node[] {
  const brought = needs.get(donor.node);
  if (!brought) return [];
  const grown: t.Node[] = [];
  for (let path: NodePath | null = host; path; path = path.parentPath) {
    const own = needs.get(path.node);
    if (!own || !path.isFunction()) continue;
    for (const [name, binding] of brought.values)
      if (!declaredIn(binding, path)) own.values.set(name, binding);
    for (const type of brought.types) own.types.add(type);
    grown.push(path.node);
  }
  return grown;
}

function leftmostOf(name: t.Node): t.Identifier | undefined {
  if (t.isIdentifier(name)) return name;
  if (t.isTSQualifiedName(name)) return leftmostOf(name.left);
  return undefined;
}

/** How many times each type name is declared in the file, and how many of those at its top. */
interface TypeCounts {
  all: ReadonlyMap<string, number>;
  top: ReadonlyMap<string, number>;
}

function typeCounts(file: t.File): TypeCounts {
  const top = new Map<string, number>();
  for (const statement of file.program.body) {
    const node = declarationOf(statement);
    const declares =
      t.isTSInterfaceDeclaration(node) ||
      t.isTSTypeAliasDeclaration(node) ||
      t.isTSEnumDeclaration(node) ||
      t.isClassDeclaration(node) ||
      t.isTSModuleDeclaration(node);
    const id = declares ? node.id : undefined;
    if (t.isIdentifier(id)) top.set(id.name, (top.get(id.name) ?? 0) + 1);
  }
  return { all: typeNames(file), top };
}

function declarationOf(statement: t.Statement): t.Node | null | undefined {
  return t.isExportNamedDeclaration(statement) || t.isExportDefaultDeclaration(statement)
    ? statement.declaration
    : statement;
}

/**
 * Whether a TypeScript copy can mean, wherever it lands, what the donor meant: every type it
 * names, and every value it reads that nothing declares, is declared only at the top of the
 * file or nowhere in it, so nothing nearer the host can stand for it.
 */
function portable(needs: Needs, counts: TypeCounts): boolean {
  const topLevel = (name: string) => (counts.all.get(name) ?? 0) === (counts.top.get(name) ?? 0);
  for (const [name, binding] of needs.values) if (!binding && !topLevel(name)) return false;
  return [...needs.types].every(topLevel);
}

/** Whether every value the copy reads from outside is the same binding where it lands. */
function sameValues(needs: Needs, bindingAt: (name: string) => Binding | undefined): boolean {
  for (const [name, binding] of needs.values) if (bindingAt(name) !== binding) return false;
  return true;
}

/**
 * The first old-looking version of the name, of the patterns `old` (`NamePools`), that `ok`
 * accepts: total_old, totalOld… then total_old2, total_old3…
 */
function oldName(name: string, old: readonly string[], ok: (candidate: string) => boolean): string {
  for (let n = 0; ; n++) {
    const pattern = old[n];
    const candidate = pattern ? fillName(pattern, name) : `${name}_old${n - old.length + 2}`;
    if (ok(candidate)) return candidate;
  }
}

/**
 * A copy of the donor with every name it declares for itself, parameters included, renamed to
 * something old: total becomes total_old. The copy is built in a file of its own, so the renames
 * see only the copy.
 */
function copyOf(
  donor: Fn,
  host: Fn,
  book: NameBook,
  { mode, typed, refused, pools }: TransformContext,
): t.Function | undefined {
  const clone = t.cloneNode(donor.node, true, true);
  // An anonymous `export default function () {}` is a declaration only beside its export.
  const fn = t.isFunctionDeclaration(clone) && !clone.id ? t.toExpression(clone) : clone;
  const statement = t.isFunctionDeclaration(fn) ? fn : t.expressionStatement(fn as t.Expression);
  const scratch = t.file(t.program([statement], [], mode === 'module' ? 'module' : 'script'));
  let fnPath: Fn | undefined;
  traverse(scratch, {
    Function(path) {
      fnPath = path;
      path.stop();
    },
  });
  if (!fnPath) return undefined;
  const inCopy = spelled(fn);
  const types = typed ? new TypeUses(fnPath) : undefined;
  // The function's own scope: parameters and body. A declaration's own name lives outside it.
  // These renames need not ask the scope rules: the copy never runs, and nothing outside it
  // names what it declares.
  for (const [name, binding] of Object.entries(fnPath.scope.bindings)) {
    // Where tsc refuses names nobody reads, one it lets go unread for its `_` keeps the `_`.
    const quiet = refused.size > 0 && name.startsWith('_') && !binding.referenced;
    const fresh = oldName(
      name,
      pools.names.old,
      (c) => (!quiet || c.startsWith('_')) && !inCopy.has(c) && book.take(host.scope, c),
    );
    renameBinding(binding, fresh, types);
    inCopy.add(fresh);
  }
  return fnPath.node;
}

/**
 * `if (FLAG) { (function () { …copy })(); }`, the copy inside a function of the donor's kind.
 * In TypeScript the function keeps the donor's typed parameters and is not called, which would
 * take arguments of those types: `if (FLAG) { (function (total_old: number) { …copy }); }`.
 */
function deadBlock(flag: string, copy: t.Function, typed: boolean): t.IfStatement {
  const fn = t.functionExpression(
    null,
    typed ? (copy.params as t.FunctionParameter[]) : [],
    t.blockStatement((copy.body as t.BlockStatement).body),
    Boolean(copy.generator),
    Boolean(copy.async),
  );
  if (typed) {
    fn.typeParameters = copy.typeParameters ?? null;
    fn.returnType = copy.returnType ?? null;
  }
  return t.ifStatement(
    t.identifier(flag),
    t.blockStatement([t.expressionStatement(typed ? fn : t.callExpression(fn, []))]),
  );
}

/** What the block adds to the printed file, every line indented as deep as the host's body. */
function growthOf(block: t.Statement, host: Fn): number {
  const printed = printNode(block);
  return printed.length + 1 + (printed.split('\n').length + 1) * indentOf(host);
}

/** Puts the block somewhere after the flag, which goes first in the body the first time. */
function plant(host: Fn, flag: string, block: t.Statement, first: boolean, ctx: TransformContext) {
  const body = (host.node.body as t.BlockStatement).body;
  if (first) {
    const declaration = t.variableDeclaration('const', [
      t.variableDeclarator(t.identifier(flag), t.booleanLiteral(false)),
    ]);
    t.addComment(declaration, 'leading', ` ${ctx.rng.pick(ctx.pools.comments.stale)}`, true);
    body.unshift(declaration);
  }
  body.splice(1 + ctx.rng.int(body.length), 0, block);
}

/** The functions whose bodies may be copied, and which of them suit a host. */
interface Donors {
  /** What each TypeScript donor's copy needs (`needsOf`), by its node. */
  needs: Map<t.Node, Needs | undefined>;
  suitedFor(host: Fn): Fn[];
  /** The donors that took in copies, so what they need may have grown. */
  grown: Set<t.Node>;
}

/**
 * The file's donors, none when it has none. In TypeScript, only those whose copies can
 * type-check, and a copy lands only where every value it reads is the same binding.
 */
function donorsOf({ program, typed, file }: TransformContext): Donors | undefined {
  const needs = new Map<t.Node, Needs | undefined>();
  const all = donors(program).filter((d) => {
    if (!typed) return true;
    needs.set(d.node, needsOf(d));
    return needs.get(d.node) !== undefined;
  });
  if (all.length === 0) return undefined;
  const counts = typed ? typeCounts(file) : undefined;
  const portables = new Set(
    all.filter((d) => !counts || portable(needs.get(d.node) as Needs, counts)),
  );

  const strictness = new Map<Fn, boolean>();
  const strict = (fn: Fn) => {
    const known = strictness.get(fn) ?? fn.isInStrictMode();
    strictness.set(fn, known);
    return known;
  };
  // Planting edits nodes, not scopes, so the bindings a host sees stay the same throughout.
  const bindings = new Map<Fn, Map<string, Binding | undefined>>();
  const bindingAt = (host: Fn) => (name: string) => {
    let known = bindings.get(host);
    if (!known) {
      known = new Map();
      bindings.set(host, known);
    }
    if (!known.has(name)) known.set(name, host.scope.getBinding(name));
    return known.get(name);
  };
  const lands = (donor: Fn, host: Fn) =>
    !counts || sameValues(needs.get(donor.node) as Needs, bindingAt(host));
  // Which donors suit a host stays the same too, but for those that took in copies since.
  const suited = new Map<Fn, Fn[]>();
  const grown = new Set<t.Node>();
  const suitedFor = (host: Fn) => {
    let list = suited.get(host);
    if (!list) {
      list = all.filter((d) => fits(d, host, strict) && portables.has(d) && lands(d, host));
      suited.set(host, list);
    }
    return grown.size ? list.filter((d) => !grown.has(d.node) || lands(d, host)) : list;
  };
  return { needs, suitedFor, grown };
}

/** What planting keeps track of across the blocks of a file. */
interface Planting {
  book: NameBook;
  /** Each host's flag, once it has one. */
  flags: Map<t.Node, string>;
  /** How much a donor's last copy would have grown the file. */
  seen: Map<Fn, number>;
}

/** A block to plant in a host: a donor's copy under the host's flag. */
interface Plan {
  donor: Fn;
  flag: string;
  block: t.IfStatement;
  grows: number;
}

/**
 * A copy of a suitable donor for the host, under its flag: 'miss' when no donor gives one in the
 * `room` left, 'no-flag' when the host has no flag and no name is left for one.
 */
function planFor(
  host: Fn,
  pool: Donors,
  room: number,
  { book, flags, seen }: Planting,
  ctx: TransformContext,
): Plan | 'miss' | 'no-flag' {
  // A donor seen too big for what is left stays too big: copies only grow.
  const choices = pool.suitedFor(host).filter((d) => (seen.get(d) ?? 0) <= room);
  const donor = choices.length > 0 ? ctx.rng.pick(choices) : undefined;
  const copy = donor && copyOf(donor, host, book, ctx);
  if (!donor || !copy || !t.isBlockStatement(copy.body) || copy.body.body.length === 0)
    return 'miss';
  const flag =
    flags.get(host.node) ?? ctx.rng.shuffle(ctx.pools.flags).find((f) => book.take(host.scope, f));
  if (!flag) return 'no-flag';
  flags.set(host.node, flag);
  const block = deadBlock(flag, copy, ctx.typed);
  const grows = growthOf(block, host);
  seen.set(donor, grows);
  return { donor, flag, block, grows };
}

/**
 * Dead code that looks alive: copies of other functions' bodies under feature flags that have
 * been off for years, `const ENABLE_2017_PROMO = false; if (ENABLE_2017_PROMO) { ... }`, until
 * the file is about twenty times its size.
 *
 * The flag is a fresh local constant declared first in the host function, so the block can never
 * run. The copy only has to parse where it lands, and it brings its own function of the donor's
 * kind, so `await`, `yield`, `return`, labels and `var` all stay inside it, and the host's stack
 * frame does not grow with it. Its own names get an old-looking twist: total becomes total_old.
 */
export const deadCode: Transform = {
  id: 'dead-code',
  run(ctx) {
    const target = Math.min(ctx.size * GROWTH, SIZE_CAP);
    const limit = Math.min(target * 1.1, SIZE_CAP);
    let size = print(ctx.file).length;
    if (size >= target) return 0;
    const allHosts = hosts(ctx.program);
    const pool = donorsOf(ctx);
    if (allHosts.length === 0 || !pool) return 0;

    const planting: Planting = { book: bookFor(ctx), flags: new Map(), seen: new Map() };
    const flagged = new Set<t.Node>();
    let blocks = 0;
    let misses = 0;
    for (let tries = 0; size < target && blocks < MOST_BLOCKS && tries < MOST_BLOCKS * 4; tries++) {
      const host = ctx.rng.pick(allHosts);
      const plan = planFor(host, pool, limit - size, planting, ctx);
      if (plan === 'no-flag') continue;
      // Copies of copies grow fast: skip one that would overshoot by much, and stop when only
      // those are left.
      if (plan === 'miss' || size + plan.grows > limit) {
        if (++misses >= MOST_MISSES) break;
        continue;
      }
      misses = 0;
      plant(host, plan.flag, plan.block, !flagged.has(host.node), ctx);
      for (const node of bring(plan.donor, host, pool.needs)) pool.grown.add(node);
      flagged.add(host.node);
      planting.book.mention(host.scope, spelled(plan.block));
      size += plan.grows;
      blocks++;
    }
    return blocks;
  },
};
