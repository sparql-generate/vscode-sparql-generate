# Developing the extension

```text
npm ci
npm run watch          # tsc, continuously
```

Then **F5** in VS Code ("Run Extension"): a window opens with the extension
loaded. `test/e2e/project/` is a small project to try it on.

## The grammar is generated

`syntaxes/sparql-generate.tmLanguage.json` is never edited by hand. It is
produced by [highlight-sparql-generate](https://github.com/sparql-generate/highlight-sparql-generate)
from its single lexicon, then vendored here:

```text
npm run generate       # from ../highlight-sparql-generate (or the npm package)
npm test               # fails if the vendored grammar has drifted
```

`npm run generate` in highlight-sparql-generate also writes the copy here
when both repositories sit side by side.

## Tests

| what | where | needs |
|---|---|---|
| query form, command lines, configuration rules, Java version rules, error positions, JAR reader | `test/unit.js` (`npm test`) | Node |
| snippets parse with the engine | `test/unit.js` | an engine JAR (`SPARQL_GENERATE_JAR`, or the sibling build) and a suitable Java |
| `package.json` ↔ `src/extension.ts` | `test/contributes.js` (`npm test`) | Node |
| grammar: drift, Oniguruma, scopes | `test/grammar.js` (`npm test`) | Node |
| the extension in a real VS Code: language, CodeLens, download of the engine, runs, output editor, diagnostics, Java too old, Python backend | `test/e2e/` (`npm run test:e2e`) | VS Code (installed, or downloaded), network or `SPARQL_GENERATE_JAR` |

The end-to-end suite opens a VS Code window for about a minute. Optional
variables widen it:

```text
SPARQL_GENERATE_JAR=/path/sparql-generate.jar   # skip the download, use this engine
SG_E2E_OLD_JAVA=/usr/lib/jvm/java-11-openjdk-amd64/bin/java \
SG_E2E_JAR_NEEDS_17=/path/sparql-generate-2.2.0.jar             # the "Java too old" error
SG_E2E_PYTHON=~/.venvs/sparql-generate/bin/sparql-generate-py   # the Python backend
VSCODE_EXECUTABLE=/path/to/code                 # another VS Code
npm run test:e2e
```

## How a run works

`src/engine.ts` (pure, unit-tested) builds the command line:

```text
java -Dlog4j.configuration=file:<extension>/resources/log4j-stderr.properties \
     -Dfile.encoding=UTF-8 -jar <engine.jar> -d <directory of the query> -q <file> [-l LEVEL]
```

The log4j configuration sends the log to the standard error, for every
engine version (2.1 logs to the standard output by default): the standard
output then carries the result alone, and streams into the output editor.
The standard error goes to the output channel, and its positioned errors
(`at line N, column M`) become diagnostics.

`src/runtime.ts` finds the engine (GitHub releases API, download through a
temporary file) and Java (`JAVA_HOME`, `PATH`, the usual directories);
`src/jar.ts` reads the class-file version of the CLI in the JAR, from which
the required Java follows (61 → Java 17).

## Publishing

See `PUBLISHING.md`.
