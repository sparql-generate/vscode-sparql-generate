/**
 * Reading one entry of a JAR (a zip file) without a dependency: enough to
 * learn which Java an engine JAR needs, from the class-file version of its
 * CLI main class, before starting a JVM that would fail with an
 * UnsupportedClassVersionError.
 */
import * as fs from 'fs';
import * as zlib from 'zlib';

const EOCD = 0x06054b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

/** The bytes of `name` in the zip `file`, or undefined. Zip64 archives (over
 *  4 GiB or 65535 entries) are not read: an engine JAR is neither. */
export function readEntry(file: string, name: string): Buffer | undefined {
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        const tailLen = Math.min(size, 0xffff + 22);
        const tail = Buffer.alloc(tailLen);
        fs.readSync(fd, tail, 0, tailLen, size - tailLen);
        let e = -1;
        for (let i = tailLen - 22; i >= 0; i--) {
            if (tail.readUInt32LE(i) === EOCD) { e = i; break; }
        }
        if (e < 0) return undefined;
        const cdSize = tail.readUInt32LE(e + 12);
        const cdOffset = tail.readUInt32LE(e + 16);
        const cd = Buffer.alloc(cdSize);
        fs.readSync(fd, cd, 0, cdSize, cdOffset);
        let p = 0;
        while (p + 46 <= cd.length && cd.readUInt32LE(p) === CEN) {
            const method = cd.readUInt16LE(p + 10);
            const compSize = cd.readUInt32LE(p + 20);
            const nameLen = cd.readUInt16LE(p + 28);
            const extraLen = cd.readUInt16LE(p + 30);
            const commentLen = cd.readUInt16LE(p + 32);
            const local = cd.readUInt32LE(p + 42);
            const entry = cd.toString('utf8', p + 46, p + 46 + nameLen);
            if (entry === name) {
                const head = Buffer.alloc(30);
                fs.readSync(fd, head, 0, 30, local);
                if (head.readUInt32LE(0) !== LOC) return undefined;
                const start = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
                const data = Buffer.alloc(compSize);
                fs.readSync(fd, data, 0, compSize, start);
                if (method === 0) return data;
                if (method === 8) return zlib.inflateRawSync(data);
                return undefined;
            }
            p += 46 + nameLen + extraLen + commentLen;
        }
        return undefined;
    } finally {
        fs.closeSync(fd);
    }
}

/** The main class of the Java CLI of SPARQL-Generate. */
export const CLI_CLASS = 'fr/mines_stetienne/ci/sparql_generate/cli/SPARQLExtCli.class';

/** The class-file major version of the CLI in an engine JAR (52 = Java 8,
 *  61 = Java 17), or undefined when the JAR cannot tell. */
export function cliClassVersion(jar: string): number | undefined {
    try {
        const cls = readEntry(jar, CLI_CLASS);
        if (!cls || cls.length < 8 || cls.readUInt32BE(0) !== 0xcafebabe) return undefined;
        return cls.readUInt16BE(6);
    } catch {
        return undefined;
    }
}

/** The engine version written in the JAR's Maven metadata, if any. */
export function engineVersion(jar: string): string | undefined {
    try {
        const props = readEntry(jar,
            'META-INF/maven/fr.mines-stetienne.ci.sparql-generate/sparql-generate-jena/pom.properties');
        const m = props && /^version=(.+)$/m.exec(props.toString('utf8'));
        return m ? m[1].trim() : undefined;
    } catch {
        return undefined;
    }
}
