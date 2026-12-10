/**
 * The do-everything function, Go's way: functions of the file that take and return the same
 * types move into one, `doAll(mode int, a int, b string) (int, error)`, as the cases of a switch
 * on a number. The originals stay behind as functions that only call it with their number, so
 * every other use keeps working, and some callers call doAll directly with a magic number.
 *
 * Why it is safe:
 * - Each body runs as it did: its parameters become doAll's, named none of the names any of the
 *   bodies spells, and its locals stay in its case, a block of its own. A function with results
 *   ends in a terminating statement, so its case does, and a switch with a `default` that panics
 *   ends doAll; no `break` in a body leaves the switch, as each is inside a statement of its own.
 * - Only bodies whose meaning does not hang on being a function's whole body move: no named
 *   results, no `defer` or `recover`, no labels or `goto`, and no `:=` at the top of the body
 *   that sets a parameter, which in a case would declare a new variable instead.
 * - doAll's name is spelled nowhere in the package (`top-level.ts`). A call goes to it directly
 *   only outside the functions that move, with its arguments on one line, and not deferred; and
 *   only with an argument a parameter, or its last spread into the variadic one, `f(xs...)`. A
 *   call's results passed on, `f(g())`, are passed to a function's parameters alone, and doAll
 *   takes a number before them.
 * - A function that may come round to itself (`calls.ts`) stays as it is, as every level of its
 *   recursion would take one more frame; so does a test helper that calls `Helper()`.
 * - So does one whose last parameter is `...any` or `...interface{}`: go vet takes a function
 *   that passes such arguments on to fmt.Printf or fmt.Print for a wrapper of it, and doAll would
 *   be one, whose every call vet checked as a call of fmt.Printf or fmt.Print.
 *
 * Left alone: methods, generic functions, exported functions, `main`, functions with a directive
 * above them, a signature over several lines, a body over fifteen lines, or a raw string or block
 * comment over several lines, whose text a new indentation would change; and functions written
 * on one line among others, whose bodies gofmt lines up.
 */
import { shareOf } from '../../growth.ts';
import { walk } from '../../tree-sitter.ts';
import type { Words } from '../index.ts';
import { alignedLine } from '../lines.ts';
import { isUsableGoName, spelledNames } from '../names.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, fieldsOf, type GoNode, namedChildren, textOf } from '../tree.ts';
import { declarationAround, hasDirective, holdsVerbatim, mayResize } from './blocks.ts';
import { callsHelper, recursiveFunctions } from './calls.ts';
import { isPredeclared, meansPredeclared } from './predeclared.ts';
import { arity, namedParameters, type Signature, signatureOf } from './signatures.ts';
import { bindTopLevel, topLevelWords } from './top-level.ts';
import type { GoContext, GoTransform } from './types.ts';

/** Most lines a body that moves may have between its braces. */
const LONGEST_BODY = 15;

/** Statements whose meaning hangs on the function they are in. */
const OWN_STATEMENTS = new Set(['defer_statement', 'goto_statement', 'labeled_statement']);

/** A function whose body may move into a case of doAll. */
interface Member {
  readonly fn: GoNode;
  readonly variable: Variable;
  readonly signature: Signature;
  /** Its parameters' variables, one a position, none where a parameter has no name or is `_`. */
  readonly params: readonly (Variable | undefined)[];
}

/** Whether a body holds something whose meaning hangs on being a function's whole body. */
function needsItsFunction(ctx: GoContext, body: GoNode, params: ReadonlySet<string>): boolean {
  let found = false;
  walk(body, (node) => {
    if (OWN_STATEMENTS.has(node.type)) found = true;
    const recovers = node.type === 'identifier' && textOf(ctx.source, node) === 'recover';
    if (recovers && meansPredeclared(ctx, node)) found = true;
  });
  // `x, err := f()` sets a parameter `x` at the top of a function, but in a block of its own it
  // declares a new one.
  const sets = namedChildren(body).some(
    (statement) =>
      statement.type === 'short_var_declaration' &&
      fieldsOf(statement, 'left')
        .flatMap((list) => namedChildren(list))
        .some((name) => params.has(textOf(ctx.source, name))),
  );
  return found || sets;
}

/**
 * Whether a body may be written again inside a case: one statement on its line, or lines of
 * their own between braces that start and end lines, fifteen at most.
 */
function fitsCase(ctx: GoContext, body: GoNode): boolean {
  const { lines } = ctx.analysis;
  const inner = ctx.source.slice(body.start + 1, body.end - 1);
  if (!inner.includes('\n')) return namedChildren(body).length <= 1;
  const count = lines.lineOf(body.end) - lines.lineOf(body.start) - 1;
  return count <= LONGEST_BODY && /^[ \t]*\n/.test(inner) && inner.endsWith('\n');
}

/** The variables of a function's parameters, one a position. */
function paramsOf(ctx: GoContext, fn: GoNode): (Variable | undefined)[] {
  return namedChildren(fieldOf(fn, 'parameters') as GoNode).flatMap((declaration) => {
    const names = fieldsOf(declaration, 'name');
    if (names.length === 0) return [undefined];
    return names.map((name) => {
      const variable = ctx.analysis.variableAt.get(name);
      return variable && variable.name !== '_' ? variable : undefined;
    });
  });
}

/** Whether a signature's last parameter takes any number of values of any type. */
function takesAnything(signature: Signature): boolean {
  const last = signature.parameters.at(-1);
  return last?.variadic === true && /^(?:any|interface\s*\{\s*\})$/.test(last.type);
}

/** What a signature takes and returns, as one string: the same for functions that may merge. */
function keyOf(signature: Signature): string {
  const takes = signature.parameters.flatMap(({ names, type, variadic }) =>
    Array.from({ length: Math.max(names.length, 1) }, () => (variadic ? `...${type}` : type)),
  );
  return JSON.stringify([takes, signature.results]);
}

/** The function a top-level declaration is, if its body may move. */
function memberOf(ctx: GoContext, fn: GoNode, recursive: ReadonlySet<GoNode>): Member | undefined {
  const { source, analysis } = ctx;
  const name = fn.type === 'function_declaration' ? fieldOf(fn, 'name') : undefined;
  const variable = name && analysis.variableAt.get(name);
  const body = fieldOf(fn, 'body');
  if (!variable || !body || variable.declaration !== name) return undefined;
  if (variable.scope !== analysis.package || recursive.has(fn)) return undefined;
  const signature = signatureOf(ctx, fn);
  const result = fieldOf(fn, 'result');
  const named =
    result?.type === 'parameter_list' &&
    namedChildren(result).some((declaration) => fieldsOf(declaration, 'name').length > 0);
  if (!signature || named || takesAnything(signature) || !isUsableGoName(variable.name))
    return undefined;
  if (hasDirective(source, fn) || holdsVerbatim(source, fn) || callsHelper(source, fn))
    return undefined;
  const params = paramsOf(ctx, fn);
  const names = new Set(params.flatMap((param) => (param ? [param.name] : [])));
  if (needsItsFunction(ctx, body, names) || !fitsCase(ctx, body)) return undefined;
  // A function on one line whose body gofmt lines up with another's keeps its line, and one
  // whose last line gofmt lines up with the next keeps that next to it, rather than doAll.
  const { cells, lines } = analysis;
  const last = lines.lineOf(fn.end);
  if (alignedLine(cells, lines.lineOf(fn.start)) || (cells.has(last) && cells.has(last + 1)))
    return undefined;
  return { fn, variable, signature, params };
}

/** A body as it reads in a case: its parameters renamed, a tab further in. */
function caseBody(ctx: GoContext, member: Member, fresh: readonly string[]): string {
  const { source } = ctx;
  const body = fieldOf(member.fn, 'body') as GoNode;
  const renames = member.params.flatMap((param, i) =>
    (param?.occurrences ?? [])
      .filter((node) => node !== param?.declaration)
      .map((node) => ({ node, name: fresh[i] as string })),
  );
  renames.sort((a, b) => a.node.start - b.node.start);
  let text = '';
  let at = body.start + 1;
  for (const { node, name } of renames) {
    text += source.slice(at, node.start) + name;
    at = node.end;
  }
  text += source.slice(at, body.end - 1);
  if (!text.includes('\n')) return text.trim() ? `\t\t${text.trim()}\n` : '';
  return text
    .slice(text.indexOf('\n') + 1)
    .split('\n')
    .map((line) => (line === '' ? line : `\t${line}`))
    .join('\n');
}

/** Whether a node has a binary expression in it, or is one. */
function holdsBinary(node: GoNode): boolean {
  let found = false;
  walk(node, (inner) => {
    if (inner.type === 'binary_expression') found = true;
  });
  return found;
}

/**
 * Whether a call passes each parameter an argument of its own, or spreads its last argument into
 * the variadic parameter: not the results of another call, `f(g())`, nor a variadic function
 * more arguments or fewer than it has parameters.
 */
function passesEach(args: readonly GoNode[], signature: Signature): boolean {
  if (args.at(-1)?.type === 'variadic_argument') return true;
  if (args.length !== arity(signature)) return false;
  // A call alone hands a variadic function as many values as it returns.
  const [only, ...more] = args;
  const variadic = signature.parameters.at(-1)?.variadic === true;
  return !(variadic && more.length === 0 && only?.type === 'call_expression');
}

/**
 * Whether a call of a merged function may call doAll instead: it passes each parameter an
 * argument (`passesEach`), its arguments are on one line, and none is an only argument with an
 * operator in it, `f(s + "!")`, which gofmt writes without spaces among several,
 * `doAll(2, s+"!")`.
 */
function mayRedirect(
  ctx: GoContext,
  name: GoNode,
  merged: ReadonlySet<GoNode>,
  signature: Signature,
): boolean {
  const call = name.parent;
  const args = call && fieldOf(call, 'arguments');
  if (call?.type !== 'call_expression' || fieldOf(call, 'function') !== name || !args) return false;
  if (call.parent?.type === 'defer_statement' || textOf(ctx.source, args).includes('\n'))
    return false;
  const passed = namedChildren(args);
  if (!passesEach(passed, signature)) return false;
  const [only, ...more] = passed;
  if (only && more.length === 0 && holdsBinary(only)) return false;
  const around = declarationAround(name);
  if (!around || merged.has(around) || hasDirective(ctx.source, around)) return false;
  return mayResize(ctx, call);
}

/** The parameters of doAll after its first: one a position, named the fresh names in order. */
function positions(signature: Signature, fresh: readonly string[]): string[] {
  let at = 0;
  return signature.parameters.map(({ names, type, variadic }) => {
    const count = Math.max(names.length, 1);
    at += count;
    return `${fresh.slice(at - count, at).join(', ')} ${variadic ? '...' : ''}${type}`;
  });
}

/**
 * Merges functions into a new one, those of `merged` that call them left as they are, and
 * returns how many merged: none where no names fit.
 */
function merge(ctx: GoContext, words: Words, group: Member[], merged: Set<GoNode>): number {
  const { source, rng, edits, analysis } = ctx;
  const [first] = group;
  const last = group.at(-1);
  if (!first || !last) return 0;
  const spelled = new Set(group.flatMap(({ fn }) => [...spelledNames(source, analysis, fn)]));
  const free = (name: string) => isUsableGoName(name) && !spelled.has(name);
  const selector = rng.shuffle(ctx.pools.names.godSelectors).find(free);
  const fresh = rng.pick(ctx.pools.names.godParams).filter((n) => free(n) && n !== selector);
  if (!selector || fresh.length < arity(first.signature)) return 0;
  const name = bindTopLevel(ctx, words, rng.shuffle(ctx.pools.godNames).filter(free));
  if (!name) return 0;
  const modes = rng.shuffle(group.map((_, i) => i + 1));
  const returns = first.signature.returns ? ` ${first.signature.returns}` : '';
  const forwarders = group.map((member, i) => {
    const own = namedParameters(member.signature, fresh, new Set([name]));
    const args = [String(modes[i]), ...(own?.passed ? [own.passed] : [])].join(', ');
    const call = `${returns ? 'return ' : ''}${name}(${args})`;
    return own && `func ${member.variable.name}${own.declared}${returns} {\n\t${call}\n}`;
  });
  if (forwarders.some((text) => text === undefined)) return 0;
  const cases = group.map((member, i) => `\tcase ${modes[i]}:\n${caseBody(ctx, member, fresh)}`);
  const takes = [`${selector} int`, ...positions(first.signature, fresh)].join(', ');
  const all =
    `func ${name}(${takes})${returns} {\n\tswitch ${selector} {\n${cases.join('')}` +
    `\tdefault:\n\t\tpanic("unreachable")\n\t}\n}`;
  group.forEach((member, i) => {
    edits.replace(member.fn.start, member.fn.end, forwarders[i] as string);
    for (const occurrence of member.variable.occurrences) {
      const redirects = mayRedirect(ctx, occurrence, merged, member.signature);
      if (!redirects || !rng.chance(ctx.tuning.godFunction.call)) continue;
      const args = fieldOf(occurrence.parent as GoNode, 'arguments') as GoNode;
      edits.replace(occurrence.start, occurrence.end, name);
      const passed = namedChildren(args).length > 0 ? `${modes[i]}, ` : `${modes[i]}`;
      edits.insert(args.start + 1, passed);
    }
  });
  const lineEnd = source.indexOf('\n', last.fn.end);
  edits.insert(lineEnd === -1 ? source.length : lineEnd, `\n\n${all}`);
  return group.length;
}

export const godFunction: GoTransform = {
  id: 'god-function',
  movesLines: true,
  run(ctx) {
    const words = topLevelWords(ctx);
    if (!words || !isPredeclared(ctx, 'int') || !isPredeclared(ctx, 'panic')) return 0;
    const { rng, source, root } = ctx;
    const odds = ctx.tuning.godFunction;
    const recursive = recursiveFunctions(ctx);
    const groups = new Map<string, Member[]>();
    for (const fn of root.children) {
      const member = memberOf(ctx, fn, recursive);
      const key = member && keyOf(member.signature);
      if (member && key) groups.set(key, [...(groups.get(key) ?? []), member]);
    }
    const chosen: Member[][] = [];
    for (const found of groups.values()) {
      if (found.length < 2 || !rng.chance(odds.merge * shareOf(source.length, 0.3))) continue;
      const group = rng.shuffle(found).slice(0, odds.most);
      chosen.push(group.sort((a, b) => a.fn.start - b.fn.start));
    }
    // No call in a function that moves calls doAll: the function's text goes whole.
    const merged = new Set(chosen.flat().map(({ fn }) => fn));
    return chosen.reduce((sum, group) => sum + merge(ctx, words, group, merged), 0);
  },
};
