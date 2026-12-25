/* Inline every asset into one self-contained dist/index.html. */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'dist', 'index.html');

const SCRIPTS = [
  /* The first goes in the head, before there is a page to paint. At the end
     with the rest, it left a light theme opening on the dark default until all
     1.7MB had arrived. */
  'src/ui/theme.js',
  'vendor/jszip.min.js',
  'vendor/opencc-cn2t.js',
  'vendor/opentype.min.js',
  'src/epub/zip.js',
  'src/epub/parse.js',
  'src/convert/ambiguity-table.js',
  'src/convert/text.js',
  'src/convert/book.js',
  'src/convert/fonts.js',
  'src/convert/punct.js',
  'src/reader/render.js',
  'src/reader/fonts.js',
  'src/reader/notes.js',
  'src/reader/words.js',
  'src/reader/nav.js',
  'src/reader/keys.js',
  'src/export/write.js',
  'src/export/formats.js',
  'src/ui/strings.js',
  'src/ui/library.js',
  'src/ui/motion.js',
  'src/ui/awake.js',
  'src/ui/app.js'
];

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

/* A literal </script> inside inlined JS would close the element early. */
function escapeScript(js) {
  return js.replace(/<\/script/gi, '<\\/script');
}

const scripts = SCRIPTS.map(rel =>
  '<script>/* ' + rel + ' */\n' + escapeScript(read(rel)) + '\n</script>'
);

const source = read('index.html');
const css = read('src/ui/style.css');

// Body markup, taken from the dev page so the two cannot drift apart.
const bodyMatch = source.match(/<body>([\s\S]*?)<script/i);
if (!bodyMatch) throw new Error('Could not find the body markup in index.html');
const body = bodyMatch[1].trim();

/* And the head with it, up to the stylesheet: the title, the viewport and what
 * an iPhone reads when the page is put on its Home Screen. */
const headMatch = source.match(/<meta charset="utf-8"\/>\s*([\s\S]*?)<link rel="stylesheet"/i);
if (!headMatch) throw new Error('Could not find the head markup in index.html');

const head = [
  '<!DOCTYPE html>',
  '<html lang="zh-Hant">',
  '<head>',
  '<meta charset="utf-8"/>',                    // must stay first
  headMatch[1].trim(),
  '<style>',
  css,
  '</style>',
  scripts[0],
  '</head>',
  '<body>',
  body
].join('\n');

const html = head + '\n' + scripts.slice(1).join('\n') + '\n</body>\n</html>\n';

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html, 'utf8');

// ---- verify the invariants the build exists to protect ----
const buf = fs.readFileSync(out);
const charsetAt = buf.indexOf(Buffer.from('<meta charset="utf-8"/>', 'utf8'));
if (charsetAt < 0) throw new Error('charset meta missing from the build output');
if (charsetAt >= 1024) {
  throw new Error('charset meta at byte ' + charsetAt + ', must be within the first 1024');
}
const scriptOpens = (html.match(/<script>/g) || []).length;
const scriptCloses = (html.match(/<\/script>/g) || []).length;
if (scriptOpens !== scriptCloses) {
  throw new Error('unbalanced script tags: ' + scriptOpens + ' open, ' + scriptCloses + ' close');
}

console.log('built ' + path.relative(root, out));
console.log('  size            ' + (buf.length / 1048576).toFixed(2) + ' MB');
console.log('  charset at byte ' + charsetAt + ' (must be < 1024)');
console.log('  script blocks   ' + scriptOpens);
