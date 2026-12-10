/**
 * A tree-sitter grammar for one language. It loads once, from wherever the host keeps the wasm
 * files, and must have finished before anything parses with it; each tree it reads is copied into
 * plain objects (`../tree-sitter.ts`).
 */
import { initRuntime, type Parser, parserFor, readTree, type TreeOutcome } from '../tree-sitter.ts';

/**
 * How deep a tree may go. The walks over a tree recurse, so anything deeper is refused instead of
 * overflowing the stack. Real code never comes near it, and CPython itself gives up on expressions
 * nested a few thousand deep.
 */
const MAX_DEPTH = 1000;

/** The runtime's own wasm file, which every grammar needs, by the name its package gives it. */
export type RuntimeWasm = 'tree-sitter.wasm';

export class Grammar<Wasm extends string> {
  readonly #wasm: Wasm;
  readonly #loader: string;
  #parser: Parser | undefined;
  #loading: Promise<void> | undefined;

  /** The grammar in the wasm file `wasm`, which the function named `loader` loads. */
  constructor(wasm: Wasm, loader: string) {
    this.#wasm = wasm;
    this.#loader = loader;
  }

  /** Loads the runtime and the grammar once. A failed load is forgotten, so a later call retries. */
  load(locate: (file: RuntimeWasm | Wasm) => string): Promise<void> {
    this.#loading ??= (async () => {
      await initRuntime(locate('tree-sitter.wasm'));
      this.#parser = await parserFor(locate(this.#wasm));
    })().catch((error: unknown) => {
      this.#loading = undefined;
      throw error;
    });
    return this.#loading;
  }

  /** Parses source into a plain tree. Errors are in the tree as ERROR and missing nodes. */
  readTree(source: string): TreeOutcome {
    if (!this.#parser) throw new Error(`${this.#loader}() has not finished`);
    return readTree(this.#parser, source, MAX_DEPTH);
  }
}
