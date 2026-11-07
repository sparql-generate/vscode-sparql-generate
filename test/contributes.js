'use strict';
/**
 * The `package.json` and `src/extension.ts` must say the SAME thing.
 *
 * A command contributed but not registered gives "command not found" on
 * click; a command registered but not contributed is invisible; a setting
 * read but not declared is undocumented, with an invisible default. None of
 * these shows at compile time — hence this test.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const src = fs.readFileSync(path.join(root, 'src', 'extension.ts'), 'utf8');

const contributed = pkg.contributes.commands.map((c) => c.command).sort();
const registered = [...src.matchAll(/registerCommand\(\s*'([^']+)'/g)].map((m) => m[1]).sort();
assert.deepStrictEqual(registered, contributed, 'contributed and registered commands differ');

for (const [menu, items] of Object.entries(pkg.contributes.menus || {})) {
    for (const item of items) {
        assert.ok(contributed.includes(item.command), `menu ${menu}: unknown command ${item.command}`);
    }
}
for (const kb of pkg.contributes.keybindings || []) {
    assert.ok(contributed.includes(kb.command), `keybinding: unknown command ${kb.command}`);
}

// Every command the code runs by name (CodeLens, status bar) exists.
for (const m of src.matchAll(/command:\s*'(sparqlGenerate\.[^']+)'/g)) {
    assert.ok(contributed.includes(m[1]), `the code refers to an unknown command ${m[1]}`);
}
for (const m of src.matchAll(/status\.command = '([^']+)'/g)) {
    assert.ok(contributed.includes(m[1]), `the status bar refers to an unknown command ${m[1]}`);
}

// Settings read by the code are declared, and the reverse.
const declared = Object.keys(pkg.contributes.configuration.properties);
const read = new Set([...src.matchAll(/cfg\(\)\.get<[^>]+>\('([^']+)'/g)].map((m) => `sparqlGenerate.${m[1]}`));
for (const r of read) assert.ok(declared.includes(r), `setting read but not declared: ${r}`);
for (const d of declared) assert.ok(read.has(d), `setting declared but never read: ${d}`);
// Settings named in messages and openSettings calls exist.
for (const m of src.matchAll(/sparqlGenerate\.[a-zA-Z]+\.[a-zA-Z]+|sparqlGenerate\.(?:backend|logLevel|codeLens)\b/g)) {
    if (/^sparqlGenerate\.(runQuery|checkSyntax|stop|downloadEngine|openConfiguration|showLog|openDocumentation)$/.test(m[0])) continue;
    assert.ok(declared.includes(m[0]), `the code names an unknown setting ${m[0]}`);
}

for (const [name, prop] of Object.entries(pkg.contributes.configuration.properties)) {
    assert.ok(prop.scope, `${name}: no scope`);
    assert.ok(prop.description || prop.markdownDescription, `${name}: no description`);
}

// The language, its grammar and its snippets are wired to existing files.
const lang = pkg.contributes.languages.find((l) => l.id === 'sparql-generate');
assert.ok(lang && lang.extensions.includes('.rqg'), 'language sparql-generate with .rqg');
for (const f of [lang.configuration, ...pkg.contributes.grammars.map((g) => g.path),
    ...pkg.contributes.snippets.map((s) => s.path)]) {
    assert.ok(fs.existsSync(path.join(root, f)), `missing file ${f}`);
}
assert.strictEqual(pkg.contributes.grammars[0].scopeName,
    JSON.parse(fs.readFileSync(path.join(root, pkg.contributes.grammars[0].path), 'utf8')).scopeName,
    'the grammar scope declared in package.json is not the one of the grammar file');

console.log('ok     commands, menus, keybindings, settings and files are consistent (%d commands, %d settings)',
    contributed.length, declared.length);
