const path = require('node:path');
async function buildFla() {
  await require('esbuild').build({
    entryPoints: [path.join(__dirname, '../src/fla/thumbnail.ts')],
    outfile: path.join(__dirname, '../src/fla/viewer-bundle.js'),
    bundle: true, minify: true, platform: 'browser', format: 'esm', target: 'chrome140',
    legalComments: 'eof', banner: { js: '/* FLA rendering: lifeart/fla-viewer (ISC). See THIRD-PARTY-NOTICES.md. */' },
  });
}
module.exports = buildFla;
if (require.main === module) buildFla().catch(error => { console.error(error); process.exitCode = 1; });
