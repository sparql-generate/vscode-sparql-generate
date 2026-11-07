'use strict';
/**
 * Resolves `highlight-sparql-generate`, the SINGLE source of the TextMate
 * grammar (one lexicon, every engine). The grammar
 * `syntaxes/sparql-generate.tmLanguage.json` is generated from it, then
 * VENDORED here: the extension builds and installs without it; only
 * `npm run generate` and the drift test need it.
 *
 * Resolution order: an installed npm package, then the sibling repository
 * `../highlight-sparql-generate` (the workspace layout).
 */
const path = require('path');

const SIBLING = path.join(__dirname, '..', '..', 'highlight-sparql-generate');
const MISSING = new Set(['MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED']);

/** The textmate module of highlight-sparql-generate, or null. */
function textmate() {
    try {
        return require('highlight-sparql-generate/textmate');
    } catch (e) {
        if (!MISSING.has(e.code)) throw e;
    }
    try {
        return require(path.join(SIBLING, 'src', 'textmate.js'));
    } catch (e) {
        if (!MISSING.has(e.code)) throw e;
        return null;
    }
}

module.exports = { textmate, SIBLING };
