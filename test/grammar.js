#!/usr/bin/env node
/**
 * The vendored grammar (npm test):
 *
 * 1. DRIFT  — syntaxes/sparql-generate.tmLanguage.json is the output of
 *             highlight-sparql-generate (skipped when that package is not
 *             reachable: the test of the grammar itself lives there);
 * 2. REGEX  — every match/begin/end compiles under Oniguruma;
 * 3. SMOKE  — the grammar, loaded as VS Code loads it, gives the expected
 *             scopes to the SPARQL-Generate constructs of the fixtures.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vsctm = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');
const { textmate } = require('../syntaxes/highlight-pkg');

const ROOT = path.join(__dirname, '..');
const GRAMMAR = path.join(ROOT, 'syntaxes', 'sparql-generate.tmLanguage.json');
let failures = 0;
const fail = (m) => { failures++; console.error(`FAIL   ${m}`); };
const ok = (m) => console.log(`ok     ${m}`);

function checkDrift() {
    const tm = textmate();
    if (!tm) { console.log('skip   drift — highlight-sparql-generate not found'); return; }
    if (tm.grammarText() !== fs.readFileSync(GRAMMAR, 'utf8')) {
        fail('the vendored grammar is not the output of highlight-sparql-generate — npm run generate');
    } else ok('vendored grammar = output of highlight-sparql-generate');
}

async function loadOnig() {
    const wasm = fs.readFileSync(path.join(require.resolve('vscode-oniguruma'), '..', 'onig.wasm')).buffer;
    await oniguruma.loadWASM(wasm);
}

function checkRegexes() {
    const g = JSON.parse(fs.readFileSync(GRAMMAR, 'utf8'));
    let bad = 0; let n = 0;
    (function walk(node, where) {
        if (Array.isArray(node)) return node.forEach((x, i) => walk(x, `${where}[${i}]`));
        if (!node || typeof node !== 'object') return;
        for (const key of ['match', 'begin', 'end', 'while']) {
            if (typeof node[key] !== 'string') continue;
            n++;
            const re = key === 'end' || key === 'while' ? node[key].replace(/\\\d+/g, 'x') : node[key];
            try { new oniguruma.OnigScanner([re]); } catch (e) {
                bad++; fail(`${where}.${key}: ${e.message}`);
            }
        }
        for (const [k, v] of Object.entries(node)) {
            if (!['match', 'begin', 'end', 'while'].includes(k)) walk(v, `${where}.${k}`);
        }
    })(g, 'grammar');
    if (!bad) ok(`the ${n} regular expressions of the grammar compile under Oniguruma`);
}

async function checkSmoke() {
    const registry = new vsctm.Registry({
        onigLib: Promise.resolve({
            createOnigScanner: (s) => new oniguruma.OnigScanner(s),
            createOnigString: (s) => new oniguruma.OnigString(s),
        }),
        loadGrammar: async (scope) => (scope === 'source.sparql-generate'
            ? vsctm.parseRawGrammar(fs.readFileSync(GRAMMAR, 'utf8'), GRAMMAR) : null),
    });
    const grammar = await registry.loadGrammar('source.sparql-generate');
    const src = fs.readFileSync(path.join(__dirname, 'fixtures', 'generate.rqg'), 'utf8');
    let stack = vsctm.INITIAL;
    const tokens = [];
    for (const line of src.split('\n')) {
        const r = grammar.tokenizeLine(line, stack);
        stack = r.ruleStack;
        for (const t of r.tokens) tokens.push({ text: line.slice(t.startIndex, t.endIndex), scopes: t.scopes });
    }
    const expect = (text, scope) => {
        const t = tokens.find((x) => x.text === text && x.scopes.some((s) => s.startsWith(scope)));
        if (!t) fail(`smoke: ${JSON.stringify(text)} has no ${scope} scope`);
    };
    expect('GENERATE', 'keyword.control.sparql-generate');
    expect('ITERATOR', 'keyword.control.sparql-generate');
    expect('SOURCE', 'keyword.control.sparql-generate');
    expect('ACCEPT', 'keyword.control.sparql-generate');
    expect('LIST', 'keyword.control.sparql-generate');
    expect('WHERE', 'keyword.control.sparql');
    expect('iter:Split', 'support.function.library.sparql-generate');
    expect('RAISE', 'support.function.builtin.sparql-generate');
    expect('COALESCE', 'support.function.sparql');
    expect('?{', 'punctuation.section.embedded.begin.sparql-generate');
    expect('${', 'punctuation.section.embedded.begin.sparql-generate');
    expect('{', 'punctuation.section.embedded.begin.sparql-generate');
    expect('city/', 'entity.name.type.iriref.sparql-generate');
    expect('?population', 'constant.variable');
    if (!failures) ok('smoke: keywords, RAISE, library names, expression nodes and templates are scoped');
}

(async () => {
    checkDrift();
    await loadOnig();
    checkRegexes();
    await checkSmoke();
    if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
})();
