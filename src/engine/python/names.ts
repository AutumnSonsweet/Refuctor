/**
 * New names for Python variables that cannot capture or hide anything, by the same rule as the
 * JavaScript NameBook: a variable of scope S may take a name N only if no identifier spelled N
 * appears anywhere inside S. Then every use still finds the variable, nothing that used to find
 * an outer N finds it instead, and nothing inside S hides it.
 *
 * At module level a name must also not be any word of a string, which getattr could look up,
 * and what the module comes to define starts with an underscore: `from m import *` leaves such
 * names out, so a module that imports this one with a star gets no new names over its own, and
 * neither does code that collects a module's public names. Keywords, soft keywords, builtins and
 * names that start with two underscores (special, or mangled inside a class) are never taken.
 * A module whose names some code lists gets no new name at all.
 */

import type { Analysis } from './analysis.ts';
import type { Edits } from './edits.ts';
import { nameOf, type Scope, type Variable } from './scopes.ts';
import { type PyNode, walk } from './tree.ts';

const KEYWORDS =
  'False None True and as assert async await break class continue def del elif else except ' +
  'finally for from global if import in is lambda nonlocal not or pass raise return try while ' +
  'with yield _ case match type';

/** The builtins of CPython 3.10 to 3.13, less the special names. */
const BUILTINS =
  'ArithmeticError AssertionError AttributeError BaseException BaseExceptionGroup ' +
  'BlockingIOError BrokenPipeError BufferError BytesWarning ChildProcessError ' +
  'ConnectionAbortedError ConnectionError ConnectionRefusedError ConnectionResetError ' +
  'DeprecationWarning EOFError Ellipsis EncodingWarning EnvironmentError Exception ' +
  'ExceptionGroup FileExistsError FileNotFoundError FloatingPointError FutureWarning ' +
  'GeneratorExit IOError ImportError ImportWarning IndentationError IndexError InterruptedError ' +
  'IsADirectoryError KeyError KeyboardInterrupt LookupError MemoryError ModuleNotFoundError ' +
  'NameError NotADirectoryError NotImplemented NotImplementedError OSError OverflowError ' +
  'PendingDeprecationWarning PermissionError ProcessLookupError PythonFinalizationError ' +
  'RecursionError ReferenceError ResourceWarning RuntimeError RuntimeWarning StopAsyncIteration ' +
  'StopIteration SyntaxError SyntaxWarning SystemError SystemExit TabError TimeoutError ' +
  'TypeError UnboundLocalError UnicodeDecodeError UnicodeEncodeError UnicodeError ' +
  'UnicodeTranslateError UnicodeWarning UserWarning ValueError Warning WindowsError ' +
  'ZeroDivisionError _IncompleteInputError abs aiter all anext any ascii bin bool breakpoint ' +
  'bytearray bytes callable chr classmethod compile complex copyright credits delattr dict dir ' +
  'divmod enumerate eval exec exit filter float format frozenset getattr globals hasattr hash ' +
  'help hex id input int isinstance issubclass iter len license list locals map max memoryview ' +
  'min next object oct open ord pow print property quit range repr reversed round set setattr ' +
  'slice sorted staticmethod str sum super tuple type vars zip';

const BUILTIN_NAMES: ReadonlySet<string> = new Set(BUILTINS.split(' '));
const KEPT = new Set([...KEYWORDS.split(' '), ...BUILTIN_NAMES]);

/** Whether a name is one of Python's builtins, special names aside. */
export const isPythonBuiltin = (name: string) => BUILTIN_NAMES.has(name);

const IDENTIFIER = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;

/** Whether a name can be given to a variable at all, wherever it is. */
export function isUsablePythonName(name: string): boolean {
  return (
    IDENTIFIER.test(name) &&
    name.normalize('NFKC') === name &&
    !name.startsWith('__') &&
    !KEPT.has(name)
  );
}

/**
 * How a new variable of the scope is spelled: at module level with a leading underscore, which
 * `from m import *` and code listing a module's public names pass over; elsewhere as it is.
 */
function spelledIn(scope: Scope, name: string): string {
  return scope.kind === 'module' && !name.startsWith('_') ? `_${name}` : name;
}

/**
 * The scopes whose code holds a stretch of the file, found by position: every scope whose node
 * holds the stretch, as the text nests them. That is not always the tree of scopes, whose
 * parents are where names are looked up: a lambda in a default value is the enclosing scope's
 * child but stands inside the function's text, and it is the text the name book reads.
 */
class Enclosing {
  /** The scopes by where they start, each before the scopes its text holds. */
  readonly #sorted: Scope[];
  readonly #starts: number[];
  /** For each scope, the smallest one whose text holds it. */
  readonly #outer = new Map<Scope, Scope | undefined>();

  constructor(all: readonly Scope[]) {
    this.#sorted = [...all].sort((a, b) => a.node.start - b.node.start || b.node.end - a.node.end);
    this.#starts = this.#sorted.map((scope) => scope.node.start);
    // Nodes nest or keep apart, so the scopes still open at a scope's start that reach as far
    // as it does hold it, the last of them nearest.
    const open: Scope[] = [];
    for (const scope of this.#sorted) {
      while (open.length > 0 && (open.at(-1) as Scope).node.end < scope.node.end) open.pop();
      this.#outer.set(scope, open.at(-1));
      open.push(scope);
    }
  }

  /** Every scope whose node holds the node, innermost first. */
  *around(node: PyNode): Generator<Scope> {
    let low = 0;
    let high = this.#starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.#starts[middle] as number) <= node.start) low = middle + 1;
      else high = middle;
    }
    // The last scope to start at or before the node holds it, or ends before it does; then the
    // scopes holding the node are among those that hold that one.
    let scope = this.#sorted[low - 1];
    while (scope && scope.node.end < node.end) scope = this.#outer.get(scope);
    for (; scope; scope = this.#outer.get(scope)) yield scope;
  }
}

export class PyNameBook {
  readonly #source: string;
  readonly #analysis: Analysis;
  #enclosing: Enclosing | undefined;
  /** Identifiers spelled inside each scope, read from the tree when first asked. */
  readonly #spelled = new Map<Scope, Set<string>>();
  /** Names given out since, in every scope they now appear in. */
  readonly #claimed = new Map<Scope, Set<string>>();
  /** Names given out with an underscore `spelledIn` put in front, in this pass and those before. */
  readonly #underscored: Set<string>;

  constructor(source: string, analysis: Analysis, underscored = new Set<string>()) {
    this.#source = source;
    this.#analysis = analysis;
    this.#underscored = underscored;
  }

  /**
   * A name as it was before `spelledIn` put an underscore in front, to make other names from:
   * a layer of `_total` is `_real_total`, not `_real__total`, and an old copy of it in a
   * function is `total_old`. Names that came with their underscore keep it.
   */
  bareName(name: string): string {
    return this.#underscored.has(name) ? name.slice(1) : name;
  }

  isFree(scope: Scope, name: string): boolean {
    if (!isUsablePythonName(name)) return false;
    if (scope.kind === 'module' && (this.#analysis.listed || this.#analysis.words.has(name)))
      return false;
    return !this.#spelledIn(scope).has(name) && !this.#claimed.get(scope)?.has(name);
  }

  /**
   * Reserves a name in the scope for something that is not one of its variables, such as the
   * parameters of a function put there, so nothing new takes it too. Returns false if it is taken.
   */
  take(scope: Scope, name: string): boolean {
    if (!this.isFree(scope, name)) return false;
    this.#claim(scope.node, name);
    return true;
  }

  /**
   * Takes the first free candidate for a new variable of the scope, spelled as `spelledIn` says,
   * and returns its name, or undefined if none is free.
   */
  bind(scope: Scope, candidates: Iterable<string>): string | undefined {
    for (const candidate of candidates) {
      const name = spelledIn(scope, candidate);
      if (!this.take(scope, name)) continue;
      if (name !== candidate) this.#underscored.add(name);
      return name;
    }
    return undefined;
  }

  /**
   * Gives a variable a new name everywhere it occurs but `keep`, a parameter that keeps its name
   * while the body uses a copy: the first free candidate, spelled as `spelledIn` says. Returns
   * the name, or undefined, editing nothing, if none is free.
   */
  rename(
    variable: Variable,
    candidates: Iterable<string>,
    edits: Edits,
    keep?: PyNode,
  ): string | undefined {
    for (const candidate of candidates) {
      if (candidate === variable.name) continue;
      const name = spelledIn(variable.scope, candidate);
      if (name === variable.name || !this.isFree(variable.scope, name)) continue;
      this.#claim(variable.scope.node, name);
      if (name !== candidate) this.#underscored.add(name);
      for (const node of variable.occurrences) {
        if (node === keep) continue;
        edits.replace(node.start, node.end, name);
        this.#claim(node, name);
      }
      return name;
    }
    return undefined;
  }

  #spelledIn(scope: Scope): Set<string> {
    let names = this.#spelled.get(scope);
    if (!names) {
      const found = new Set<string>();
      walk(scope.node, (node) => {
        if (node.type === 'identifier') found.add(nameOf(this.#source, node));
      });
      names = found;
      this.#spelled.set(scope, names);
    }
    return names;
  }

  /** Records that the name now appears at a node, and so in every scope that holds it. */
  #claim(node: PyNode, name: string): void {
    this.#enclosing ??= new Enclosing(this.#analysis.all);
    for (const scope of this.#enclosing.around(node)) {
      let claimed = this.#claimed.get(scope);
      if (!claimed) {
        claimed = new Set();
        this.#claimed.set(scope, claimed);
      }
      claimed.add(name);
    }
  }
}
