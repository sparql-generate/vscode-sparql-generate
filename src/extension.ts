/**
 * SPARQL-Generate for VS Code: language, highlighting, snippets, and running
 * the active query with the engine (Java CLI JAR, or pysparql-generate).
 *
 * A run is the CLI run in the directory of the query, as the Sublime Text
 * build system did: `-d <dir> -q <file>`, so that `sparql-generate-conf.json`,
 * `documentset/`, `dataset/default.ttl` and the named queries and graphs of
 * the directory are honoured by the engine itself. The standard output (the
 * result) streams into a new read-only editor; the log (standard error) into
 * the "SPARQL-Generate" output channel; a syntax error becomes a diagnostic
 * at the line and column the parser reports, and so does the error of a
 * RAISE expression, at the RAISE that wrote it, with its message and values.
 */
import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import * as E from './engine';
import * as R from './runtime';
import { cliClassVersion, engineVersion } from './jar';

const LANG = 'sparql-generate';
const OUTPUT_SCHEME = 'sparql-generate-output';
const DOCS = 'https://ci.mines-stetienne.fr/sparql-generate/';

let channel: vscode.OutputChannel;
let diagnostics: vscode.DiagnosticCollection;
let status: vscode.StatusBarItem;
let outputs: OutputDocuments;
let extensionContext: vscode.ExtensionContext;

/** The last error shown to the user (read by the end-to-end tests). */
let lastError = '';

/** The runs in progress, by query file. */
const running = new Map<string, cp.ChildProcess>();

function cfg(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('sparqlGenerate');
}

// ---------------------------------------------------------- output editors

/** Read-only documents that receive the standard output of a run as it
 *  arrives. Read-only, so closing one never asks to save it; "Save As"
 *  keeps a copy. */
class OutputDocuments implements vscode.TextDocumentContentProvider {
    private readonly texts = new Map<string, string>();
    private readonly pending = new Set<string>();
    private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.emitter.event;
    private counter = 0;
    private timer: NodeJS.Timeout | undefined;

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.texts.get(uri.toString()) ?? '';
    }

    create(base: string, ext: string): vscode.Uri {
        this.counter++;
        const uri = vscode.Uri.from({ scheme: OUTPUT_SCHEME, path: `/${this.counter}/${base}.${ext}` });
        this.texts.set(uri.toString(), '');
        return uri;
    }

    append(uri: vscode.Uri, chunk: string): void {
        const key = uri.toString();
        this.texts.set(key, (this.texts.get(key) ?? '') + chunk);
        this.pending.add(key);
        if (!this.timer) this.timer = setTimeout(() => this.flush(), 150);
    }

    flush(): void {
        if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
        for (const key of this.pending) this.emitter.fire(vscode.Uri.parse(key));
        this.pending.clear();
    }

    text(uri: vscode.Uri): string {
        return this.texts.get(uri.toString()) ?? '';
    }

    forget(uri: vscode.Uri): void {
        this.texts.delete(uri.toString());
    }
}

// ------------------------------------------------------------------ engines

/** The command line of a run, or an error the user can act on. */
interface Command {
    exe: string;
    args: string[];
    engine: string;
}

class UserError extends Error {
    constructor(message: string, readonly actions: { title: string; run: () => unknown }[] = []) {
        super(message);
    }
}

const openSettings = (key: string) => ({
    title: 'Open Settings',
    run: () => vscode.commands.executeCommand('workbench.action.openSettings', key),
});

/** The engine JAR: the one the settings name, else the one downloaded (the
 *  first run downloads it). */
async function engineJar(): Promise<string> {
    const configured = (cfg().get<string>('java.jar') || '').trim();
    if (configured) {
        const p = resolveVariables(configured);
        if (!fs.existsSync(p)) {
            throw new UserError(`The engine JAR set in sparqlGenerate.java.jar does not exist: ${p}`,
                [openSettings('sparqlGenerate.java.jar')]);
        }
        return p;
    }
    const dir = enginesDir();
    const wanted = (cfg().get<string>('java.engineVersion') || 'latest').trim();
    const local = R.localEngines(dir);
    if (wanted === 'latest' && local.length) {
        if (E.compareVersions(local[0].version, E.RECOMMENDED_ENGINE) < 0) offerUpgrade(local[0].version);
        return local[0].path;
    }
    const exact = local.find((e) => e.version === wanted);
    if (exact) return exact.path;
    const answer = await vscode.window.showInformationMessage(
        `SPARQL-Generate runs queries with its Java engine (about 30 MB, from the GitHub releases of sparql-generate). Download ${wanted === 'latest' ? 'the latest release' : wanted} now?`,
        { modal: false }, 'Download', 'Use a Local JAR…');
    if (answer === 'Use a Local JAR…') {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'sparqlGenerate.java.jar');
        throw new UserError('Set sparqlGenerate.java.jar to the engine JAR, then run the query again.');
    }
    if (answer !== 'Download') throw new UserError('No SPARQL-Generate engine: the download was declined.');
    return downloadEngine(wanted);
}

/** The newest engine downloaded is older than the one the extension knows
 *  (RAISE, --graphs-to-files: 2.6.0): offer the latest release, once per
 *  version, without holding the run. */
function offerUpgrade(version: string): void {
    const key = 'sparqlGenerate.upgradeDeclined';
    if (extensionContext.globalState.get<string>(key) === version) return;
    vscode.window.showInformationMessage(
        `The SPARQL-Generate engine downloaded is ${version}. Release ${E.RECOMMENDED_ENGINE} and later add RAISE and the graphs written to files (--graphs-to-files). Download the latest release?`,
        'Download', 'Not Now').then(async (pick) => {
        if (pick === 'Download') {
            try {
                const jar = await downloadEngine('latest');
                vscode.window.showInformationMessage(`SPARQL-Generate engine ready: ${path.basename(jar)}. It runs the next query.`);
            } catch (e) {
                vscode.window.showErrorMessage((e as Error).message);
            }
        } else if (pick === 'Not Now') {
            await extensionContext.globalState.update(key, version);
        }
    });
}

function enginesDir(): string {
    return path.join(extensionContext.globalStorageUri.fsPath, 'engines');
}

async function downloadEngine(version: string): Promise<string> {
    return vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'SPARQL-Generate engine',
        cancellable: true,
    }, async (progress, token) => {
        progress.report({ message: `looking for the ${version === 'latest' ? 'latest release' : `release ${version}`}…` });
        let rel: R.Release;
        try {
            rel = await R.findRelease(version);
        } catch (e) {
            throw new UserError(`Cannot find the SPARQL-Generate release ${version} on GitHub: ${(e as Error).message}. ` +
                'Download a sparql-generate-<version>.jar from https://github.com/sparql-generate/sparql-generate/releases ' +
                'and set sparqlGenerate.java.jar to it.', [openSettings('sparqlGenerate.java.jar')]);
        }
        const dest = path.join(enginesDir(), rel.name);
        if (fs.existsSync(dest)) return dest;
        const signal = { cancelled: false };
        token.onCancellationRequested(() => { signal.cancelled = true; });
        let last = 0;
        await R.download(rel.url, dest, (received, total) => {
            const pct = total ? Math.floor((received / total) * 100) : 0;
            if (pct > last) {
                progress.report({ increment: pct - last, message: `downloading ${rel.version} (${Math.round(received / 1e6)} MB)` });
                last = pct;
            }
        }, signal);
        channel.appendLine(`[engine] downloaded ${rel.name} to ${dest}`);
        return dest;
    });
}

/** The Java to run `jar` with: at least the release its classes need. */
async function javaFor(jar: string): Promise<{ java: string; version: number; required: number }> {
    const classVersion = cliClassVersion(jar);
    const required = classVersion ? E.javaReleaseOfClassVersion(classVersion) : E.DEFAULT_REQUIRED_JAVA;
    const label = `SPARQL-Generate ${engineVersion(jar) || path.basename(jar)}`;
    const setting = (cfg().get<string>('java.path') || '').trim();
    if (setting) {
        const java = R.javaFromSetting(resolveVariables(setting));
        const v = await R.javaVersion(java);
        if (v === undefined) {
            throw new UserError(`sparqlGenerate.java.path does not run: ${java}`, [openSettings('sparqlGenerate.java.path')]);
        }
        if (v < required) {
            throw new UserError(E.javaTooOldMessage([{ path: java, version: v }], required, label),
                [openSettings('sparqlGenerate.java.path'), adoptium()]);
        }
        return { java, version: v, required };
    }
    const found = await R.findJavas();
    const chosen = R.chooseJava(found, required);
    if (!chosen) {
        throw new UserError(E.javaTooOldMessage(found, required, label),
            [openSettings('sparqlGenerate.java.path'), adoptium()]);
    }
    return { java: chosen.path, version: chosen.version, required };
}

const adoptium = () => ({ title: 'Get a JDK', run: () => vscode.env.openExternal(vscode.Uri.parse('https://adoptium.net/')) });

async function commandFor(req: E.RunRequest, conf?: E.ProjectConf): Promise<Command> {
    const backend = cfg().get<E.Backend>('backend') || 'java';
    if (backend === 'python') {
        const exe = resolveVariables((cfg().get<string>('python.command') || 'sparql-generate-py').trim());
        if (req.graphsToFiles || req.targets) {
            channel.appendLine('[warning] sparqlGenerate.graphsToFiles and sparqlGenerate.targets are options of the Java engine: not passed to pysparql-generate');
            req = { ...req, graphsToFiles: false, targets: undefined };
        }
        return { exe, args: E.pythonArgs(req, conf), engine: 'pysparql-generate' };
    }
    const jar = await engineJar();
    const missing = E.unsupportedOptions(req, engineVersion(jar));
    if (missing.length) {
        throw new UserError(`${missing.join(' and ')} need${missing.length > 1 ? '' : 's'} SPARQL-Generate ${E.RECOMMENDED_ENGINE} or later; the engine is ${engineVersion(jar)} (${jar}). ` +
            'Run "SPARQL-Generate: Download the Java Engine" with sparqlGenerate.java.engineVersion set to latest, or turn off sparqlGenerate.graphsToFiles and sparqlGenerate.targets.',
        [{ title: 'Download the Latest Engine', run: () => vscode.commands.executeCommand('sparqlGenerate.downloadEngine', 'latest') },
            openSettings('sparqlGenerate.graphsToFiles')]);
    }
    const { java, version } = await javaFor(jar);
    const log4j = extensionContext.asAbsolutePath(path.join('resources', 'log4j-stderr.properties'));
    return {
        exe: java,
        args: E.javaArgs(jar, log4j, req, conf),
        engine: `SPARQL-Generate ${engineVersion(jar) || ''} on Java ${version}`.replace('  ', ' '),
    };
}

function resolveVariables(value: string): string {
    const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    return value.replace(/\$\{workspaceFolder\}/g, folder).replace(/^~(?=$|[\\/])/, os.homedir());
}

// --------------------------------------------------------------------- runs

/** The query file to run: the document saved first, or, for an untitled
 *  document, a copy in a temporary directory. */
async function queryFileOf(doc: vscode.TextDocument): Promise<string> {
    if (doc.isUntitled) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sparql-generate-'));
        const file = path.join(dir, 'query.rqg');
        fs.writeFileSync(file, doc.getText(), 'utf8');
        return file;
    }
    if (doc.isDirty && cfg().get<boolean>('saveBeforeRun', true)) await doc.save();
    return doc.uri.fsPath;
}

async function targetDocument(uri?: vscode.Uri): Promise<vscode.TextDocument | undefined> {
    if (uri instanceof vscode.Uri) return vscode.workspace.openTextDocument(uri);
    const ed = vscode.window.activeTextEditor;
    if (ed && ed.document.languageId === LANG) return ed.document;
    vscode.window.showWarningMessage('Open a SPARQL-Generate query (.rqg) to run it.');
    return undefined;
}

/** Run (or, with `syntaxOnly`, check) a query. Resolves when the process
 *  has exited; never rejects — errors are shown to the user. */
async function run(doc: vscode.TextDocument, syntaxOnly: boolean): Promise<RunResult | undefined> {
    try {
        return await runOrThrow(doc, syntaxOnly);
    } catch (e) {
        const err = e as Error;
        lastError = err.message;
        channel.appendLine(`[error] ${err.message}`);
        const actions = e instanceof UserError ? e.actions : [];
        vscode.window.showErrorMessage(err.message, ...actions.map((a) => a.title), 'Show Log')
            .then((pick) => {
                const a = actions.find((x) => x.title === pick);
                if (a) a.run();
                else if (pick === 'Show Log') channel.show(true);
            });
        return undefined;
    }
}

interface RunResult {
    code: number | null;
    stdout: string;
    stderr: string;
    output?: vscode.Uri;
    problems: E.Problem[];
    /** the error of a RAISE expression that stopped the run */
    raised?: E.Raised;
}

async function runOrThrow(doc: vscode.TextDocument, syntaxOnly: boolean): Promise<RunResult> {
    const file = await queryFileOf(doc);
    const dir = path.dirname(file);
    const { conf, error } = E.readConf(dir);
    if (error) {
        channel.appendLine(`[warning] ${error} — the engine will run with its defaults`);
        vscode.window.showWarningMessage(error);
    }
    const req: E.RunRequest = {
        dir,
        queryFile: path.basename(file),
        logLevel: cfg().get<string>('logLevel') || 'WARN',
        syntaxOnly,
        graphsToFiles: cfg().get<boolean>('graphsToFiles', false),
        targets: targetsFile(dir),
        extraArgs: cfg().get<string[]>('extraArguments') || [],
    };
    const command = await commandFor(req, conf);
    const previous = running.get(file);
    if (previous) previous.kill();

    const form = E.queryForm(doc.getText());
    const backend = cfg().get<E.Backend>('backend') || 'java';
    const language = await firstKnownLanguage(E.outputLanguages(form?.form,
        typeof conf?.outputFormat === 'string' ? conf.outputFormat : undefined, backend));
    const base = path.basename(file, path.extname(file));

    channel.appendLine('');
    channel.appendLine(`[run] ${syntaxOnly ? 'checking' : 'running'} ${file} — ${command.engine}`);
    channel.appendLine(`[run] ${[command.exe, ...command.args].map(quote).join(' ')}`);
    const started = Date.now();
    status.text = `$(sync~spin) SPARQL-Generate: ${path.basename(file)}`;
    status.tooltip = 'Running — click to stop';
    status.command = 'sparqlGenerate.stop';
    status.show();
    diagnostics.delete(doc.uri);

    const child = cp.spawn(command.exe, command.args, { cwd: dir, env: process.env });
    running.set(file, child);
    let stdout = '';
    let stderr = '';
    let output: vscode.Uri | undefined;
    let opening: Promise<unknown> | undefined;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        if (syntaxOnly) return;
        if (!output) {
            output = outputs.create(base, E.outputExtension(language));
            const uri = output;
            outputs.append(uri, chunk);
            opening = showOutput(uri, language);
        } else {
            outputs.append(output, chunk);
        }
    });
    child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
        channel.append(chunk);
    });

    const code = await new Promise<number | null>((resolve) => {
        child.on('error', (e) => {
            stderr += String(e.message);
            channel.appendLine(`[error] ${command.exe}: ${e.message}`);
            resolve(-1);
        });
        child.on('close', (c) => resolve(c));
    });
    outputs.flush();
    if (opening) await opening;
    if (running.get(file) === child) running.delete(file);
    status.hide();

    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    channel.appendLine(`[run] exit ${code} after ${seconds} s`);

    // Positioned errors: in the log, and in the standard output of `-x`.
    const problems = E.parseProblems(`${stderr}\n${syntaxOnly || code ? stdout : ''}`);
    const raised = code && backend === 'java' && !syntaxOnly ? E.raisedError(stderr, doc.getText()) : undefined;
    publishProblems(doc, problems, raised);

    if (code === -1 && /ENOENT/.test(stderr)) {
        throw new UserError(backend === 'python'
            ? `The pysparql-generate command was not found: ${command.exe}. Install it (pip install pysparql-generate) or set sparqlGenerate.python.command.`
            : `Java was not found: ${command.exe}.`,
        [openSettings(backend === 'python' ? 'sparqlGenerate.python.command' : 'sparqlGenerate.java.path')]);
    }
    if (E.isClassVersionError(stderr)) {
        throw new UserError(E.javaTooOldMessage([], E.DEFAULT_REQUIRED_JAVA, 'This SPARQL-Generate engine')
            .replace('this machine has no Java at all', `${command.exe} is older`),
        [openSettings('sparqlGenerate.java.path'), adoptium()]);
    }
    if (syntaxOnly) {
        if (problems.length || code) {
            vscode.window.showErrorMessage(`Syntax error in ${path.basename(file)}${problems[0] ? `, line ${problems[0].line}: ${problems[0].message}` : ''}`);
        } else {
            vscode.window.setStatusBarMessage(`$(check) ${path.basename(file)}: syntax OK`, 5000);
        }
    } else if (raised) {
        // RAISE(message, value...): an error of the data, not of the engine
        const where = raised.line !== undefined ? `, line ${raised.line + 1}` : '';
        lastError = `RAISE${where}: ${E.raisedText(raised)}`;
        channel.appendLine(`[raise] ${raised.message}`);
        raised.values.forEach((v, k) => channel.appendLine(`[raise]   value ${k + 1}: ${v}`));
        const actions = raised.line !== undefined ? ['Go to RAISE', 'Show Log'] : ['Show Log'];
        vscode.window.showErrorMessage(`${path.basename(file)}: RAISE${where}: ${E.raisedText(raised)}`, ...actions)
            .then((pick) => {
                if (pick === 'Show Log') channel.show(true);
                else if (pick === 'Go to RAISE' && raised.line !== undefined) {
                    const pos = new vscode.Position(raised.line, raised.column || 0);
                    vscode.window.showTextDocument(doc, { selection: new vscode.Range(pos, pos.translate(0, 5)) });
                }
            });
    } else if (code !== 0) {
        const cause = backend === 'java' ? E.cliErrorMessage(stderr) : undefined;
        const where = problems[0] ? ` — line ${problems[0].line}: ${problems[0].message}` : cause ? `: ${cause}` : '';
        lastError = `The query failed (exit ${code})${where}`;
        vscode.window.showErrorMessage(lastError, 'Show Log')
            .then((pick) => { if (pick === 'Show Log') channel.show(true); });
    } else if (!output && backend === 'java' && (req.graphsToFiles || req.targets)) {
        vscode.window.showInformationMessage(`${path.basename(file)}: nothing on the standard output; the named graphs that name files were written to them (--graphs-to-files, see the log).`);
    } else if (!output) {
        const target = typeof conf?.output === 'string' ? path.resolve(dir, conf.output) : undefined;
        if (target && fs.existsSync(target)) {
            channel.appendLine(`[run] output written to ${target} (sparql-generate-conf.json)`);
            await vscode.window.showTextDocument(vscode.Uri.file(target),
                { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
        } else {
            vscode.window.showInformationMessage(`${path.basename(file)}: the query produced no output.`);
        }
    }
    if (/\b(ERROR|WARN)\b/.test(stderr) && code === 0 && !syntaxOnly) {
        vscode.window.setStatusBarMessage('$(warning) SPARQL-Generate: warnings in the log', 8000);
    }
    return { code, stdout, stderr, output, problems, raised };
}

/** The description of the target files (sparqlGenerate.targets), resolved
 *  against the directory of the query, or undefined. */
function targetsFile(dir: string): string | undefined {
    const value = (cfg().get<string>('targets') || '').trim();
    if (!value) return undefined;
    const file = path.resolve(dir, resolveVariables(value));
    if (!fs.existsSync(file)) {
        throw new UserError(`The description of the target files set in sparqlGenerate.targets does not exist: ${file}`,
            [openSettings('sparqlGenerate.targets')]);
    }
    return file;
}

function quote(s: string): string {
    return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

async function showOutput(uri: vscode.Uri, language: string): Promise<void> {
    let doc = await vscode.workspace.openTextDocument(uri);
    if (doc.languageId !== language) {
        try { doc = await vscode.languages.setTextDocumentLanguage(doc, language); } catch { /* keep plaintext */ }
    }
    await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true, preview: false });
}

let knownLanguages: Promise<string[]> | undefined;
async function firstKnownLanguage(candidates: string[]): Promise<string> {
    if (!knownLanguages) knownLanguages = Promise.resolve(vscode.languages.getLanguages());
    const known = await knownLanguages;
    return candidates.find((c) => known.includes(c)) || 'plaintext';
}

function publishProblems(doc: vscode.TextDocument, problems: E.Problem[], raised?: E.Raised): void {
    const diags = problems.map((p) => {
        const line = Math.min(Math.max(p.line - 1, 0), Math.max(doc.lineCount - 1, 0));
        const text = doc.lineAt(line).text;
        const ch = Math.min(Math.max(p.column - 1, 0), text.length);
        const pos = new vscode.Position(line, ch);
        const range = doc.getWordRangeAtPosition(pos)
            || new vscode.Range(pos, new vscode.Position(line, Math.min(ch + 1, text.length)));
        const d = new vscode.Diagnostic(range, p.message, vscode.DiagnosticSeverity.Error);
        d.source = 'sparql-generate';
        return d;
    });
    if (raised && raised.line !== undefined && raised.line < doc.lineCount) {
        const start = new vscode.Position(raised.line, raised.column || 0);
        const d = new vscode.Diagnostic(new vscode.Range(start, start.translate(0, 5)),
            `RAISE: ${E.raisedText(raised)}`, vscode.DiagnosticSeverity.Error);
        d.source = 'sparql-generate';
        diags.push(d);
    }
    diagnostics.set(doc.uri, diags);
}

// --------------------------------------------------------------- CodeLens

class RunLens implements vscode.CodeLensProvider {
    provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
        if (!cfg().get<boolean>('codeLens', true)) return [];
        const form = E.queryForm(doc.getText());
        if (!form) return [];
        const range = new vscode.Range(form.line, form.column, form.line, form.column + form.form.length);
        return [
            new vscode.CodeLens(range, { title: '$(play) Run Query', command: 'sparqlGenerate.runQuery', arguments: [doc.uri] }),
            new vscode.CodeLens(range, { title: '$(check) Check Syntax', command: 'sparqlGenerate.checkSyntax', arguments: [doc.uri] }),
        ];
    }
}

// ------------------------------------------------------------- activation

export function activate(context: vscode.ExtensionContext) {
    extensionContext = context;
    channel = vscode.window.createOutputChannel('SPARQL-Generate');
    diagnostics = vscode.languages.createDiagnosticCollection('sparql-generate');
    status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 10);
    outputs = new OutputDocuments();

    context.subscriptions.push(
        channel, diagnostics, status,
        vscode.workspace.registerTextDocumentContentProvider(OUTPUT_SCHEME, outputs),
        vscode.workspace.onDidCloseTextDocument((d) => { if (d.uri.scheme === OUTPUT_SCHEME) outputs.forget(d.uri); }),
        vscode.languages.registerCodeLensProvider({ language: LANG }, new RunLens()),

        vscode.commands.registerCommand('sparqlGenerate.runQuery', async (uri?: vscode.Uri) => {
            const doc = await targetDocument(uri);
            return doc ? run(doc, false) : undefined;
        }),
        vscode.commands.registerCommand('sparqlGenerate.checkSyntax', async (uri?: vscode.Uri) => {
            const doc = await targetDocument(uri);
            return doc ? run(doc, true) : undefined;
        }),
        vscode.commands.registerCommand('sparqlGenerate.stop', () => {
            for (const child of running.values()) child.kill();
            channel.appendLine('[run] stopped');
        }),
        vscode.commands.registerCommand('sparqlGenerate.downloadEngine', async (wanted?: string) => {
            try {
                const version = typeof wanted === 'string' ? wanted : (cfg().get<string>('java.engineVersion') || 'latest').trim();
                const jar = await downloadEngine(version);
                vscode.window.showInformationMessage(`SPARQL-Generate engine ready: ${path.basename(jar)}`);
                return jar;
            } catch (e) {
                vscode.window.showErrorMessage((e as Error).message);
                return undefined;
            }
        }),
        vscode.commands.registerCommand('sparqlGenerate.openConfiguration', async (uri?: vscode.Uri) => {
            const doc = await targetDocument(uri);
            if (!doc || doc.isUntitled) return;
            const file = path.join(path.dirname(doc.uri.fsPath), E.CONF_FILE);
            if (!fs.existsSync(file)) {
                const pick = await vscode.window.showInformationMessage(
                    `No ${E.CONF_FILE} in this directory. Create one?`, 'Create');
                if (pick !== 'Create') return;
                fs.writeFileSync(file, JSON.stringify({ query: path.basename(doc.uri.fsPath), documentset: [] }, null, 2) + '\n');
            }
            await vscode.window.showTextDocument(vscode.Uri.file(file));
        }),
        vscode.commands.registerCommand('sparqlGenerate.showLog', () => channel.show()),
        vscode.commands.registerCommand('sparqlGenerate.openDocumentation',
            () => vscode.env.openExternal(vscode.Uri.parse(DOCS))),

        vscode.workspace.onDidSaveTextDocument((doc) => {
            if (doc.languageId === LANG && cfg().get<boolean>('checkSyntaxOnSave', false)) run(doc, true);
        }),
        vscode.workspace.onDidChangeTextDocument((e) => {
            if (e.document.languageId === LANG && e.contentChanges.length) diagnostics.delete(e.document.uri);
        }),
    );

    // The test suite drives the extension through this API.
    return {
        outputText: (uri: vscode.Uri) => outputs.text(uri),
        lastError: () => lastError,
    };
}

export function deactivate() {
    for (const child of running.values()) child.kill();
}
