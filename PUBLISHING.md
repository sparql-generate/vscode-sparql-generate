# Publishing the extension

Two marketplaces, one `.vsix`: the **Visual Studio Marketplace** (VS Code)
and **Open VSX** (VSCodium, Gitpod, Theia, Cursor…). Publishing to the
second costs five minutes and doubles the reach.

Nothing has been published yet. The steps below are what remains to do, in
order.

## 0. The publisher identity

`package.json` says `"publisher": "MaximeLefrancois"`: the Visual Studio
Marketplace publisher that already publishes
`MaximeLefrancois.linked-data-python`. The extension id is therefore
`MaximeLefrancois.sparql-generate`. To publish under another publisher (for
instance a `sparql-generate` publisher shared with the other maintainers),
create it first at <https://marketplace.visualstudio.com/manage/createpublisher>
and change `publisher` in `package.json` **before the first publication**:
the id of a published extension cannot change.

The repository must be public on GitHub before publishing: the
`repository` and `bugs` links of the marketplace page point to
`github.com/sparql-generate/vscode-sparql-generate`.

## 1. Once: the tokens

### Visual Studio Marketplace

Azure DevOps is not the Azure portal. The page that lists your
organisations is <https://aex.dev.azure.com/me>.

1. In any Azure DevOps organisation (it only carries the token): *User
   settings → Personal access tokens → New token*:
   - **Organization: "All accessible organizations"** (a token scoped to one
     organisation is refused by `vsce` with an unhelpful 401);
   - **Scopes → Custom defined → Marketplace → Manage**;
   - expiry: one year at most — note the date.
2. Check that the token reaches the publisher:

   ```text
   npx --yes @vscode/vsce verify-pat MaximeLefrancois
   ```

### Open VSX

1. Log in at <https://open-vsx.org> with GitHub.
2. Sign the publisher agreement (once).
3. *Settings → Access Tokens → Generate new token*.
4. The namespace is created by the first publication of the workflow
   (`ovsx create-namespace`), or by hand:
   `npx --yes ovsx create-namespace MaximeLefrancois -p $OVSX_PAT`.

The tokens never go into the repository. Locally:

```text
export VSCE_PAT=…      # Visual Studio Marketplace
export OVSX_PAT=…      # Open VSX
```

In CI: *Settings → Secrets and variables → Actions* of the GitHub repository,
secrets `VSCE_PAT` and `OVSX_PAT`. Each is optional: a missing one skips its
marketplace.

## 2. The automatic route: a tag

`.github/workflows/publish.yml` publishes when a tag `vX.Y.Z` matching
`package.json` is pushed:

```text
npm version minor            # bumps package.json AND creates the tag
git push --follow-tags
```

**Release tags are named `vX.Y.Z`**, exactly the released version. Push each
release tag in its own command: GitHub creates no tag-push event when more
than three tags are pushed together.

The workflow installs, tests (`npm test`), checks that the tag and
`package.json` agree, packages, publishes to both marketplaces (each skipped
if it already holds the version, so a half-done release can be re-run) and
attaches the `.vsix` to the GitHub release.

**Dry run without publishing**: Actions tab → *Publish extension* → *Run
workflow*, leaving `publish` at `false`: the `.vsix` and the list of its
files are attached as artifacts.

## 3. The manual route

```text
npm ci
npm run generate             # needs ../highlight-sparql-generate (or skip: the grammar is vendored)
npm test                     # unit, contributions, grammar
npm run test:e2e             # a real VS Code: runs queries with the downloaded engine
npm run package              # -> releases/sparql-generate-<version>.vsix
npx --yes @vscode/vsce ls    # what goes into the archive
```

Must be in the archive: `out/`, `syntaxes/sparql-generate.tmLanguage.json`,
`snippets/`, `language-configuration.json`, `resources/log4j-stderr.properties`,
`package.json`, `README.md`, `CHANGELOG.md`, `LICENSE`. Must NOT be:
`src/`, `test/`, `syntaxes/generate.js`, this file.

Install the `.vsix` in a clean VS Code (*Extensions → … → Install from
VSIX*), go through the checklist below, then:

```text
npx --yes @vscode/vsce publish --packagePath releases/sparql-generate-<version>.vsix
npx --yes ovsx publish releases/sparql-generate-<version>.vsix
```

## 4. Checklist before publishing

What the automatic tests do not see:

1. A `.rqg` file is highlighted; `"{?x}"` and `<http://ex/{?x}>` show the
   embedded expression in the default colour, not as a string or an IRI.
2. On a machine **without** a downloaded engine, Run Query proposes the
   download, and the progress notification counts the megabytes.
3. With only Java 11 installed and the 2.2 engine: the error message names
   Java 17, the Java found, and `sparqlGenerate.java.path`.
4. A query with a syntax error: the red squiggle is at the right place.
5. A query that runs a long time: the status bar shows it, a click stops it.
6. `README.md` renders on the marketplace page (relative links, table).

## 5. Versions

The extension and the engine are versioned separately. The extension
downloads `latest` by default, so a new engine release reaches users
without a new extension; a user who needs an older engine sets
`sparqlGenerate.java.engineVersion`. A new requirement of the engine (a
newer Java, a new CLI option the extension relies on) must arrive with a
readable message in the extension, never a raw stack trace.
