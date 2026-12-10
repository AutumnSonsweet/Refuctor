/**
 * Everything the transforms need to know about a Go file: its scopes and what every name stands
 * for, the names that must keep their spelling, and whether the file may change at all.
 */
import { alignedColumns, type Columns } from './columns.ts';
import { freezeAligned, type KeptReason, keptReason, readsLines } from './hazards.ts';
import { cellLines, commentedLines, LineIndex, type OneLiner, oneLiners } from './lines.ts';
import { buildScopes, type Scopes } from './scopes.ts';
import type { GoNode } from './tree.ts';

export interface Analysis extends Scopes {
  /** Why the file is left exactly as it is, if it is. */
  readonly kept: KeptReason | undefined;
  /** Whether the code may read its own line numbers: then no line moves. */
  readonly readsLines: boolean;
  readonly lines: LineIndex;
  /** The lines that end in a comment after some code (`commentedLines`). */
  readonly commented: ReadonlySet<number>;
  /** The lines with a column gofmt lines up with the lines next to them (`cellLines`). */
  readonly cells: ReadonlySet<number>;
  /** What stands in a column gofmt lines up (`columns.ts`), which may not change length. */
  readonly columns: Columns;
  /** Functions, structs and interfaces written on one line, which gofmt keeps so while short. */
  readonly oneLiners: readonly OneLiner[];
}

export function analyze(source: string, root: GoNode): Analysis {
  const scopes = buildScopes(source, root);
  const lines = new LineIndex(source);
  const commented = commentedLines(source, root, lines);
  const functions = oneLiners(source, root, lines);
  const cells = cellLines(commented, functions, lines);
  const columns = alignedColumns(source, root, cells);
  freezeAligned(root, scopes, columns);
  return {
    ...scopes,
    kept: keptReason(source, root),
    readsLines: readsLines(source, root),
    lines,
    commented,
    cells,
    columns,
    oneLiners: functions,
  };
}
