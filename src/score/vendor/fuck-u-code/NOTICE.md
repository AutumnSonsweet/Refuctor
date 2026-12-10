# fuck-u-code scorer (vendored)

These files come from [Done-0/fuck-u-code](https://github.com/Done-0/fuck-u-code) at commit
`71e1473` (npm `eff-u-code` 2.2.2), under the MIT licence in `LICENSE`.

Only the parts that turn one source file into a score are kept: `metrics/`, `scoring/`,
`parser/types.ts` and `parser/tree-sitter-parser.ts`. Changes from upstream:

- `parser/tree-sitter-parser.ts` locates its wasm files through `setWasmLocator()` instead of
  `node:path`, so it can run in a browser worker.
- `report/levels.ts` holds the quality levels, score comments and metric names the command line
  prints, copied from `src/cli/output/console.ts` and the zh and en locale files.
- `i18n/index.ts` and `config/schema.ts` are small stand-ins for the upstream modules of the same
  name. Issue messages are not translated, because only the scores are shown.

The scores are kept exactly as upstream computes them, quirks included. `tests/score` checks them
against the published command-line tool.
