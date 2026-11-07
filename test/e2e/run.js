#!/usr/bin/env node
/**
 * End-to-end tests in a real VS Code (npm run test:e2e), with
 * @vscode/test-electron: the extension is loaded from this directory into a
 * fresh VS Code profile, opens test/e2e/project (copied to a temporary
 * directory), and runs queries with the real engine.
 *
 * VS Code: VSCODE_EXECUTABLE=…, else the one installed in /usr/share/code,
 * else @vscode/test-electron downloads one (CI).
 * Engine: SPARQL_GENERATE_JAR=… to use a local JAR; otherwise the test runs
 * the extension's own download of the latest GitHub release.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runTests } = require('@vscode/test-electron');

async function main() {
    // Inherited when this runs from a terminal inside VS Code: they would
    // make the VS Code binary start as plain Node.js, or talk to the running
    // instance instead of starting a fresh one.
    for (const k of Object.keys(process.env)) {
        if (/^(ELECTRON_|VSCODE_)/.test(k)) delete process.env[k];
    }
    const root = path.join(__dirname, '..', '..');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-e2e-'));
    const project = path.join(work, 'project');
    fs.cpSync(path.join(__dirname, 'project'), project, { recursive: true });
    const userData = path.join(work, 'user-data');
    const extensions = path.join(work, 'extensions');
    const installed = ['/usr/share/code/code', '/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
        .find((p) => fs.existsSync(p));
    const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE || installed;
    try {
        await runTests({
            ...(vscodeExecutablePath ? { vscodeExecutablePath } : { version: 'stable' }),
            extensionDevelopmentPath: root,
            extensionTestsPath: path.join(__dirname, 'suite', 'index.js'),
            launchArgs: [project, '--disable-extensions', '--disable-workspace-trust',
                '--skip-welcome', '--skip-release-notes', '--disable-gpu',
                `--user-data-dir=${userData}`, `--extensions-dir=${extensions}`],
            extensionTestsEnv: {
                SG_E2E_PROJECT: project,
                SG_E2E_GLOBAL_STORAGE: path.join(userData, 'User', 'globalStorage'),
                SPARQL_GENERATE_JAR: process.env.SPARQL_GENERATE_JAR || '',
                SG_E2E_OLD_JAVA: process.env.SG_E2E_OLD_JAVA || '',
                SG_E2E_JAR_NEEDS_17: process.env.SG_E2E_JAR_NEEDS_17 || '',
                SG_E2E_PYTHON: process.env.SG_E2E_PYTHON || '',
            },
        });
    } catch (e) {
        console.error('end-to-end tests failed');
        process.exit(1);
    } finally {
        if (!process.env.SG_E2E_KEEP) fs.rmSync(work, { recursive: true, force: true });
    }
}

main();
