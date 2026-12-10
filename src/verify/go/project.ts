/**
 * What the Go toolchain says of a project's copy (`cli/`): which Go files it builds on this
 * machine, and whether a version of the copy still builds and draws the same findings from go vet
 * as the original. The project's Go tests run as a test command (`goTestCommand`).
 *
 * Each module is checked from its own folder, the one with its go.mod, as `./...`, which leaves
 * out the modules inside it. The go commands run in the user's environment, as their own go build
 * would, but for one thing: a workspace file (go.work) in a folder above the copy is not about the
 * copy, so unless the project has one of its own, GOWORK is off. go build writes no program, into
 * the copy or anywhere else.
 */
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isGoTest, moduleOf } from '../../engine/go/layout.ts';
import {
  type GoCut,
  type GoToolchain,
  jsonObjects,
  runProgram,
  type VetFindings,
  vetDifference,
  vetFindings,
} from './toolchain.ts';

/** The null device by the name the go command knows it by (`os.DevNull`). */
const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';

/**
 * What the go commands for a project with these paths run with besides the environment they are
 * given: the toolchain of this machine, never one a go.mod asks for, which the go command would
 * download and run; and no workspace but one of the project.
 */
export function goProjectEnv(paths: readonly string[]): Record<string, string> {
  const workspace = paths.some((path) => path === 'go.work' || path.endsWith('/go.work'));
  return { GOTOOLCHAIN: 'local', ...(workspace ? {} : { GOWORK: 'off' }) };
}

/** The modules that have Go tests, which `go test ./...` in their folders runs. */
export function testedModules(paths: readonly string[], modules: readonly string[]): string[] {
  const tested = new Set(paths.filter(isGoTest).map((path) => moduleOf(path, modules)));
  return modules.filter((module) => tested.has(module));
}

/** The command that runs the Go tests of the module whose folder it runs in. */
export function goTestCommand(toolchain: GoToolchain): { program: string; args: string[] } {
  return { program: toolchain.command, args: ['test', './...'] };
}

export interface GoListing {
  /** The Go files the go command builds on this machine, tests included, as project paths. */
  compiled: Set<string>;
  /**
   * Modules the go command could not list, with what it said, or `cut` when it ran out of time:
   * their files are not built.
   */
  failed: { module: string; output: string; cut?: GoCut }[];
}

interface Listed {
  Dir?: string;
  GoFiles?: string[];
  CgoFiles?: string[];
  TestGoFiles?: string[];
  XTestGoFiles?: string[];
}

/**
 * The project path of a folder of the copy, or undefined when it is not in the copy. The go
 * command may name it by the copy's real path, with the links on the way resolved, as it does
 * for a copy in macOS's /tmp.
 */
function projectFolder(copies: readonly string[], dir: string): string | undefined {
  for (const copy of copies) {
    const path = relative(copy, dir);
    if (!path.startsWith('..') && !isAbsolute(path)) return path.split(sep).join('/');
  }
  return undefined;
}

/** What the go command builds of each module of the copy in `folder`. */
export async function listGo(
  toolchain: GoToolchain,
  folder: string,
  modules: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<GoListing> {
  const listing: GoListing = { compiled: new Set(), failed: [] };
  const copies = [folder, await realpath(folder)];
  const fields = 'Dir,GoFiles,CgoFiles,TestGoFiles,XTestGoFiles';
  for (const module of modules) {
    const listed = await runProgram(
      toolchain.command,
      ['list', '-e', `-json=${fields}`, './...'],
      join(folder, module),
      env,
      timeoutMs,
    );
    if (listed.cut) {
      listing.failed.push({ module, output: '', cut: { command: 'go list', ms: timeoutMs } });
      continue;
    }
    if (listed.code !== 0) {
      listing.failed.push({ module, output: listed.stderr || listed.stdout });
      continue;
    }
    for (const pkg of jsonObjects(listed.stdout) as Listed[]) {
      const dir = pkg.Dir === undefined ? undefined : projectFolder(copies, pkg.Dir);
      if (dir === undefined) continue;
      const { GoFiles = [], CgoFiles = [], TestGoFiles = [], XTestGoFiles = [] } = pkg;
      for (const name of [...GoFiles, ...CgoFiles, ...TestGoFiles, ...XTestGoFiles])
        listing.compiled.add(dir ? `${dir}/${name}` : name);
    }
  }
  return listing;
}

/**
 * How a version of the copy differs from the original, as go build and go vet tell; or `cut`, a
 * go command that ran out of time, which tells nothing either way.
 */
export type GoProjectFailure =
  | { kind: 'build'; module: string; output: string }
  | { kind: 'vet'; module: string; analyzer: string; before: number; after: number }
  /** go vet looked at the original, but could not at this version. */
  | { kind: 'vet-failed'; module: string; output: string }
  | GoProjectCut;

/** A go command that ran out of time in a module. */
type GoProjectCut = { kind: 'cut'; module: string } & GoCut;

interface GoProjectReport {
  /** The modules whose builds and go vet findings were compared. */
  compared: string[];
  /** Modules whose original does not build here, with what go build said: left unchecked. */
  unbuilt: { module: string; output: string }[];
  /** Modules where go vet could not look at the original: only their builds were compared. */
  unvetted: string[];
}

/**
 * A check for repairProject that builds and vets each module of the copy in `folder`. Its first
 * call must be on the original: a module that does not build then is left out from then on, and
 * its go vet findings are what every later version's must match. A go command that runs out of
 * time ends the check of any version, the original's too, with a `cut`.
 */
export function goProjectCheck(
  toolchain: GoToolchain,
  folder: string,
  modules: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
) {
  let reference: Map<string, VetFindings | undefined> | undefined;
  const report: GoProjectReport = { compared: [], unbuilt: [], unvetted: [] };
  const go = (module: string, args: readonly string[]) =>
    runProgram(toolchain.command, args, join(folder, module), env, timeoutMs);
  const cut = (module: string, command: string): GoProjectCut => ({
    kind: 'cut',
    module,
    command,
    ms: timeoutMs,
  });

  /** Builds a module: why it does not build, if it does not, or that go build ran out of time. */
  const build = async (module: string): Promise<GoProjectFailure | undefined> => {
    // go build writes nothing to the null device, even for a module of one program.
    const built = await go(module, ['build', '-o', NULL_DEVICE, './...']);
    if (built.cut) return cut(module, 'go build');
    if (built.code === 0) return undefined;
    return { kind: 'build', module, output: built.stderr || built.stdout || 'go build failed' };
  };
  const vet = async (module: string) => {
    const vetted = await go(module, ['vet', '-json', './...']);
    if (vetted.cut) return { ok: false as const, cut: cut(module, 'go vet') };
    return vetted.code === 0
      ? { ok: true as const, findings: vetFindings(`${vetted.stdout}\n${vetted.stderr}`) }
      : { ok: false as const, output: vetted.stderr || vetted.stdout };
  };

  /**
   * The original: the modules that build, and what go vet finds in each, which every later
   * version is held to. Set only once every module was looked at: a check cut short is no
   * reference.
   */
  const checkOriginal = async (): Promise<GoProjectCut | undefined> => {
    const references = new Map<string, VetFindings | undefined>();
    for (const module of modules) {
      const built = await build(module);
      if (built?.kind === 'cut') return built;
      if (built?.kind === 'build') {
        report.unbuilt.push({ module, output: built.output });
        continue;
      }
      const vetted = await vet(module);
      if ('cut' in vetted) return vetted.cut;
      if (!vetted.ok) report.unvetted.push(module);
      references.set(module, vetted.ok ? vetted.findings : undefined);
    }
    reference = references;
    report.compared = [...reference.keys()];
    return undefined;
  };
  /** A later version: each module builds, and go vet finds what it found in the original. */
  const checkVersion = async (
    original: ReadonlyMap<string, VetFindings | undefined>,
  ): Promise<GoProjectFailure | undefined> => {
    for (const [module, before] of original) {
      const built = await build(module);
      if (built) return built;
      if (!before) continue;
      const vetted = await vet(module);
      if ('cut' in vetted) return vetted.cut;
      if (!vetted.ok) return { kind: 'vet-failed', module, output: vetted.output };
      const differs = vetDifference(before, vetted.findings);
      if (differs) return { kind: 'vet', module, ...differs };
    }
    return undefined;
  };
  const check = (): Promise<GoProjectFailure | undefined> =>
    reference ? checkVersion(reference) : checkOriginal();
  return { check, report };
}
