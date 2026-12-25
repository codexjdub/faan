/* A book's notes: which of its links is the number of one, and what the note
 * says, so that it can be read without leaving the page. */
(function (App) {
  'use strict';

  /* The number of a note, and not some other link: [1], ①, 注3 or *, or whatever
   * the book has raised above the line or says is one. */
  var NUMBER = /^(?:[\[［(（〔【]\s*(?:\d+|[*＊†‡]+|[注註]\s*\d*)\s*[\]］)）〕】]|[①-⑳]|[*＊†‡※]+|[注註]\s*\d*)$/;
  function isNote(a) {
    var text = a.textContent.trim(), raised = a.querySelector('sup');
    return NUMBER.test(text) || !!a.closest('sup') ||
           !!raised && raised.textContent.trim() === text ||
           /\bnoteref\b/.test(a.getAttribute('epub:type') + ' ' + a.getAttribute('role'));
  }

  var BLOCKS = 'p, li, dd, dt, aside, div, section, blockquote, td, th, figure, pre, ' +
               'h1, h2, h3, h4, h5, h6, body';
  var LONGEST = 2000;       // characters; past this it is a chapter and not a note

  /* Whether nothing is written in `box` ahead of `el`. */
  function opens(el, box) {
    var ahead = el.ownerDocument.createRange();
    ahead.setStart(box, 0);
    ahead.setEndBefore(el);
    return !ahead.toString().trim();
  }

  /* Whether `el` begins the way a note does, with its number or the way back. */
  var NUMBERED = /^\s*(?:[\[［(（〔【]\s*(?:\d+|[*＊†‡]+|[注註]\s*\d*)\s*[\]］)）〕】]|[①-⑳]|[*＊†‡※]|[注註]\s*\d|\d+\s*[.．、:：\s])/;
  function isBody(el) {
    var link = el.querySelector('a[href*="#"]');
    return NUMBERED.test(el.textContent) || !!link && opens(link, el);
  }
  function bodies(box) {
    return Array.prototype.filter.call(box.querySelectorAll('p, li, dd, div'), function (el) {
      return isBody(el) && !el.querySelector('p, li, dd, div');
    }).length;
  }

  /* What the note is written in: the whole of its list item, or else its
   * paragraph. Null where that is not plain, which is the better answer when it
   * would be only part of the note: a heading, the text itself, or a paragraph
   * with another like it straight after that is not a note of its own. */
  function boxOf(target) {
    var item = target.closest('li, dd, aside');
    if (item && (item === target || opens(target, item)) && bodies(item) < 2) return item;
    var box = target.closest(BLOCKS);
    if (!box || /^(h[1-6]|body|td|th)$/.test(box.localName)) return null;
    if (box !== target && !opens(target, box)) return null;
    if (bodies(box) > 1) return null;
    var after = box.nextElementSibling;
    if (after && after.localName === box.localName && after.className === box.className &&
        !isBody(after)) return null;
    return box;
  }

  var KEPT = /^(em|i|strong|b|sup|sub|ruby|rt|rp)$/;
  var SOLID = /^(p|div|li|ul|ol|dl|dd|dt|section|aside|blockquote|pre)$/;

  /* The words, in paragraphs, with their emphasis and none of the book's own
   * classes, which would meet the app's outside the page. */
  function pour(from) {
    var out = document.createDocumentFragment(), p = null;
    (function walk(node, into) {
      for (var n = node.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3 || n.nodeType === 4) {
          if (!into && !p && !n.nodeValue.trim()) continue;
          if (!into && !p) p = out.appendChild(document.createElement('p'));
          (into || p).appendChild(document.createTextNode(n.nodeValue));
        } else if (n.nodeType === 1) {
          var name = n.localName;
          if (SOLID.test(name) && !into) { p = null; walk(n, null); p = null; }
          else if (name === 'br' ? p : KEPT.test(name)) {
            if (!p) p = out.appendChild(document.createElement('p'));
            walk(n, (into || p).appendChild(document.createElement(name)));
          } else walk(n, into);
        }
      }
    })(from, null);
    return out;
  }

  /* Take the first `n` characters off. */
  function cut(root, n) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (n > 0 && walker.nextNode()) {
      var text = walker.currentNode, take = Math.min(n, text.nodeValue.length);
      text.nodeValue = text.nodeValue.slice(take);
      n -= take;
    }
  }

  var WAY_BACK = /^[\s↩↵⤴⮐↑^←⏎\ufe0e\ufe0f]*$/;
  /* What stands in front of a note once its number has gone, or in place of it. */
  function numberAhead(text, label) {
    var bare = label.replace(/[\[\]［］()（）〔〕【】注註\s]/g, '')
                    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var m = bare && (
      new RegExp('^\\s*[\\[［(（〔【]\\s*[注註]?\\s*' + bare + '\\s*[\\]］)）〕】]\\s*[.．、:：]?\\s*').exec(text) ||
      new RegExp('^\\s*[注註]?\\s*' + bare + (/\d$/.test(bare) ? '\\s*(?:[.．、:：]|\\s)\\s*' : '\\s*')).exec(text));
    return (m || /^\s*[.．、:：]?\s*/.exec(text))[0].length;
  }

  /* The note that `link` is the number of, given what it points at: its number
   * and its words. Null for anything that is not plainly a whole note, and the
   * link is then followed like any other. */
  function read(link, target) {
    /* A number that opens its own paragraph is the note's, and leads back. */
    var here = link.closest(BLOCKS);
    if (here && opens(link, here)) return null;
    var box = boxOf(target);
    if (!box || box.contains(link)) return null;

    var copy = box.cloneNode(true);
    Array.prototype.forEach.call(copy.querySelectorAll('a[href]'), function (a) {
      if (WAY_BACK.test(a.textContent) || isNote(a) && opens(a, copy)) a.remove();
    });
    /* These would be missing from the words. */
    if (copy.querySelector('img, svg, image, table, math, audio, video, h1, h2, h3, h4, h5, h6')) return null;

    var label = link.textContent.trim();
    if (!NUMBER.test(label) && label.length > 3) label = '';
    var body = pour(copy);
    cut(body, numberAhead(body.textContent, label));
    var length = body.textContent.trim().length;
    if (!length || length > LONGEST) return null;
    return { label: label.replace(/[注註]\s*/, '').replace(/^[\[［(（〔【]\s*[\]］)）〕】]$/, ''), body: body };
  }

  App.reader = App.reader || {};
  App.reader.isNote = isNote;
  App.reader.readNote = read;
})(window.App = window.App || {});
