/**
 * New names for Go declarations that cannot capture or hide anything, by the same rule as the
 * other engines' name books: a declaration of scope S may take a name N only if no name spelled
 * N appears anywhere inside S, field names, labels and the names of other packages included.
 * Then every use still finds it, nothing that used to find an outer N finds it instead, and
 * nothing inside S hides it. A name of another file of the package that this file never spells
 * cannot be hidden either, as nothing here refers to it.
 *
 * A `return` with no values refers to the function's named results, unseen: it counts as their
 * names spelled where it stands. A name declared around it must not hide them (go/types: "result
 * parameter not in scope at return").
 *
 * A new name is never a keyword or a predeclared name, nor `init` or `main`, nor any word of the
 * file's import paths. It never starts with an upper-case letter, which would export it.
 *
 * What gofmt keeps on one line while it is short, a function or a struct of one field, may not
 * grow past what it keeps so (`OneLiner`).
 */
import { walk } from '../tree-sitter.ts';
import type { Analysis } from './analysis.ts';
import type { Edits } from './edits.ts';
import { type OneLiner, utf8Length } from './lines.ts';
import type { Scope, Scopes, Variable } from './scopes.ts';
import { fieldOf, type GoNode, NAME_TYPES, nameOf, textOf } from './tree.ts';

const KEYWORDS =
  'break case chan const continue default defer else fallthrough for func go goto if import ' +
  'interface map package range return select struct switch type var';

/** The universe block of Go 1.21 and later. */
const PREDECLARED_NAMES =
  'any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 ' +
  'int64 rune string uint uint8 uint16 uint32 uint64 uintptr true false iota nil append cap ' +
  'clear close complex copy delete imag len make max min new panic print println real recover';

/** Names Go declares itself, which code may declare too but then hides them. */
export const PREDECLARED: ReadonlySet<string> = new Set(PREDECLARED_NAMES.split(' '));

const KEPT = new Set([...KEYWORDS.split(' '), ...PREDECLARED, 'init', 'main', '_']);

const IDENTIFIER = /^[\p{L}_][\p{L}\p{Nd}_]*$/u;

/** Whether a name is exported: it starts with an upper-case letter. */
export function isExported(name: string): boolean {
  return /^\p{Lu}/u.test(name);
}

/** Whether a name can be given to a local declaration at all, wherever it is. */
export function isUsableGoName(name: string): boolean {
  return IDENTIFIER.test(name) && !isExported(name) && !KEPT.has(name);
}

/** The words of the file's import paths and its package's name, which no new name may be. */
function fileWords(source: string, root: GoNode): Set<string> {
  const words = new Set<string>();
  walk(root, (node) => {
    if (node.type === 'package_clause') {
      for (const child of node.children) if (child.named) words.add(textOf(source, child));
    }
    const path = node.type === 'import_spec' ? fieldOf(node, 'path') : undefined;
    if (path) for (const word of textOf(source, path).split(/[^\p{L}\p{Nd}_]+/u)) words.add(word);
  });
  return words;
}

const FUNCTIONS = new Set(['function_declaration', 'method_declaration', 'func_literal']);

/** The innermost function a node is in. */
function functionAround(node: GoNode): GoNode | undefined {
  for (let at = node.parent; at; at = at.parent) if (FUNCTIONS.has(at.type)) return at;
  return undefined;
}

/** A `return` with no values, which returns a function's named results. */
function isBareReturn(node: GoNode): boolean {
  return node.type === 'return_statement' && !node.children.some((child) => child.named);
}

/** The names of the results of the function a bare return is in. */
function resultsOf(scopes: Scopes, bare: GoNode): string[] {
  const fn = functionAround(bare);
  const scope = scopes.all.find((s) => s.kind === 'function' && s.node === fn);
  if (!scope) return [];
  return [...scope.variables.values()]
    .filter((variable) => variable.kind === 'result')
    .map((variable) => variable.name);
}

/**
 * The names a node spells, a `return` with no values counting as the names of its function's
 * results, which it refers to unseen: what a declaration around the node would hide.
 */
export function spelledNames(source: string, scopes: Scopes, node: GoNode): Set<string> {
  const found = new Set<string>();
  walk(node, (inner) => {
    if (NAME_TYPES.has(inner.type)) found.add(nameOf(source, inner));
    if (isBareReturn(inner)) for (const name of resultsOf(scopes, inner)) found.add(name);
  });
  return found;
}

export class GoNameBook {
  readonly #source: string;
  readonly #analysis: Analysis;
  readonly #fileWords: Set<string>;
  /** Names spelled inside each scope, read from the tree when first asked. */
  readonly #spelled = new Map<Scope, Set<string>>();
  /** Names given out since, in every scope they now appear in. */
  readonly #claimed = new Map<Scope, Set<string>>();
  /** How many bytes renames have added to each one-liner. */
  readonly #grown = new Map<OneLiner, number>();

  constructor(source: string, root: GoNode, analysis: Analysis) {
    this.#source = source;
    this.#analysis = analysis;
    this.#fileWords = fileWords(source, root);
  }

  isFree(scope: Scope, name: string): boolean {
    if (!isUsableGoName(name) || this.#fileWords.has(name)) return false;
    return !this.#spelledIn(scope).has(name) && !this.#claimed.get(scope)?.has(name);
  }

  /**
   * Reserves a name in the scope for something new there, such as a variable a transform
   * declares, so nothing else takes it too. Returns false if it is taken.
   */
  take(scope: Scope, name: string): boolean {
    if (!this.isFree(scope, name)) return false;
    this.#claim(scope.node, name);
    return true;
  }

  /** Takes the first free candidate for something new in the scope, if one is free. */
  bind(scope: Scope, candidates: Iterable<string>): string | undefined {
    for (const candidate of candidates) if (this.take(scope, candidate)) return candidate;
    return undefined;
  }

  /**
   * Gives a declaration a new name everywhere it occurs: the first free candidate. Returns the
   * name, or undefined, editing nothing, if none is free.
   */
  rename(variable: Variable, candidates: Iterable<string>, edits: Edits): string | undefined {
    for (const name of candidates) {
      if (name === variable.name || !this.isFree(variable.scope, name)) continue;
      const growth = this.#growth(variable, name);
      if (!growth) continue;
      for (const [line, bytes] of growth) this.#grown.set(line, bytes);
      this.#claim(variable.scope.node, name);
      for (const node of variable.occurrences) {
        edits.replace(node.start, node.end, name);
        this.#claim(node, name);
      }
      if (variable.kind === 'result') {
        walk(variable.scope.node, (node) => {
          if (isBareReturn(node) && functionAround(node) === variable.scope.node) {
            this.#claim(node, name);
          }
        });
      }
      return name;
    }
    return undefined;
  }

  /**
   * What each one-liner (lines.ts) would come to with a new name in it, or undefined if
   * one would grow past what gofmt keeps on one line.
   */
  #growth(variable: Variable, name: string): Map<OneLiner, number> | undefined {
    const delta = utf8Length(name) - utf8Length(variable.name);
    const growth = new Map<OneLiner, number>();
    for (const line of this.#analysis.oneLiners) {
      const { start, end } = line.node;
      const count = variable.occurrences.filter((n) => n.start >= start && n.end <= end).length;
      if (count === 0) continue;
      const grown = (this.#grown.get(line) ?? 0) + delta * count;
      if (line.bytes + grown > line.limit) return undefined;
      growth.set(line, grown);
    }
    return growth;
  }

  #spelledIn(scope: Scope): Set<string> {
    let names = this.#spelled.get(scope);
    if (!names) {
      names = spelledNames(this.#source, this.#analysis, scope.node);
      this.#spelled.set(scope, names);
    }
    return names;
  }

  /** Records that the name now appears at a node, and so in every scope that holds it. */
  #claim(node: GoNode, name: string): void {
    for (const scope of this.#analysis.all) {
      if (scope.node.start > node.start || scope.node.end < node.end) continue;
      let claimed = this.#claimed.get(scope);
      if (!claimed) {
        claimed = new Set();
        this.#claimed.set(scope, claimed);
      }
      claimed.add(name);
    }
  }
}
