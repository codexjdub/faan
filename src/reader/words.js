/* The words a bookmark is on: naming them, so that they are found again in any
 * type, any width and either script, and lighting them up.
 *
 * Named by the blocks of the chapter they begin and end in, as places are, and
 * how many characters into each:
 *
 *   { index, words: { from, of, last, to, lastOf } }
 *
 * `of` is how long the block was. Conversion now and then takes one character
 * more or less to say a thing, and then the place is found by its share. */
(function (App) {
  'use strict';

  function lengthOf(block) { return block.textContent.length; }
  function scaled(at, of, now) { return of === now || !of ? Math.min(at, now) : Math.round(at * now / of); }

  function textIn(block) {
    return document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  }

  /* The text a character count comes to. At the seam of two pieces the end of
   * something is in the first, and the beginning in the second. */
  function pointAt(block, count, ending) {
    var walker = textIn(block), node, last = null;
    while ((node = walker.nextNode())) {
      if (ending ? count <= node.length : count < node.length) return { node: node, at: count };
      count -= node.length;
      last = node;
    }
    return last && { node: last, at: last.length };
  }

  /* As they are on the page now, or null if there is no such place in it. */
  function rangeOf(index, words, blocks) {
    var first = blocks[index], last = words && blocks[words.last];
    if (!first || !last) return null;
    var from = pointAt(first, scaled(words.from, words.of, lengthOf(first)), false);
    var to = pointAt(last, scaled(words.to, words.lastOf, lengthOf(last)), true);
    if (!from || !to) return null;
    var range = document.createRange();
    range.setStart(from.node, from.at);
    range.setEnd(to.node, to.at);
    return range.collapsed ? null : range;
  }

  /* The other way, without the empty space at either end. */
  function nameOf(range, blocks) {
    var held = [];
    for (var i = 0; i < blocks.length; i++) if (range.intersectsNode(blocks[i])) held.push(i);
    if (!held.length) return null;
    var index = held[0], last = held[held.length - 1];
    function before(block, node, at) {
      if (!block.contains(node)) return null;
      var part = document.createRange();
      part.setStart(block, 0);
      part.setEnd(node, at);
      return part.toString().length;
    }
    var from = before(blocks[index], range.startContainer, range.startOffset) || 0;
    var to = before(blocks[last], range.endContainer, range.endOffset);
    if (to === null) to = lengthOf(blocks[last]);
    var text = blocks[index].textContent;
    while (index <= last && (from >= text.length || /\s/.test(text.charAt(from)))) {
      if (from < text.length) { from++; continue; }
      from = 0;
      text = ++index <= last ? blocks[index].textContent : '';
    }
    text = blocks[last].textContent;
    while (last >= index && (to <= 0 || /\s/.test(text.charAt(to - 1)))) {
      if (to > 0) { to--; continue; }
      text = --last >= index ? blocks[last].textContent : '';
      to = text.length;
    }
    if (index > last || index === last && from >= to) return null;
    return { index: index, words: { from: from, of: lengthOf(blocks[index]),
                                    last: last, to: to, lastOf: lengthOf(blocks[last]) } };
  }

  /* What the reader has selected in a shadow tree. Safari calls that selection
   * empty unless it is asked for by the tree, and has asked for the tree in two
   * ways; Chrome keeps one of its own for it. */
  function selectedIn(shadow) {
    var all = window.getSelection(), range = null;
    if (!all || !String(all).trim()) return null;
    try {
      if (shadow.getSelection) {
        var own = shadow.getSelection();
        range = own && own.rangeCount ? own.getRangeAt(0) : null;
      } else if (all.getComposedRanges) {
        range = all.getComposedRanges({ shadowRoots: [shadow] })[0];
        if (!range || !shadow.contains(range.startContainer)) range = all.getComposedRanges(shadow)[0];
      } else {
        range = all.getRangeAt(0);
      }
      if (!range || !shadow.contains(range.startContainer) || !shadow.contains(range.endContainer)) return null;
      var copy = document.createRange();
      copy.setStart(range.startContainer, range.startOffset);
      copy.setEnd(range.endContainer, range.endOffset);
      return copy;
    } catch (e) { return null; }
  }

  /* The first whole line of text in `box`; in pages, of the page that is it. Not
   * the last few characters of a paragraph, which say nothing in a list. */
  var STUB = 8;
  function firstLine(blocks, box, paged) {
    function gone(rect) { return paged ? rect.right < box.left + 1 : rect.bottom < box.top; }
    function whole(rect) {
      return paged ? rect.left >= box.left - 1 && rect.right <= box.right + 1
                   : rect.top >= box.top && rect.bottom <= box.bottom;
    }
    var part = document.createRange(), stub = null;       // for want of anything better
    for (var i = 0; i < blocks.length; i++) {
      var rects = blocks[i].getClientRects();
      if (!rects.length || gone(rects[rects.length - 1])) continue;
      var walker = textIn(blocks[i]), node, passed = 0, line = null, end = 0;
      while ((node = walker.nextNode())) {
        var text = node.data, start = passed;
        passed += text.length;
        /* What is written small over the characters is no line of its own. */
        if (!text.trim() || node.parentNode.closest('rt, rp')) continue;
        part.selectNodeContents(node);
        rects = part.getClientRects();
        if (!rects.length || gone(rects[rects.length - 1])) continue;
        for (var c = 0; c < text.length; c++) {
          if (/\s/.test(text.charAt(c))) continue;
          var wide = text.codePointAt(c) > 0xffff ? 2 : 1;
          part.setStart(node, c);
          part.setEnd(node, Math.min(text.length, c + wide));
          var rect = part.getClientRects()[0];
          c += wide - 1;
          if (!rect || !rect.height) continue;
          var middle = rect.top + rect.height / 2;
          if (!line) {
            if (whole(rect)) line = { from: start + c + 1 - wide, middle: middle, high: rect.height, left: rect.left };
            else if (!paged && rect.top > box.bottom || paged && rect.left > box.right) return stub;
          } else if (Math.abs(middle - line.middle) > line.high * .6 || rect.left < line.left - 1) {
            return named(i, line.from, end);
          }
          if (line) end = start + c + 1;
        }
      }
      if (!line) continue;
      if (!stub && end - line.from < STUB && blocks[i].textContent.slice(0, line.from).trim()) {
        stub = named(i, line.from, end);
        continue;
      }
      return named(i, line.from, end);
    }
    return stub;
    function named(i, from, to) {
      var of = lengthOf(blocks[i]);
      return { index: i, words: { from: from, of: of, last: i, to: to, lastOf: of } };
    }
  }

  /* For a place kept before there were words to one: the clause it is in, and
   * as much of the text from there as a list shows. */
  var LABEL = 20, STOP = /[\s。！？；，、：.!?;,:」』”’]/;
  function wordsAt(index, fraction, blocks) {
    var text = blocks[index].textContent, of = text.length;
    if (!text.trim()) return null;
    var at = Math.min(of - 1, Math.floor((fraction || 0) * of)), from = at;
    while (from > 0 && at - from < LABEL && !STOP.test(text.charAt(from - 1))) from--;
    if (at - from === LABEL) from = at;
    while (from < of && STOP.test(text.charAt(from))) from++;
    if (from === of) from = text.search(/\S/);
    var to = Math.min(of, from + LABEL);
    while (to < of && /\w/.test(text.charAt(to - 1)) && /\w/.test(text.charAt(to))) to++;
    while (/\s/.test(text.charAt(to - 1))) to--;
    return { from: from, of: of, last: index, to: to, lastOf: of };
  }

  /* For the list. */
  function labelOf(text) {
    var chars = Array.from(text.replace(/\s+/g, ' ').trim());
    return chars.length > LABEL ? chars.slice(0, LABEL).join('') + '…' : chars.join('');
  }

  /* Nothing is put in the text to light it: it would come between the
   * characters, and a page must not move for being marked. The colour is in the
   * reader's own styles. A browser too old for this shows the leaf alone. */
  var LIT = 'tc-kept', lit = null;
  function light(ranges) {
    if (!window.CSS || !CSS.highlights || !window.Highlight) return null;
    lit = new Highlight();
    ranges.forEach(function (range) { lit.add(range); });
    CSS.highlights.set(LIT, lit);
    return lit;
  }
  function putOut(mine) {
    if (mine && mine === lit) CSS.highlights.delete(LIT);
  }

  App.reader = App.reader || {};
  App.reader.words = {
    LIT: LIT, rangeOf: rangeOf, nameOf: nameOf, selectedIn: selectedIn, firstLine: firstLine,
    wordsAt: wordsAt, labelOf: labelOf, light: light, putOut: putOut
  };
})(window.App = window.App || {});
