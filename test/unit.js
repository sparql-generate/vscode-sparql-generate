#!/usr/bin/env node
/**
 * Unit tests of what the extension does without VS Code (npm test): the query
 * form, the command lines, the configuration rules of the CLI, the Java
 * version rules, the error positions of both engines, the JAR reader, and
 * the snippets — every full-query snippet, expanded with its defaults, must
 * parse with the Java engine (skipped when no engine JAR is found;
 * SPARQL_GENERATE_JAR=… to name one).
 */
'use strict';
const assert = require('assert');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const E = require(path.join(ROOT, 'out', 'engine.js'));
const R = require(path.join(ROOT, 'out', 'runtime.js'));
const J = require(path.join(ROOT, 'out', 'jar.js'));

let failures = 0;
const pending = [];
function check(name, fn) {
    const done = (e) => {
        if (e) { failures++; console.error(`FAIL   ${name}\n       ${e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n       ') : e}`); }
        else console.log(`ok     ${name}`);
    };
    try {
        const r = fn();
        if (r && typeof r.then === 'function') pending.push(r.then(() => done(), done));
        else done();
    } catch (e) { done(e); }
}
const skip = (m) => console.log(`skip   ${m}`);

// ------------------------------------------------------------- query form

check('query form: after the prologue, comments and strings skipped', () => {
    const q = '# GENERATE in a comment\nBASE <http://ex/>\nPREFIX ex: <http://ex/>\n\n  TEMPLATE { "GENERATE" }';
    assert.deepStrictEqual(E.queryForm(q), { form: 'TEMPLATE', line: 4, column: 2 });
});
check('query form: every form, case-insensitive', () => {
    for (const f of ['GENERATE', 'TEMPLATE', 'SELECT', 'PERFORM', 'FUNCTION']) {
        assert.strictEqual(E.queryForm(`prefix a: <x>\n${f.toLowerCase()} {}`).form, f);
    }
});
check('query form: not a prefixed name or a variable', () => {
    assert.strictEqual(E.queryForm('PREFIX generate: <x>\nSELECT ?template WHERE {}').form, 'SELECT');
    assert.strictEqual(E.queryForm('ASK {}'), undefined);
});
check('query form: long strings and IRIs skipped', () => {
    const q = 'PREFIX ex: <http://ex/GENERATE>\n"""\nTEMPLATE\n"""\nGENERATE {}';
    assert.deepStrictEqual(E.queryForm(q), { form: 'GENERATE', line: 4, column: 0 });
});

// --------------------------------------------------------- command lines

check('Java command line: -d, -q, -l, the log on stderr', () => {
    const args = E.javaArgs('/e/sg.jar', '/x/log4j.properties', { dir: '/q', queryFile: 'query.rqg', logLevel: 'WARN' });
    assert.deepStrictEqual(args, ['-Dlog4j.configuration=file:/x/log4j.properties', '-Dfile.encoding=UTF-8',
        '-jar', '/e/sg.jar', '-d', '/q', '-q', 'query.rqg', '-l', 'WARN']);
});
check('Java command line: the configuration keeps its own log level', () => {
    for (const conf of [{ loglevel: 2 }, { log: '5' }]) {
        const args = E.javaArgs('j', 'l', { dir: 'd', queryFile: 'q', logLevel: 'WARN', syntaxOnly: true }, conf);
        assert.ok(!args.includes('-l'), JSON.stringify(conf));
        assert.ok(args.includes('-x'));
    }
});
check('Python command line: option-compatible', () => {
    assert.deepStrictEqual(E.pythonArgs({ dir: '/q', queryFile: 'a.rqg', logLevel: 'INFO', extraArgs: ['--no-network'] }),
        ['-d', '/q', '-q', 'a.rqg', '-l', 'INFO', '--no-network']);
});

check('project configuration: read, absent, broken', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-unit-'));
    assert.deepStrictEqual(E.readConf(dir), {});
    fs.writeFileSync(path.join(dir, E.CONF_FILE), '{"output": "out.ttl"}');
    assert.strictEqual(E.readConf(dir).conf.output, 'out.ttl');
    fs.writeFileSync(path.join(dir, E.CONF_FILE), '{"output": ');
    assert.ok(/does not parse/.test(E.readConf(dir).error));
    fs.rmSync(dir, { recursive: true });
});

check('output language: Turtle for GENERATE, text for TEMPLATE, formats', () => {
    assert.deepStrictEqual(E.outputLanguages('GENERATE', undefined, 'java'), ['turtle', 'plaintext']);
    assert.deepStrictEqual(E.outputLanguages('GENERATE', undefined, 'python'), ['ntriples', 'turtle', 'plaintext']);
    assert.deepStrictEqual(E.outputLanguages('GENERATE', 'NT', 'java'), ['ntriples', 'turtle', 'plaintext']);
    assert.deepStrictEqual(E.outputLanguages('TEMPLATE', undefined, 'java'), ['plaintext']);
    assert.deepStrictEqual(E.outputLanguages('SELECT', 'CSV', 'java'), ['csv', 'plaintext']);
    assert.strictEqual(E.outputExtension('turtle'), 'ttl');
});

// --------------------------------------------------------------- problems

const JENA_21 = `Exception in thread "main" java.lang.RuntimeException: java.lang.RuntimeException: Error while parsing the query to be executed.
Caused by: org.apache.jena.query.QueryParseException: Encountered " "}" "}"" at line 3, column 1.
Was expecting one of:
    <VAR1> ...
    <VAR2> ...

\tat fr.mines_stetienne.ci.sparql_generate.lang.ParserSPARQLExt.perform(ParserSPARQLExt.java:143)
Caused by: org.apache.jena.sparql.lang.sparql_11.ParseException: Encountered " "}" "}"" at line 3, column 1.`;

check('problems: a Jena parse error, once, with what was expected', () => {
    const p = E.parseProblems(JENA_21);
    assert.strictEqual(p.length, 1);
    assert.strictEqual(p[0].line, 3);
    assert.strictEqual(p[0].column, 1);
    assert.strictEqual(p[0].message, 'Unexpected "}"; expected one of <VAR1>, <VAR2>');
});
check('problems: a token with its kind, a lexical error, an unresolved prefix', () => {
    const p = E.parseProblems('QueryParseException: Encountered " <STRING_LITERAL2> "\\"application/json\\""" at line 34, column 46.\n' +
        'Lexical error at line 2, column 5.  Encountered: "#" (35), after : ""\n' +
        'org.apache.jena.query.QueryParseException: Line 7, column 9: Unresolved prefixed name: ex:x');
    assert.deepStrictEqual(p.map((x) => [x.line, x.column]), [[34, 46], [2, 5], [7, 9]]);
    assert.strictEqual(p[0].message, 'Unexpected "application/json"');
    assert.ok(/Lexical error/.test(p[1].message));
    assert.strictEqual(p[2].message, 'Unresolved prefixed name: ex:x');
});
check('problems: a comment of the query, echoed in the log, is not an error', () => {
    const log = '04:08:25,607 ERROR ParserSPARQLExt:146 - Error While parsing query # A syntax error on line 4, column 1.\n' +
        'GENERATE {\n}\norg.apache.jena.query.QueryParseException: Encountered " "}" "}"" at line 4, column 1.';
    const p = E.parseProblems(log);
    assert.strictEqual(p.length, 1);
    assert.strictEqual(p[0].message, 'Unexpected "}"');
});
check('problems: pysparql-generate', () => {
    const p = E.parseProblems("Error: line 3, column 1: expected a graph term but found '}'\n  }\n  ^");
    assert.deepStrictEqual(p, [{ line: 3, column: 1, message: "expected a graph term but found '}'" }]);
});

// ------------------------------------------------------------------- Java

check('Java versions: java -version outputs', () => {
    assert.strictEqual(E.parseJavaVersion('openjdk version "11.0.32.1" 2026-08-18\nOpenJDK Runtime'), 11);
    assert.strictEqual(E.parseJavaVersion('java version "1.8.0_392"'), 8);
    assert.strictEqual(E.parseJavaVersion('openjdk version "21" 2023-09-19'), 21);
    assert.strictEqual(E.parseJavaVersion('openjdk version "25-ea" 2025-09-16'), 25);
    assert.strictEqual(E.parseJavaVersion('garbage'), undefined);
});
check('Java versions: class files and the rule', () => {
    assert.strictEqual(E.javaReleaseOfClassVersion(52), 8);
    assert.strictEqual(E.javaReleaseOfClassVersion(61), 17);
    assert.strictEqual(E.DEFAULT_REQUIRED_JAVA, 17);
    const found = [{ path: '/usr/bin/java', version: 11 }, { path: '/usr/lib/jvm/21/bin/java', version: 21 }];
    assert.strictEqual(R.chooseJava(found, 17).version, 21);
    assert.strictEqual(R.chooseJava(found, 8).version, 11);
    assert.strictEqual(R.chooseJava(found, 25), undefined);
    const msg = E.javaTooOldMessage([{ path: '/usr/bin/java', version: 11 }], 17, 'SPARQL-Generate 2.2.0');
    assert.ok(/needs Java 17 or later/.test(msg) && /Java 11 \(\/usr\/bin\/java\)/.test(msg) &&
        /sparqlGenerate\.java\.path/.test(msg), msg);
    assert.ok(E.isClassVersionError('java.lang.UnsupportedClassVersionError: x has been compiled by a more recent version of the Java Runtime'));
});
check('Java: a JDK home in the setting means its bin/java', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-jdk-'));
    assert.strictEqual(R.javaFromSetting(home), path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'));
    assert.strictEqual(R.javaFromSetting('java'), 'java');
    fs.rmSync(home, { recursive: true });
});
check('Java: the runtimes of this machine are found, with their versions', async () => {
    const found = await R.findJavas();
    for (const f of found) assert.ok(Number.isInteger(f.version) && f.version >= 8, JSON.stringify(f));
    console.log(`       found: ${found.map((f) => `${f.version} ${f.path}`).join(', ') || 'none'}`);
});

// ------------------------------------------------------------- releases

check('releases: the CLI JAR among the assets, versions compared', () => {
    const assets = [
        { name: 'sparql-generate-2.1.0-javadoc.jar', browser_download_url: 'j', size: 1 },
        { name: 'sparql-generate-2.1.0.jar', browser_download_url: 'u', size: 30 },
    ];
    assert.deepStrictEqual(E.engineAsset(assets), { name: 'sparql-generate-2.1.0.jar', url: 'u', size: 30, version: '2.1.0' });
    assert.ok(E.compareVersions('2.10.0', '2.9.9') > 0);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-eng-'));
    for (const v of ['2.1.0', '2.10.1', '2.2.0']) fs.writeFileSync(path.join(dir, `sparql-generate-${v}.jar`), '');
    fs.writeFileSync(path.join(dir, 'sparql-generate-2.3.0.jar.part-1'), '');
    assert.deepStrictEqual(R.localEngines(dir).map((e) => e.version), ['2.10.1', '2.2.0', '2.1.0']);
    fs.rmSync(dir, { recursive: true });
});

// ------------------------------------------------------- engine JAR (real)

function findJar() {
    return [process.env.SPARQL_GENERATE_JAR,
        path.join(ROOT, '..', 'sparql-generate', 'sparql-generate-all', 'target', 'sparql-generate.jar')]
        .filter(Boolean).find((p) => fs.existsSync(p));
}

const jar = findJar();
if (!jar) skip('JAR reader and snippets — no engine JAR (SPARQL_GENERATE_JAR=…)');
else {
    check(`JAR reader: the Java an engine needs (${path.basename(jar)})`, () => {
        const v = J.cliClassVersion(jar);
        assert.ok(v >= 52 && v < 80, `class version ${v}`);
        console.log(`       ${path.basename(jar)}: class version ${v} → Java ${E.javaReleaseOfClassVersion(v)}, engine ${J.engineVersion(jar)}`);
    });
    check('snippets: every full query, expanded with its defaults, parses', async () => {
        const java = await javaForJar(jar);
        if (!java) { skip('snippets — no Java recent enough for the JAR'); return; }
        const snippets = JSON.parse(fs.readFileSync(path.join(ROOT, 'snippets', 'sparql-generate.json'), 'utf8'));
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-snip-'));
        let n = 0;
        for (const [name, s] of Object.entries(snippets)) {
            if (FRAGMENTS.has(name)) continue;
            const text = expand(s.body.join('\n'));
            const prefixed = /^PREFIX/m.test(text) ? text : `PREFIX fun: <http://w3id.org/sparql-generate/fn/>\nPREFIX iter: <http://w3id.org/sparql-generate/iter/>\n${text}`;
            fs.writeFileSync(path.join(dir, 'q.rqg'), prefixed);
            const r = cp.spawnSync(java, ['-jar', jar, '-d', dir, '-q', 'q.rqg', '-x', '-l', 'OFF'], { encoding: 'utf8' });
            const problems = E.parseProblems(`${r.stdout}\n${r.stderr}`);
            assert.deepStrictEqual(problems, [], `snippet "${name}":\n${prefixed}`);
            n++;
        }
        fs.rmSync(dir, { recursive: true });
        assert.ok(n >= 8, `only ${n} full-query snippets checked`);
        console.log(`       ${n} snippets parsed by ${path.basename(jar)} on ${java}`);
    });
}

/** Snippets that are pieces of a query, not queries: not parsed alone. */
const FRAGMENTS = new Set(['Prefixes of the SPARQL-Generate libraries', 'Sub-GENERATE',
    'Call a named GENERATE query', 'BOX', 'FORMAT', 'GROUP', 'ITERATOR', 'SOURCE', 'SOURCE … ACCEPT',
    'Expression node', 'LIST']);

async function javaForJar(j) {
    const v = J.cliClassVersion(j);
    const required = v ? E.javaReleaseOfClassVersion(v) : E.DEFAULT_REQUIRED_JAVA;
    const chosen = R.chooseJava(await R.findJavas(), required);
    return chosen && chosen.path;
}

/** A snippet body with each placeholder replaced by its default, as VS Code
 *  inserts it: `${1:default}` (nested, `\}` escaped), `${1|a,b|}` (the first
 *  choice), `$1` / `${1}` (the default given elsewhere), `$0`. */
function expand(body) {
    const defaults = {};
    let i = 0;
    function parse(stopAtBrace) {
        let out = '';
        while (i < body.length) {
            const c = body[i];
            if (c === '\\' && i + 1 < body.length && '$}\\'.includes(body[i + 1])) { out += body[i + 1]; i += 2; continue; }
            if (stopAtBrace && c === '}') { i++; return out; }
            if (c === '$') {
                let m = /^\$\{(\d+):/.exec(body.slice(i));
                if (m) { i += m[0].length; const v = parse(true); defaults[m[1]] = v; out += v; continue; }
                m = /^\$\{(\d+)\|([^|]*)\|\}/.exec(body.slice(i));
                if (m) { i += m[0].length; const v = m[2].split(',')[0]; defaults[m[1]] = v; out += v; continue; }
                m = /^\$\{(\d+)\}|^\$(\d+)/.exec(body.slice(i));
                if (m) { i += m[0].length; out += `\u0000${m[1] || m[2]}\u0000`; continue; }
            }
            out += c; i++;
        }
        return out;
    }
    const text = parse(false);
    return text.replace(/\u0000(\d+)\u0000/g, (m, n) => defaults[n] ?? '');
}

Promise.all(pending).then(() => {
    if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
});
