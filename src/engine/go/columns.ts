/**
 * The columns gofmt lines up, as one model for every transform. gofmt prints some text in cells
 * that it pads to the widest cell of the lines above and below (go/printer, through
 * text/tabwriter):
 *
 * - the names and the types of a `var ( ... )` or `const ( ... )` group of more than one spec,
 *   and the names of a `type ( ... )` group;
 * - the fields of a struct written over several lines: names, types and tags;
 * - the keys of a composite literal written one per line;
 * - whole lines whose ends line up with the lines next to them: comments after code, and the
 *   bodies of functions declared one per line (`cellLines`).
 *
 * Text in such a column that got longer or shorter would make gofmt move the text next to it, so
 * none of it changes length: names there keep their spelling (`freezeAligned`), and no transform
 * rewrites what stands there (`mayResize`). What comes after a line's last column, such as the
 * values of a group, moves nothing, unless the line ends in a comment lined up with others, which
 * makes the whole line a column.
 */
import { walk } from '../tree-sitter.ts';
import { alignedLine, isMultiline } from './lines.ts';
import { fieldOf, type GoNode } from './tree.ts';

/** A stretch of source, from its start up to its end. */
interface Stretch {
  readonly start: number;
  readonly end: number;
}

/** The stretches of source that stand in a column gofmt lines up. */
export class Columns {
  readonly #starts: number[];
  /** The furthest any stretch reaches, among the first so many by start. */
  readonly #reach: number[];

  constructor(stretches: readonly Stretch[]) {
    const sorted = [...stretches].sort((a, b) => a.start - b.start);
    this.#starts = sorted.map((stretch) => stretch.start);
    let reach = -1;
    this.#reach = sorted.map((stretch) => {
      reach = Math.max(reach, stretch.end);
      return reach;
    });
  }

  /** Whether any text from start up to end stands in a column. */
  overlaps(start: number, end: number): boolean {
    // How many stretches start before end; one of them overlaps if it reaches past start.
    let low = 0;
    let high = this.#starts.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.#starts[middle] as number) < end) low = middle + 1;
      else high = middle;
    }
    return low > 0 && (this.#reach[low - 1] as number) > start;
  }
}

const GROUPS = new Set(['var_declaration', 'const_declaration', 'type_declaration']);
const SPECS = new Set(['var_spec', 'const_spec', 'type_spec', 'type_alias']);

/** The stretch from the start of one node to the end of another. */
const span = (first: GoNode, last: GoNode): Stretch => ({ start: first.start, end: last.end });

/** The cells of a spec in a group: its names (with a type's parameters), and its type. */
function specCells(spec: GoNode): Stretch[] {
  const names = spec.children.filter((child) => child.field === 'name' && child.named);
  const first = names[0];
  const last = names.at(-1);
  if (!first || !last) return [];
  if (spec.type === 'type_spec' || spec.type === 'type_alias') {
    return [span(first, fieldOf(spec, 'type_parameters') ?? last)];
  }
  const type = fieldOf(spec, 'type');
  return type ? [span(first, last), span(type, type)] : [span(first, last)];
}

/**
 * The columns of a file: those of its groups, struct fields and composite literals, and the
 * lines in `cells` that line up with a line next to them.
 */
export function alignedColumns(source: string, root: GoNode, cells: ReadonlySet<number>): Columns {
  const stretches: Stretch[] = [];
  walk(root, (node) => {
    if (GROUPS.has(node.type)) {
      const specs = node.children.filter((child) => SPECS.has(child.type));
      if (specs.length > 1) for (const spec of specs) stretches.push(...specCells(spec));
    }
    if (node.type === 'field_declaration_list' && isMultiline(source, node)) {
      for (const field of node.children) {
        if (field.type === 'field_declaration') stretches.push(span(field, field));
      }
    }
    if (node.type === 'literal_value' && isMultiline(source, node)) {
      for (const element of node.children) {
        const key =
          element.type === 'keyed_element' ? element.children.find((c) => c.named) : undefined;
        if (key) stretches.push(span(key, key));
      }
    }
  });
  let start = 0;
  for (let line = 0; ; line++) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    if (alignedLine(cells, line)) stretches.push({ start, end });
    if (newline === -1) break;
    start = newline + 1;
  }
  return new Columns(stretches);
}
