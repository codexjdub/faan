/* Quotation marks.
 *
 * Mainland typesetting uses “ ” for speech; Taiwan and Hong Kong convention is
 * 「 」 with 『 』 nested inside. The reader shows them that way and the export
 * writes them that way, from one switch in the reading settings. Books that
 * are not Chinese are left alone, which is the caller's to check.
 */
(function (App) {
  'use strict';

  var MAP = { '“': '「', '”': '」', '‘': '『', '’': '』' };
  var WORD = /[A-Za-z0-9\u00c0-\u024f]/;

  function createState() { return { open: 0, prev: '' }; }

  /* By kind, not by depth. A speech that runs over several paragraphs opens
     each one and closes only the last, and counting depth turned every other
     paragraph of it inside out.

     ’ is also the apostrophe. It closes only when a ‘ is open, and never
     between two letters. */
  function convertText(text, state) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      var before = i ? text.charAt(i - 1) : state.prev;
      if (ch === '’' && (!state.open ||
          (WORD.test(before) && WORD.test(text.charAt(i + 1))))) { out += ch; continue; }
      if (ch === '‘') state.open++;
      if (ch === '’') state.open--;
      out += MAP[ch] || ch;
    }
    if (text) state.prev = text.charAt(text.length - 1);
    return out;
  }

  /* Applied to an already-converted document. Quote characters are one-to-one
   * replacements, so text-node lengths are unchanged and any ambiguity
   * annotations recorded earlier stay correctly aligned. */
  function convertDocument(doc, state) {
    var walker = doc.createTreeWalker(doc.documentElement, NodeFilter.SHOW_TEXT, null, false);
    var changed = 0;
    var node;
    while ((node = walker.nextNode())) {
      for (var el = node.parentNode; el && el.nodeType === 1; el = el.parentNode) {
        if (App.convert.SKIP_TAGS[el.localName]) { node = null; break; }
      }
      if (!node) continue;
      var out = convertText(node.nodeValue, state);
      if (out !== node.nodeValue) { node.nodeValue = out; changed++; }
    }
    return changed;
  }

  App.punct = {
    createState: createState,
    convertText: convertText,
    convertDocument: convertDocument
  };
})(window.App = window.App || {});
