/**
 * A single Go file's check on the command line. Go has no functions to call at random: the Go
 * toolchain builds and vets the original and each new version, each in a module of its own in
 * the temp folder, and runs a main package's program in the sandbox (`verify/go/`). Nothing
 * runs in the file's own folder, and no program runs on this machine as it is.
 */
import { basename, dirname } from 'node:path';
import { keptReason } from '../engine/go/hazards.ts';
import { parseGo } from '../engine/go/parse.ts';
import type { RefuctorOptions } from '../engine/types.ts';
import type { SnippetEngine } from '../snippets.ts';
import {
  checkGoFile,
  type FoundGo,
  findGo,
  languageVersion,
  moduleGoVersion,
} from '../verify/go/toolchain.ts';
import { verifyGo } from '../verify/go/verify.ts';
import type { Refuctored } from '../verify/verifier.ts';
import type { CliOptions } from './args.ts';
import { PLAN_BUDGET_MS } from './child-run.ts';
import { GO_MESSAGES, unfoundGo } from './go-messages.ts';
import type { Messages } from './messages.ts';
import { progress } from './output.ts';
import type { FileCheck } from './runners.ts';

/** The Go each command finds, asked once a run: on a busy machine asking takes a while. */
const probed = new Map<string | undefined, FoundGo>();

function goOf(command: string | undefined): FoundGo {
  const known = probed.get(command) ?? findGo(command);
  probed.set(command, known);
  return known;
}

/**
 * The Go version a file is built with when it is checked: its module's, but never above the Go
 * found, whose own it is when the file has no module. With no Go found, its module's, if any.
 */
export function goVersionOf(from: string, command: string | undefined): string | undefined {
  const own = moduleGoVersion(dirname(from));
  const go = goOf(command);
  return go.ok ? languageVersion(go.toolchain, own) : own;
}

/**
 * Whether the go command given with --go does not run at all, as opposed to being too old, or too
 * slow to say its version.
 */
export function goFails(command: string): boolean {
  const go = goOf(command);
  return !go.ok && 'missing' in go && go.old === undefined;
}

/**
 * The name the file is checked under: its own, which may limit it to some systems
 * (`_linux.go`), but never a test file's, which go build would leave out.
 */
const checkedName = (path: string) => basename(path).replace(/_test\.go$/, '.go');

/** `source` is the file's code with LF line breaks, and `first` its mess with `engineOptions`. */
export async function checkGoVersions(
  from: string,
  to: string,
  source: string,
  first: Refuctored,
  engineOptions: RefuctorOptions,
  options: CliOptions,
  engine: SnippetEngine,
  m: Messages,
): Promise<FileCheck> {
  const go = GO_MESSAGES[options.locale];
  const unchecked = (line: string): FileCheck => ({ result: first, blamed: [], lines: [line] });
  const parsed = parseGo(source);
  const kept = parsed.ok ? keptReason(parsed.source, parsed.root) : undefined;
  if (kept) return unchecked(go.kept(kept));
  const found = goOf(options.go);
  if (!found.ok) return unchecked(go.noGo(unfoundGo(found, options.go ?? 'go'), to));

  progress(go.checking(options.calls));
  const name = checkedName(from);
  const goVersion = moduleGoVersion(dirname(from));
  const verified = await verifyGo(
    source,
    engineOptions,
    first,
    {
      refuctor: engine.refuctor,
      check: (code, { run, twice }) =>
        checkGoFile(
          found.toolchain,
          { name, code },
          { goVersion, run, twice, runTimeoutMs: PLAN_BUDGET_MS },
        ),
    },
    {
      calls: options.calls,
      name: basename(from),
      // The first checks are what `checking` said; the halving, which takes a while, is told.
      onStep: (step) => {
        if (step.kind === 'probe' || (step.kind === 'refuctored' && step.blamed.length > 0))
          progress(m.step(step));
      },
    },
  );
  const { result, verdict, blamed } = verified;
  switch (verdict.kind) {
    case 'same':
      return { result, blamed, lines: go.same(verdict.vet, verdict.run) };
    case 'baseline':
      return unchecked(go.baseline(verdict.output));
    case 'cut':
      // A version found to differ is not written; one the check did not get to, unchecked.
      return verdict.differs
        ? { result, blamed, lines: [], differs: go.cutDiffers(verdict.cut, verdict.differs) }
        : { result, blamed, lines: [go.cut(verdict.cut, to)] };
    case 'different':
      return { result, blamed, lines: [], differs: go.differs(verdict.difference) };
  }
}
