/**
 * The Python engine for a project: every module messed up on its own, by the rules a single file
 * keeps, with what the rest of the project could reach it by left as it was; modules that move
 * where nothing could tell, every import of them following (`move-files.ts`); and files added
 * that leave what runs the same: relays some imports now go through, and backups nothing imports
 * (`new-files.ts`). Module-level names that change keep their old name as an alias already, so
 * `from .cart import total` still finds the same function; what other files could reach a name
 * by besides an import, they name in a string, assign or delete as an attribute, or read the
 * names of functions with, and any word of that kind freezes every module-level name spelled so
 * (`wordsForOthers`). Files of other kinds give all their words, as a config file or a stub may
 * name anything.
 *
 * Each module gets random streams of its own, by its path, so a file's mess does not depend on
 * the others'. Files that tools run by name, as pytest does conftest.py and pip does setup.py,
 * are left as they are: checking the project with its tests runs them, but they shape how the
 * tests run, so they are not what the tests check. So are modules a Go program embeds
 * (`//go:embed`), which are data to it, read as they are.
 */
import { languageOf } from '../../languages.ts';
import { isGenerated } from '../generated.ts';
import { byPath, ProjectLedger } from '../ledger.ts';
import { isAvoided, Places, sharedPlaces } from '../places.ts';
import { POOLS } from '../pools/index.ts';
import { Rng } from '../random.ts';
import type { ProjectFile, ProjectOptions, ProjectResult, SharedPlaces } from '../types.ts';
import { pythonLayout, runByName } from './entries.ts';
import { refuctorModule } from './index.ts';
import { moduleGraph } from './modules.ts';
import { deepened, type Edit, edited, type Move, type Moves, planMoves } from './move-files.ts';
import { backupOf, collectsMore, type NewFileContext, relayImports } from './new-files.ts';
import { type ModuleFacts, observeProject } from './observe.ts';
import { normalize } from './parse.ts';
import { idsAt } from './transforms/index.ts';
import { PY_TUNING } from './tuning.ts';

/** Any word code could spell, as the strings of a module are read for them. */
const WORD = /[\p{ID_Start}_][\p{ID_Continue}]*/gu;

const isPythonFile = (path: string) => languageOf(path) === 'python';

export function refuctorPythonProject(
  files: readonly ProjectFile[],
  options: ProjectOptions,
  shared: SharedPlaces = sharedPlaces(files, options),
): ProjectResult {
  const unreadable = options.languages?.python?.unreadable ?? [];
  const { embedded, others } = shared;
  const graph = moduleGraph(files);
  const { level } = options;
  const ids = idsAt(level);
  const given = (options.entries ?? []).filter(isPythonFile);
  const layout = pythonLayout(files, graph, given, others, unreadable.length > 0, embedded);
  const factsFor = observeProject(files, unreadable, graph, layout);
  const everyWord = new Set<string>();
  for (const { code } of [...files, ...unreadable])
    for (const word of code.match(WORD) ?? []) everyWord.add(word);
  // A module a tool generated stays as it is, and where it is.
  const generated = new Set(
    files.filter((f) => isPythonFile(f.path) && isGenerated(f.code, 'hash')).map((f) => f.path),
  );
  const base: NewFileContext = {
    graph,
    layout,
    places: new Places([...files, ...unreadable].map((f) => f.path).concat(others), shared.avoid),
    words: everyWord,
    generated,
    tuning: PY_TUNING[level],
    pools: POOLS[options.locale],
  };
  const all = new Set(options.skip);
  const plan: Moves = planMoves(
    { files, unreadable, others },
    base,
    (path) => new Rng(options.seed).fork(path).fork('move-files'),
    (path) =>
      all.has('move-files') ||
      generated.has(path) ||
      (options.skipIn?.[path] ?? []).includes('move-files'),
  );
  const run: ModuleRun = {
    options,
    ctx: { ...base, moved: plan.moves, rewritten: plan.rewritten },
    plan,
    factsFor,
    backups: !collectsMore(files),
    ledger: new ProjectLedger(),
  };
  for (const file of [...files].sort(byPath)) {
    const { path } = file;
    if (!isPythonFile(path) || runByName(path) || generated.has(path) || isAvoided(embedded, path))
      run.ledger.keep(file);
    else pythonFile(run, file);
  }
  return run.ledger.finish(ids, all);
}

/** What every module of a project's run shares. */
interface ModuleRun {
  options: ProjectOptions;
  ctx: NewFileContext;
  plan: Moves;
  factsFor: (path: string) => ModuleFacts;
  /** Whether backups may be made: none where the tests would collect them. */
  backups: boolean;
  ledger: ProjectLedger;
}

/**
 * Messes up one module: its imports follow the modules that moved and, through relays, some of
 * the modules it imports; the module moves where the plan says; and it may get a backup.
 */
function pythonFile(run: ModuleRun, { path, code }: ProjectFile): void {
  const { options, ctx, plan, ledger } = run;
  const asked = options.skipIn?.[path] ?? [];
  const skip = [...(options.skip ?? []), ...asked];
  const stream = new Rng(options.seed).fork(path);
  const relayed = skip.includes('relay-files')
    ? undefined
    : relayImports(path, ctx, stream.fork('relay-files'));
  const move = plan.moves.get(path);
  const following = plan.edits.get(path) ?? [];
  const source = ctx.graph.files.get(path)?.parsed?.source ?? code;
  // The module's imports follow the modules that moved, and it its own move, before the rest.
  const moving = (edits: readonly Edit[]) => {
    const text = edits.length > 0 ? edited(source, edits) : code;
    return move ? deepened(text, move.levels) : text;
  };
  const result = refuctorModule(
    moving([...following, ...(relayed?.edits ?? [])]),
    { ...options, skip },
    { path, facts: run.factsFor(path) },
  );
  if (!result.ok) {
    // What follows a move is no mess and still has to be made.
    putModule(ledger, { path, code }, moving(following), move, following.length === 0);
    ledger.skipped(path, result.error);
    return;
  }
  ledger.dropped(path, asked, result.failed);
  for (const { id, changes } of result.runs) ledger.count(id, changes);
  for (const relay of relayed?.relays ?? []) ledger.add({ ...relay, by: 'relay-files' });
  ledger.count('relay-files', relayed?.changes ?? 0);
  // The engine reads CR LF as LF: a file nothing changed comes back as it was.
  putModule(ledger, { path, code }, result.code, move, result.code === normalize(code));
  const backup =
    run.backups && !skip.includes('dead-files')
      ? backupOf(path, result.code, ctx, stream.fork('dead-files'), move?.to)
      : undefined;
  if (backup) ledger.add({ ...backup, by: 'dead-files' });
  ledger.count('dead-files', backup ? 1 : 0);
}

/**
 * A module as it comes out, `out`: where it moved, with the `__init__.py` files of the folders
 * made for it; or where it was, as it came when it is the `same`.
 */
function putModule(
  ledger: ProjectLedger,
  { path, code }: ProjectFile,
  out: string,
  move: Move | undefined,
  same: boolean,
): void {
  if (move) {
    ledger.put({ status: 'moved', path: move.to, from: path, code: out });
    for (const init of move.inits)
      ledger.add({ path: init, from: path, by: 'move-files', code: '' });
  } else if (same) ledger.keep({ path, code });
  else ledger.put({ status: 'modified', path, code: out });
  ledger.count('move-files', move ? 1 : 0);
}
