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
    /** --graphs-to-files: the named graphs that name RDF files are written
     *  to these files (Java engine 2.6.0 and later) */
    graphsToFiles?: boolean;
    /** --targets: a JSON file that describes the target files (absolute);
     *  implies --graphs-to-files */
    targets?: string;
    /** appended as they are */
    extraArgs?: string[];
}

/** The first release of the engine with RAISE, --graphs-to-files and
 *  --targets: the release the extension recommends. */
export const RECOMMENDED_ENGINE = '2.6.0';

/** The options of a run that `version` of the engine does not have, as
 *  they are written on the command line. An unknown version (a JAR without
 *  Maven metadata) is trusted; a snapshot counts as the release it leads to. */
export function unsupportedOptions(r: RunRequest, version: string | undefined): string[] {
    const wanted = [r.graphsToFiles ? '--graphs-to-files' : '', r.targets ? '--targets' : ''].filter(Boolean);
    if (!wanted.length || !version || !/^\d+\.\d+\.\d+/.test(version)) return [];
    return compareVersions(version.replace(/-.*$/, ''), RECOMMENDED_ENGINE) >= 0 ? [] : wanted;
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
    if (r.graphsToFiles && !r.syntaxOnly) args.push('--graphs-to-files');
    if (r.targets && !r.syntaxOnly) args.push('--targets', r.targets);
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

// ------------------------------------------------------- engine errors, RAISE

/** The message of the error the Java CLI reports before it exits with status
 *  1: its last `ERROR SPARQLExtCli` line, in the log layout the extension
 *  gives it (`15:03:03,294 ERROR SPARQLExtCli:199 - No email address for:
 *  "Bob", 1`). Undefined when the log does not have one (log level OFF, an
 *  older engine, pysparql-generate). */
export function cliErrorMessage(stderr: string): string | undefined {
    const lines = stderr.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
        const m = /\bERROR\s+SPARQLExtCli:\d+ - (.*)$/.exec(lines[i]);
        if (m && m[1].trim()) return m[1].trim();
    }
    return undefined;
}

/** A `RAISE(message, value, ...)` call in the text of a query: where it
 *  stands (0-based), and the source text of its arguments. */
export interface RaiseCall {
    line: number;
    column: number;
    args: string[];
}

/** The `RAISE` calls of a query, comments, strings and IRIs skipped, in
 *  any case (`raise`, `Raise`), not a variable `?raise` nor a prefixed name
 *  `ex:raise`. */
export function raiseCalls(text: string): RaiseCall[] {
    const calls: RaiseCall[] = [];
    const n = text.length;
    let i = 0;
    let line = 0;
    let lineStart = 0;
    const skipString = (at: number): number => {
        const c = text[at];
        const q = text.startsWith(c + c + c, at) ? c + c + c : c;
        let k = at + q.length;
        while (k < n && !text.startsWith(q, k)) {
            if (text[k] === '\\') k++;
            k++;
        }
        return Math.min(n, k + q.length);
    };
    const skipIri = (at: number): number => {
        const m = /^<[^<>"\s]*>/.exec(text.slice(at, at + 4096));
        return m ? at + m[0].length : at;
    };
    const advance = (to: number) => {
        for (let k = i; k < to; k++) if (text[k] === '\n') { line++; lineStart = k + 1; }
        i = to;
    };
    while (i < n) {
        const c = text[i];
        if (c === '#') {
            let k = i;
            while (k < n && text[k] !== '\n') k++;
            advance(k);
            continue;
        }
        if (c === '"' || c === "'") { advance(skipString(i)); continue; }
        if (c === '<') {
            const k = skipIri(i);
            if (k > i) { advance(k); continue; }
        }
        const w = /^[A-Za-z_][\w-]*/.exec(text.slice(i, i + 64));
        if (w && (i === 0 || !/[\w?$:.\-]/.test(text[i - 1]))) {
            const after = i + w[0].length;
            const open = /^\s*\(/.exec(text.slice(after, after + 256));
            if (w[0].toLowerCase() === 'raise' && text[after] !== ':' && open) {
                const at = { line, column: i - lineStart };
                // the arguments, split at the commas of depth 1
                const args: string[] = [];
                let depth = 0;
                let start = after + open[0].length;
                for (let k = start - 1; k < n; k++) {
                    const ch = text[k];
                    if (ch === '"' || ch === "'") { k = skipString(k) - 1; continue; }
                    if (ch === '<') { const e = skipIri(k); if (e > k) { k = e - 1; continue; } }
                    if (ch === '#') { while (k < n && text[k] !== '\n') k++; continue; }
                    if (ch === '(' || ch === '{' || ch === '[') depth++;
                    else if (ch === ')' || ch === '}' || ch === ']') {
                        depth--;
                        if (depth === 0) { args.push(text.slice(start, k).trim()); break; }
                    } else if (ch === ',' && depth === 1) {
                        args.push(text.slice(start, k).trim());
                        start = k + 1;
                    }
                }
                calls.push({ ...at, args: args.length === 1 && !args[0] ? [] : args });
            }
            advance(after);
            continue;
        }
        advance(i + 1);
    }
    return calls;
}

/** A regular expression for the message a `RAISE` call writes, from its
 *  first argument when it is a string literal: its embedded expressions
 *  (`"row {?row} has no name"`) match anything. Undefined when the first
 *  argument is not a string, or when nothing but expressions is left. */
export function raiseMessagePattern(arg: string | undefined): RegExp | undefined {
    if (!arg) return undefined;
    const m = /^("""|'''|"|')([\s\S]*)\1(?:@[A-Za-z]+(?:-[A-Za-z0-9]+)*|\^\^\S+)?$/.exec(arg.trim());
    if (!m) return undefined;
    const body = m[2];
    let out = '';
    let literal = false;
    for (let k = 0; k < body.length; k++) {
        const c = body[k];
        if (c === '\\' && k + 1 < body.length) {
            const e = body[++k];
            const ch = ({ t: '\t', n: '\n', r: '\r', b: '\b', f: '\f' } as Record<string, string>)[e] ?? e;
            out += escapeRegExp(ch);
            literal = literal || /\S/.test(ch);
            continue;
        }
        if (c === '{') {
            let depth = 1;
            while (depth && ++k < body.length) {
                if (body[k] === '{') depth++;
                else if (body[k] === '}') depth--;
            }
            out += '[\\s\\S]*?';
            continue;
        }
        out += escapeRegExp(c);
        literal = literal || /\S/.test(c);
    }
    return literal ? new RegExp(`^${out}$`) : undefined;
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** RDF terms as the engine writes the values of RAISE (N-Triples, numbers
 *  and booleans abbreviated, `UNDEF` for a value that could not be
 *  evaluated), separated by `, `: the terms, or undefined if `s` is not
 *  such a list. */
export function parseTerms(s: string): string[] | undefined {
    const term = /"(?:[^"\\]|\\.)*"(?:@[A-Za-z]+(?:-[A-Za-z0-9]+)*|\^\^<[^<>\s]*>)?|<[^<>\s]*>|_:[^\s,]+|UNDEF|true|false|[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/y;
    const out: string[] = [];
    let i = 0;
    while (i < s.length) {
        term.lastIndex = i;
        const m = term.exec(s);
        if (!m) return undefined;
        out.push(m[0]);
        i += m[0].length;
        if (i === s.length) break;
        if (!s.startsWith(', ', i)) return undefined;
        i += 2;
    }
    return out.length ? out : undefined;
}

/** `message: v1, v2` split into its message and values, with `count`
 *  values when it is known (the arguments of the RAISE call, minus the
 *  message), else as many as the end of the text holds. */
export function splitRaised(text: string, count?: number): { message: string; values: string[] } {
    if (count === 0) return { message: text, values: [] };
    for (let i = text.indexOf(': '); i >= 0; i = text.indexOf(': ', i + 1)) {
        const values = parseTerms(text.slice(i + 2));
        if (values && (count === undefined || values.length === count)) {
            return { message: text.slice(0, i), values };
        }
    }
    return { message: text, values: [] };
}

/** The error of a RAISE expression that stopped the execution. */
export interface Raised {
    /** the message, the first argument of RAISE, evaluated */
    message: string;
    /** the values, the other arguments, in the syntax of N-Triples */
    values: string[];
    /** the RAISE call of the query, 0-based, when it is found there */
    line?: number;
    column?: number;
}

/** The RAISE error in the log of a failed run of the Java CLI, matched to
 *  the RAISE call of the query that wrote it, or undefined when the run
 *  failed for another reason. The CLI writes `message: v1, v2`; the call
 *  whose message matches, or the only call when the log names a
 *  RaiseException, tells how many values there are and where to point. */
export function raisedError(stderr: string, query: string): Raised | undefined {
    const text = cliErrorMessage(stderr);
    if (!text) return undefined;
    const calls = raiseCalls(query);
    for (const call of calls) {
        const re = raiseMessagePattern(call.args[0]);
        if (!re) continue;
        const count = Math.max(call.args.length - 1, 0);
        const r = splitRaised(text, count);
        if (re.test(r.message) && r.values.length === count) {
            return { ...r, line: call.line, column: call.column };
        }
    }
    if (!stderr.includes(`RaiseException: ${text}`)) return undefined;
    // A RAISE whose message is computed, or one of a called named query.
    if (calls.length === 1) {
        const r = splitRaised(text, Math.max(calls[0].args.length - 1, 0));
        return { ...r, line: calls[0].line, column: calls[0].column };
    }
    return splitRaised(text);
}

/** One line for the user: `No email address for — "Bob", 1`. */
export function raisedText(r: Raised): string {
    return r.values.length ? `${r.message} — ${r.values.join(', ')}` : r.message;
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
