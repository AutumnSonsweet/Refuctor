/**
 * Changes to source text, gathered by offset and applied together. A transform edits the text it
 * was given instead of printing a new tree, so everything it leaves alone (layout, comments,
 * quotes) stays exactly as it was. Each language adds the ways its statements and comments go in.
 */

/** A stretch of the source, such as a node of its tree. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** How a language reads the lines of its source. */
export interface Lines {
  /** The white space before the first character of the line the offset is on. */
  indentAt(source: string, offset: number): string;
  /** Whether a line starts at the offset: nothing but white space before it on its line. */
  startsLine(source: string, offset: number): boolean;
}

interface Edit {
  start: number;
  end: number;
  text: string;
  /** Order of making, which settles insertions at the same offset. */
  order: number;
}

/** Text that must stay on one line: comments and the statements edits put in. */
export function oneLine(text: string): string {
  if (/[\r\n\0]/.test(text)) throw new Error(`not one line: ${JSON.stringify(text)}`);
  return text;
}

export class TextEdits {
  protected readonly source: string;
  readonly #lines: Lines;
  readonly #edits: Edit[] = [];

  constructor(source: string, lines: Lines) {
    this.source = source;
    this.#lines = lines;
  }

  /** How many edits there are. */
  get count(): number {
    return this.#edits.length;
  }

  replace(start: number, end: number, text: string): void {
    this.#edits.push({ start, end, text, order: this.#edits.length });
  }

  insert(at: number, text: string): void {
    this.replace(at, at, text);
  }

  /** Whether the node is the first thing on its line, as the language counts lines. */
  startsLine(node: Span): boolean {
    return this.#lines.startsLine(this.source, node.start);
  }

  /** The source with every edit made. Edits that overlap are a bug in the transform: it throws. */
  apply(): string {
    const sorted = [...this.#edits].sort(
      (a, b) => a.start - b.start || a.end - b.end || a.order - b.order,
    );
    const parts: string[] = [];
    let done = 0;
    for (const edit of sorted) {
      if (edit.start < done) throw new Error(`edits overlap at offset ${edit.start}`);
      parts.push(this.source.slice(done, edit.start), edit.text);
      done = edit.end;
    }
    parts.push(this.source.slice(done));
    return parts.join('');
  }

  /** The white space before the first character of the node's line. */
  protected indentOf(node: Span): string {
    return this.#lines.indentAt(this.source, node.start);
  }
}
