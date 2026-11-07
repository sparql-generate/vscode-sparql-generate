# Changelog

## 0.1.0 — unreleased

First version, replacing the Sublime Text package.

- Language `sparql-generate` (`.rqg`, `application/vnd.sparql-generate`):
  highlighting from highlight-sparql-generate, comments, brackets,
  auto-closing pairs, snippets.
- **Run Query** (command, `Ctrl+Alt+Enter`, editor title button, CodeLens,
  context menus): the engine runs in the directory of the query, honouring
  `sparql-generate-conf.json`, `documentset/` and `dataset/default.ttl`; the
  result streams into a new editor, the log into an output channel.
- **Check Syntax**, and diagnostics at the position the parser reports.
- The engine JAR is downloaded from the GitHub releases on first use; the
  Java runtime is chosen to match the JAR (Java 17+ for SPARQL-Generate 2.2).
- Experimental backend: pysparql-generate (`sparql-generate-py`).
