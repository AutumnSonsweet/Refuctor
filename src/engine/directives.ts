/**
 * `// @ts-expect-error` and `// @ts-ignore` speak for the line under them, with only blank lines
 * and other line comments in between. Transforms move a statement's comments to whatever takes
 * its place, so a statement wrapped in an `if` or a `try` would leave its directive on the
 * wrapper, a line too high; Babel also hangs a comment between two statements on both, so one
 * put between them would take the directive from the second; a copy of a statement made without
 * its comments would have none; and the printer spreads object literals and blocks over several
 * lines, which can take the error away from the line under the directive.
 *
 * So before any transform runs, each statement or other node a directive stands above is marked,
 * and the mark goes wherever the node goes, copies included. After the last transform every
 * directive is put back right above each node it was marked on, and a statement written on one
 * line is printed on one line. A directive whose node is gone, replaced by a new one, stays where
 * the transforms left it, unless another node keeps a directive of the same text.
 *
 * Transforms keep lines under a directive as they were in other ways (see hasDirective,
 * namesUnderDirectives and holdsDirective): one that would split such a line, or give a type
 * that line reads a looser one, leaves it alone.
 */
import { generate } from '@babel/generator';
import * as t from '@babel/types';
import { print } from './ast.ts';

/**
 * What tsc reads as a directive: a line comment that starts with one, and a block comment whose
 * last line does. tsc reads `@ts-ignored` as `@ts-ignore` too.
 */
const LINE_DIRECTIVE = /^\/?\s*@ts-(?:expect-error|ignore)/;
const BLOCK_DIRECTIVE = /^(?:\/|\*)*\s*@ts-(?:expect-error|ignore)/;

/** Where on a node its mark is kept. Babel copies a node's `extra` with the node. */
const MARK = 'refuctorDirectives';

interface Directive {
  type: t.Comment['type'];
  value: string;
}

interface Mark {
  directives: Directive[];
  /** Whether the node was written on one line. */
  oneLine: boolean;
}

type Marked = t.Node & { extra?: Record<string, unknown> & { [MARK]?: Mark } };

function isDirective(comment: t.Comment): boolean {
  if (comment.type === 'CommentLine') return LINE_DIRECTIVE.test(comment.value);
  return BLOCK_DIRECTIVE.test(comment.value.slice(comment.value.lastIndexOf('\n') + 1));
}

function markOf(node: t.Node): Mark | undefined {
  return (node as Marked).extra?.[MARK];
}

/** Whether the source may have a directive in it, as a quick test before walking its tree. */
export function mayHaveDirectives(source: string): boolean {
  return source.includes('@ts-');
}

/** `export` before a declaration, which a rename may turn into a declaration and an `export {}`. */
function isExport(node: t.Node): node is t.ExportNamedDeclaration | t.ExportDefaultDeclaration {
  return t.isExportNamedDeclaration(node) || t.isExportDefaultDeclaration(node);
}

function mark(node: t.Node, directives: readonly Directive[]): void {
  const marked = node as Marked;
  const oneLine = node.loc ? node.loc.start.line === node.loc.end.line : false;
  marked.extra = { ...marked.extra, [MARK]: { directives: [...directives], oneLine } };
}

/** Marks each node a directive stands above, and the declaration of an `export` it stands above. */
export function markDirectives(file: t.File): void {
  t.traverseFast(file, (node) => {
    const directives = node.leadingComments
      ?.filter(isDirective)
      .map(({ type, value }) => ({ type, value }));
    if (!directives?.length) return;
    mark(node, directives);
    if (isExport(node) && node.declaration) mark(node.declaration, directives);
  });
}

/**
 * Puts every directive back right above the nodes it was marked on, after any other comments,
 * and takes it away from everywhere else. A comment is known by its text: copies of comments
 * are new objects, and copies of nodes may have their comments copied or not.
 */
export function placeDirectives(file: t.File): void {
  const marked: t.Node[] = [];
  /** Declarations still in the `export` that takes their directive. */
  const exported = new Set<t.Node>();
  // Parents come before their children.
  t.traverseFast(file, (node) => {
    if (!markOf(node) || exported.has(node)) return;
    if (!isExport(node)) marked.push(node);
    else if (node.declaration) {
      marked.push(node);
      exported.add(node.declaration);
    }
  });
  if (!marked.length) return;
  const kept = new Set(marked.flatMap((node) => markOf(node)?.directives.map((d) => d.value)));
  const away = (comment: t.Comment) => !(isDirective(comment) && kept.has(comment.value));
  t.traverseFast(file, (node) => {
    if (node.leadingComments) node.leadingComments = node.leadingComments.filter(away);
    if (node.trailingComments) node.trailingComments = node.trailingComments.filter(away);
  });
  for (const node of marked)
    node.leadingComments = [
      ...(node.leadingComments ?? []),
      ...(markOf(node)?.directives ?? []).map(({ type, value }) => ({ type, value }) as t.Comment),
    ];
}

const AS_WRITTEN = { jsescOption: { minimal: true } };

/** A statement to print on one line, and how to put something else in its place. */
interface OneLine {
  node: t.Statement;
  put: (node: t.Node) => void;
}

/** The node printed on one line, comments inside it included, its own left to its place. */
function printOnOneLine(node: t.Node): string {
  const { leadingComments, trailingComments } = node;
  node.leadingComments = null;
  node.trailingComments = null;
  try {
    // A line comment inside still ends its line.
    return generate(node, { ...AS_WRITTEN, concise: true }).code;
  } finally {
    node.leadingComments = leadingComments;
    node.trailingComments = trailingComments;
  }
}

/**
 * Prints the file, with each statement a directive stands above that was written on one line on
 * one line again. Each such statement is printed in its place as a stand-in name, which is then
 * replaced with the statement printed on one line.
 */
export function printWithDirectives(file: t.File): string {
  const lines: OneLine[] = [];
  const visit = (node: t.Node) => {
    const slots = node as unknown as Record<string, t.Node | (t.Node | null)[] | null | undefined>;
    for (const key of t.VISITOR_KEYS[node.type] ?? []) {
      const child = slots[key];
      const items = Array.isArray(child) ? child : [child];
      items.forEach((item, i) => {
        if (!item) return;
        const spread =
          t.isStatement(item) &&
          markOf(item)?.oneLine &&
          generate(item, { ...AS_WRITTEN, comments: false }).code.includes('\n');
        if (!spread) {
          visit(item);
          return;
        }
        const put = Array.isArray(child)
          ? (other: t.Node) => {
              child[i] = other;
            }
          : (other: t.Node) => {
              slots[key] = other;
            };
        lines.push({ node: item, put });
      });
    }
  };
  visit(file);
  if (!lines.length) return print(file);
  const names = lines.map((_, n) => `$refuctorLine${n}$`);
  lines.forEach(({ node, put }, n) => {
    const stand = t.expressionStatement(t.identifier(names[n] as string));
    stand.leadingComments = node.leadingComments ?? null;
    stand.trailingComments = node.trailingComments ?? null;
    put(stand);
  });
  let code: string;
  try {
    code = print(file);
  } finally {
    for (const { node, put } of lines) put(node);
  }
  // A stand-in name the code itself happens to have would be ambiguous.
  if (names.some((name) => code.split(`${name};`).length !== 2)) return print(file);
  lines.forEach(({ node }, n) => {
    const one = printOnOneLine(node);
    code = code.replace(`${names[n]};`, () => one);
  });
  return code;
}

/**
 * Whether a directive stands above the node. A transform that would spread the node over more
 * lines, or drop the types that make its line an error, leaves it as it is.
 */
export function hasDirective(node: t.Node): boolean {
  return markOf(node) !== undefined;
}

/**
 * The names used where directives stand above: what may make those lines errors, which a
 * looser type elsewhere could make errors no longer.
 */
export function namesUnderDirectives(root: t.Node): Set<string> {
  const names = new Set<string>();
  t.traverseFast(root, (node) => {
    if (!markOf(node)) return;
    t.traverseFast(node, (inner) => {
      if (t.isIdentifier(inner)) names.add(inner.name);
    });
  });
  return names;
}

/** Whether a directive stands above the node or anything in it. */
export function holdsDirective(root: t.Node): boolean {
  let found = false;
  t.traverseFast(root, (node) => {
    if (!markOf(node)) return undefined;
    found = true;
    return t.traverseFast.stop;
  });
  return found;
}
