import { generate } from '@babel/generator';
import { parse as babelParse, type ParserPlugin } from '@babel/parser';
import traverse, { type Binding, type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import type { ScriptLanguage, SourceMode, Syntax, SyntaxProblem } from './types.ts';

export type ParseOutcome = { ok: true; file: t.File } | { ok: false; error: SyntaxProblem };
type ParseFailure = Extract<ParseOutcome, { ok: false }>;
export type SnippetOutcome = { ok: true; file: t.File; syntax: Syntax } | ParseFailure;

/**
 * TypeScript reads decorators as `experimentalDecorators` writes them, the way Angular and NestJS
 * use them: on parameters too, which the standard decorators of the `decorators` plugin refuse.
 * It also has the `accessor` fields of TypeScript 4.9.
 */
const PLUGINS: Record<Syntax, ParserPlugin[]> = {
  js: ['jsx'],
  ts: ['typescript', 'decorators-legacy', 'decoratorAutoAccessors'],
  tsx: ['typescript', 'decorators-legacy', 'decoratorAutoAccessors', 'jsx'],
};

/** Statements that make a file a module when they stand at its top. */
const MODULE_STATEMENTS = new Set([
  'ImportDeclaration',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'ExportAllDeclaration',
  'TSExportAssignment',
  'TSImportEqualsDeclaration',
]);

function babelParseAs(source: string, syntax: Syntax, sourceType: 'unambiguous' | 'script') {
  return babelParse(source, {
    sourceType,
    plugins: PLUGINS[syntax],
    allowReturnOutsideFunction: false,
    // Lets a script have its exports in namespaces. A script is only read once it has read as a
    // module, so no other export can be out of place.
    allowImportExportEverywhere: sourceType === 'script',
    errorRecovery: false,
  });
}

/**
 * Babel takes an `export` inside a TypeScript namespace or `declare module` for the file's own,
 * but only one at the top makes a file a module. Such a file is read again as a script, unless
 * something else in it, such as `import.meta` or a top-level `await`, needs a module.
 */
function scriptUnlessModule(source: string, syntax: Syntax, file: t.File): t.File {
  const { program } = file;
  if (program.sourceType !== 'module' || program.body.some((s) => MODULE_STATEMENTS.has(s.type)))
    return file;
  try {
    return babelParseAs(source, syntax, 'script');
  } catch {
    return file;
  }
}

/** The lines of each parsed file's source that hold nothing, by their numbers from 1. */
const blankLines = new WeakMap<t.File, ReadonlySet<number>>();

/** Spaces that leave a line blank: space, tab, vertical tab, form feed, no-break space, BOM. */
const SPACES = new Set([32, 9, 11, 12, 0xa0, 0xfeff]);

/**
 * The source's blank lines, numbered as Babel numbers lines: a line ends at `\n`, `\r\n`, a lone
 * `\r`, U+2028 or U+2029, in a string or out of one.
 */
function blanksOf(source: string): ReadonlySet<number> {
  const blanks = new Set<number>();
  let line = 1;
  let filled = false;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) {
      if (c === 13 && source.charCodeAt(i + 1) === 10) i++;
      if (!filled) blanks.add(line);
      line++;
      filled = false;
    } else if (!SPACES.has(c)) filled = true;
  }
  return blanks;
}

/** A copy of a parsed file, which prints with the blank lines of the file's source. */
export function cloneFile(file: t.File): t.File {
  const copy = t.cloneNode(file, true);
  const blanks = blankLines.get(file);
  if (blanks) blankLines.set(copy, blanks);
  return copy;
}

/** Parses one file. A file with import or export is a module, otherwise a script. */
export function parse(source: string, syntax: Syntax): ParseOutcome {
  try {
    const file = scriptUnlessModule(source, syntax, babelParseAs(source, syntax, 'unambiguous'));
    blankLines.set(file, blanksOf(source));
    return { ok: true, file };
  } catch (error) {
    const e = error as { message?: string; loc?: { line: number; column: number } };
    const message = String(e.message ?? error).replace(/\s*\(\d+:\d+\)$/, '');
    return e.loc
      ? { ok: false, error: { message, line: e.loc.line, column: e.loc.column + 1 } }
      : { ok: false, error: { message } };
  }
}

/** How far into the source a parse got before it failed. */
function reach(outcome: ParseFailure): number {
  const { line = 0, column = 0 } = outcome.error;
  return line * 1e7 + column;
}

/**
 * The ways a snippet of each language may be read, in order. A snippet has no file name to say
 * whether JSX is allowed. TypeScript reads `<T>x` as a cast and TSX as an element, so TypeScript
 * goes first and TSX is tried when it fails: JSX never parses as TypeScript, as the slash of a
 * closing tag starts a regex that does not end.
 */
const SNIPPET_SYNTAXES: Record<ScriptLanguage, readonly [Syntax, ...Syntax[]]> = {
  javascript: ['js'],
  typescript: ['ts', 'tsx'],
};

/**
 * Parses a snippet the first way that works. When none does, the error is the one that came
 * latest in the source, from the reading that got furthest.
 */
export function parseSnippet(source: string, language: ScriptLanguage): SnippetOutcome {
  let failure: ParseFailure | undefined;
  for (const syntax of SNIPPET_SYNTAXES[language]) {
    const parsed = parse(source, syntax);
    if (parsed.ok) return { ...parsed, syntax };
    if (!failure || reach(parsed) > reach(failure)) failure = parsed;
  }
  return failure as ParseFailure;
}

export function modeOf(file: t.File): SourceMode {
  return file.program.sourceType === 'module' ? 'module' : 'script';
}

/** Prints any node the way a file is printed, comments included unless asked otherwise. */
export function printNode(node: t.Node, { comments = true } = {}): string {
  return generate(node, { comments, jsescOption: { minimal: true } }).code;
}

/** A comment no code holds, which marks where a blank line goes while a file prints. */
const BLANK = '\uE000refuctor:blank\uE000';
const BLANK_PRINTED = new RegExp(`/\\*${BLANK}\\*/\\n?`, 'g');

/** Whether a comment was in the source, rather than written by a transform. */
const original = (comment: t.Comment) => comment.loc != null;

/**
 * Whether the source had a blank line between two top-level statements with no comment of its
 * own between them: Babel keeps the blank lines round a comment of the source, and only those.
 * A line that held a statement taken out is no blank line.
 */
function blankBetween(
  before: t.Statement,
  after: t.Statement,
  blanks: ReadonlySet<number>,
): boolean {
  if (!before.loc || !after.loc) return false;
  if (before.trailingComments?.some(original) || after.leadingComments?.some(original))
    return false;
  // The lines right after the one and right before the other: what lies further between them is
  // code that went, or code that moved, whose own blank lines go by its own neighbours.
  const below = before.loc.end.line + 1;
  const above = after.loc.start.line - 1;
  return below <= above && (blanks.has(below) || blanks.has(above));
}

/**
 * Prints a file in Babel's layout, but for the blank lines the source had between its top-level
 * statements, which stay. A statement a transform wrote has no place in the source: the blank
 * line before a statement of the source goes by the one of the source before it.
 */
export function print(file: t.File): string {
  const marked: t.Statement[] = [];
  const blanks = blankLines.get(file);
  let before: t.Statement | undefined;
  for (const statement of blanks ? file.program.body : []) {
    if (before && blankBetween(before, statement, blanks as ReadonlySet<number>))
      marked.push(statement);
    if (statement.loc) before = statement;
  }
  const saved = marked.map((statement) => statement.leadingComments);
  for (const statement of marked) {
    const mark: t.CommentBlock = { type: 'CommentBlock', value: BLANK } as t.CommentBlock;
    statement.leadingComments = [mark, ...(statement.leadingComments ?? [])];
  }
  try {
    const code = printNode(file);
    return marked.length > 0 ? code.replace(BLANK_PRINTED, '\n') : code;
  } finally {
    marked.forEach((statement, i) => {
      statement.leadingComments = saved[i] ?? null;
    });
  }
}

/**
 * Moves the comments transforms left on the declaration of an `export` above the `export`, after
 * its own: printed where they are, they would come between `export` and the declaration.
 */
export function liftExportComments(file: t.File): void {
  t.traverseFast(file, (node) => {
    if (!t.isExportNamedDeclaration(node) && !t.isExportDefaultDeclaration(node)) return;
    const { declaration } = node;
    if (!t.isDeclaration(declaration) || !declaration.leadingComments?.length) return;
    node.leadingComments = [...(node.leadingComments ?? []), ...declaration.leadingComments];
    declaration.leadingComments = null;
  });
}

/** Type-only signatures: their parameters are names in a type, not variables. */
const SIGNATURES = new Set([
  'TSMethodSignature',
  'TSDeclareMethod',
  'TSDeclareFunction',
  'TSCallSignatureDeclaration',
  'TSConstructSignatureDeclaration',
  'TSFunctionType',
  'TSConstructorType',
]);

/**
 * Whether an identifier only names something inside a type, though Babel takes it for a use of a
 * variable of that name: a method or a parameter of a signature (`describe(d: string): this`,
 * `abstract name(): string`), an index signature's parameter, a tuple member's label, a name
 * after `import('./x').`, or a `typeof` of a parameter of a signature around it
 * (`same(value: string, other: typeof value)`). `up(1)` is the node's parent, `up(2)` the
 * parent's, and so on.
 */
export function namesInType(node: t.Node, up: (depth: number) => t.Node | undefined): boolean {
  const parent = up(1);
  if (!parent) return false;
  if (t.isTSMethodSignature(parent) || t.isTSDeclareMethod(parent))
    if (parent.key === node) return !parent.computed;
  if (t.isTSDeclareFunction(parent) && parent.id === node)
    return isAmbient(parent, (n) => up(n + 1));
  if (SIGNATURES.has(parent.type)) return (parent as { params: t.Node[] }).params.includes(node);
  if (t.isTSIndexSignature(parent)) return parent.parameters.includes(node as t.Identifier);
  if (t.isTSNamedTupleMember(parent)) return parent.label === node;
  let child = node;
  let depth = 1;
  for (let at = up(1); t.isTSQualifiedName(at) && at.left === child; at = up(++depth)) child = at;
  const holder = up(depth);
  if (t.isTSTypeQuery(holder) && holder.exprName === child && t.isIdentifier(node))
    return isSignatureParameter(node.name, (n) => up(depth + n));
  return t.isTSImportType(holder) && holder.qualifier === child;
}

/**
 * Whether a function signature is ambient: declared with `declare`, or in a `declare namespace`,
 * `declare module` or `declare global`. It describes a function that is elsewhere, though Babel
 * takes its name for an overload of a function of that name outside; an overload of one beside it
 * is not ambient. `up(1)` is the signature's parent.
 */
function isAmbient(signature: t.TSDeclareFunction, up: (depth: number) => t.Node | undefined) {
  if (signature.declare) return true;
  for (let depth = 1, at = up(1); at; at = up(++depth))
    if (t.isTSModuleDeclaration(at) && at.declare) return true;
  return false;
}

/**
 * Whether a signature around a type names a parameter `name`: Babel gives signatures no scope,
 * so a `typeof` of one of their parameters reads as a use of a variable outside. `up(1)` is the
 * type's parent. Real functions have scopes of their own, where the walk stops.
 */
function isSignatureParameter(name: string, up: (depth: number) => t.Node | undefined): boolean {
  for (let depth = 1, at = up(1); at; at = up(++depth)) {
    if (SIGNATURES.has(at.type)) {
      const params = (at as { params: t.Node[] }).params;
      if (params.some((param) => Object.hasOwn(t.getBindingIdentifiers(param), name))) return true;
    }
    if (t.isFunction(at) || t.isBlockStatement(at) || t.isProgram(at) || t.isTSModuleBlock(at))
      return false;
  }
  return false;
}

/** The nodes around a path, for `namesInType`: `up(1)` is its parent's, and so on. */
export function ancestorsOf(path: NodePath): (depth: number) => t.Node | undefined {
  return (depth) => {
    let at: NodePath | null = path;
    for (let i = 0; i < depth && at; i++) at = at.parentPath;
    return at?.node;
  };
}

/** What Babel's bindings share, found on one, as its package exports no Binding at run time. */
function bindingPrototype(): Binding {
  let found: Binding | undefined;
  const declaration = t.variableDeclaration('let', [t.variableDeclarator(t.identifier('x'))]);
  traverse(t.file(t.program([declaration])), {
    Program(path) {
      found = Object.getPrototypeOf(path.scope.getBinding('x'));
      path.stop();
    },
  });
  if (!found) throw new Error('No binding in a declaration');
  return found;
}

// Babel's scopes list what only names something in a type among the uses of a variable of that
// name; renaming the variable would rename a method of an interface along with it. The scopes
// leave them out.
//
// This changes Babel's own Binding for the whole process, from the moment this module loads:
// every scope `@babel/traverse` builds then, the engine's or anyone else's in the same process
// or worker, leaves those names out. The checker's survey (`verify/survey.ts`), which reads
// bindings to guess the types of parameters, gets the same uses where the engine is loaded and
// all of them where it is not; a name in a type tells it nothing either way.
const bindings = bindingPrototype();
const reference = bindings.reference;
bindings.reference = function (this: Binding, path: NodePath) {
  if (!namesInType(path.node, ancestorsOf(path))) reference.call(this, path);
};

/**
 * A fresh path to the program, with scopes rebuilt from the current tree. Transforms call this
 * at their start, so each one sees bindings that match what earlier transforms left behind.
 */
export function programPath(file: t.File): NodePath<t.Program> {
  traverse.cache.clear();
  let found: NodePath<t.Program> | undefined;
  traverse(file, {
    Program(path) {
      found = path;
      path.stop();
    },
  });
  if (!found) throw new Error('No program in file');
  return found;
}

/**
 * Visits the root and every node under it, parents first and in source order, as Babel's own
 * walks do, with the nodes that contain it from the root down. A walk of the plain nodes is
 * several times faster than one of paths, for code that needs no scopes. Transforms walk to find
 * places to change, so the walk leaves decorators out, which stay exactly as written.
 */
export function walk(root: t.Node, enter: (node: t.Node, ancestors: readonly t.Node[]) => void) {
  const ancestors: t.Node[] = [];
  const visit = (node: t.Node) => {
    if (t.isDecorator(node)) return;
    enter(node, ancestors);
    ancestors.push(node);
    for (const key of t.VISITOR_KEYS[node.type] ?? []) visitSlot(node[key as keyof t.Node]);
    ancestors.pop();
  };
  /** What a node holds under one of its keys: a node, a list of them, or nothing. */
  const visitSlot = (child: unknown) => {
    if (Array.isArray(child)) {
      for (const item of child) if (item) visit(item);
    } else if (child) visit(child as t.Node);
  };
  visit(root);
}

/**
 * Puts `replacement` where `node` sits in `parent`, taking its comments over, as Babel's
 * replaceWith does, for code that walks plain nodes.
 */
export function replaceIn(parent: t.Node, node: t.Node, replacement: t.Node): void {
  for (const key of t.VISITOR_KEYS[parent.type] ?? []) {
    const slot: unknown = parent[key as keyof t.Node];
    if (Array.isArray(slot) && slot.includes(node)) slot[slot.indexOf(node)] = replacement;
    else if (slot === node) Object.assign(parent, { [key]: replacement });
    else continue;
    t.inheritsComments(replacement, node);
    t.removeComments(node);
    return;
  }
  throw new Error(`The ${node.type} is not in the ${parent.type}`);
}

/** Whether the node is `with`, a call to `eval` or `new Function`, read from the syntax alone. */
function looksDynamic(node: t.Node): boolean {
  return (
    t.isWithStatement(node) ||
    (t.isCallExpression(node) && t.isIdentifier(node.callee, { name: 'eval' })) ||
    (t.isNewExpression(node) && t.isIdentifier(node.callee, { name: 'Function' }))
  );
}

/**
 * True when the code uses eval or with, which hide bindings from static analysis. Only a file
 * that spells one of them needs its scopes read, to tell the global eval from a local one.
 */
export function hasDynamicScope(file: t.File): boolean {
  const spelled = t.traverseFast(file.program, (node) =>
    looksDynamic(node) ? t.traverseFast.stop : undefined,
  );
  if (!spelled) return false;
  let dynamic = false;
  programPath(file).traverse({
    WithStatement(path) {
      dynamic = true;
      path.stop();
    },
    CallExpression(path) {
      const callee = path.node.callee;
      if (
        callee.type === 'Identifier' &&
        callee.name === 'eval' &&
        !path.scope.getBinding('eval')
      ) {
        dynamic = true;
        path.stop();
      }
    },
    NewExpression(path) {
      const callee = path.node.callee;
      if (
        callee.type === 'Identifier' &&
        callee.name === 'Function' &&
        !path.scope.getBinding('Function')
      ) {
        dynamic = true;
        path.stop();
      }
    },
  });
  return dynamic;
}
