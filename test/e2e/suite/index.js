'use strict';
/**
 * The end-to-end suite, run inside VS Code by test/e2e/run.js. Each test
 * drives the extension through its commands, as a user would, and checks
 * what the user would see: the language of the editor, the CodeLens, the
 * output editor and its content, the diagnostics.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const PROJECT = process.env.SG_E2E_PROJECT;
let failures = 0;

const SKIPPED = Symbol('skipped');

async function test(name, fn) {
    try {
        if (await fn() === SKIPPED) return;
        console.log(`ok     ${name}`);
    } catch (e) {
        failures++;
        console.error(`FAIL   ${name}\n       ${String(e && e.stack || e).split('\n').slice(0, 6).join('\n       ')}`);
    }
}
const skip = (m) => { console.log(`skip   ${m}`); return SKIPPED; };
const uriOf = (f) => vscode.Uri.file(path.join(PROJECT, f));
const config = () => vscode.workspace.getConfiguration('sparqlGenerate');

async function open(f) {
    const doc = await vscode.workspace.openTextDocument(uriOf(f));
    await vscode.window.showTextDocument(doc);
    return doc;
}

exports.run = async function run() {
    const ext = vscode.extensions.getExtension('MaximeLefrancois.sparql-generate');
    assert.ok(ext, 'extension not found');

    await test('a .rqg file opens as SPARQL-Generate, and activates the extension', async () => {
        const doc = await open('people.rqg');
        assert.strictEqual(doc.languageId, 'sparql-generate');
        await ext.activate();
        assert.ok(ext.isActive);
    });
    const api = ext.exports;

    await test('CodeLens: Run Query and Check Syntax above GENERATE', async () => {
        const lenses = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uriOf('people.rqg'));
        const titles = lenses.map((l) => l.command && l.command.title);
        assert.deepStrictEqual(titles, ['$(play) Run Query', '$(check) Check Syntax']);
        assert.strictEqual(lenses[0].range.start.line, 6);
    });

    let engine = '';
    await test('the engine: a local JAR, or the latest GitHub release downloaded', async () => {
        if (process.env.SPARQL_GENERATE_JAR) {
            engine = process.env.SPARQL_GENERATE_JAR;
            await config().update('java.jar', process.env.SPARQL_GENERATE_JAR, vscode.ConfigurationTarget.Global);
            console.log(`       engine: ${process.env.SPARQL_GENERATE_JAR}`);
            return;
        }
        const jar = await vscode.commands.executeCommand('sparqlGenerate.downloadEngine');
        engine = jar;
        assert.ok(jar && fs.existsSync(jar), `no JAR downloaded: ${jar}`);
        assert.ok(fs.statSync(jar).size > 10e6, 'the JAR is too small to be the CLI JAR');
        assert.ok(jar.startsWith(process.env.SG_E2E_GLOBAL_STORAGE), `${jar} not in the global storage`);
        console.log(`       engine downloaded: ${jar} (${Math.round(fs.statSync(jar).size / 1e6)} MB)`);
    });

    await test('Run Query: GENERATE with the documentset and the default graph of the directory', async () => {
        const doc = await open('people.rqg');
        const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', doc.uri);
        assert.ok(r, 'the run did not start (see the error notification)');
        assert.strictEqual(r.code, 0, r.stderr);
        assert.ok(r.output, 'no output editor');
        const text = api.outputText(r.output);
        console.log(`       output (${r.output.path}):\n         ${text.trim().split('\n').join('\n         ')}`);
        assert.ok(/<http:\/\/example\.org\/person\/alice>/.test(text), 'alice, from documentset/people.json');
        assert.ok(/"Auvergne-Rhône-Alpes"/.test(text), 'the region, from dataset/default.ttl');
        const shown = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === r.output.toString());
        assert.ok(shown, 'the output editor is not visible');
        assert.ok(['turtle', 'plaintext'].includes(shown.document.languageId), shown.document.languageId);
        assert.strictEqual(shown.document.getText(), text);
    });

    await test('Run Query: TEMPLATE writes text', async () => {
        const doc = await open('report.rqg');
        const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', doc.uri);
        assert.strictEqual(r.code, 0, r.stderr);
        const text = api.outputText(r.output);
        assert.strictEqual(text.trim(), 'Hello Alice!\nHello Bob!');
        const shown = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === r.output.toString());
        assert.strictEqual(shown.document.languageId, 'plaintext');
    });

    await test('Run Query: a syntax error becomes a diagnostic at its line and column', async () => {
        const doc = await open('broken.rqg');
        const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', doc.uri);
        assert.notStrictEqual(r.code, 0);
        const diags = vscode.languages.getDiagnostics(doc.uri);
        assert.strictEqual(diags.length, 1, JSON.stringify(diags));
        assert.strictEqual(diags[0].range.start.line, 3);
        assert.strictEqual(diags[0].range.start.character, 0);
        assert.ok(/Unexpected "}"/.test(diags[0].message), diags[0].message);
        console.log(`       diagnostic: line ${diags[0].range.start.line + 1}: ${diags[0].message}`);
    });

    await test('Check Syntax: a valid query has no diagnostic, an invalid one has its own', async () => {
        const good = await open('people.rqg');
        const r = await vscode.commands.executeCommand('sparqlGenerate.checkSyntax', good.uri);
        assert.deepStrictEqual(r.problems, []);
        assert.strictEqual(vscode.languages.getDiagnostics(good.uri).length, 0);
        const bad = await open('broken.rqg');
        const r2 = await vscode.commands.executeCommand('sparqlGenerate.checkSyntax', bad.uri);
        assert.strictEqual(r2.problems.length, 1);
        assert.strictEqual(r2.problems[0].line, 4);
    });

    // RAISE and --graphs-to-files: SPARQL-Generate 2.6.0 and later
    const J = require(path.join(ext.extensionPath, 'out', 'jar.js'));
    const E = require(path.join(ext.extensionPath, 'out', 'engine.js'));
    const engine26 = () => engine && E.unsupportedOptions({ graphsToFiles: true }, J.engineVersion(engine)).length === 0;

    await test('Run Query: a RAISE stops the run, its message and values at the RAISE', async () => {
        if (!engine26()) return skip(`RAISE — the engine ${engine && J.engineVersion(engine)} is older than 2.6.0`);
        const doc = await open('raise.rqg');
        const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', doc.uri);
        assert.strictEqual(r.code, 1, r.stderr);
        assert.deepStrictEqual(r.raised, { message: 'Not allowed', values: ['"bob"'], line: 10, column: 29 }, r.stderr);
        const diags = vscode.languages.getDiagnostics(doc.uri);
        assert.strictEqual(diags.length, 1, JSON.stringify(diags));
        assert.strictEqual(diags[0].range.start.line, 10);
        assert.strictEqual(diags[0].range.start.character, 29);
        assert.strictEqual(diags[0].message, 'RAISE: Not allowed — "bob"');
        assert.strictEqual(api.lastError(), 'RAISE, line 11: Not allowed — "bob"');
        console.log(`       error shown: ${api.lastError()}`);
    });

    await test('Run Query: sparqlGenerate.graphsToFiles writes the named graphs to their files', async () => {
        if (!engine26()) return skip(`--graphs-to-files — the engine ${engine && J.engineVersion(engine)} is older than 2.6.0`);
        await config().update('graphsToFiles', true, vscode.ConfigurationTarget.Global);
        try {
            const doc = await open('graphs.rqg');
            const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', doc.uri);
            assert.strictEqual(r.code, 0, r.stderr);
            const file = path.join(PROJECT, 'out', 'people.nt');
            assert.ok(fs.existsSync(file), `${file} not written`);
            const nt = fs.readFileSync(file, 'utf8');
            assert.ok(/<http:\/\/example\.org\/person\/alice> <http:\/\/example\.org\/ns#name> "Alice"/.test(nt), nt);
            const text = api.outputText(r.output);
            assert.ok(/out\/people\.nt/.test(text) && !/person\/alice/.test(text), text);
            console.log(`       ${file}: ${nt.trim().split('\n').length} triples`);
        } finally {
            await config().update('graphsToFiles', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    await test('Java older than the engine needs: a clear error, no run', async () => {
        const oldJava = process.env.SG_E2E_OLD_JAVA;
        const jar17 = process.env.SG_E2E_JAR_NEEDS_17;
        if (!oldJava || !jar17) return skip('Java too old — SG_E2E_OLD_JAVA and SG_E2E_JAR_NEEDS_17 not set');
        const before = config().get('java.jar');
        await config().update('java.jar', jar17, vscode.ConfigurationTarget.Global);
        await config().update('java.path', oldJava, vscode.ConfigurationTarget.Global);
        try {
            const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', uriOf('people.rqg'));
            assert.strictEqual(r, undefined, 'the run started');
            const msg = api.lastError();
            assert.ok(/needs Java 17 or later/.test(msg) && /sparqlGenerate\.java\.path/.test(msg), msg);
            console.log(`       error shown: ${msg}`);
        } finally {
            await config().update('java.path', undefined, vscode.ConfigurationTarget.Global);
            await config().update('java.jar', before || undefined, vscode.ConfigurationTarget.Global);
        }
    });

    await test('backend python (experimental): pysparql-generate runs the same query', async () => {
        const py = process.env.SG_E2E_PYTHON;
        if (!py) return skip('backend python — SG_E2E_PYTHON (path of sparql-generate-py) not set');
        await config().update('backend', 'python', vscode.ConfigurationTarget.Global);
        await config().update('python.command', py, vscode.ConfigurationTarget.Global);
        try {
            const r = await vscode.commands.executeCommand('sparqlGenerate.runQuery', uriOf('people.rqg'));
            assert.strictEqual(r.code, 0, r.stderr);
            const text = api.outputText(r.output);
            assert.ok(/<http:\/\/example\.org\/person\/alice>/.test(text), text);
            assert.ok(/Auvergne-Rhône-Alpes/.test(text), text);
        } finally {
            await config().update('backend', undefined, vscode.ConfigurationTarget.Global);
            await config().update('python.command', undefined, vscode.ConfigurationTarget.Global);
        }
    });

    if (failures) throw new Error(`${failures} end-to-end failure(s)`);
};
