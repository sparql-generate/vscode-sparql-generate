/**
 * Finding the two things the Java backend needs: an engine JAR and a Java
 * runtime recent enough for it. No dependency on VS Code (test/unit.js).
 *
 * The engine JAR comes from the GitHub releases of sparql-generate/
 * sparql-generate (`sparql-generate-<version>.jar`, the command-line JAR with
 * all its dependencies). Maven Central is no alternative: its
 * `sparql-generate-all` artifact is a 2 KB JAR without classes.
 */
import * as cp from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { engineAsset, parseJavaVersion, compareVersions } from './engine';

export const RELEASES_API = 'https://api.github.com/repos/sparql-generate/sparql-generate/releases';

// ------------------------------------------------------------------- HTTP

function get(url: string, headers: Record<string, string>, redirects = 5): Promise<import('http').IncomingMessage> {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: { 'User-Agent': 'vscode-sparql-generate', ...headers } }, (res) => {
            const status = res.statusCode || 0;
            if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
                res.resume();
                resolve(get(new URL(res.headers.location, url).toString(), headers, redirects - 1));
                return;
            }
            if (status !== 200) {
                res.resume();
                reject(new Error(`GET ${url}: HTTP ${status}`));
                return;
            }
            resolve(res);
        });
        req.on('error', reject);
        req.setTimeout(30000, () => req.destroy(new Error(`GET ${url}: timed out`)));
    });
}

async function getJson(url: string): Promise<any> {
    const res = await get(url, { Accept: 'application/vnd.github+json' });
    const chunks: Buffer[] = [];
    for await (const c of res) chunks.push(c as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export interface Release { version: string; url: string; size: number; name: string }

/** The engine JAR of a release: `latest`, or a version `X.Y.Z`. */
export async function findRelease(version = 'latest'): Promise<Release> {
    const url = version === 'latest' ? `${RELEASES_API}/latest` : `${RELEASES_API}/tags/${version}`;
    let rel: any;
    try {
        rel = await getJson(url);
    } catch (e) {
        if (version === 'latest') throw e;
        rel = await getJson(`${RELEASES_API}/tags/v${version}`);
    }
    const asset = engineAsset(rel.assets || []);
    if (!asset) throw new Error(`release ${rel.tag_name} has no sparql-generate-<version>.jar asset`);
    return asset;
}

/** Download `url` to `dest` (through a temporary file, so that an
 *  interrupted download never leaves a truncated JAR behind). */
export async function download(url: string, dest: string,
    progress?: (received: number, total: number) => void, signal?: { cancelled: boolean }): Promise<void> {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.part-${process.pid}`;
    const res = await get(url, { Accept: 'application/octet-stream' });
    const total = Number(res.headers['content-length'] || 0);
    let received = 0;
    await new Promise<void>((resolve, reject) => {
        const out = fs.createWriteStream(tmp);
        res.on('data', (c: Buffer) => {
            if (signal && signal.cancelled) { res.destroy(new Error('download cancelled')); return; }
            received += c.length;
            if (progress) progress(received, total);
        });
        res.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        res.pipe(out);
    }).catch((e) => { try { fs.unlinkSync(tmp); } catch { /* gone */ } throw e; });
    if (total && received !== total) {
        fs.unlinkSync(tmp);
        throw new Error(`download of ${url} truncated (${received} of ${total} bytes)`);
    }
    fs.renameSync(tmp, dest);
}

/** The engine JARs already downloaded in `dir`, newest first. */
export function localEngines(dir: string): { version: string; path: string }[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .map((f) => /^sparql-generate-(\d+\.\d+\.\d+)\.jar$/.exec(f))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ version: m[1], path: path.join(dir, m[0]) }))
        .sort((a, b) => compareVersions(b.version, a.version));
}

// ------------------------------------------------------------------- Java

export interface JavaFound { path: string; version: number }

/** The version of a java executable, or undefined if it does not run. */
export function javaVersion(java: string): Promise<number | undefined> {
    return new Promise((resolve) => {
        cp.execFile(java, ['-version'], { timeout: 20000 }, (err, stdout, stderr) => {
            if (err && !stderr) { resolve(undefined); return; }
            resolve(parseJavaVersion(`${stderr}\n${stdout}`));
        });
    });
}

const EXE = process.platform === 'win32' ? 'java.exe' : 'java';

/** A java path from a setting: an executable, or a JDK/JRE home. */
export function javaFromSetting(setting: string): string {
    const p = setting.replace(/^~(?=$|[\\/])/, os.homedir());
    try {
        if (fs.statSync(p).isDirectory()) return path.join(p, 'bin', EXE);
    } catch { /* not a path on disk: a command name */ }
    return p;
}

/** Where Java runtimes are commonly installed, beyond JAVA_HOME and PATH. */
function wellKnownJavas(): string[] {
    const homes: string[] = [];
    const scan = (dir: string, sub: string[]) => {
        try {
            for (const d of fs.readdirSync(dir)) homes.push(path.join(dir, d, ...sub));
        } catch { /* absent */ }
    };
    if (process.platform === 'darwin') {
        scan('/Library/Java/JavaVirtualMachines', ['Contents', 'Home']);
        scan(path.join(os.homedir(), 'Library/Java/JavaVirtualMachines'), ['Contents', 'Home']);
        scan('/opt/homebrew/opt', []);
    } else if (process.platform === 'win32') {
        for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[]) {
            for (const vendor of ['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'Amazon Corretto', 'BellSoft']) {
                scan(path.join(base, vendor), []);
            }
        }
    } else {
        scan('/usr/lib/jvm', []);
        scan('/usr/java', []);
        scan('/opt/java', []);
    }
    scan(path.join(os.homedir(), '.sdkman', 'candidates', 'java'), []);
    scan(path.join(os.homedir(), '.jdks'), []);
    return homes.map((h) => path.join(h, 'bin', EXE)).filter((j) => fs.existsSync(j));
}

/** Every Java found, in order of preference: JAVA_HOME, then PATH, then the
 *  usual installation directories (highest version first). Duplicates —
 *  symbolic links to the same runtime — are removed. */
export async function findJavas(): Promise<JavaFound[]> {
    const candidates: string[] = [];
    if (process.env.JAVA_HOME) candidates.push(path.join(process.env.JAVA_HOME, 'bin', EXE));
    candidates.push(EXE);
    const known = wellKnownJavas();
    const found: JavaFound[] = [];
    const seen = new Set<string>();
    for (const c of candidates.concat(known)) {
        let real = c;
        try { real = fs.realpathSync(c); } catch { /* a command name */ }
        if (seen.has(real)) continue;
        seen.add(real);
        const v = await javaVersion(c);
        if (v !== undefined) found.push({ path: c, version: v });
    }
    const head = found.filter((f) => !known.includes(f.path));
    const tail = found.filter((f) => known.includes(f.path)).sort((a, b) => b.version - a.version);
    return head.concat(tail);
}

/** The Java to use: the first one found whose version is at least
 *  `required`; otherwise undefined, with what was found. */
export function chooseJava(found: JavaFound[], required: number): JavaFound | undefined {
    return found.find((f) => f.version >= required);
}
