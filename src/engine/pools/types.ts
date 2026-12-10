/** Locale-specific flavour: how names get mangled and what the comments say. */
export interface Pools {
  /** Suffixes real code bases grow over the years. */
  suffixes: readonly string[];
  /**
   * Replaces one English word inside a name. Returns undefined when the word has no
   * locale-specific variant (pinyin for zh, Hungarian-style prefixes are handled separately).
   */
  localWord?: (word: string, abbreviate: boolean) => string | undefined;
  /** Prefixes put in front of variable names, e.g. Hungarian notation. Empty to skip. */
  variablePrefixes: readonly string[];
  /** Names for one function that does every job, picked by a number. */
  godNames: readonly string[];
  /** Feature flags that have been off for years, for blocks of code that never run. */
  flags: readonly string[];
  /** The names the transforms make up, as code bases written in the page's language have them. */
  names: NamePools;
  comments: CommentPools;
  files: FilePools;
}

/**
 * Names the transforms make up. A pattern has `%s` where the name it is built from goes as it
 * is, or `%S` where it goes with a capital (see `fillName`). The lists are picked from by
 * position, so in a list that is already in use, add at the end: a change in order or length
 * changes every result for the same seed.
 */
export interface NamePools {
  /** Names that say nothing, for variables and parameters: tmp2, data_new2. */
  meaningless: readonly string[];
  /** Verbs and nouns, put together into the name of a function for some other job. */
  lieVerbs: readonly string[];
  lieNouns: readonly string[];
  /** Whole names of functions for some other job that sound like questions: isLeapYear. */
  liePredicates: readonly string[];
  /** Patterns for the layers of a pass-through chain: real%S, %sImpl. */
  layers: readonly string[];
  /** The parameters of a do-everything function, ten in each list, one list per style. */
  godParams: readonly (readonly string[])[];
  /** Its first parameter, which says which job to do. */
  godSelectors: readonly string[];
  /** Its last parameters, which nothing reads. */
  godFlags: readonly string[];
  /** Fields that count calls, and fields that say something happened, which nothing reads. */
  counters: readonly string[];
  marks: readonly string[];
  /** Patterns for a local that keeps a field's value, to put it back later: old_%s. */
  saved: readonly string[];
  /** Patterns for the name of an old version of something: %s_old. */
  old: readonly string[];
  /**
   * Names for the global bag every file shares, in order of preference. No local variable may
   * take one in either language (`KEPT` in names.ts), or it would hide the bag.
   */
  bags: readonly string[];
}

/** Names for files and folders, for the transforms that change a project's layout. */
interface FilePools {
  /** Folders a file ends up in for no reason. */
  folders: readonly string[];
  /** File names that say nothing, or the wrong thing, without the extension. */
  names: readonly string[];
  /** Names for a file that only passes another file's exports on. */
  relays: readonly string[];
  /**
   * How a forgotten copy is named. `{name}` is the original's name without its extension, which
   * goes back on the end; `{file}` is the whole name, when the copy gets an extension of its own.
   * Every pattern must change the name itself, even in a folder of its own: tools find files by
   * name patterns such as "any .stories.js file", whatever its folder.
   */
  copies: readonly string[];
  /** The line at the top of a forgotten copy. */
  copyNotes: readonly string[];
}

interface CommentPools {
  /** One-line descriptions of some other function, placed above a function. */
  misleading: readonly string[];
  /** TODO and FIXME notes long past their date. */
  stale: readonly string[];
  /** Warnings not to touch the code. */
  doNotTouch: readonly string[];
  /** Admissions that nobody knows why it works. */
  magic: readonly string[];
  /** A line placed above commented-out old code. */
  oldCode: readonly string[];
  /** Above the alias that keeps a renamed module-level Python function reachable by its old name. */
  alias: string;
  /** Multi-line banners for the top of the file, one line per entry. */
  banners: readonly (readonly string[])[];
}
