#!/usr/bin/env node
/**
 * Writes syntaxes/sparql-generate.tmLanguage.json from highlight-sparql-generate
 * (its src/textmate.js). The grammar is never edited by hand: `npm test`
 * fails when the vendored file is not the output of the generator.
 *
 * usage: node syntaxes/generate.js [output]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { textmate, SIBLING } = require('./highlight-pkg');

const tm = textmate();
if (!tm) {
    console.error('highlight-sparql-generate not found: clone it next to this repository '
        + `(${SIBLING}) or install it. The vendored grammar is enough to RUN the extension.`);
    process.exit(1);
}
const out = process.argv[2] || path.join(__dirname, 'sparql-generate.tmLanguage.json');
fs.writeFileSync(out, tm.grammarText());
console.log(`wrote ${out}`);
