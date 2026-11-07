/**
 * What the extension knows about running a SPARQL-Generate query, with no
 * dependency on VS Code: the query form, the project configuration of the
 * CLI, the command lines, the Java version rules, the error positions. Unit
 * tested in Node (test/unit.js).
 */
import * as fs from 'fs';
import * as path from 'path';

export type Backend = 'java' | 'python';
export type QueryForm = 'GENERATE' | 'TEMPLATE' | 'SELECT' | 'PERFORM' | 'FUNCTION';

const FORMS = new Set<string>(['GENERATE', 'TEMPLATE', 'SELECT', 'PERFORM', 'FUNCTION']);

/** The query form of a query (its first keyword after the prologue), with
 *  the 0-based line and column where it stands. Comments, strings and IRIs
 *  are skipped, so a `# GENERATE` comment or a `"TEMPLATE"` string does not
 *  count. */
export function queryForm(text: string): { form: QueryForm; line: number; column: number } | undefined {
    let i = 0;
    let line = 0;
    let lineStart = 0;
    const n = text.length;
    const newline = (at: number) => { line++; lineStart = at + 1; };
    while (i < n) {
        const c = text[i];
        if (c === '\n') { newline(i); i++; continue; }
        if (c === '#') {
            while (i < n && text[i] !== '\n') i++;
            continue;
        }
        if (c === '"' || c === "'") {
            const long = text.startsWith(c + c + c, i);
            const q = long ? c + c + c : c;
            i += q.length;
            while (i < n && !text.startsWith(q, i)) {
                if (text[i] === '\\') i++;
                else if (text[i] === '\n') newline(i);
                i++;
            }
            i += q.length;
            continue;
        }
        if (c === '<') {
            const m = /^<[^<>"\s]*>/.exec(text.slice(i, i + 4096));
            if (m) { i += m[0].length; continue; }
        }
        const w = /^[A-Za-z_][\w-]*/.exec(text.slice(i, i + 64));
        if (w && (i === 0 || !/[\w?$:]/.test(text[i - 1]))) {
            const word = w[0].toUpperCase();
            if (FORMS.has(word) && text[i + w[0].length] !== ':') {
                return { form: word as QueryForm, line, column: i - lineStart };
            }
            i += w[0].length;
            continue;
        }
        i++;
    }
    return undefined;
}

// ------------------------------------------------------- project configuration

/** `sparql-generate-conf.json`, as the Java CLI reads it (Gson, by field
 *  name). Only the keys the extension looks at are typed. */
export interface ProjectConf {
    query?: string;
    output?: string;
    outputFormat?: string;
    /** the field the CLI reads (FileConfigurations.loglevel) */
    loglevel?: number;
    /** the key the documentation names */
    log?: number | string;
    base?: string;
    [key: string]: unknown;
}

export const CONF_FILE = 'sparql-generate-conf.json';

/** The configuration of the directory, or undefined when there is none.
 *  A file that does not parse is reported, not ignored: the CLI would warn
 *  and run with defaults, which is rarely what was meant. */
export function readConf(dir: string): { conf?: ProjectConf; error?: string } {
    const file = path.join(dir, CONF_FILE);
    if (!fs.existsSync(file)) return {};
    try {
        const conf = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!conf || typeof conf !== 'object' || Array.isArray(conf)) {
            return { error: `${CONF_FILE} is not a JSON object` };
        }
        return { conf };
    } catch (e) {
        return { error: `${CONF_FILE} does not parse: ${(e as Error).message}` };
    }
}

/** Does the configuration set the log level itself? Then the extension does
 *  not pass `-l`, which would override it. */
export function confSetsLogLevel(conf?: ProjectConf): boolean {
    return !!conf && (conf.loglevel !== undefined || conf.log !== undefined);
}

// ------------------------------------------------------------- command lines

export interface RunRequest {
    /** directory of the query: the CLI's working directory (-d) */
    dir: string;
    /** the query file, relative to `dir` (-q) */
    queryFile: string;
    /** -l, unless the configuration sets it */
    logLevel?: string;
    /** -x: check the syntax only */
    syntaxOnly?: boolean;
    /** appended as they are */
    extraArgs?: string[];
}

/** The Java command line: `java [-D…] -jar engine.jar -d DIR -q FILE …`. */
export function javaArgs(jar: string, log4jConfig: string, r: RunRequest, conf?: ProjectConf): string[] {
    const args = [
        `-Dlog4j.configuration=${fileUrl(log4jConfig)}`,
        '-Dfile.encoding=UTF-8',
        '-jar', jar,
        '-d', r.dir,
        '-q', r.queryFile,
    ];
    if (r.logLevel && !confSetsLogLevel(conf)) args.push('-l', r.logLevel);
    if (r.syntaxOnly) args.push('-x');
    return args.concat(r.extraArgs || []);
}

/** The pysparql-generate command line, option-compatible with the Java CLI. */
export function pythonArgs(r: RunRequest, conf?: ProjectConf): string[] {
    const args = ['-d', r.dir, '-q', r.queryFile];
    if (r.logLevel && !confSetsLogLevel(conf)) args.push('-l', r.logLevel);
    if (r.syntaxOnly) args.push('-x');
    return args.concat(r.extraArgs || []);
}

function fileUrl(p: string): string {
    const abs = path.resolve(p).replace(/\\/g, '/');
    return 'file:' + (abs.startsWith('/') ? '' : '/') + encodeURI(abs);
}

// ---------------------------------------------------------- output language

/** The language of the output editor, as candidates in order of preference:
 *  the first one that VS Code knows is used (`turtle` comes from an RDF
 *  extension, if one is installed). */
export function outputLanguages(form: QueryForm | undefined, format: string | undefined,
    backend: Backend): string[] {
    const f = (format || '').toUpperCase();
    if (form === 'GENERATE' || form === undefined) {
        if (f === 'JSON-LD' || f === 'JSONLD' || f === 'RDF/JSON') return ['json', 'plaintext'];
        if (f === 'RDF/XML' || f === 'XML' || f === 'RDF/XML-ABBREV') return ['xml', 'plaintext'];
        if (f === 'NT' || f === 'N-TRIPLES' || (backend === 'python' && !f)) {
            return ['ntriples', 'turtle', 'plaintext'];
        }
        if (f === 'NQ' || f === 'N-QUADS') return ['nquads', 'turtle', 'plaintext'];
        if (f === 'TRIG') return ['trig', 'turtle', 'plaintext'];
        return ['turtle', 'plaintext'];
    }
    if (form === 'SELECT') {
        if (f === 'JSON') return ['json', 'plaintext'];
        if (f === 'XML') return ['xml', 'plaintext'];
        if (f === 'CSV') return ['csv', 'plaintext'];
        if (f === 'TSV') return ['tsv', 'plaintext'];
        return ['plaintext'];
    }
    return ['plaintext'];
}

/** A file extension for the output document, from its language. */
export function outputExtension(language: string): string {
    return ({ turtle: 'ttl', ntriples: 'nt', nquads: 'nq', trig: 'trig', json: 'json',
        xml: 'xml', csv: 'csv', tsv: 'tsv' } as Record<string, string>)[language] || 'txt';
}

// ------------------------------------------------------------------ problems

/** A syntax error reported by an engine, 1-based as the engines report it. */
export interface Problem {
    line: number;
    column: number;
    message: string;
}

/** The positioned errors in an engine's output. Jena (`Encountered " "}"
 *  "}"" at line 3, column 1.`, `Lexical error at line 1, column 5.`,
 *  `Line 2, column 9: Unresolved prefixed name: ex:x`) and pysparql-generate
 *  (`line 3, column 1: expected a graph term but found '}'`) both say
 *  `line N, column M`. The same error repeated through the cause chain of a
 *  Java exception is reported once. */
export function parseProblems(text: string): Problem[] {
    const out: Problem[] = [];
    const seen = new Set<string>();
    const lines = text.split(/\r?\n/);
    lines.forEach((l, k) => {
        // Only the engines' own forms: `… at line N, column M.` (JavaCC),
        // `Line N, column M: …` after an exception name (Jena), `line N,
        // column M: …` at the start (pysparql-generate). The log echoes the
        // query, whose comments may say "line 4, column 1" too.
        const m = /\bat line (\d+), column (\d+)\.?\s*(?:$|Encountered)/.exec(l)
            || /^\s*(?:[\w.]*(?:Exception|Error):\s*)?[Ll]ine (\d+), column (\d+):/.exec(l);
        if (!m) return;
        const line = Number(m[1]);
        const column = Number(m[2]);
        const key = `${line}:${column}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ line, column, message: problemMessage(l, lines.slice(k + 1)) });
    });
    return out;
}

function problemMessage(first: string, rest: string[]): string {
    let msg = first
        .replace(/^.*?(?:QueryParseException|QueryException|ParseException|Exception):\s*/, '')
        .replace(/^Error:\s*/, '')
        .trim();
    // JavaCC: `Encountered " <kind> "<image>"" at line 3, column 1.`, the kind
    // being `"}"` or `<STRING_LITERAL2>`: keep the image.
    const enc = /^Encountered " (?:"[^"]*"|\S+) "(.*)"" at line \d+, column \d+\.?$/.exec(msg);
    if (enc) {
        const image = enc[1].replace(/\\"/g, '"');
        msg = `Unexpected ${/^["']/.test(image) ? image : `"${image}"`}`;
    } else {
        msg = msg.replace(/^[Ll]ine \d+, column \d+:\s*/, '')
            .replace(/\s*at line \d+, column \d+\.?/, '').trim() || first.trim();
    }
    // Jena lists what it expected; keep a short, readable tail.
    const k = rest.findIndex((l) => /Was expecting/.test(l));
    if (k >= 0 && k < 3) {
        const expected: string[] = [];
        for (const l of rest.slice(k + 1)) {
            const t = l.trim();
            if (!t) { if (expected.length) break; continue; }
            if (/^at /.test(t)) break;
            expected.push(t.replace(/\s*\.\.\.$/, ''));
        }
        if (expected.length) {
            const shown = expected.slice(0, 8).join(', ');
            msg += `; expected one of ${shown}${expected.length > 8 ? ', …' : ''}`;
        }
    }
    return msg;
}

// --------------------------------------------------------------------- Java

/** The major version from the output of `java -version` (`"11.0.32.1"` →
 *  11, `"1.8.0_392"` → 8, `"21"` → 21). */
export function parseJavaVersion(output: string): number | undefined {
    const m = /version "(\d+)(?:\.(\d+))?[^"]*"/.exec(output) || /^\S+ (\d+)(?:\.(\d+))?/m.exec(output);
    if (!m) return undefined;
    const major = Number(m[1]);
    return major === 1 && m[2] ? Number(m[2]) : major;
}

/** Class-file major version → the Java release that introduced it
 *  (52 → 8, 55 → 11, 61 → 17, 65 → 21). */
export function javaReleaseOfClassVersion(classMajor: number): number {
    return classMajor - 44;
}

/** The Java release that an engine needs, when its JAR cannot say. The
 *  engine needs Java 17 since 2.2.0 (Jena 5). */
export const DEFAULT_REQUIRED_JAVA = 17;

/** The message shown when the Java found is too old. */
export function javaTooOldMessage(found: { path: string; version: number }[], required: number,
    engine: string): string {
    const list = found.length
        ? found.map((f) => `Java ${f.version} (${f.path})`).join(', ')
        : 'no Java at all';
    return `${engine} needs Java ${required} or later, but this machine has ${list}. ` +
        `Install a JDK ${required}+ (for instance from https://adoptium.net) or set ` +
        '`sparqlGenerate.java.path` to its java executable or JDK home.';
}

/** Is this the trace of a JVM too old for the JAR? */
export function isClassVersionError(stderr: string): boolean {
    return /UnsupportedClassVersionError|has been compiled by a more recent version of the Java Runtime/.test(stderr);
}

// ---------------------------------------------------------------- releases

/** The runnable JAR among the assets of a GitHub release of the engine:
 *  `sparql-generate-<version>.jar` (not the javadoc). */
export function engineAsset(assets: { name: string; browser_download_url: string; size: number }[]):
    { name: string; url: string; size: number; version: string } | undefined {
    for (const a of assets) {
        const m = /^sparql-generate-(\d+\.\d+\.\d+)\.jar$/.exec(a.name);
        if (m) return { name: a.name, url: a.browser_download_url, size: a.size, version: m[1] };
    }
    return undefined;
}

/** Compare two `X.Y.Z` versions. */
export function compareVersions(a: string, b: string): number {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
    }
    return 0;
}
