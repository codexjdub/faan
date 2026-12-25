/* Export: apply reader overrides and font decisions, then rebuild the file. */
(function (App) {
  'use strict';

  var Z = App.zip;
  var P = App.parse;

  /* Reader choices are stored against a context key, so they are re-resolved
   * here against the same (node index, offset) addresses the converter
   * recorded. */
  async function applyOverrides(book, overrides) {
    if (!overrides || !Object.keys(overrides).length) return 0;
    if (!book.report || !book.report.marks) return 0;

    var applied = 0;

    for (var pair of book.report.marks) {
      var path = pair[0], marks = pair[1];
      var relevant = marks.filter(function (m) {
        var choice = overrides[App.convert.contextKey(m)];
        return choice && choice !== m.chosen;
      });
      if (!relevant.length) continue;

      var entry = book.entries.get(path);
      if (!entry) continue;
      var text = await Z.loadText(entry);
      var parsed = P.parseContentDocument(text, path), doc = parsed.doc;

      var walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT, null, false);
      var nodes = [];
      var node;
      while ((node = walker.nextNode())) nodes.push(node);

      relevant.forEach(function (m) {
        var target = nodes[m.nodeIndex];
        var end = m.offset + m.chosen.length;
        if (!target || target.nodeValue.slice(m.offset, end) !== m.chosen) return;  // drifted
        var choice = overrides[App.convert.contextKey(m)];
        target.nodeValue = target.nodeValue.slice(0, m.offset) + choice +
                           target.nodeValue.slice(end);
        /* 𡻕 is two units long: whatever follows it has moved along. */
        var by = choice.length - m.chosen.length;
        if (by) marks.forEach(function (o) {
          if (o.nodeIndex === m.nodeIndex && o.offset > m.offset) o.offset += by;
        });
        m.chosen = choice;
        applied++;
      });

      entry.text = App.convert.serialize(doc, text, parsed.recovered);
    }
    return applied;
  }

  /* `undo`, when given, collects each entry's text as it was. The book being
   * exported is the one being read, and the quotes are a switch there: left
   * rewritten, it could no longer be turned off. */
  async function applyPunctuation(book, undo) {
    var changed = 0;
    /* The contents file of an EPUB 2 book as well as its pages, or a chapter
     * would be quoted one way in the contents and another at its head. */
    var paths = [];
    book.manifest.forEach(function (item) {
      if (/html|dtbncx/i.test(item.mediaType) && book.entries.has(item.path)) paths.push(item.path);
    });
    for (var i = 0; i < paths.length; i++) {
      var entry = book.entries.get(paths[i]);
      var text = await Z.loadText(entry);
      /* Same repair as everywhere else: a chapter the converter could not
       * parse must not take the export down with it. */
      var parsed = P.parseContentDocument(text, paths[i]), doc = parsed.doc;
      var n = App.punct.convertDocument(doc, App.punct.createState());
      if (!n) continue;
      if (undo) undo.set(entry, text);
      entry.text = App.convert.serialize(doc, text, parsed.recovered);
      changed += n;
    }
    return changed;
  }

  async function buildFile(book, options, onProgress) {
    options = options || {};
    var summary = { overrides: 0, punctuation: 0, fontsStripped: [], fontReport: [] };

    if (options.overrides) {
      summary.overrides = await applyOverrides(book, options.overrides);
    }
    var undo = new Map();
    try {
      if (options.punctuation) summary.punctuation = await applyPunctuation(book, undo);
      return await assemble(book, options, summary, onProgress);
    } finally {
      undo.forEach(function (text, entry) { entry.text = text; });
    }
  }

  async function assemble(book, options, summary, onProgress) {
    /* Only an EPUB carries the book's own fonts, so only an EPUB cares whether
       they can still render the converted text. */
    summary.format = options.format || 'epub';
    if (summary.format !== 'epub') {
      summary.blob = await App.formats.build(book, summary.format);
      return summary;
    }

    if (options.handleFonts !== false) {
      summary.fontReport = await App.fonts.analyze(book, { threshold: options.fontThreshold });
      summary.fontsStripped = await App.fonts.stripInsufficient(book, summary.fontReport);
    }

    summary.blob = await Z.write(book.entries, onProgress);
    return summary;
  }

  function filenameFor(book, format) {
    var base = (book.metadata.title || 'converted').replace(/[\\/:*?"<>|]/g, '').trim() || 'converted';
    var spec = App.formats.FORMATS[format || 'epub'];
    return base + '.' + (spec ? spec.extension : 'epub');
  }

  /* At file:// the File System Access API is unavailable -- it requires a
   * secure context -- so this is a plain download in every case. */
  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
  }

  App.export = {
    buildFile: buildFile,
    applyOverrides: applyOverrides,
    applyPunctuation: applyPunctuation,
    filenameFor: filenameFor,
    download: download
  };
})(window.App = window.App || {});
