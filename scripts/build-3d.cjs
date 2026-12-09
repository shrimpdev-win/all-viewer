const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');

// The upstream loaders allocate embedded-image URLs themselves. Give each
// parse its own URL registry without changing window.URL or node_modules.
function replaceOnce(source, from, to) {
  if (source.split(from).length !== 2) throw new Error('Review the Three.js loader integration after updating Three.js: ' + from);
  return source.replace(from, () => to);
}

const localLoaders = {
  name: 'local-model-loaders',
  setup(build) {
    build.onLoad({ filter: /[\\/]three[\\/]examples[\\/]jsm[\\/]loaders[\\/](GLTF|FBX)Loader\.js$/ }, async ({ path: file }) => {
      let source = await fs.readFile(file, 'utf8');
      if (path.basename(file) === 'GLTFLoader.js') {
        source = replaceOnce(source, 'const URL = self.URL || self.webkitURL;', 'const URL = this.options.manager.objectURLs;');
      } else {
        source = replaceOnce(source, 'return URL.createObjectURL(', 'return this.manager.objectURLs.createObjectURL(');
        // FBX stores its most recent scene in module scope even after disposal.
        source = replaceOnce(source, 'if ( isFbxFormatBinary( FBXBuffer ) )', 'try { if ( isFbxFormatBinary( FBXBuffer ) )');
        const parseScene = 'return new FBXTreeParser( textureLoader, this.manager, this.trimAnimationClips ).parse( fbxTree );';
        source = replaceOnce(source, parseScene, parseScene + ' } finally { fbxTree = connections = sceneGraph = undefined; }');
        // Bound both the declared array sizes and the DEFLATE destination.
        const arrayHeader = 'const compressedLength = reader.getUint32();';
        source = replaceOnce(source, arrayHeader, arrayHeader + `
          const byteLength = arrayLength * ({b:1,c:1,d:8,f:4,i:4,l:8})[type];
          this.arrayElements = (this.arrayElements || 0) + arrayLength;
          if (this.arrayElements > 8000000 || byteLength > 32000000 || encoding > 1) throw new Error('FBX array limit');
        `);
        const inflate = 'unzlibSync( new Uint8Array( reader.getArrayBuffer( compressedLength ) ) )';
        source = replaceOnce(source, inflate, 'unzlibSync(new Uint8Array(reader.getArrayBuffer(compressedLength)), {out: new Uint8Array(byteLength)})');
      }
      return { contents: source, loader: 'js', resolveDir: path.dirname(file) };
    });
  },
};

async function build3d() {
  await esbuild.build({
    entryPoints: [path.join(__dirname, '../src/ui/model3d-src.js')],
    outfile: path.join(__dirname, '../src/ui/model3d-bundle.js'),
    bundle: true, minifySyntax: true, minifyWhitespace: true,
    // Preserve identifiers so the app's translation scanner can identify t().
    minifyIdentifiers: false, platform: 'browser', format: 'esm', target: 'chrome120',
    plugins: [localLoaders], legalComments: 'eof',
    banner: { js: '/* Three.js and addons (MIT). See THIRD-PARTY-NOTICES.md. */' },
  });
}
module.exports = build3d;
if (require.main === module) build3d().catch(error => { console.error(error); process.exitCode = 1; });
