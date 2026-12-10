/**
 * What a Go file holds that the transforms must keep clear of:
 *
 * - Files a tool generated, and cgo files, are left exactly as they are. The generator would
 *   overwrite any change, and cgo reads the comment above `import "C"` as C.
 * - Code that reads line numbers would print different ones if lines moved, so no transform
 *   adds lines to it: `runtime.Caller` and its kin or a stack dump, under whatever name the file
 *   imports the package; log flags that print the file and line, or flags the code works out as
 *   it runs; slog told to add the source; `//line` directives; or a package that logs or wraps
 *   errors with the caller's file and line.
 * - gofmt lines up columns (`columns.ts`): the names and types of a group of declarations, the
 *   fields of a struct, the keys of a composite literal, comments at the ends of neighbouring
 *   lines. A name in such a column that got longer or shorter would make gofmt move the rest, so
 *   it keeps its name: formatted code stays formatted. (A function on one line may not grow past
 *   what gofmt keeps on one line either; the name book sees to that.)
 */
import { marksGenerated } from '../generated.ts';
import { namedChildren, textOf, walk } from '../tree-sitter.ts';
import type { Columns } from './columns.ts';
import { lineStart } from './lines.ts';
import type { Scopes } from './scopes.ts';
import { fieldOf, type GoNode, NAME_TYPES } from './tree.ts';

/** Why a whole file is left as it is. */
export type KeptReason = 'generated' | 'cgo';

export function keptReason(source: string, root: GoNode): KeptReason | undefined {
  const clause = root.children.find((child) => child.type === 'package_clause');
  const before = root.children.filter((c) => c.type === 'comment' && c.end <= (clause?.start ?? 0));
  // Go's tools take the line before the package clause (go/ast.IsGenerated); `@generated` counts
  // too, as it does for the other languages (`generated.ts`).
  if (before.some((comment) => marksGenerated(textOf(source, comment)))) return 'generated';
  let cgo = false;
  walk(root, (node) => {
    const path = node.type === 'import_spec' ? fieldOf(node, 'path') : undefined;
    if (path && /^["`]C["`]$/.test(textOf(source, path))) cgo = true;
  });
  return cgo ? 'cgo' : undefined;
}

/**
 * The functions and constants that read line numbers or print them, by the package that has
 * them: the runtime's callers and stacks (a `*runtime.Func` tells its file and line only once
 * `FuncForPC` gave it), the stack dumps of runtime/debug, the log package's file flags.
 */
const LINE_READERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['runtime', new Set(['Caller', 'Callers', 'CallersFrames', 'Stack', 'FuncForPC'])],
  ['runtime/debug', new Set(['Stack', 'PrintStack'])],
  ['log', new Set(['Lshortfile', 'Llongfile'])],
]);

/** What the log package's flags stand for. */
const LOG_FLAGS: ReadonlyMap<string, number> = new Map([
  ['Ldate', 1],
  ['Ltime', 2],
  ['Lmicroseconds', 4],
  ['Llongfile', 8],
  ['Lshortfile', 16],
  ['LUTC', 32],
  ['Lmsgprefix', 64],
  ['LstdFlags', 3],
]);

/** The log flags that put the caller's file and line on each line logged. */
const LOG_FILE_FLAGS = 8 | 16;

/** The names that tell a log/slog handler to add the caller's file and line, or that read them. */
const SLOG_SOURCE = new Set(['AddSource', 'Source']);

/** log/slog, and the package it grew out of, which takes the same options. */
const SLOG_PATHS = new Set(['log/slog', 'golang.org/x/exp/slog']);

/**
 * Packages that log where they were called from, or keep it in the errors they make, whether
 * by default or once asked to: the caller's file and line are read through them. A path counts
 * with the packages below it (`go.uber.org/zap/zapcore`).
 */
const LINE_READING_PACKAGES = [
  'go.uber.org/zap',
  'github.com/sirupsen/logrus',
  'github.com/pkg/errors',
  'github.com/rs/zerolog',
  'github.com/go-errors/errors',
  'github.com/cockroachdb/errors',
  'golang.org/x/xerrors',
  'github.com/golang/glog',
  'k8s.io/klog',
  'github.com/go-kit/log',
  'github.com/go-kit/kit/log',
  'github.com/hashicorp/go-hclog',
  'github.com/getsentry/sentry-go',
  'github.com/go-logr/logr',
  'github.com/charmbracelet/log',
  'github.com/apex/log',
  'github.com/inconshreveable/log15',
  'gopkg.in/inconshreveable/log15.v2',
  'github.com/juju/errors',
];

/** Whether an import path is one of those packages, or below one. */
function readsCallers(path: string): boolean {
  return LINE_READING_PACKAGES.some((root) => path === root || path.startsWith(`${root}/`));
}

/** A package a file imports, and the name the file has for it: `.` or `_` when it says so. */
interface Import {
  readonly name: string;
  readonly path: string;
}

function importsOf(source: string, root: GoNode): Import[] {
  const found: Import[] = [];
  const visit = (node: GoNode) => {
    const path = node.type === 'import_spec' ? fieldOf(node, 'path') : undefined;
    if (!path) return;
    const text = textOf(source, path).slice(1, -1);
    const name = fieldOf(node, 'name');
    found.push({
      path: text,
      name: name ? textOf(source, name) : text.slice(text.lastIndexOf('/') + 1),
    });
  };
  for (const child of root.children) if (child.type === 'import_declaration') walk(child, visit);
  return found;
}

/** What may read line numbers in a file, after what it imports. */
interface Readers {
  /** The names that do after the name of their package, by that name: `rt` for `rt.Caller`. */
  readonly selected: ReadonlyMap<string, ReadonlySet<string>>;
  /** The names that do on their own, from a package imported with `.`. */
  readonly bare: ReadonlySet<string>;
  /** The names the file has for the log package, `.` among them when it imports it so. */
  readonly logs: ReadonlySet<string>;
  /**
   * Whether it imports log/slog or golang.org/x/exp/slog, whose handlers may be told to add the
   * caller's file and line.
   */
  readonly slog: boolean;
}

function readersOf(imports: readonly Import[]): Readers {
  const selected = new Map<string, ReadonlySet<string>>();
  const bare = new Set<string>();
  for (const { name, path } of imports) {
    const names = LINE_READERS.get(path);
    if (!names) continue;
    if (name !== '.') selected.set(name, names);
    else for (const each of names) bare.add(each);
  }
  const logs = new Set(imports.filter((each) => each.path === 'log').map((each) => each.name));
  return { selected, bare, logs, slog: imports.some((each) => SLOG_PATHS.has(each.path)) };
}

/** Whether `package.name` is one of the names that read line numbers. */
function selectsReader(
  source: string,
  operand: GoNode | undefined,
  field: GoNode | undefined,
  readers: Readers,
): boolean {
  if (!operand || !field || !['identifier', 'package_identifier'].includes(operand.type)) {
    return false;
  }
  return readers.selected.get(textOf(source, operand))?.has(textOf(source, field)) === true;
}

/** The value of an int literal, if it is one a number holds exactly. */
function intValue(literal: string): number | undefined {
  const digits = literal.replaceAll('_', '');
  const value = /^0[0-7]+$/.test(digits) ? Number.parseInt(digits, 8) : Number(digits);
  return Number.isSafeInteger(value) ? value : undefined;
}

/**
 * The value of log flags spelt with the log package's constants and numbers, put together with
 * `|` and `+`; undefined for any other expression, which may hold any flags.
 */
function flagValue(source: string, node: GoNode, logs: ReadonlySet<string>): number | undefined {
  switch (node.type) {
    case 'int_literal':
      return intValue(textOf(source, node));
    case 'identifier':
      return logs.has('.') ? LOG_FLAGS.get(textOf(source, node)) : undefined;
    case 'selector_expression': {
      const operand = fieldOf(node, 'operand');
      const field = fieldOf(node, 'field');
      if (operand?.type !== 'identifier' || !field || !logs.has(textOf(source, operand))) return;
      return LOG_FLAGS.get(textOf(source, field));
    }
    case 'parenthesized_expression': {
      const inner = namedChildren(node).filter((child) => child.type !== 'comment');
      return inner.length === 1 ? flagValue(source, inner[0] as GoNode, logs) : undefined;
    }
    case 'binary_expression':
      return joinedFlags(source, node, logs);
  }
  return undefined;
}

function joinedFlags(source: string, node: GoNode, logs: ReadonlySet<string>): number | undefined {
  const left = fieldOf(node, 'left');
  const right = fieldOf(node, 'right');
  const operator = fieldOf(node, 'operator');
  const a = left && flagValue(source, left, logs);
  const b = right && flagValue(source, right, logs);
  if (a === undefined || b === undefined || !operator) return;
  const spelt = textOf(source, operator);
  if (spelt === '|') return a | b;
  return spelt === '+' ? a + b : undefined;
}

/**
 * The flags a call gives the log package, or a logger of it: those of `log.SetFlags(flags)`,
 * `logger.SetFlags(flags)` or `log.New(out, prefix, flags)`.
 */
function flagsGiven(source: string, call: GoNode, logs: ReadonlySet<string>): GoNode | undefined {
  const callee = fieldOf(call, 'function');
  let name: string;
  let fromLog: boolean;
  if (callee?.type === 'selector_expression') {
    const operand = fieldOf(callee, 'operand');
    const field = fieldOf(callee, 'field');
    if (!operand || !field) return;
    name = textOf(source, field);
    fromLog = operand.type === 'identifier' && logs.has(textOf(source, operand));
  } else if (callee?.type === 'identifier' && logs.has('.')) {
    name = textOf(source, callee);
    fromLog = true;
  } else {
    return;
  }
  const given = namedChildren(fieldOf(call, 'arguments') as GoNode).filter(
    (node) => node.type !== 'comment',
  );
  if (name === 'SetFlags' && given.length === 1) return given[0];
  return name === 'New' && fromLog && given.length === 3 ? given[2] : undefined;
}

/** Whether a call tells the log package to write the caller's file and line, or may. */
function setsFileFlags(source: string, call: GoNode, logs: ReadonlySet<string>): boolean {
  const flags = logs.size > 0 ? flagsGiven(source, call, logs) : undefined;
  if (!flags) return false;
  const value = flagValue(source, flags, logs);
  return value === undefined || (value & LOG_FILE_FLAGS) !== 0;
}

/**
 * Whether a comment says which file and line come next: a `//line` at the very start of a line,
 * or a `/*line` anywhere (cmd/compile).
 */
function isLineDirective(source: string, comment: GoNode): boolean {
  const text = textOf(source, comment);
  if (text.startsWith('/*line ')) return true;
  return text.startsWith('//line ') && lineStart(source, comment.start) === comment.start;
}

function readsAt(source: string, node: GoNode, readers: Readers): boolean {
  switch (node.type) {
    case 'selector_expression':
      return selectsReader(source, fieldOf(node, 'operand'), fieldOf(node, 'field'), readers);
    case 'qualified_type':
      return selectsReader(source, fieldOf(node, 'package'), fieldOf(node, 'name'), readers);
    case 'call_expression':
      return setsFileFlags(source, node, readers.logs);
    case 'comment':
      return isLineDirective(source, node);
  }
  if (!NAME_TYPES.has(node.type)) return false;
  const name = textOf(source, node);
  return (
    (node.type === 'identifier' && readers.bare.has(name)) ||
    (readers.slog && SLOG_SOURCE.has(name))
  );
}

/**
 * Whether the code may read line numbers, its own or its callers', or says what they are with
 * `//line`. The names that do count only as the package's, under whatever name the file imports
 * it: a field or method of the code's own called `Stack` or `Caller` reads none.
 */
export function readsLines(source: string, root: GoNode): boolean {
  const imports = importsOf(source, root);
  if (imports.some((each) => readsCallers(each.path))) return true;
  const readers = readersOf(imports);
  let reads = false;
  walk(root, (node) => {
    if (!reads && readsAt(source, node, readers)) reads = true;
  });
  return reads;
}

/** A `//go:linkname` directive, which joins a name of the package to one of another. */
const LINKNAME = /^[ \t]*\/\/go:linkname\b/m;

/** A `//go:linkname local path.name` directive, and the name of another package it gives. */
const LINKNAME_TARGET = /^[ \t]*\/\/go:linkname[ \t]+\S+[ \t]+(\S+)/gm;

/**
 * The names of other packages a file's `//go:linkname` directives join its own to, by the
 * package's import path, `example.com/m/a.limit`: in code, wherever it stands.
 */
export function linkedNames(code: string): string[] {
  return [...code.matchAll(LINKNAME_TARGET)].map(([, target]) => target as string);
}

/**
 * Whether one of these names, as a `//go:linkname` directive gives them, is one of the package's
 * with this import path: the path and a dot before the name, the dots of the path's last element
 * written `%2e`, as the linker spells them, or not.
 */
export function namesPackage(names: readonly string[], importPath: string): boolean {
  const cut = importPath.lastIndexOf('/') + 1;
  const escaped = importPath.slice(0, cut) + importPath.slice(cut).replaceAll('.', '%2e');
  return names.some((name) => name.startsWith(`${importPath}.`) || name.startsWith(`${escaped}.`));
}

/**
 * Whether code the go command does not check may reach the package's top level by its names: a
 * `//go:linkname` directive joins one of them to a name of another package, either way round,
 * and a function declared without a body has one in assembly, or one another package gives it
 * so. Assembly may refer to any of them.
 */
export function reachedByName(source: string, root: GoNode): boolean {
  if (LINKNAME.test(source)) return true;
  return root.children.some(
    (child) =>
      (child.type === 'function_declaration' || child.type === 'method_declaration') &&
      !fieldOf(child, 'body'),
  );
}

/** Packages through which code reads values by their layout rather than their names. */
const REFLECTION = new Set(['"reflect"', '"unsafe"', '`reflect`', '`unsafe`']);

/** Whether a file imports reflect or unsafe. */
export function importsReflection(source: string, root: GoNode): boolean {
  let found = false;
  walk(root, (node) => {
    const path = node.type === 'import_spec' ? fieldOf(node, 'path') : undefined;
    if (path && REFLECTION.has(textOf(source, path))) found = true;
  });
  return found;
}

/** Why a name that stands in a column gofmt lines up keeps it. */
export const ALIGNED = 'lined up by gofmt';

/**
 * The names that stand in a column gofmt lines up (`columns.ts`): every declaration they stand
 * for keeps its name.
 */
export function freezeAligned(root: GoNode, scopes: Scopes, columns: Columns): void {
  walk(root, (node) => {
    if (!NAME_TYPES.has(node.type) || !columns.overlaps(node.start, node.end)) return;
    const variable = scopes.variableAt.get(node);
    if (variable) variable.frozen ??= ALIGNED;
  });
}
