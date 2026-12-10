/**
 * The Go engine as it loads on its own, with tree-sitter and the Go grammar: for one snippet, the
 * first time code is read as Go, and for a project's Go files.
 *
 * Go code has to be compiled to run, which the page cannot do: the survey says so, and the
 * verdict is that the tests were skipped. The command line checks Go with the Go toolchain
 * instead (`verify/go/`).
 */
import type { SnippetEngine } from '../../snippets.ts';
import type { ProjectEngine } from '../types.ts';
import { refuctorGo } from './index.ts';
import { parseGo } from './parse.ts';
import { refuctorGoProject } from './project.ts';
import { type GoWasm, loadGo } from './tree.ts';

export async function loadGoProject(locate: (file: GoWasm) => string): Promise<ProjectEngine> {
  await loadGo(locate);
  return refuctorGoProject;
}

export async function loadGoEngine(locate: (file: GoWasm) => string): Promise<SnippetEngine> {
  await loadGo(locate);
  return {
    reads: (source) => parseGo(source).ok,
    refuctor: refuctorGo,
    survey: () => ({ ok: false, reason: 'compiled' }),
  };
}
