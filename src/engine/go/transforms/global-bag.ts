/**
 * The global bag, Go's way: variables of the package go into one struct at the top level (`bag.ts`)
 * and every use reads a field of it, `g.total`, so no name says where a value lives. Two at
 * least, or nothing changes; the comments above and beside each go with it, onto its field.
 *
 * Why it is safe:
 * - Only unexported variables the package's other files never spell go, so nothing outside the
 *   file refers to them (`top-level.ts`). The bag's name is spelled nowhere in the package, so
 *   nothing hides it where `g.total` is written.
 * - Each starts with its type's zero value, a constant, or a slice or array literal of Go's own
 *   types made of constants, `[]string{"a"}`: a field has the same type and the same first value.
 *   The compiler writes such values into the program, as it does a struct literal made of them,
 *   which the bag is (static initialization): they are there before any code runs, so a function
 *   that reads one before its declaration's turn comes, through a method called by way of an
 *   interface, which the order of initialization does not follow, still reads it. A map literal,
 *   or a call such as `errors.New("empty")`, runs as the package initializes, and in the bag would
 *   run where the bag is, sooner or later than before. The bag depends on nothing of the package,
 *   so everything else initializes as before. A variable with no type gets the type its value
 *   gives it (`1.5` a float64, `[...]int{1, 2}` a [2]int), as long as the package does not declare
 *   any of its names itself.
 * - A field is as addressable as the variable was, and two fields are no more one memory
 *   location than two variables, so what ran without a data race still does. `&total` is left
 *   alone all the same.
 * - `total` becomes `g.total` only where it may grow: not in a column gofmt lines up, nor in what
 *   gofmt keeps on one line while it is short (`mayResize`).
 *
 * Left alone: variables declared two to a spec, over several lines, with a directive above
 * (`//go:embed`), a block comment, or a comment some tool reads; a key of a literal that may name
 * the variable or a field; and a `var (...)` group of which any one variable cannot go.
 */
import { shareOf } from '../../growth.ts';
import { isDirectiveLike } from '../edits.ts';
import { ALIGNED } from '../hazards.ts';
import { isExported, isUsableGoName } from '../names.ts';
import type { Variable } from '../scopes.ts';
import { fieldOf, fieldsOf, type GoNode, textOf } from '../tree.ts';
import { bagText, type Field } from './bag.ts';
import { hasDirective, mayResize } from './blocks.ts';
import { isPredeclared, meansPredeclared } from './predeclared.ts';
import { bindTopLevel, type LineSpan, linesOf, removeLines, topLevelWords } from './top-level.ts';
import type { GoContext, GoTransform } from './types.ts';

/** The types Go gives a constant with none of its own, by the literal it is. */
const DEFAULT_TYPES: Readonly<Record<string, string>> = {
  int_literal: 'int',
  float_literal: 'float64',
  imaginary_literal: 'complex128',
  rune_literal: 'rune',
  interpreted_string_literal: 'string',
  raw_string_literal: 'string',
  true: 'bool',
  false: 'bool',
};

/** Literals that may be signed. */
const NUMBERS = new Set(['int_literal', 'float_literal', 'imaginary_literal']);

/**
 * gofmt lines up the values of a literal's keys only while the keys come to 40 bytes at most
 * (go/printer's exprList); a longer one would set its line apart.
 */
const LONGEST_KEY = 40;

/** A variable that may go into the bag, and its field. */
interface Candidate {
  variable: Variable;
  field: Field;
}

/** A declaration whose variables may all go into the bag, and the lines it takes. */
interface Declaration {
  span: LineSpan;
  candidates: Candidate[];
}

/**
 * The type Go gives a constant of one of these forms when it has none of its own: `-1`, `"a"`,
 * `true`. Undefined for any other value.
 */
function constantType(ctx: GoContext, value: GoNode): string | undefined {
  let literal = value;
  if (value.type === 'unary_expression') {
    const operator = fieldOf(value, 'operator')?.type;
    const operand = fieldOf(value, 'operand');
    if ((operator !== '-' && operator !== '+') || !operand || !NUMBERS.has(operand.type))
      return undefined;
    literal = operand;
  }
  const type = DEFAULT_TYPES[literal.type];
  if (!type || textOf(ctx.source, value).includes('\n')) return undefined;
  if ((literal.type === 'true' || literal.type === 'false') && !meansPredeclared(ctx, literal))
    return undefined;
  return type;
}

/** Whether a node is `nil`, meaning Go's own. */
const isNil = (ctx: GoContext, node: GoNode) => node.type === 'nil' && meansPredeclared(ctx, node);

/**
 * Whether a type is one of Go's own, or a slice or array of them, and names none of the
 * package's: `[]string`, `[2][2]int`. An array's length is a number. A map is made as the
 * package initializes, so none is one.
 */
function isOwnType(ctx: GoContext, type: GoNode): boolean {
  const element = fieldOf(type, 'element');
  switch (type.type) {
    case 'type_identifier':
      return isPredeclared(ctx, textOf(ctx.source, type));
    case 'slice_type':
    case 'implicit_length_array_type':
      return element !== undefined && isOwnType(ctx, element);
    case 'array_type':
      return (
        fieldOf(type, 'length')?.type === 'int_literal' &&
        element !== undefined &&
        isOwnType(ctx, element)
      );
    default:
      return false;
  }
}

/** Whether every element and key of a literal's body is a constant, `nil`, or a body of them. */
function holdsConstants(ctx: GoContext, body: GoNode): boolean {
  return body.children.every((child) => {
    if (!child.named) return true;
    const elements =
      child.type === 'keyed_element' ? child.children.filter((inner) => inner.named) : [child];
    return elements.every((element) => {
      const [inner, ...more] = element.children.filter((node) => node.named);
      if (element.type !== 'literal_element' || !inner || more.length > 0) return false;
      if (inner.type === 'literal_value') return holdsConstants(ctx, inner);
      return isNil(ctx, inner) || constantType(ctx, inner) !== undefined;
    });
  });
}

/**
 * The type of a literal of Go's own types made of constants (`isOwnType`, `holdsConstants`),
 * as a field of that type is written: `[...]int{1, 2}` is a [2]int. Undefined for any other
 * value, and for an array of unwritten length whose elements say where they go.
 */
function literalType(ctx: GoContext, value: GoNode): string | undefined {
  const type = fieldOf(value, 'type');
  const body = fieldOf(value, 'body');
  if (value.type !== 'composite_literal' || !type || !body) return undefined;
  if (!isOwnType(ctx, type) || !holdsConstants(ctx, body)) return undefined;
  if (type.type !== 'implicit_length_array_type') return textOf(ctx.source, type);
  const elements = body.children.filter((child) => child.named);
  const element = fieldOf(type, 'element') as GoNode;
  if (elements.some((child) => child.type === 'keyed_element')) return undefined;
  return `[${elements.length}]${textOf(ctx.source, element)}`;
}

/**
 * The type a variable of no type of its own gets from a value a field may start with (`-1`,
 * `[]string{"a"}`), or undefined for a value of any other form.
 */
const valueType = (ctx: GoContext, value: GoNode) =>
  constantType(ctx, value) ?? literalType(ctx, value);

/** The field a spec's variable would become, if it may go. */
function fieldOfSpec(ctx: GoContext, spec: GoNode): Candidate | undefined {
  const { source, analysis } = ctx;
  const names = fieldsOf(spec, 'name');
  const [name] = names;
  if (names.length !== 1 || !name || textOf(source, spec).includes('\n')) return undefined;
  const variable = analysis.package.variables.get(textOf(source, name));
  // Its declaration goes, so what matters is where it is used (`mayMove`), and not whether its
  // name stands in a column, as it may in a group.
  const frozen = variable?.frozen !== undefined && variable.frozen !== ALIGNED;
  if (!variable || variable.declaration !== name || frozen) return undefined;
  if (!isUsableGoName(variable.name) || isExported(variable.name)) return undefined;
  if (new TextEncoder().encode(variable.name).length > LONGEST_KEY) return undefined;
  const typeNode = fieldOf(spec, 'type');
  const values = fieldOf(spec, 'value')?.children.filter((child) => child.named) ?? [];
  const [value] = values;
  if (values.length > 1 || (!typeNode && !value)) return undefined;
  let type = typeNode && textOf(source, typeNode);
  let text: string | undefined;
  if (value) {
    // nil, with the type it is a nil of.
    const given = typeNode && isNil(ctx, value) ? type : valueType(ctx, value);
    if (!given) return undefined;
    // The type a value gives must mean Go's own type where the bag declares it, as the names of
    // a literal's type do already (`isOwnType`).
    if (!type && /^\w+$/.test(given) && !isPredeclared(ctx, given)) return undefined;
    type ??= given;
    text = textOf(source, value);
  }
  if (!type || /\/[/*]/.test(type)) return undefined;
  return {
    variable,
    field: { name: variable.name, type, ...(text === undefined ? {} : { value: text }) },
  };
}

/** The text of a line comment at the end of a node's line, if there is one and nothing else. */
function commentAfter(source: string, node: GoNode): string | undefined | false {
  const lineEnd = source.indexOf('\n', node.end);
  const rest = source.slice(node.end, lineEnd === -1 ? source.length : lineEnd).trim();
  if (rest === '') return undefined;
  return rest.startsWith('//') ? rest : false;
}

/** Whether a line comment may go with a variable onto its field: no tool reads it. */
function isPlain(comment: string): boolean {
  return /^\/\/( |$)/.test(comment) && !isDirectiveLike(comment.slice(2).trimStart());
}

/**
 * The comment lines right above a line, up to a line that is not one, or undefined when one of
 * them is not plain (`isPlain`).
 */
function docsAbove(source: string, start: number): { from: number; docs: string[] } | undefined {
  const docs: string[] = [];
  let from = start;
  while (from > 0) {
    const above = source.lastIndexOf('\n', from - 2) + 1;
    const line = source.slice(above, from - 1).trim();
    if (!line.startsWith('//') && !line.startsWith('/*')) break;
    if (!isPlain(line)) return undefined;
    docs.unshift(line);
    from = above;
  }
  return { from, docs };
}

/** A `var` declaration of one spec on one line, `var total = 0`, if all of it may go. */
function single(ctx: GoContext, declaration: GoNode, spec: GoNode): Declaration | undefined {
  const { source } = ctx;
  const candidate = fieldOfSpec(ctx, spec);
  const above = docsAbove(source, declaration.start);
  const comment = commentAfter(source, declaration);
  if (!candidate || !above || comment === false || (comment && !isPlain(comment))) return undefined;
  candidate.field.docs = above.docs;
  if (comment) candidate.field.comment = comment;
  return { span: linesOf(source, above.from, declaration.end), candidates: [candidate] };
}

/**
 * A `var (...)` group, if every variable of it may go: each spec on a line of its own, with only
 * plain comments above it and beside it. The group's own comments go above its first field.
 */
function group(ctx: GoContext, declaration: GoNode): Declaration | undefined {
  const { source } = ctx;
  const open = declaration.children.find((child) => child.type === '(');
  const close = declaration.children.at(-1);
  const specs = declaration.children.filter((child) => child.type === 'var_spec');
  const above = docsAbove(source, declaration.start);
  if (!open || close?.type !== ')' || specs.length === 0 || !above) return undefined;
  if (commentAfter(source, open) !== undefined || commentAfter(source, close) !== undefined)
    return undefined;
  const candidates: Candidate[] = [];
  let docs = above.docs;
  let at = source.indexOf('\n', open.end) + 1;
  for (const spec of specs) {
    // Between one spec's line and the next only blank lines and plain comments, which go with
    // the spec below them.
    for (const line of source.slice(at, spec.start).split('\n').slice(0, -1)) {
      const text = line.trim();
      if (text === '') continue;
      if (!isPlain(text)) return undefined;
      docs.push(text);
    }
    if (!/^[ \t]*$/.test(source.slice(at, spec.start).split('\n').at(-1) ?? '')) return undefined;
    const candidate = fieldOfSpec(ctx, spec);
    const comment = commentAfter(source, spec);
    if (!candidate || comment === false || (comment && !isPlain(comment))) return undefined;
    candidate.field.docs = docs;
    if (comment) candidate.field.comment = comment;
    candidates.push(candidate);
    docs = [];
    at = source.indexOf('\n', spec.end) + 1;
  }
  if (source.slice(at, close.start).trim() !== '') return undefined;
  return { span: linesOf(source, above.from, declaration.end), candidates };
}

/** Whether every use of a variable may read a field of the bag instead. */
function mayMove(ctx: GoContext, variable: Variable): boolean {
  const { unsureKeys } = ctx.analysis;
  for (const key of unsureKeys) if (textOf(ctx.source, key) === variable.name) return false;
  return variable.occurrences.every((node) => {
    if (node === variable.declaration) return true;
    let at = node;
    while (at.parent?.type === 'parenthesized_expression') at = at.parent;
    const parent = at.parent;
    if (parent?.type === 'unary_expression' && fieldOf(parent, 'operator')?.type === '&')
      return false;
    return node.type === 'identifier' && mayResize(ctx, node);
  });
}

/** The top-level declarations whose variables may all go into the bag. */
function declarations(ctx: GoContext): Declaration[] {
  const found: Declaration[] = [];
  for (const declaration of ctx.root.children) {
    if (declaration.type !== 'var_declaration' || hasDirective(ctx.source, declaration)) continue;
    const specs = declaration.children.filter((child) => child.type === 'var_spec');
    const grouped = declaration.children.some((child) => child.type === '(');
    const [spec] = specs;
    const taken = grouped ? group(ctx, declaration) : spec && single(ctx, declaration, spec);
    if (taken?.candidates.every(({ variable }) => mayMove(ctx, variable))) found.push(taken);
  }
  return found;
}

export const globalBag: GoTransform = {
  id: 'global-bag',
  movesLines: true,
  run(ctx) {
    const words = topLevelWords(ctx);
    if (!words || ctx.bag.name) return 0;
    const { rng, source } = ctx;
    const odds = ctx.tuning.globalBag.variable * shareOf(source.length, 0.05);
    const found = declarations(ctx).filter(
      ({ candidates }) =>
        candidates.every(({ variable }) => !words.has(variable.name)) && rng.chance(odds),
    );
    const fields = found.flatMap(({ candidates }) => candidates.map(({ field }) => field));
    const [first, ...rest] = found;
    if (!first || fields.length < 2) return 0;
    const name = bindTopLevel(ctx, words, rng.shuffle(ctx.goPools.names.bags));
    if (!name) return 0;
    ctx.edits.replace(first.span.start, first.span.end, `${bagText(name, fields)}\n`);
    removeLines(
      ctx,
      rest.map(({ span }) => span),
    );
    for (const { candidates } of found) {
      for (const { variable } of candidates) {
        for (const node of variable.occurrences) {
          if (node !== variable.declaration)
            ctx.edits.replace(node.start, node.end, `${name}.${variable.name}`);
        }
      }
    }
    ctx.bag.name = name;
    return fields.length;
  },
};
