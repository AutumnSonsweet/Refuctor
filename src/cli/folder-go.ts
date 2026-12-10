/**
 * A project folder's Go on the command line (`folder.ts`): the Go that builds and vets each module
 * of the copy before and after, and runs the modules' tests for `--test auto`. Only the files it
 * builds on this machine change: the others are for another system, or built by nothing, and
 * nothing here could check them. With no Go found, the Go changes unchecked, as on the page.
 */
import { join } from 'node:path';
import { goModules, isBuiltByGo } from '../engine/go/layout.ts';
import type { ProjectEngine } from '../engine/types.ts';
import { goProjectEngine } from '../snippets.ts';
import {
  type GoListing,
  goProjectCheck,
  goProjectEnv,
  goTestCommand,
  listGo,
  testedModules,
} from '../verify/go/project.ts';
import { findGo, type GoToolchain } from '../verify/go/toolchain.ts';
import type { CliOptions } from './args.ts';
import { AUTO } from './folder-python.ts';
import type { TestRun } from './folder-report.ts';
import { GO_MESSAGES, type GoUnfound, unfoundGo } from './go-messages.ts';
import { FAILED, refuse } from './output.ts';
import type { Project } from './project-files.ts';

export interface FolderGo {
  /** Whether the project has Go files the go command may build. */
  hasGo: boolean;
  /** The Go that checks them, when one was found. */
  toolchain: GoToolchain | undefined;
  /** Why the Go found checks nothing, when one is there: too old, or too slow to answer. */
  unfound: GoUnfound | undefined;
  /** The folders with a go.mod, as project paths: '' for the top. */
  modules: string[];
  /** The modules with Go tests. */
  tested: string[];
  /** What the go commands run with besides the user's environment. */
  env: Record<string, string>;
}

/**
 * Finds the Go, with `find`, or refuses what cannot be done without it: a number to exit with
 * then.
 */
export function folderGo(
  project: Project,
  options: CliOptions,
  find: typeof findGo = findGo,
): FolderGo | number {
  const go = GO_MESSAGES[options.locale];
  const paths = [...project.files.map((f) => f.path), ...project.others];
  const hasGo = paths.some(isBuiltByGo);
  const found = hasGo || options.go !== undefined ? find(options.go) : undefined;
  const unfound = found && !found.ok ? unfoundGo(found, options.go ?? 'go') : undefined;
  // A Go too slow to say its version may well run: that is said, not refused.
  if (options.go !== undefined && found && !found.ok && !unfound)
    return refuse(go.goFails(options.go));
  const toolchain = hasGo && found?.ok ? found.toolchain : undefined;
  const modules = goModules(paths);
  const tested = hasGo ? testedModules(paths, modules) : [];
  if (options.test === AUTO && tested.length > 0 && !toolchain) {
    // Nothing is wrong with the command line when the Go given only answered too slowly.
    if (!unfound || !('cut' in unfound)) return refuse(go.noGoForTests(unfound));
    console.error(go.noGoForTests(unfound));
    return FAILED;
  }
  return { hasGo, toolchain, unfound, modules, tested, env: goProjectEnv(paths) };
}

/** What checks the copy's Go, and the engine that changes it. */
export interface GoCopy {
  /** The engine for the project's Go, when it has any. */
  engine: ProjectEngine | undefined;
  /** The Go files the go command builds of the copy, when it was asked: only those change. */
  compiled: ReadonlySet<string> | undefined;
  /** Builds and vets each module the go command could list: the first time, the original. */
  run: ReturnType<typeof goProjectCheck> | undefined;
  /** The commands that run the modules' tests, for `--test auto`. */
  tests: TestRun[];
  /**
   * Modules the go command could not list, with what it said, or that it ran out of time on:
   * their Go is left as it was.
   */
  unlisted: GoListing['failed'];
  /** Go files the go command does not build here, left as they were. */
  notBuilt: string[];
}

/**
 * Asks the go command what it builds of the copy, which must hold the original, and sets up its
 * checks and the engine, which changes only those files.
 */
export async function goCopy(
  go: FolderGo,
  project: Project,
  to: string,
  options: CliOptions,
): Promise<GoCopy> {
  const none: GoCopy = {
    engine: undefined,
    compiled: undefined,
    run: undefined,
    tests: [],
    unlisted: [],
    notBuilt: [],
  };
  if (!go.hasGo) return none;
  const engine = await goProjectEngine();
  const { toolchain } = go;
  if (!toolchain) return { ...none, engine };
  const env = { ...process.env, ...go.env };
  const listing = await listGo(toolchain, to, go.modules, env, options.timeoutMs);
  const { compiled } = listing;
  const unlisted = new Set(listing.failed.map((f) => f.module));
  const listed = go.modules.filter((module) => !unlisted.has(module));
  const tests =
    options.test === AUTO
      ? go.tested.map((folder) => ({
          command: goTestCommand(toolchain),
          cwd: join(to, folder),
          folder,
          env: go.env,
        }))
      : [];
  return {
    engine,
    compiled,
    run:
      listed.length > 0 ? goProjectCheck(toolchain, to, listed, env, options.timeoutMs) : undefined,
    tests,
    unlisted: listing.failed,
    notBuilt: project.files.map((f) => f.path).filter((p) => isBuiltByGo(p) && !compiled.has(p)),
  };
}
