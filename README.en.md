<div align="center">
  <img src="src/brand/icon.svg" width="96" alt="">
  <h1>Refuctor</h1>
  <p>Refactors your code into a mess.</p>
  <p>
    <a href="https://autumnsonsweet.github.io/Refuctor/en/"><b>Try it</b></a> |
    <a href="https://autumnsonsweet.github.io/Refuctor/">Chinese page</a> |
    <a href="README.md">中文</a>
  </p>
  <br>
  <img src="docs/en-desktop.png" width="720" alt="The original code on the left, the legacy-level result on the right">
</div>

<br>

Getting a project from kick-off to a perfect mess used to take several rounds of programmers and many years of maintenance.

Now there are language models. They make a mess at an impressive rate: one prompt brings back pages of code, nobody reads it closely before it is merged, and the habits of different models pile up together. A year or two is enough.

If people don't read it anymore, nobody should!

Year after year, so many people keep piling up the mess, one after another, and I find this repeated labour unfair. I hope that a mess it took those before us years to build can be had by those after us in seconds. That is my belief, and the reason I started this project.

## Four levels

Refuctor works on JavaScript, TypeScript, Python and Go, at four levels:

| Level      | What it does                                                               |
| ---------- | -------------------------------------------------------------------------- |
| Intern     | Names and comments only. The score barely moves; nobody can read it now.   |
| Contractor | Adds deep nesting, roundabout checks, pointless arithmetic and copy-paste. |
| Legacy     | Adds a do-everything function, globals and wrappers around wrappers.       |
| Summit     | Everything at once, twenty times the size.                                 |

The same seed always gives the same mess.

## Where the name comes from

Waterfall 2006 was a spoof conference site dated April Fools' Day 2006. One of its sessions was Jason Gorman's [Refuctoring](https://waterfall2006.com/gorman.html): "the process of taking a well-designed piece of code and, through a series of small, reversible changes, making it completely unmaintainable by anybody except yourself. Comprehensive regression testing guarantees that nobody will be any the wiser." Refuctor brings its own regression testing, and drops the part about yourself.

## Run it locally

Needs Node 24.

```sh
npm ci
npm run dev                              # http://localhost:5179/Refuctor/
npm run cli -- ../my-project -l legacy   # writes ../my-project-refuctored
npm run cli -- --help                    # every command line option
```

The command line runs your code on your machine to check it, so add `--no-calls` for code you don't trust.

`npm run check` lints, `npm run typecheck` type-checks and `npm test` runs the unit tests; tests that need Python or Go skip when they can't find them. The browser tests are `npm run test:e2e`; run `npx playwright install` before the first time.

## License

The code is under the [MIT License](LICENSE). The scoring is adapted from fuck-u-code (MIT). Babel, Pyodide, tree-sitter and the other third-party parts are listed with their licences in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
