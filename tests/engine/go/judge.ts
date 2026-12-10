/**
 * The engine's scope analysis held up against go/types (`tests/helpers/go/names.go`): every
 * name either sees, and what each makes of it.
 */
import { analyze } from '../../../src/engine/go/analysis.ts';
import { parseGo } from '../../../src/engine/go/parse.ts';
import { type GoNode, NAME_TYPES } from '../../../src/engine/go/tree.ts';
import { positionOf, textOf, walk } from '../../../src/engine/tree-sitter.ts';
import type { JudgedFile } from '../../helpers/go.ts';

/** Offsets into the source string by the UTF-8 byte offsets go/types counts in. */
function stringOffsets(source: string): Map<number, number> {
  const offsets = new Map<number, number>();
  let bytes = 0;
  for (let i = 0; i < source.length; i++) {
    offsets.set(bytes, i);
    const code = source.codePointAt(i) as number;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (code >= 0x10000) i++;
  }
  offsets.set(bytes, source.length);
  return offsets;
}

/**
 * A parameter name of a function type or an interface method, which go/types declares and the
 * engine leaves alone: nothing can refer to it. tree-sitter reads the first of `(a, b int)` as a
 * type, so a name may be one too.
 */
function documentsSignature(node: GoNode, declares: boolean): boolean {
  const list = node.parent?.parent;
  const owner = list?.parent;
  return (
    declares &&
    list?.type === 'parameter_list' &&
    (owner?.type === 'function_type' || owner?.type === 'method_spec')
  );
}

/**
 * A name the engine never looks up as it belongs to something else: a field or method, or the
 * name after `pkg.` in a type, which tree-sitter also reads `a[b.c](d)` as.
 */
function isMember(node: GoNode): boolean {
  return (
    node.type === 'field_identifier' ||
    (node.parent?.type === 'qualified_type' && node.field === 'name')
  );
}

/** The name of an `init` function, which declares nothing: there may be many. */
function isInit(source: string, node: GoNode): boolean {
  return node.parent?.type === 'function_declaration' && textOf(source, node) === 'init';
}

export interface Comparison {
  /** Where the two disagree, one line each. */
  disagreements: string[];
  /** Names the engine resolved that go/types agrees on. */
  agreed: number;
  /** Keys of literals the engine could not tell fields from other names in. */
  unsure: number;
}

/**
 * Compares the engine's reading of a file with go/types'. The source is the file as go/types read
 * it: with LF line breaks and no byte order mark, so offsets line up.
 */
export function compareWithJudge(source: string, judged: JudgedFile): Comparison {
  const parsed = parseGo(source);
  if (!parsed.ok) throw new Error(`${judged.path}: ${parsed.error.message}`);
  const { root } = parsed;
  const analysis = analyze(source, root);
  const offsets = stringOffsets(source);
  const nodes = new Map<number, GoNode>();
  walk(root, (node) => {
    if (NAME_TYPES.has(node.type)) nodes.set(node.start, node);
  });
  const disagreements: string[] = [];
  const say = (node: GoNode | undefined, at: number, message: string) => {
    const { line, column } = positionOf(source, at);
    const text = node ? textOf(source, node) : '?';
    disagreements.push(`${judged.path}:${line}:${column} ${text}: ${message}`);
  };
  const seen = new Set<GoNode>();
  let agreed = 0;
  let unsure = 0;
  for (const [byte, kind, declarationByte] of judged.names) {
    const at = offsets.get(byte) as number;
    const node = nodes.get(at);
    if (!node) {
      say(undefined, at, `go/types sees a name (${kind}) the engine does not`);
      continue;
    }
    seen.add(node);
    if (documentsSignature(node, offsets.get(declarationByte) === at)) continue;
    const variable = analysis.variableAt.get(node);
    if (analysis.unsureKeys.has(node)) {
      unsure++;
      continue;
    }
    if (isMember(node) || analysis.fieldKeys.has(node)) {
      if (kind === 'L' || kind === 'P') say(node, at, `go/types finds a declaration, ${kind}`);
      continue;
    }
    if (kind === 'F') {
      // The type of an embedded field that go/types could not find names only the field.
      const embedded = node.parent?.type === 'field_declaration' && judged.errors > 0;
      if (!embedded) say(node, at, 'go/types finds a field');
    } else if (kind === 'L' || kind === 'P') {
      const declaration = offsets.get(declarationByte);
      if (variable?.declaration.start === declaration) agreed++;
      else if ((kind === 'P' || isInit(source, node)) && !variable) agreed++;
      else {
        const where = declaration === undefined ? '?' : positionOf(source, declaration).line;
        const ours = variable
          ? `line ${positionOf(source, variable.declaration.start).line}`
          : 'none';
        say(node, at, `declared on line ${where}, the engine says ${ours}`);
      }
    } else if (variable) {
      say(
        node,
        at,
        `go/types finds ${kind}, the engine a declaration on line ${
          positionOf(source, variable.declaration.start).line
        }`,
      );
    }
  }
  // Names the engine resolved that go/types has nothing for: only `v` of `v := x.(type)` may be.
  for (const [node, variable] of analysis.variableAt) {
    if (seen.has(node)) continue;
    // go/types leaves out the names of an expression it could not type.
    const guard = node.parent?.parent?.type === 'type_switch_statement';
    if (!guard && judged.errors === 0) {
      say(node, node.start, `the engine finds a ${variable.kind}, go/types nothing`);
    }
  }
  return { disagreements, agreed, unsure };
}

/**
 * What go/types says each name of a file stands for: a declaration of the file by its place among
 * the names, or the kind of name it is. A file and its mess give the same when every name still
 * means what it did.
 */
export function meanings(file: JudgedFile): string[] {
  const place = new Map(file.names.map(([at], i) => [at, i]));
  return file.names.map(([, kind, declaration]) => `${kind}${place.get(declaration) ?? ''}`);
}
