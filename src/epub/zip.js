/* EPUB container read/write.
 *
 * The one rule that breaks readers if violated: the `mimetype` entry must be
 * the first record in the archive and stored uncompressed. JSZip preserves
 * insertion order, so we add it first with {compression:'STORE'}.
 */
(function (App) {
  'use strict';

  var TEXT_RE = /^(text\/|application\/(xhtml\+xml|x-dtbncx\+xml|oebps-package\+xml|xml|json|javascript))/;

  function dirname(path) {
    var i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i + 1);
  }

  /* An href may be percent-encoded and a zip entry's name is not, or now and
   * then is: 第一章.xhtml is %E7%AC%AC... in the manifest. Both are compared
   * plain. */
  function plain(name) {
    try { return decodeURIComponent(name); } catch (e) { return name; }
  }

  /* Resolve an OPF-relative href against a base directory, normalising `..`
   * and `.` segments. Returns a zip-style path with no leading slash. */
  function resolve(baseDir, href) {
    var clean = plain(String(href).split('#')[0].split('?')[0]);
    if (!clean) return '';
    if (clean.charAt(0) === '/') clean = clean.slice(1);
    var parts = (baseDir + clean).split('/');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === '' || p === '.') continue;
      if (p === '..') { out.pop(); continue; }
      out.push(p);
    }
    return out.join('/');
  }

  function fragmentOf(href) {
    var i = String(href).indexOf('#');
    return i < 0 ? '' : plain(href.slice(i + 1));
  }

  /* Manifest hrefs may be percent-encoded while zip entry names are literal
   * (href="ch%201.xhtml" vs entry "ch 1.xhtml"). Try both spellings. */
  function lookup(zip, path) {
    var f = zip.file(path);
    if (f) return f;
    try {
      var dec = decodeURIComponent(path);
      if (dec !== path && (f = zip.file(dec))) return f;
    } catch (e) { /* malformed escape - fall through */ }
    try {
      var enc = encodeURI(path);
      if (enc !== path && (f = zip.file(enc))) return f;
    } catch (e) { /* ignore */ }
    return null;
  }

  /* Identity derived from the file's BYTES, not its metadata.
   *
   * Keying on dc:identifier was unsafe: EPUBs in the wild routinely carry
   * templated, duplicated or empty identifiers, and two unrelated books
   * sharing one would collide -- silently overwriting each other in the
   * library and sharing a reading position. Content hashing cannot do that,
   * and still recognises the same file uploaded twice, which is the case that
   * should dedupe.
   *
   * FNV-1a over every byte with two accumulators. A 400KB book is immediate; a
   * 20MB one costs tens of milliseconds, once, at open.
   */
  function contentKey(data) {
    var bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    var h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (var i = 0; i < bytes.length; i++) {
      h1 ^= bytes[i];
      h1 = (h1 + ((h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24))) >>> 0;
      h2 = ((h2 ^ bytes[i]) * 16777619) >>> 0;
    }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + bytes.length.toString(36);
  }

  function isText(mediaType, path) {
    if (mediaType && TEXT_RE.test(mediaType)) return true;
    return /\.(x?html|htm|xml|ncx|opf|css|js|json|txt)$/i.test(path || '');
  }

  async function open(data) {
    var zip = await JSZip.loadAsync(data);
    if (!zip.file('META-INF/container.xml')) {
      throw new Error('Not an EPUB: META-INF/container.xml is missing.');
    }
    return zip;
  }

  /* Every text file in a book is read through here, because it may open with a
   * byte order mark. That is allowed, and some Windows tools write one into
   * every file; Chrome's XML parser steps over it and Safari's calls the file
   * malformed, so a sound book was turned away as damaged on an iPhone only. */
  async function readText(zipObj) {
    return (await zipObj.async('string')).replace(/^\uFEFF/, '');
  }

  /* DRM and IDPF font obfuscation both announce themselves here. Font
   * obfuscation is recoverable (see convert/fonts.js); real DRM is not. */
  async function inspectEncryption(zip) {
    var f = zip.file('META-INF/encryption.xml');
    if (!f) return { encrypted: false, obfuscatedFonts: [], drm: false };
    var xml = await readText(f);
    var doc = new DOMParser().parseFromString(xml, 'application/xml');
    var refs = doc.getElementsByTagNameNS('*', 'CipherReference');
    var methods = doc.getElementsByTagNameNS('*', 'EncryptionMethod');
    var algos = [];
    for (var i = 0; i < methods.length; i++) {
      algos.push(methods[i].getAttribute('Algorithm') || '');
    }
    var OBFUSCATION = [
      'http://www.idpf.org/2008/embedding',
      'http://ns.adobe.com/pdf/enc#RC'
    ];
    var obfuscated = [], drm = false;
    for (var j = 0; j < refs.length; j++) {
      var uri = refs[j].getAttribute('URI') || '';
      var algo = algos[j] || algos[0] || '';
      if (OBFUSCATION.indexOf(algo) >= 0) {
        obfuscated.push({ path: decodeURIComponent(uri), algorithm: algo });
      } else {
        drm = true;
      }
    }
    return { encrypted: true, obfuscatedFonts: obfuscated, drm: drm };
  }

  /* Load the whole container. Text entries are read eagerly because the
   * conversion pass rewrites them; binaries stay lazy so we don't hold a
   * decoded copy of every image alongside the compressed one. */
  async function readEntries(zip) {
    var entries = new Map();
    var names = Object.keys(zip.files);
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      var zf = zip.files[name];
      if (zf.dir) continue;
      var path = plain(name);
      if (path !== name && zip.files[path]) path = name;      // both are in there
      entries.set(path, { path: path, zipObj: zf, text: null, mediaType: null, isText: false });
    }
    return entries;
  }

  async function loadText(entry) {
    if (entry.text === null) entry.text = await readText(entry.zipObj);
    return entry.text;
  }

  async function loadBytes(entry) {
    return entry.zipObj.async('uint8array');
  }

  /* Rebuild the archive. `entries` is the live Map; anything with a non-null
   * `text` is written from that string, everything else is copied through. */
  async function write(entries, onProgress) {
    var zip = new JSZip();
    zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

    var list = Array.from(entries.values()).filter(function (e) {
      return e.path !== 'mimetype';
    });

    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var data = e.text !== null ? e.text : await loadBytes(e);
      zip.file(e.path, data, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
    }

    return zip.generateAsync(
      { type: 'blob', mimeType: 'application/epub+zip' },
      onProgress ? function (m) { onProgress(m.percent / 100); } : undefined
    );
  }

  App.zip = {
    open: open,
    readEntries: readEntries,
    inspectEncryption: inspectEncryption,
    readText: readText,
    loadText: loadText,
    loadBytes: loadBytes,
    write: write,
    dirname: dirname,
    resolve: resolve,
    fragmentOf: fragmentOf,
    lookup: lookup,
    isText: isText,
    contentKey: contentKey
  };
})(window.App = window.App || {});
