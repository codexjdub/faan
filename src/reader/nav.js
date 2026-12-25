/* Reader engine: spine state, shadow-root mounting, link interception,
 * reading-position memory, and the tap-to-flip override model. */
(function (App) {
  'use strict';

  var Z = App.zip, W = App.reader.words;

  var BASE_CSS =
    ':host { display: block; background: transparent; }\n' +
    ':host, :host * { color: var(--fg, inherit) !important; ' +
    'background-color: transparent !important; }\n' +
    'img, svg, image { max-width: 100%; height: auto; }\n' +
    /* A link keeps the ink of the text and has its line in the theme's second
     * colour, where the book gives it a line at all: a heading that leads back
     * to the contents is not to grow one. A note's number is that colour
     * itself, and needs no line. It is a little nearer the text's than --accent
     * is, or under 封面 it would be hard to read over a white cover. */
    ':host a[href] { text-decoration-color: var(--accent); ' +
    'text-decoration-thickness: 1px; text-underline-offset: 4px; }\n' +
    ':host a[data-note], :host a[data-note] * { text-decoration: none !important; ' +
    'color: color-mix(in srgb, var(--accent) 80%, var(--fg)) !important; }\n' +
    /* The book's own lines, which it chose for white paper: black ones went
     * missing on a dark page, and a plain rule was the brightest thing there. */
    ':host, :host *:not(.amb-mark) { ' +
    'border-color: color-mix(in srgb, var(--fg) 38%, transparent) !important; }\n' +
    'hr { border: 0 solid; border-top-width: 1px; }\n' +
    /* A web address, or a line of code, is longer than a phone is wide. In pages
     * the rest of it was out of reach, and scrolling it took the whole page off
     * sideways. Not `anywhere`, which lets a table break every word it has. */
    ':host { overflow-wrap: break-word; }\n' +
    ':host pre, :host pre * { white-space: pre-wrap !important; }\n' +
    '::highlight(' + W.LIT + ') { background-color: var(--lit); }\n' +
    '.amb-mark { border-bottom: 1px dotted currentColor; cursor: pointer; opacity: .95; }\n' +
    '.amb-mark:hover { background-color: rgba(127,127,127,.25) !important; }\n' +
    '.amb-mark[data-overridden="1"] { border-bottom-style: solid; }\n';

  /* Reader-mode font override. The book's own embedded faces are usually
   * subset to the simplified glyphs it originally used, so after conversion
   * they cannot render half the text. In the reader we control the rendering
   * and simply do not use them; the export path strips them instead. */
  function fontCss(family, scale, lineHeight) {
    return ':host, :host * { font-family: ' + family + ' !important; }\n' +
           ':host { font-size: ' + scale + 'em !important; line-height: ' + lineHeight + ' !important; }\n';
  }

  /* Overriding the publisher, which is what an alignment control is for --
   * every reader that offers one does exactly this. Restricted to <p> so a
   * centred title or a right-aligned attribution is left as the book set it. */
  function alignCss(align) {
    if (align !== 'left' && align !== 'justify') return '';
    return ':host p { text-align: ' + align + ' !important; }\n';
  }

  /* How WIDE the column is, and what it looks like, is the book's business to
   * work within. WHERE it sits on screen is the reader's.
   *
   * The book's own `body` rule is scoped to :host and appended after this one,
   * so a plain `margin: 0 auto` loses to any book that zeroes its body margins
   * -- and plenty do. This sample book's cover does exactly that, and sat
   * against the left edge of the window while every text chapter was centred.
   *
   * Only the two horizontal margins are forced. Top and bottom stay the book's,
   * along with everything else; the width is already capped by max-width, so a
   * book cannot bleed to the edges either way and nothing it might legitimately
   * want is taken from it. */
  function modeCss(measure) {
    return ':host { writing-mode: horizontal-tb !important; height: auto !important; ' +
           'width: auto !important; position: static !important; float: none !important; ' +
           'overflow: visible !important; ' +
           'max-width: ' + measure + 'em; margin: 0 auto; padding: 1em; }\n' +
           ':host { margin-left: auto !important; margin-right: auto !important; }\n';
  }

  /* The foot of the book, after the last of its text: room for a seal and the
   * day under it. The room is there from the start, or stamping the page would
   * move it. An id, and `all`, because the book's own styles reach in here; the
   * three that are !important answer the reader's own rules, at the top. */
  var END_CSS =
    '#tc-end { all: initial; display: flex; flex-direction: column; align-items: center; ' +
    'box-sizing: border-box; height: 132px; padding-top: 44px; clear: both; ' +
    'break-inside: avoid; -webkit-user-select: none; user-select: none; }\n' +
    '#tc-end.apart { justify-content: center; padding: 0; }\n' +
    '#tc-end b { all: initial; flex: none; display: flex; align-items: center; ' +
    'justify-content: center; width: 30px; height: 54px; writing-mode: vertical-rl; ' +
    'border-radius: 4px; background-color: #b23a2c !important; color: #fbeee4 !important; ' +
    'box-shadow: inset 0 0 0 1px rgba(251, 238, 228, .35); font-size: 19px; font-weight: 600; ' +
    'line-height: 1; font-family: "Songti TC", "Noto Serif CJK TC", "PMingLiU", serif !important; ' +
    'letter-spacing: 1px; transform: rotate(-3deg); }\n' +
    '#tc-end span { all: initial; margin-top: 14px; font-size: 13px; line-height: 20px; ' +
    'letter-spacing: .08em; opacity: .65; }\n' +
    '#tc-end b.stamped { animation: stamped .28s cubic-bezier(.3, 0, .2, 1); }\n' +
    '@keyframes stamped { from { opacity: 0; transform: rotate(-9deg) scale(1.9); } }\n';

  var PAGE_GAP = 48;          // gutter between one page and the next, in px
  /* The clear space either side of the page, and the same 16px the scrolling
     mode keeps. It has to come from the page being NARROWER than the box it
     sits in rather than from padding on the page: the scroller takes one page
     to be clientWidth plus the gutter, clientWidth counts padding, and columns
     lay out in the content box -- so padding would leave every page after the
     first out by twice this. Narrower plus the auto margins it already has
     puts the space outside the page, where the desktop has always had it. */
  var PAGE_SIDE = 16;

  /* Paged layout.
   *
   * The text flows into CSS columns exactly one page wide, so turning a page is
   * a horizontal scroll of one column plus its gutter. There is no declarative
   * way to say "one column exactly this wide", so the geometry is computed in
   * pixels here and recomputed on every render -- which is what makes a resize
   * or a font-size change re-paginate rather than smear.
   *
   * The frame is !important because the book's own `body` rule is scoped to
   * :host and lands after this one. That is not hypothetical: this book's cover
   * sets `body { margin: 0; padding: 0 }`, which in scroll mode merely pushes
   * the cover to the left edge and here would take the page geometry apart.
   *
   * Horizontal padding is zero on purpose: with none, the border box and the
   * content box are the same width, so the column pitch is exactly
   * clientWidth -- one number, read the same way by the CSS and by the
   * scroller. The gutter provides the breathing room instead.
   *
   * Vertically it is a share of the window. A fixed 48px looked bounded while
   * two bars framed the page and full-height the moment they went: on an 800px
   * window the text ran to 48px off the bottom edge with 336px of empty space
   * either side of it. The bars lie over the page now and take nothing from
   * it, so the page keeps its own margin whether they are out or not.
   *
   * `isolation` is for Safari, which otherwise leaves out of every page but the
   * first whatever has a layer of its own: anything see-through, tilted or
   * positioned. That was the seal, and every character marked for checking.
   */
  function pagedCss(mount, scale, measure, flat) {
    var parent = mount.parentNode;
    var around = window.getComputedStyle(parent);
    var base = parseFloat(around.fontSize) || 16;
    /* Less the strip the caller keeps beside the page: clientWidth counts it. */
    var avail = (parent.clientWidth || 600) -
                (parseFloat(around.paddingLeft) || 0) - (parseFloat(around.paddingRight) || 0);
    var width = Math.max(240, Math.min(measure * base * scale, avail - PAGE_SIDE * 2));
    var col = Math.max(160, width - PAGE_GAP);
    /* The band the page keeps clear of each edge of the screen, less whatever
       already stands between the two. `flat` replaces the whole calculation:
       the caller asks for it below the breakpoint, where there is no height to
       spare. */
    var padTop, padBottom;
    if (flat) {
      padTop = padBottom = flat;
    } else {
      var band = (window.innerHeight || 800) * 0.15;
      var box = parent.getBoundingClientRect();
      var above = Math.max(0, box.top);
      var below = Math.max(0, (window.innerHeight || 800) - box.bottom);
      padTop = Math.max(PAGE_GAP, Math.round(band - above));
      padBottom = Math.max(PAGE_GAP, Math.round(band - below));
    }
    return ':host { box-sizing: border-box !important; writing-mode: horizontal-tb !important; ' +
           'position: static !important; float: none !important; ' +
           'width: ' + Math.round(width) + 'px !important; margin: 0 auto !important; ' +
           'height: 100% !important; overflow: hidden !important; ' +
           'padding: ' + padTop + 'px 0 ' + padBottom + 'px !important; ' +
           'column-width: ' + Math.round(col) + 'px !important; column-count: auto !important; ' +
           'column-gap: ' + PAGE_GAP + 'px !important; column-fill: auto !important; ' +
           'isolation: isolate !important; }\n' +
           /* A figure taller than the page would otherwise open a column
              nothing can scroll to the bottom of. */
           ':host img, :host svg { max-height: 88%; }\n' +
           ':host [data-turn] { break-before: column !important; }\n';
  }

  function hashKey(book) {
    /* Content identity when we have it. The metadata seed is only a fallback
     * for books assembled without going through parse.load, and carries the
     * collision risk that motivated contentId in the first place. */
    if (book.contentId) return 'epub-tc:' + book.contentId;
    var seed = (book.metadata.identifier || book.metadata.title || 'book') + ':' + book.entries.size;
    var h = 5381;
    for (var i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) | 0;
    return 'epub-tc:' + (h >>> 0).toString(36);
  }

  /* localStorage is unreliable at file:// (Safari in particular blocks it),
   * so every access degrades to in-memory state rather than throwing. */
  /* Scrolling into the next chapter. A scroller sitting at its end stops
     emitting scroll events, so the intent to keep going has to be read from
     the input itself: pushing against the edge accumulates, and only a
     deliberate push crosses. A momentum tail decays, which is why a threshold
     beats a timer here -- and why the accumulator is thrown away once the
     pushing stops, so two halves of one flick minutes apart cannot add up. */
  var EDGE_PUSH = 180;      /* px of push against the edge before it gives */
  var EDGE_SWIPE = 60;      /* the same, for a swipe that began at the edge */
  var EDGE_IDLE = 500;      /* ms of quiet that resets the accumulator */
  var EDGE_COOLDOWN = 700;  /* ms after a crossing when nothing else crosses */
  var EDGE_HOLD = 600;      /* ms after a turn by finger when a glide is not followed */

  function createStore(key) {
    var memory = {};
    function read() {
      try {
        var raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) : {};
      } catch (e) { return memory; }
    }
    function write(value) {
      memory = value;
      try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
    }
    return { read: read, write: write };
  }

  /* Typography is about the reader's eyes, not about the book, so it lives in
   * one global record the way the theme and the vim setting already do.
   * Keeping it per book meant every new book reset the font size. */
  var PREFS_KEY = 'epub-tc:reading';

  /* The one object that knows what scrolls.
   *
   * Everything positional reads through it: the reading anchor, the progress
   * figure, the vim motions, the chrome that tucks away. It is an object
   * rather than a handful of helpers so the answer can change -- having the
   * DOCUMENT scroll instead of an inner element is what lets a mobile browser
   * collapse its own chrome, and that swap should be one implementation, not
   * ten call sites.
   *
   * viewportRect is deliberately separate from the element itself. For an
   * element scroller they are the same box; for a document scroller they are
   * not, and reading the element's rect there returns the whole page.
   */
  /* Where a block sits relative to the leading edge, down the page. Shared by
   * both scrolling implementations; the paged one measures across instead, and
   * cannot use a bounding box at all. */
  function verticalMeasure(el, box) {
    var rect = el.getBoundingClientRect();
    if (rect.height <= 0) return null;
    return { size: rect.height, past: box.top - rect.top };
  }

  /* How far to scroll to put a point of a block at the top of the readable
   * area. In one step: aligning the block to the box and then stepping back by
   * the inset came up short at the end of a chapter, where the first
   * half had already run out of page. */
  function pastTop(el, fraction, readable) {
    var rect = el.getBoundingClientRect();
    return rect.top + (fraction || 0) * rect.height - readable;
  }

  /* `inset` is the room kept clear across the top, as it is for the document
   * below: a position is read from the line underneath it and put back there, so
   * a book never reopens with your line hard against the edge. */
  function elementScroller(element, inset) {
    function chrome() { return inset ? inset() : 0; }
    return {
      kind: 'element',
      element: element,
      top: function () { return element.scrollTop; },
      setTop: function (value) { element.scrollTop = value; },
      extent: function () { return element.clientHeight; },
      contentExtent: function () { return element.scrollHeight; },
      /* Or within `short` of it. */
      atEnd: function (short) {
        return element.scrollTop + element.clientHeight >= element.scrollHeight - 2 - (short || 0);
      },
      stretched: function () { return element.scrollTop + element.clientHeight > element.scrollHeight + 1; },
      freeze: function (on) { element.style.overflow = on ? 'hidden' : ''; },
      viewportRect: function () {
        var r = element.getBoundingClientRect(), top = r.top + chrome();
        return { top: top, left: r.left, right: r.right, bottom: r.bottom,
                 width: r.width, height: r.bottom - top };
      },
      scrollBy: function (delta) { element.scrollBy({ top: delta, behavior: 'auto' }); },
      measure: verticalMeasure,
      alignStart: function (el, fraction) {
        element.scrollTop += pastTop(el, fraction, chrome() + element.getBoundingClientRect().top);
      },
      /* A line of the text, `room` below the top of the readable area. */
      bring: function (rect, room) {
        element.scrollTop += rect.top - chrome() - element.getBoundingClientRect().top - room;
      },
      listen: function (fn) { element.addEventListener('scroll', fn, { passive: true }); },
      unlisten: function (fn) { element.removeEventListener('scroll', fn); }
    };
  }

  /* The document as the scroller.
   *
   * Only this makes a mobile browser collapse its own chrome: browsers watch
   * the root scroller, and an inner overflow container is invisible to them.
   *
   * `inset` is the room kept clear across the top. It matters
   * because the anchor is measured from the top of the READABLE area, not the
   * top of the window -- get it wrong and every restored position sits that
   * far under an iPhone's clock. Capture and restore both read it, so they agree.
   */
  function documentScroller(inset) {
    var doc = document.scrollingElement || document.documentElement;
    function top() { return inset ? inset() : 0; }
    return {
      kind: 'document',
      element: doc,
      top: function () { return doc.scrollTop; },
      setTop: function (value) { doc.scrollTop = value; },
      extent: function () { return window.innerHeight - top(); },
      contentExtent: function () { return doc.scrollHeight; },
      atEnd: function (short) {
        return doc.scrollTop + window.innerHeight >= doc.scrollHeight - 2 - (short || 0);
      },
      /* An iPhone pulls the page past its end and lets it spring back, and says
         so: the position is further on than there is page for. */
      stretched: function () { return doc.scrollTop + window.innerHeight > doc.scrollHeight + 1; },
      freeze: function (on) { doc.style.overflow = on ? 'hidden' : ''; },
      /* The visible window, inset by the chrome -- NOT the element's own rect,
       * which for the document is the whole page. */
      viewportRect: function () {
        return {
          top: top(), left: 0,
          right: window.innerWidth, bottom: window.innerHeight,
          width: window.innerWidth, height: window.innerHeight - top()
        };
      },
      /* Here it is real: scrollIntoView aligns to the window, and the readable
       * area starts below the fixed chrome. */
      scrollBy: function (delta) { window.scrollBy({ top: delta, behavior: 'auto' }); },
      measure: verticalMeasure,
      alignStart: function (el, fraction) { doc.scrollTop += pastTop(el, fraction, top()); },
      bring: function (rect, room) { doc.scrollTop += rect.top - top() - room; },
      listen: function (fn) { window.addEventListener('scroll', fn, { passive: true }); },
      unlisten: function (fn) { window.removeEventListener('scroll', fn); }
    };
  }

  /* Pages instead of a scroll.
   *
   * The same interface, reading across instead of down: `top` is the horizontal
   * offset, `extent` is one page, and the content runs sideways. Everything
   * positional assumes the view sits exactly on a column boundary, so every
   * move through here is quantised to whole pages -- land between two and the
   * page shows halves of both.
   */
  function pagedScroller(host) {
    /* The column plus its gutter, and NOT the width asked for in the CSS.
     * Multi-column stretches its columns to fill the box: ask for 560px inside
     * 608 and you get one column of 608, so the distance from one page to the
     * next is the view plus the gutter. Measured on a real chapter, the columns
     * sat at 0, 656, 1312, 1968 in a 608px view -- and the maximum scroll,
     * 1968, is exactly three of those. Using the view width alone put every
     * page after the first out by 48px and left the last one showing halves of
     * two columns. */
    function pitch() { return (host.clientWidth || 1) + PAGE_GAP; }
    function maxLeft() { return Math.max(0, host.scrollWidth - host.clientWidth); }
    /* Floor rather than clamp: the boundary at or below the furthest scroll is
     * always a whole page, where the raw maximum need not be. */
    function lastPage() {
      var p = pitch();
      return Math.floor(maxLeft() / p) * p;
    }
    function snap(value) {
      var p = pitch();
      return Math.max(0, Math.min(lastPage(), Math.round(value / p) * p));
    }
    /* The fraction picks which fragment, so a position captured mid-scroll in a
       long block does not throw the reader back to that block's first page when
       the same anchor is restored here. */
    function fragment(fraction, count) {
      return fraction ? Math.min(count - 1, Math.floor(fraction * count)) : 0;
    }
    var api = {
      kind: 'paged',
      element: host,
      top: function () { return host.scrollLeft; },
      setTop: function (value) { host.scrollLeft = snap(value); },
      extent: pitch,
      /* Read the same way as a vertical scroller's: the furthest the leading
         edge can travel, plus the one page still visible from there. Taken raw,
         scrollWidth counts the view rather than the pitch and the progress
         figure runs past 100% on the last page. */
      contentExtent: function () { return lastPage() + pitch(); },
      viewportRect: function () { return host.getBoundingClientRect(); },
      /* Whole pages, and never none: a vim `j` asks for 64px, which would round
         to no movement at all rather than to the next page. */
      scrollBy: function (delta) {
        if (!delta) return;
        var p = pitch();
        var pages = delta > 0 ? Math.max(1, Math.round(delta / p))
                              : Math.min(-1, Math.round(delta / p));
        host.scrollLeft = snap(snap(host.scrollLeft) + pages * p);
      },
      /* A block straddling a column break has ONE bounding box spanning both
         columns and the gutter -- measured at 1248px across a 600px page -- so
         the fragments have to be read one by one. Each is a page's worth of
         this block, which makes the block's extent its fragment count.
         
         Counted in COLUMNS rather than pixels, because a book is free to indent
         a paragraph: this one indents some by 32px, and measured raw that made
         a block whose page had already been turned look as though it were still
         on screen -- so the anchor named a block two pages back. Rounding to
         the nearest column absorbs any indent smaller than half a page. */
      measure: function (el, box) {
        var rects = el.getClientRects();
        if (!rects.length) return null;
        var offset = Math.round((rects[0].left - box.left) / pitch());
        return { size: rects.length, past: -offset };
      },
      /* Prefer a block that BEGINS on this page. Where a block starts is a
         content point that survives any reflow exactly; a fraction into a block
         that merely REACHES the page has to be requantised against a new
         fragment count, and that requantisation ratchets backwards -- measured
         across five width changes on a real book, it lost two pages and put the
         paragraph being read off screen. Only a page with no block start on it
         at all needs the fraction, and then only until the next one does.
         Returning null hands back to the shared measurement. */
      anchorFor: function (blocks, box) {
        var p = pitch();
        for (var i = 0; i < blocks.length; i++) {
          var rects = blocks[i].getClientRects();
          if (!rects.length) continue;
          var at = Math.round((rects[0].left - box.left) / p);
          if (at === 0) return { index: i, id: blocks[i].id || '', fraction: 0 };
          if (at > 0) break;              // begins later; none begins here
        }
        return null;
      },
      alignStart: function (el, fraction) {
        var rects = el.getClientRects();
        if (!rects.length) return;
        var i = fragment(fraction, rects.length);
        host.scrollLeft = snap(host.scrollLeft + (rects[i].left - api.viewportRect().left));
      },
      /* The page it is on, wherever across it the line begins. */
      bring: function (rect) {
        var p = pitch();
        host.scrollLeft = snap(Math.floor((host.scrollLeft + rect.left - api.viewportRect().left + 1) / p) * p);
      },
      listen: function (fn) { host.addEventListener('scroll', fn, { passive: true }); },
      unlisten: function (fn) { host.removeEventListener('scroll', fn); }
    };
    return api;
  }

  function finishedIn(saved) {
    return saved.finished === true || saved.finished > 0 ? saved.finished : false;
  }

  function create(host, book, opts) {
    opts = opts || {};
    var resources = App.reader.createResourceMap(book);
    var store = createStore(hashKey(book));
    var prefs = createStore(PREFS_KEY);
    var saved = store.read();
    /* Falls back to whatever this book had stored, so a reader who already set
     * a size keeps it the first time they open a book after this change. */
    var savedPrefs = prefs.read();
    function pref(name, fallback) {
      return savedPrefs[name] !== undefined ? savedPrefs[name]
           : saved[name] !== undefined ? saved[name] : fallback;
    }

    /* The language BEFORE conversion: an English book is still English, and
     * conversion retags Chinese ones to the preset's tag anyway. */
    function bookLanguage() {
      var meta = book.metadata || {};
      return (meta.original && meta.original.language) || meta.language;
    }

    /* The language of the text actually on screen, which is not the same thing:
     * conversion retags the metadata to the preset, so `language` is the
     * converted tag and `original.language` the one it came in with.
     *
     * It has to be said on the host, because renderChapter hands back only the
     * book's <body> and the shadow tree inherits from <html> -- which carries
     * the READER's interface language. Offering the interface in English
     * therefore put zh-HK prose under lang="en", and Han glyphs are chosen by
     * language: measured on the default typeface, the same characters render
     * differently under en and zh-HK. Naming it here settles the question for
     * both interface languages at once, and more accurately than the blanket
     * zh-Hant the document carried before. */
    function renderedLanguage() {
      var meta = book.metadata || {};
      if (state.source === 'original') {
        return (meta.original && meta.original.language) || meta.language || '';
      }
      return meta.language || (meta.original && meta.original.language) || '';
    }

    /* A comfortable line is not the same NUMBER in both scripts. 38em is about
     * 38 Chinese characters -- inside the 25-40 that CJK typography asks for --
     * and about 81 Latin ones, well past the 45-75 that Latin typography asks
     * for. Measured on a real English book: 38em gave 81 characters to the
     * line, 32em gave 66.
     *
     * Remembered per script for the same reason. Widening the column for a
     * Chinese book says nothing about English ones, and a single shared number
     * is wrong for whichever script it was not chosen for. The Han key keeps the
     * old name, so a width chosen before this split stays with the books it was
     * chosen for. */
    var hanBook = App.readingFonts.isHan(bookLanguage());
    var measureKey = hanBook ? 'measure' : 'measure.latin';

    var state = {
      index: 0,
      fontStyle: App.readingFonts.isValidStyle(pref('fontStyle'))
        ? pref('fontStyle') : App.readingFonts.DEFAULT,
      fontScale: pref('fontScale', 1),
      lineHeight: pref('lineHeight', 1.9),
      /* How wide a line runs, in ems of the reading size -- so it holds its
         character count when the text is enlarged. 38 is about 38 Chinese
         characters, or 70 Latin ones. */
      measure: pref(measureKey, hanBook ? 38 : 32),
      align: pref('align', 'default'),
      quotes: pref('quotes', true) !== false,
      /* Off by default. A full-length book produces thousands of marked
       * characters, and most are readings the converter is not actually in
       * doubt about, so underlining them all obscures the text rather than
       * helping. The toggle turns them on when someone wants to review. */
      showMarks: saved.showMarks === true,
      source: saved.source === 'original' ? 'original' : 'converted',
      /* Applied before the first render rather than toggled after it, so a
         reader who prefers pages does not watch the chapter laid out twice.
         Whether pages are POSSIBLE is the caller's judgement -- it knows the
         width, and a phone has no fixed-height box to break them in. */
      paged: !!opts.paged,
      overrides: saved.overrides || {},
      /* Spots the reader chose, as against the one the reader is at, which is
         `anchor` and moves by itself. Each has the same {index, id, fraction}
         and the words it is on, counted out in the same block, which survive
         everything the text does -- a re-render, the 原文 toggle, an override, a
         change of preset. Conversion rewrites characters, never the block
         structure the anchor names. */
      bookmarks: Array.isArray(saved.bookmarks) ? saved.bookmarks : [],
      /* When it was read to the end. Just `true` for a book finished before the
         day was kept. */
      finished: finishedIn(saved),
      listeners: {}
    };

    var restoreScroll = null;
    /* The last anchor that was worth keeping. Capturing on demand is too late
     * when the breakpoint moves: the stylesheet has already relaid the page,
     * so the outgoing scroller measures a layout that no longer exists and
     * reports the top of the book. */
    var lastAnchor = null;
    var lastGeom = '';
    /* The place last put back on screen: `from` is what was asked for, `at` what
     * the reading box reports now that it is there. In pages they differ,
     * because a page can only be named by what begins on it. */
    var held = null;
    var mount = document.createElement('div');
    mount.className = 'reader-mount';
    host.appendChild(mount);
    var shadow = mount.attachShadow({ mode: 'open' });
    var styleEl = document.createElement('style');
    var content = document.createElement('div');
    shadow.appendChild(styleEl);
    shadow.appendChild(content);
    /* Beside the text and not in it, so it is no part of what a place in the
     * chapter is counted in. */
    var foot = document.createElement('div');
    foot.id = 'tc-end';

    /* The content expands the shadow host and the surrounding container
     * scrolls it. Reading the wrong element silently does nothing -- it is why
     * saved positions were always 0 -- so nothing here names an element
     * directly; it all goes through the scroller. Captured once, so teardown
     * can still detach its listener after the mount is gone. */
    /* Which one is the caller's decision: app.js knows the breakpoint and the
     * height of its own chrome. Defaults to the element, so anything creating
     * a reader without an opinion behaves as it always did. */
    /* The CURRENT choice, not the one made when the reader was built. Leaving
     * paged mode has to come back to whichever scroller the width calls for
     * now, and the breakpoint may well have moved since -- open a book narrow,
     * widen the window, use focus mode, and the old code handed back the phone's
     * document scroller on a desktop layout. */
    var scrollerFactory = opts.scroller || null;
    /* Read at render time rather than stored, so it follows the breakpoint on
       its own: every resize repaginates, and repagination re-renders. */
    var pageMargin = opts.pageMargin || null;
    /* Starting paged means starting on the paged scroller. Setting only the
       state left the reader reading a horizontal layout through a vertical
       scroller, which reports the top of the book and never moves. */
    var scroll = state.paged ? pagedScroller(mount) : baseScroller();

    function scrollPosition() { return scroll.top(); }

    function scrollBy(delta) { scroll.scrollBy(delta); }

    function viewportExtent() { return scroll.extent(); }

    function scrollToStart() { scroll.setTop(0); }

    function scrollToEnd() { scroll.setTop(scroll.contentExtent()); }

    /* Glyph region follows the conversion target, so the rendering does not
     * undo what the conversion just did. */
    function fontStack() {
      var preset = book.report && book.report.preset ? book.report.preset.id : 'hk';
      return App.readingFonts.stackFor(state.fontStyle, preset, bookLanguage());
    }

    /* Reading position as a content anchor rather than a pixel offset.
     *
     * A raw scrollTop is only meaningful for the exact layout that produced
     * it. Changing the font size, line height, typeface, theme or window
     * width -- all of which this reader invites -- reflows the text and leaves
     * that number pointing somewhere else entirely.
     *
     * Instead: remember which block was at the leading edge and how far into
     * it we had read. Both survive reflow.
     */
    /* Which block, and how far into it -- asked of the scroller, because the
     * answer depends on which way the text flows. Down the page it is a matter
     * of heights and one bounding box; across pages it is a matter of column
     * fragments, and a bounding box is actively wrong there. The anchor SHAPE
     * is the same either way, which is what lets a position survive the move
     * between the two. */
    function captureAnchor() {
      /* A destroyed reader must not answer. Its mount is detached, so the
       * scroll container is gone (parentNode is null) and the anchor it would
       * produce gets written over the book's real saved position. */
      if (!mount.isConnected) return null;
      var blocks = blockList;
      if (!blocks.length) return null;
      var containerRect = scroll.viewportRect();
      /* A scroller may know a steadier way to name this position than "how far
         into the block at the leading edge" -- see the paged one. */
      if (scroll.anchorFor) {
        var preferred = scroll.anchorFor(blocks, containerRect);
        if (preferred) return named(preferred);
      }
      for (var i = 0; i < blocks.length; i++) {
        var m = scroll.measure(blocks[i], containerRect);
        if (!m || m.size <= 0) continue;
        if (m.past < m.size) {
          return named({
            index: i,
            id: blocks[i].id || '',
            fraction: Math.max(0, Math.min(1, m.past / m.size))
          });
        }
      }
      return named({ index: blocks.length - 1, id: '', fraction: 1 });
    }

    function restoreAnchor(anchor) {
      if (!anchor || !content.children.length) return false;
      /* To the words of a bookmark, with something of what comes before them if
       * they were picked out, and as the screen was if it was to keep the place. */
      var words = anchor.words && (anchor.index || anchor.words.from) && rangeFor(anchor, anchor.words);
      var line = words && words.getClientRects()[0];
      if (line) {
        scroll.bring(line, anchor.picked ? scroll.extent() / 4 : 0);
        return true;
      }
      /* Nothing of the first block has gone by, so this is the head of the
       * chapter and the space above that block is part of it. Aligning to the
       * block itself cut that space off: every re-render from the top of a
       * chapter moved the text up under the reader, 27px on a desktop. */
      if (anchor.index === 0 && !anchor.fraction) { scrollToStart(); return true; }
      var el = null;
      if (anchor.id) {
        try {
          el = content.querySelector('#' + (window.CSS && CSS.escape
            ? CSS.escape(anchor.id) : anchor.id));
        } catch (e) { el = null; }
      }
      if (!el) el = blockAt(anchor);
      if (!el) return false;

      scroll.alignStart(el, anchor.fraction || 0);
      return true;
    }

    /* What a place in the chapter is counted in: the blocks of the text, from
     * inside the <div>s that some books put round all of it. Where that is not
     * simply what is on the page, an anchor says so (`in`), because places kept
     * before this are counted the other way. */
    var LAYERS = /^(div|section|article|main)$/;
    var SOLID = /^(p|div|section|article|main|h[1-6]|ul|ol|dl|blockquote|table|figure|hr|pre)$/;
    var blockList = [], layered = false;
    function layer(el) {
      if (!LAYERS.test(el.localName)) return false;
      for (var n = el.firstChild, solid = false; n; n = n.nextSibling) {
        if (n.nodeType === 3 && n.nodeValue.trim()) return false;
        if (n.nodeType === 1 && SOLID.test(n.localName)) solid = true;
      }
      return solid;
    }
    function blocksIn(page) {
      var list = [];
      (function walk(root) {
        for (var i = 0; i < root.children.length; i++) {
          if (layer(root.children[i])) walk(root.children[i]); else list.push(root.children[i]);
        }
      })(page);
      return list;
    }
    function countBlocks() {
      blockList = blocksIn(content);
      layered = blockList.length !== content.children.length;
    }
    function blockAt(anchor) {
      return (anchor['in'] || !layered ? blockList : content.children)[anchor.index] || null;
    }
    function named(anchor) { if (layered) anchor['in'] = 1; return anchor; }

    /* The box the columns last broke into. Two numbers and the scroller name
     * are enough to tell "the text has not moved" from "the layout went out
     * from under us", which is the whole question below. */
    function geometry() {
      return mount.clientWidth + 'x' + mount.clientHeight + ':' + scroll.kind;
    }

    /* The position to reflow from when the caller has not named one.
     *
     * Normally a live capture is the better answer: it is current, where
     * lastAnchor can trail a hand-scroll by up to the 400ms settle.
     *
     * It stops being the better answer the moment the reading box changes size,
     * because CSS re-breaks the columns immediately -- before any script gets a
     * turn -- while scrollLeft keeps its old, now meaningless value. Capturing
     * then reads a page that was never on screen. Measured on a real book,
     * resizing the height by 40px and back four times walked the reader from
     * lp36 to lp17: one page lost per cycle, ending at the size it started at.
     * The same happens the other way at the breakpoint, where the stylesheet
     * relays the page and a live capture reports the top of the book.
     *
     * So: trust the live one while the box still measures what it did when the
     * anchor was last settled, and fall back to that settled anchor when it
     * does not.
     *
     * And if the reader is still on the page the last change put them on, then
     * their place is the one they had before it, not the start of this page.
     * Taking the start each time rounded back again on every turn of a phone:
     * measured on a real book, four turns sideways and back lost 1,500
     * characters. */
    function settledAnchor() {
      var at = lastAnchor && geometry() !== lastGeom
        ? lastAnchor : captureAnchor() || lastAnchor;
      return at && held && held.chapter === state.index &&
        held.at.index === at.index && held.at.fraction === at.fraction
        ? held.from : at;
    }

    /* ---- bookmarks ----
     *
     * On words, which are lit up on the page and are what the list says: the
     * ones the reader picked out or, when it is only to keep the place, the
     * first whole line on the screen. `anchor` is the place, as everywhere else,
     * and leads there where no words can be found; a picture has none.
     */
    var lit = [], glow = null;      // the ones in this chapter
    function blocksFor(anchor) {
      return anchor['in'] || !layered ? blockList : Array.from(content.children);
    }
    function rangeFor(anchor, words) { return W.rangeOf(anchor.index, words, blocksFor(anchor)); }
    function lightKept() {
      lit = state.bookmarks.filter(function (kept) {
        return kept.chapter === state.index;
      }).map(function (kept) {
        findWords(kept);
        return { kept: kept, range: rangeFor(kept.anchor, kept.words), block: blockAt(kept.anchor) };
      });
      glow = W.light(lit.map(function (one) { return one.range; }).filter(Boolean));
    }

    /* The blocks of a chapter that need not be the one on screen. The last one
     * read is held on to: bookmarks are gone through in order, several to a
     * chapter. */
    var parsed = { text: null, body: null };
    function blocksOf(kept) {
      var item = allItems()[kept.chapter], entry = item && book.entries.get(item.item.path);
      if (!entry || typeof entry.text !== 'string') return [];
      if (parsed.text !== entry.text) {
        var doc = App.parse.parseContentDocument(entry.text, item.item.path).doc;
        parsed = { text: entry.text, body: App.parse.tags(doc, 'body')[0] };
      }
      return !parsed.body ? [] : kept.anchor['in'] ? blocksIn(parsed.body) : Array.from(parsed.body.children);
    }
    /* One made before v1.36.75 was on a place and no words, and was called by
     * the beginning of the paragraph, which could be a screen further up. */
    function findWords(kept) {
      if (kept.words !== undefined) return;
      var blocks = blocksOf(kept), index = kept.anchor.index;
      if (!blocks[index]) return;
      kept.words = W.wordsAt(index, kept.anchor.fraction, blocks);
      if (kept.words) kept.label = W.labelOf(blocks[index].textContent.slice(kept.words.from));
    }

    function made(at, picked) {
      var words = at.words;
      var anchor = named({ index: at.index, id: (blockList[at.index] || {}).id || '',
                           fraction: words ? words.from / words.of : at.fraction });
      var kept = {
        chapter: state.index,
        /* A spine entry is {idref, item, linear}; the path is the manifest
           item's, which is also what goToPath matches and what the table of
           contents carries, so the list can name the chapter. */
        path: ((allItems()[state.index] || {}).item || {}).path || '',
        anchor: anchor,
        words: words || null,
        /* From what is ON SCREEN, so it is in the script the reader is reading. */
        label: words ? W.labelOf(rangeFor(anchor, words).toString()) : '',
        at: Date.now()
      };
      if (picked) kept.picked = true;
      return kept;
    }

    /* Room that .reader-mount keeps above the text when scrolling. A line that
     * has gone up into it can still be read. */
    var AIR = 12;
    function onScreen(one) {
      var box = scroll.viewportRect(), top = box.top - (state.paged ? 0 : AIR), what = one.range || one.block;
      return !!what && Array.prototype.some.call(what.getClientRects(), function (r) {
        return r.left < box.right - 1 && r.right > box.left + 1 &&
          Math.min(r.bottom, box.bottom) - Math.max(r.top, top) >= Math.min(r.height, box.bottom - top) / 2;
      });
    }

    /* Whether a place inside this document has been reached: on this page or
     * an earlier one, or, scrolling, in the upper third of the view. */
    function reached(id) {
      var node = null;
      try { node = content.querySelector('#' + CSS.escape(id)); } catch (e) { return false; }
      var m = node && scroll.measure(node, scroll.viewportRect());
      return !!m && m.past >= (state.paged ? 0 : -scroll.extent() / 3);
    }

    /* The first one that can be seen lit up, if any. Drives the button's pressed
       state, so it is asked on every scroll. */
    function bookmarkAt() {
      if (!mount.isConnected) return null;
      var here = lit.filter(onScreen)[0];
      return here ? here.kept : null;
    }

    /* In reading order, not the order they were made: the list sits above the
       table of contents and is read the same way. */
    function keep(marks) {
      state.bookmarks = marks.sort(function (a, b) {
        return a.chapter - b.chapter || a.anchor.index - b.anchor.index ||
               ((a.words || {}).from || 0) - ((b.words || {}).from || 0);
      });
      persist();
      lightKept();
      emit('bookmarks', state.bookmarks);
    }

    /* One gesture, both ways: press it where there is no bookmark and one is
       made, press it where there is and it goes. Returns what happened so the
       caller can say so -- the list lives in the contents, which are usually
       shut, and a button that appears to do nothing is worse than no button. */
    function toggleBookmark() {
      var kept = bookmarkAt();
      if (kept) {
        removeBookmark(kept);
        return { added: false, bookmark: kept };
      }
      var box = scroll.viewportRect();
      var line = mount.isConnected && W.firstLine(blockList, {
        top: box.top - (state.paged ? 0 : AIR), bottom: box.bottom, left: box.left, right: box.right
      }, state.paged);
      var at = line || captureAnchor();
      if (!at) return null;
      kept = made(at);
      keep(state.bookmarks.concat([kept]));
      return { added: true, bookmark: kept };
    }

    /* The words the reader has selected, by name, and how far down the screen
     * they go. The selection itself may be gone by the time a finger has reached
     * the button. */
    function picked() {
      var range = mount.isConnected && W.selectedIn(shadow), at = range && W.nameOf(range, blockList);
      return at ? Object.assign(at, { bottom: range.getBoundingClientRect().bottom }) : null;
    }
    function before(a, b, ends) {
      return a.compareBoundaryPoints(ends ? Range.END_TO_END : Range.START_TO_START, b) < 0;
    }
    /* The bookmark they are already in. */
    function keptIn(at) {
      var range = W.rangeOf(at.index, at.words, blockList);
      return range && lit.filter(function (one) {
        return one.kept.picked && one.range && !before(range, one.range) && !before(one.range, range, true);
      }).map(function (one) { return one.kept; })[0] || null;
    }
    /* What is written between two of them, or null where they overlap. */
    function between(a, b) {
      var first = before(b, a) ? b : a, second = first === a ? b : a, gap = document.createRange();
      gap.setStart(first.endContainer, first.endOffset);
      if (gap.comparePoint(second.startContainer, second.startOffset) < 0) return null;
      gap.setEnd(second.startContainer, second.startOffset);
      return gap.toString();
    }
    /* A bookmark on those words; or none, if they are in one already. Words that
     * overlap a bookmark or follow straight on from it are added to it, which is
     * how a passage longer than the screen is marked: no selection can be dragged
     * from one page to the next. A mark that only kept the place gives way. */
    function keepWords(at) {
      var range = W.rangeOf(at.index, at.words, blockList), had = keptIn(at);
      if (!range) return null;
      if (had) {
        removeBookmark(had);
        return { added: false, bookmark: had };
      }
      var others = lit.filter(function (one) { return one.range; }), taken = [];
      for (var i = 0; i < others.length; i++) {
        var gap = between(others[i].range, range), own = others[i].kept.picked;
        if (gap !== null && (!own || /[\p{L}\p{N}]/u.test(gap))) continue;
        if (own && before(others[i].range, range)) {
          range.setStart(others[i].range.startContainer, others[i].range.startOffset);
        }
        if (own && before(range, others[i].range, true)) {
          range.setEnd(others[i].range.endContainer, others[i].range.endOffset);
        }
        taken.push(others[i].kept);
        others.splice(i, 1);
        i = -1;                             // it may reach another now
      }
      var kept = made(W.nameOf(range, blockList), true);
      keep(state.bookmarks.filter(function (b) { return taken.indexOf(b) < 0; }).concat([kept]));
      return { added: true, bookmark: kept };
    }

    function removeBookmark(target) {
      var left = state.bookmarks.filter(function (b) {
        return !(b.chapter === target.chapter && b.at === target.at);
      });
      if (left.length === state.bookmarks.length) return false;
      keep(left);
      return true;
    }

    function goToBookmark(target) {
      return jump(target.chapter, null,
                  Object.assign({}, target.anchor, { words: target.words, picked: target.picked }));
    }

    /* The lines on the page that a mark is on to keep the place, for the leaf
     * beside each. In pages, only those on the one that is showing. */
    function keptLines() {
      var side = (state.paged ? mount : content).getBoundingClientRect().left;
      return lit.filter(function (one) {
        return !one.kept.picked && (one.range || one.block) && (!state.paged || onScreen(one));
      }).map(function (one) {
        var rect = (one.range || one.block).getClientRects()[0];
        return rect && { left: side, middle: rect.top + (one.range ? rect.height / 2 : 16) };
      }).filter(Boolean);
    }

    function emit(name, payload) {
      (state.listeners[name] || []).forEach(function (fn) { fn(payload); });
    }
    function on(name, fn) {
      (state.listeners[name] = state.listeners[name] || []).push(fn);
    }

    /* Merged rather than replaced: the measure is kept per script, so writing
     * the one for this book must not drop the other script's. */
    function persistPrefs() {
      var out = prefs.read() || {};
      out.fontStyle = state.fontStyle;
      out.fontScale = state.fontScale;
      out.lineHeight = state.lineHeight;
      out.align = state.align;
      out.quotes = state.quotes;
      out[measureKey] = state.measure;
      prefs.write(out);
    }

    function persist() {
      persistPrefs();
      /* Only while the layout is the one the text was laid into. The 400ms
         scroll settle can land after a resize has already re-broken the
         columns, and recording a position read from that would poison the very
         anchor settledAnchor() falls back to. show() marks the new box settled
         as soon as it has rendered into it. */
      var here = geometry() === lastGeom ? captureAnchor() : null;
      if (here) lastAnchor = here;
      store.write({
        index: away ? away.index : state.index,
        showMarks: state.showMarks,
        source: glancing ? 'converted' : state.source,
        anchor: away ? away.anchor : lastAnchor,
        overrides: state.overrides,
        bookmarks: state.bookmarks,
        finished: state.finished
      });
    }

    /* How far through the BOOK, not the chapter list.
     *
     * The spine index is a poor proxy: chapters vary by an order of magnitude,
     * so "3 / 42" says nothing about how much is left. Weight each chapter by
     * its character count with tags stripped -- computed once, from text that
     * is already in memory after conversion. */
    var weights = null;
    var totalChars = 0;

    function chapterWeights() {
      if (weights) return weights;
      var items = spineItems();
      weights = [];
      totalChars = 0;
      for (var i = 0; i < items.length; i++) {
        var entry = book.entries.get(items[i].item.path);
        var text = entry && typeof entry.text === 'string' ? entry.text : '';
        var n = text.replace(/<[^>]*>/g, '').replace(/\s+/g, '').length;
        weights.push({ start: totalChars, size: n });
        totalChars += n;
      }
      return weights;
    }

    /* null when the weights are unusable -- an unconverted book has no text in
     * memory to count, and a fabricated percentage would be worse than none. */
    function progress() {
      if (away) return away.progress;
      var w = chapterWeights();
      if (!totalChars) return null;
      var cur = w[state.index] || { start: 0, size: 0 };
      var span = scroll.contentExtent() - scroll.extent();
      var frac = span > 0 ? Math.min(1, Math.max(0, scroll.top() / span)) : 0;
      return Math.min(1, (cur.start + cur.size * frac) / totalChars);
    }

    /* Where in the book a bookmark is, on the same scale. Counted out in the text
     * of its chapter, which is seldom the one on screen. */
    var places = new WeakMap();
    function placeOf(kept) {
      var part = chapterWeights()[kept.chapter];
      if (!totalChars || !part) return null;
      if (!places.has(kept)) {
        findWords(kept);
        var into = kept.words ? kept.words.from / kept.words.of : kept.anchor.fraction || 0;
        var ahead = 0, all = 0;
        blocksOf(kept).forEach(function (block, i) {
          var size = block.textContent.replace(/\s+/g, '').length;
          ahead += i < kept.anchor.index ? size : i === kept.anchor.index ? size * into : 0;
          all += size;
        });
        places.set(kept, (part.start + (all ? part.size * ahead / all : 0)) / totalChars);
      }
      return places.get(kept);
    }

    /* Which page of how many, for the position line. Read off the scroller
       rather than the paged one directly, so it needs nothing the interface
       does not already have: the pitch is one page, the content extent is the
       last page plus the one still visible from it. Null unless paginating,
       because there are no pages to count otherwise. */
    function pagePosition() {
      if (!state.paged) return null;
      var p = scroll.extent();
      if (!p) return null;
      return { page: Math.round(scroll.top() / p) + 1,
               pages: Math.max(1, Math.round(scroll.contentExtent() / p)) };
    }

    function spineItems() {
      return book.spine.items.filter(function (s) { return s.linear !== false; });
    }
    /* And after them what the book keeps out of the reading order, its notes
     * say: a link opens those, and next and previous both lead back. */
    function allItems() {
      return spineItems().concat(book.spine.items.filter(function (s) { return s.linear === false; }));
    }
    var away = null;          // the place left for one of them
    function aside() { return state.index >= spineItems().length; }
    function comeBack() {
      if (trail.length) return back();
      restoreScroll = away && away.anchor;
      return show(away ? away.index : 0);
    }

    /* Overrides recorded in an earlier session (or an earlier chapter) are
     * replayed onto freshly rendered marks. */
    function applyOverrides(root) {
      var marks = root.querySelectorAll('.amb-mark');
      for (var i = 0; i < marks.length; i++) {
        var key = marks[i].getAttribute('data-key');
        var choice = state.overrides[key];
        if (choice && choice !== marks[i].textContent) {
          marks[i].textContent = choice;
          marks[i].setAttribute('data-chosen', choice);
          marks[i].setAttribute('data-overridden', '1');
        }
      }
    }

    function cycleMark(el) {
      /* Array.from, not split(''): some candidate lists contain astral
       * characters -- 岁 offers 歲 嵗 𡻕 -- and splitting by code unit would
       * cycle through half a surrogate pair, writing a lone surrogate into
       * the text, into the saved overrides, and into the exported file. */
      var candidates = Array.from(el.getAttribute('data-candidates') || '');
      if (candidates.length < 2) return;
      var current = el.textContent;
      var next = candidates[(candidates.indexOf(current) + 1) % candidates.length];
      var key = el.getAttribute('data-key');
      state.overrides[key] = next;

      /* Same context, same decision -- everywhere it is currently rendered.
       * Matched in JS rather than with an attribute selector: the key is
       * built from arbitrary book text, which cannot be safely interpolated
       * into a CSS selector. */
      var all = content.querySelectorAll('.amb-mark');
      for (var i = 0; i < all.length; i++) {
        if (all[i].getAttribute('data-key') !== key) continue;
        all[i].textContent = next;
        all[i].setAttribute('data-chosen', next);
        all[i].setAttribute('data-overridden', '1');
      }
      lightKept();
      persist();
      emit('override', { key: key, chosen: next, source: el.getAttribute('data-source') });
    }

    /* The scroll container outlives this reader -- it is the viewer element,
     * reused for every book -- so the listener has to come back off in
     * destroy(). Left attached, each replaced reader keeps persisting against
     * its own store from a detached mount. */
    var scrollTimer = null;
    function onScroll() {
      emit('progress', { fraction: progress() });
      if (scrollTimer) clearTimeout(scrollTimer);
      scrollTimer = setTimeout(persist, 400);
    }
    scroll.listen(onScroll);
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { passive: true });

    shadow.addEventListener('click', function (ev) {
      var path = ev.composedPath ? ev.composedPath() : [ev.target];
      for (var i = 0; i < path.length; i++) {
        var el = path[i];
        if (!el || el.nodeType !== 1) continue;

        if (el.classList && el.classList.contains('amb-mark')) {
          ev.preventDefault();
          cycleMark(el);
          return;
        }

        if (el.localName === 'a' && el.getAttribute('href')) {
          var href = el.getAttribute('href');
          ev.preventDefault();
          if (/^(https?:|mailto:)/i.test(href)) {
            emit('external', { href: href });
          } else {
            var current = allItems()[state.index];
            var target = href.charAt(0) === '#' ? current.item.path
              : Z.resolve(Z.dirname(current.item.path), href);
            if (el.hasAttribute('data-note') && state.listeners.note) {
              /* Nor is this the press outside a window that puts it away. */
              ev.stopPropagation();
              openNote(el, target, Z.fragmentOf(href));
            } else goToPath(target, Z.fragmentOf(href), true);
          }
          return;
        }
      }
    });

    /* A note is read where its number is, and the page stays where it was. The
     * document it is in is drawn as the page would be, so that it says the same
     * as it would there, but is not shown. What is not plainly a note is gone
     * to, like any link. */
    async function openNote(link, path, fragment) {
      var mine = shown, note = null, root = content;
      var item = allItems().filter(function (s) { return s.item.path === path; })[0];
      if (item && fragment) {
        try {
          if (item !== allItems()[state.index]) {
            root = (await draw(item)).body;
            if (state.source === 'converted') applyOverrides(root);
          }
          var target = root.querySelector('#' + CSS.escape(fragment));
          note = target && App.reader.readNote(link, target);
        } catch (e) { /* gone to instead, which says what is wrong with it */ }
      }
      if (!mount.isConnected || mine !== shown) return null;
      if (!note) return goToPath(path, fragment, true);
      note.link = link;
      note.lang = mount.getAttribute('lang') || '';
      note.font = { family: fontStack(), scale: state.fontScale };
      emit('note', note);
      return null;
    }

    function styleFor(chapterCss) {
      return BASE_CSS +
        fontCss(fontStack(), state.fontScale, state.lineHeight) +
        (state.paged ? pagedCss(mount, state.fontScale, state.measure,
                                pageMargin ? pageMargin() : 0)
                     : modeCss(state.measure)) +
        alignCss(state.align) +
        (state.showMarks ? '' : '.amb-mark { border-bottom: none; }\n') +
        END_CSS + chapterCss;
    }

    /* In pages, a heading at the foot of one goes over to the next with what it
     * is the heading of. Safari pays no heed to `break-after`, so the ones that
     * would be left behind are looked for: first to last, because each that
     * moves takes everything after it along. */
    function keepHeadings() {
      if (!state.paged || !content.querySelector('h1, h2, h3, h4, h5, h6')) return;
      var things = [], pitch = scroll.extent();
      var walker = document.createTreeWalker(content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        var n = walker.currentNode;
        if (n.nodeType === 3 ? !n.nodeValue.trim() : !/^(img|svg)$/.test(n.localName)) continue;
        things.push({ node: n, head: (n.nodeType === 3 ? n.parentNode : n).closest('h1, h2, h3, h4, h5, h6') });
      }
      /* The page a thing begins on. Null for what is not drawn. */
      function pageOf(thing) {
        var from = thing.node;
        if (from.nodeType === 3) {
          var at = from.nodeValue.search(/\S/);
          from = document.createRange();
          from.setStart(thing.node, at);
          from.setEnd(thing.node, at + 1);
        }
        var rects = from.getClientRects();
        return rects.length ? Math.floor((rects[0].left + 1 - mount.getBoundingClientRect().left +
                                          mount.scrollLeft) / pitch) : null;
      }
      /* Headings that follow one another are one heading here. */
      for (var i = 0; i < things.length; i++) {
        if (!things[i].head) continue;
        var first = i;
        while (i + 1 < things.length && things[i + 1].head) i++;
        var text = things[i + 1], at = pageOf(things[first]);
        var next = text ? pageOf(text) : null;
        if (at === null || next === null || next <= at) continue;
        things[first].head.setAttribute('data-turn', '');
        /* What it is followed by takes a page of its own, or the book has it
           where it cannot be moved. */
        if (pageOf(text) !== pageOf(things[first])) things[first].head.removeAttribute('data-turn');
      }
    }

    /* Room at the foot of the last chapter. In pages it may not fit under the
     * text, and then it has a page of its own, with the seal in the middle. */
    function layFoot() {
      foot.remove();
      foot.className = foot.style.height = '';
      if (state.index !== spineItems().length - 1) return;
      var wide = mount.scrollWidth;
      drawSeal();
      shadow.appendChild(foot);
      if (!state.paged || mount.scrollWidth <= wide) return;
      foot.className = 'apart';
      foot.style.height = Math.floor(mount.clientHeight * .6) + 'px';
    }

    /* `owed` from when the text runs out to when the seal's place is on screen,
     * which when scrolling is a little later. */
    var owed = false;
    function drawSeal() {
      foot.textContent = '';
      if (!state.finished || owed) return null;
      var seal = document.createElement('b');
      seal.textContent = '讀畢';
      seal.setAttribute('role', 'img');
      seal.setAttribute('aria-label', App.strings.get('shelf.finished'));
      foot.appendChild(seal);
      if (state.finished !== true) {
        var day = document.createElement('span');
        day.textContent = App.strings.day(state.finished);
        foot.appendChild(day);
      }
      return seal;
    }
    function stamp() {
      if (!owed) return null;
      owed = false;
      return drawSeal();
    }
    function setFinished(yes) {
      state.finished = yes ? Date.now() : false;
      owed = !!yes;
      drawSeal();
      persist();
    }

    /* The sizes of its pictures, before a chapter goes on the page: one that
     * arrives afterwards pushes the text along from under the reader. Kept until
     * the text is laid out, and not waited for long. */
    function pictures(body) {
      var all = Array.prototype.slice.call(body.getElementsByTagName('img'))
        .filter(function (i) { return /^blob:/.test(i.getAttribute('src')); });
      if (!all.length) return null;
      return Promise.race([
        Promise.all(all.map(function (i) {
          return new Promise(function (done) {
            var img = new Image();
            img.onload = img.onerror = function () { done(img); };
            img.src = i.getAttribute('src');
          });
        })),
        new Promise(function (r) { setTimeout(r, PICTURE_MS); })
      ]);
    }

    function draw(item) {
      return App.reader.renderChapter(
        book, item.item, resources,
        { showMarks: state.showMarks, overrides: state.overrides,
          stripFontFace: true, source: state.source,
          quotes: hanBook && state.quotes }
      );
    }

    var PICTURE_MS = 400;
    var shown = 0;            // the latest call is the one that is drawn
    async function show(index, fragment) {
      var items = allItems();
      if (!spineItems().length) throw new Error('This book has no readable spine items.');
      var mine = ++shown;
      index = Math.max(0, Math.min(index, items.length - 1));
      if (index >= spineItems().length && !aside()) {
        away = { index: state.index, anchor: captureAnchor() || lastAnchor, progress: progress() };
      }
      state.index = index;
      if (!aside()) away = null;

      var rendered = await draw(items[state.index]);

      /* The reader can be destroyed across that await -- picking another book
       * from the shelf, dropping a file, or changing the preset all do it while
       * a render is in flight, and turning a page or dragging 行寬 starts one
       * readily. Everything below writes into a detached mount, and pagedCss
       * measures its parent, which by then is null: getComputedStyle(null)
       * throws. Same test captureAnchor already uses for the same reason. */
      if (!mount.isConnected || mine !== shown) return null;
      var loading = pictures(rendered.body);
      var loaded = loading && await loading;
      if (!mount.isConnected || mine !== shown) return null;

      var lang = renderedLanguage();
      if (lang) mount.setAttribute('lang', lang);
      else mount.removeAttribute('lang');

      styleEl.textContent = styleFor(rendered.css);
      content.textContent = '';
      var imported = document.importNode(rendered.body, true);
      while (imported.firstChild) content.appendChild(imported.firstChild);
      Array.prototype.forEach.call(content.querySelectorAll('a[href]'), function (a) {
        if (App.reader.isNote(a)) a.setAttribute('data-note', '');
      });
      countBlocks();

      if (state.source === 'converted') applyOverrides(content);
      keepHeadings();
      layFoot();
      lightKept();

      if (fragment) {
        var anchor = content.querySelector('#' + (window.CSS && CSS.escape ? CSS.escape(fragment) : fragment));
        /* A footnote target lands against the edge otherwise, like any anchor.
           One that is not here is the page itself: <body> often has the id. */
        restoreScroll = null;
        if (anchor) scroll.alignStart(anchor, 0); else scrollToStart();
      } else if (restoreScroll) {
        var pending = restoreScroll;
        restoreScroll = null;
        if (!restoreAnchor(pending)) scrollToStart();
        var landed = captureAnchor();
        held = landed && { chapter: state.index, from: pending, at: landed };
      } else {
        scrollToStart();
      }

      /* The text has just been laid into this box, so whatever it measures now
         is the layout the reader is looking at. */
      lastGeom = geometry();
      persist();
      loaded = null;
      emit('chapter', {
        index: away ? away.index : state.index,
        total: spineItems().length,
        path: rendered.path,
        markCount: rendered.markCount,
        progress: progress()
      });
      return rendered;
    }

    /* Following a link inside the text -- a footnote, a cross-reference --
     * used to be one-way: you landed there with nothing to bring you back.
     * The position is captured before the jump, not after. */
    var trail = [];

    function place() { return { index: state.index, anchor: captureAnchor() }; }
    function pushTrail(jumped) {
      trail.push(Object.assign(place(), { jumped: !!jumped }));
      if (trail.length > 50) trail.shift();
      emit('trail', { depth: trail.length });
    }

    /* From the list of contents, which holds the bookmarks too. The way back is
     * to the place that was being read: going on from one chapter to another in
     * the list, to look for something, leaves none of those behind. */
    var landed = null;        // where the last one came down
    var flying = 0;           // which show() it is, until it has
    function samePlace(a, b) {
      return a.index === b.index && !!a.anchor && !!b.anchor && a.anchor.index === b.anchor.index &&
             Math.abs((a.anchor.fraction || 0) - (b.anchor.fraction || 0)) < 0.001;
    }
    async function jump(index, fragment, anchor) {
      navigated();
      var looking = flying && flying === shown || landed && samePlace(landed, place());
      if (!looking) pushTrail(true);
      landed = null;
      restoreScroll = anchor || null;
      var going = show(index, fragment), mine = flying = shown;
      var r = await going;
      if (!r || flying !== mine) return r;
      flying = 0;
      landed = place();
      var last = trail[trail.length - 1];
      if (last && last.jumped && samePlace(last, landed)) {    // to where it began
        trail.pop();
        emit('trail', { depth: trail.length });
      }
      return r;
    }
    /* Reading on from there is staying there. */
    function settle() {
      landed = null;
      var links = trail.filter(function (t) { return !t.jumped; });
      if (links.length === trail.length) return;
      trail = links;
      emit('trail', { depth: trail.length });
    }

    function back() {
      navigated();
      landed = null;
      var previous = trail.pop();
      emit('trail', { depth: trail.length });
      if (!previous) return Promise.resolve(null);
      restoreScroll = previous.anchor;
      return show(previous.index);
    }

    /* `from` is what was followed: true for a link in the text, or 'contents'. */
    function goToPath(path, fragment, from) {
      navigated();
      var items = allItems();
      for (var i = 0; i < items.length; i++) {
        if (items[i].item.path !== path) continue;
        if (from === 'contents') return jump(i, fragment);
        if (from) pushTrail();
        return show(i, fragment);
      }
      /* A TOC entry may point into a document that is not itself a spine
       * item; fall back to staying put rather than throwing. */
      emit('missing', { path: path });
      return Promise.resolve(null);
    }

    function next() {
      navigated();
      if (aside()) return comeBack();
      settle();
      return show(Math.min(state.index + 1, spineItems().length - 1));
    }
    function prev() { navigated(); return aside() ? comeBack() : show(state.index - 1); }
    /* Into the chapter before by its foot, unless something else has been asked
       for since, or this was only the way back from a note. */
    function prevFoot() {
      var from = aside();
      return prev().then(function (r) { if (r && !from) scrollToEnd(); return r; });
    }

    /* Page turns run off the end of a chapter into the next one, so the book
     * reads as one sequence of pages rather than as a stack of chapters. In
     * scroll mode there are no pages, so these stay the chapter controls they
     * have always been and the callers need not know which mode they are in. */
    function atLastPage() {
      return scroll.top() + scroll.extent() >= scroll.contentExtent() - 2;
    }

    /* The two ends of the BOOK -- what the slip's buttons can actually run out
     * of. Paginating, a chapter boundary is not the end of anything, since the
     * buttons carry straight across it; the end is the last page of the last
     * chapter. Scrolling, the chapter index is the whole story, because there
     * the buttons are still the chapter controls. */
    function atBookStart() {
      if (scroll.kind !== 'paged') return state.index === 0;
      return state.index === 0 && scroll.top() <= 2;
    }
    function atBookEnd() {
      var last = spineItems().length - 1;
      if (scroll.kind !== 'paged') return state.index === last;
      return state.index === last && atLastPage();
    }

    /* The foot of THIS chapter, which is where a page-forward key runs out of
       room and has to decide whether to stop dead or carry on. A different
       question from atBookEnd, which asks about the last chapter. */
    function atChapterEnd() {
      /* Not from extent(), which leaves out the room kept clear above the text:
         on a phone the sum came up short by that much, and the foot of a chapter
         was never reached. */
      return scroll.kind === 'paged' ? atLastPage() : scroll.atEnd();
    }

    function atChapterStart() { return scroll.top() <= 2; }

    /* Paginating, nextPage() already carries the reader across a boundary, so
       what follows is the scrolling reader's version of the same thing -- and
       the reason the slip's button had to be pressed at all.

       Backwards lands at the FOOT of the previous chapter, never its head.
       Arriving at the top of a chapter you have just scrolled up into would
       stand you on another edge, one push away from the chapter before it, and
       a reader who overshot once would keep falling. */
    var edgePush = 0, edgeAt = 0, lastCross = 0;

    function pushEdge(delta) {
      if (scroll.kind === 'paged' || !delta) return;
      var now = Date.now();
      if (now - lastCross < EDGE_COOLDOWN) return;
      if (now - edgeAt > EDGE_IDLE) edgePush = 0;
      edgeAt = now;

      var forward = delta > 0;
      if (forward ? !atChapterEnd() : !atChapterStart()) { edgePush = 0; return; }
      if (edgePush !== 0 && (edgePush > 0) !== forward) edgePush = 0;
      edgePush += delta;
      if (Math.abs(edgePush) < EDGE_PUSH) return;

      edgePush = 0;
      if (forward) {
        if (atBookEnd()) return;
        lastCross = now;
        next();
      } else {
        if (atBookStart()) return;
        lastCross = now;
        prevFoot();
      }
    }

    /* Gated on the event landing in the reader: a wheel over the shelf or the
       contents list is not a request to change chapter. Events raised inside
       the shadow tree retarget to the mount, so one test covers both. */
    function inReader(target) {
      return !!target && (target === mount || mount.contains(target));
    }
    function onWheel(ev) {
      if (mount.isConnected && inReader(ev.target)) pushEdge(ev.deltaY);
    }

    /* A finger turns the chapter by letting go, and not before the page has
       come to rest. While it is held, and while it glides or springs back
       afterwards, the page is the phone's to move: a new chapter put under it
       then is carried off, and putting it back on every scroll event, as this
       once did, shook the whole screen until the movement died.

       Forward only. At the foot of a document an upward drag is just a drag,
       and iOS delivers it; at the HEAD, a downward drag is the gesture Safari
       keeps for itself -- pull-to-refresh, and before that re-expanding the
       chrome it hid while you read. overscroll-behavior stops the reload but
       does not hand the gesture back, so going back a chapter this way could
       not be made to work from here. 上一章 is still in the slip, a thumb away.
       A wheel keeps both. */
    var touchY = null, pull = 0;    /* where the finger was; how far past the foot */
    var need = EDGE_PUSH;           /* how far is far enough, for this touch */
    var touches = 0;                /* so that a turn waits for the last of them */
    var waiting = false;            /* a turn is due, once the page is at rest */
    var chosen = '';
    var frozen = null, thaw = null;

    /* Asked for as text: Safari calls a selection inside a shadow tree collapsed
       whatever is in it. */
    function selected() { return String(window.getSelection() || ''); }

    function onTouchStart(ev) {
      touches++;
      unfreeze();
      touchY = ev.touches && ev.touches.length === 1 ? ev.touches[0].clientY : null;
      /* A swipe that begins at the foot can only mean the next chapter, so an
         ordinary one will do. One that arrives there on its way has to go on a
         good deal further, or reading to the end would turn it. */
      need = atChapterEnd() ? EDGE_SWIPE : EDGE_PUSH;
      /* Swiping again because nothing has happened yet is not a change of mind. */
      pull = waiting && inReader(ev.target) ? need : 0;
      waiting = false;
      if (!pull) fadeOut(false);
      chosen = selected();
    }
    function onTouchMove(ev) {
      if (touchY === null || !ev.touches || !ev.touches.length) return;
      if (!mount.isConnected || !inReader(ev.target)) return;
      var y = ev.touches[0].clientY;
      /* Finger travelling up is forward, as it scrolls. Back down takes it back. */
      pull = scroll.kind !== 'paged' && atChapterEnd() ? Math.max(0, pull + touchY - y) : 0;
      touchY = y;
    }
    function onTouchEnd() {
      var far = touchY !== null && pull >= need && !atBookEnd();
      onTouchCancel();
      /* Dragging a selection out is not a swipe; swiping with one made earlier is. */
      var text = far && selected();
      var turning = far && (!text || text === chosen);
      fadeOut(turning);
      if (turning) atRest(turnByTouch);
    }
    /* The phone took the gesture for its own, going to the Home Screen say. */
    function onTouchCancel() { touchY = null; pull = 0; fadeOut(false); }

    /* The answer to letting go, given at once: how long the page then takes to
       come to rest is up to the phone. */
    function fadeOut(on) { mount.classList.toggle('leaving', on); }

    function atRest(then) {
      var touch = touches, from = state.index, was = null, looks = 0;
      waiting = true;
      (function look() {
        if (touch !== touches) return;
        if (!mount.isConnected || state.index !== from || !atChapterEnd()) {
          waiting = false;
          fadeOut(false);
          return;
        }
        var at = scroll.top();
        /* A tenth of a second at the least: the time the text takes to go. */
        if ((++looks > 2 && at === was && !scroll.stretched()) || looks > 16) {
          waiting = false;
          return then();
        }
        was = at;
        setTimeout(look, 50);
      })();
    }

    /* Some phones do not stretch, and go on gliding with nowhere to go. A page
       that cannot scroll is not carried along. */
    function turnByTouch() {
      lastCross = Date.now();
      frozen = scroll;
      frozen.freeze(true);
      thaw = setTimeout(unfreeze, EDGE_HOLD);
      /* Whether or not there was a chapter to be had, or the page stays blank. */
      next().finally(function () { fadeOut(false); });
    }
    function unfreeze() {
      clearTimeout(thaw);
      if (frozen) frozen.freeze(false);
      frozen = null;
    }

    function nextPage() {
      navigated();
      if (scroll.kind !== 'paged') return next();
      if (!atLastPage()) {
        scroll.scrollBy(scroll.extent());
        persist();
        return Promise.resolve(null);
      }
      /* Clamped rather than wrapped: show() clamps the index, so without this
         the last page of the book would re-render the chapter and jump back to
         its first page. */
      if (state.index === spineItems().length - 1) return Promise.resolve(null);
      return next();
    }

    function prevPage() {
      navigated();
      if (scroll.kind !== 'paged') return prev();
      if (scroll.top() > 2) {
        scroll.scrollBy(-scroll.extent());
        persist();
        return Promise.resolve(null);
      }
      if (state.index === 0) return Promise.resolve(null);
      return prevFoot().then(function (r) { if (r) persist(); return r; });
    }

    function baseScroller() {
      return scrollerFactory ? scrollerFactory(mount) : elementScroller(mount.parentNode);
    }

    /* Switching how the text flows is a re-render: the column geometry is
     * written into the chapter's stylesheet. The anchor crosses over because
     * both scrollers speak the same shape. */
    /* `anchor` is for a caller that is about to change the layout around the
     * reader, or has just done so. Capturing here would then measure a page
     * that was never on screen: focus mode used to put two strips back in
     * the flow on its way out, and the columns re-break against the new
     * width and height before this function is ever reached. Same failure the
     * breakpoint swap already guards against, and the same remedy -- take the
     * reading position while it still means something. */
    function setPaged(on, anchor) {
      on = !!on;
      if (on === state.paged) return Promise.resolve(null);
      anchor = anchor || settledAnchor();
      state.paged = on;
      scroll.unlisten(onScroll);
      scroll = on ? pagedScroller(mount) : baseScroller();
      scroll.listen(onScroll);
      restoreScroll = anchor;
      return show(state.index);
    }

    /* Column geometry is in pixels, so a resized window has to re-derive it.
     * Cheap to call when nothing is paginated: it does nothing.
     *
     * Takes an anchor for the same reason setPaged does -- a caller that has
     * just resized the reading box around us has already broken the pages the
     * position was read from. */
    function repaginate(anchor) {
      if (!state.paged) return Promise.resolve(null);
      restoreScroll = anchor || settledAnchor();
      return show(state.index);
    }

    /* Anything that reflows the text re-renders the chapter, so capture the
     * anchor first and put it back afterwards -- otherwise changing the font
     * size would throw the reader back to the top of the chapter.
     *
     * A RUN of adjustments maps from where the run began, not from where the
     * last one landed. In pages the position can only be named to the nearest
     * page, so re-reading it from each freshly broken layout compounds that
     * rounding and walks backwards: measured on a real book, five width changes
     * lost two pages and put the paragraph being read off screen. Mapping every
     * change from the same starting position stops the error accumulating.
     *
     * A run is "changes that keep coming", which is exactly what dragging a
     * slider or holding A+ produces. Pause, or navigate, and the next change
     * reads the position afresh -- by then it is the reader's real place in the
     * book again, not an artefact of the last adjustment.
     *
     * Only pages chain. A scrolled anchor names a block AND a fraction of its
     * height, which survives a reflow intact, so re-reading it costs nothing
     * and cannot drift -- while chaining there WOULD be wrong, because the
     * reader can scroll the text by hand between two adjustments and nothing
     * here would hear about it. */
    var RUN_MS = 2500;
    var runAnchor = null;
    var runUntil = 0;

    function navigated() { runAnchor = null; }

    function reflow(mutate) {
      var now = Date.now();
      var chain = state.paged && runAnchor && now < runUntil;
      var anchor = chain ? runAnchor : captureAnchor();
      runAnchor = anchor;
      runUntil = now + RUN_MS;
      mutate();
      restoreScroll = anchor;
      return show(state.index);
    }

    function setFontStyle(id) {
      return reflow(function () {
        state.fontStyle = App.readingFonts.isValidStyle(id) ? id : App.readingFonts.DEFAULT;
      });
    }
    function setFontScale(scale) { return reflow(function () { state.fontScale = scale; }); }
    function setLineHeight(v) { return reflow(function () { state.lineHeight = v; }); }
    /* Guarded more widely than the control offers, because a bad value here
       does not merely look wrong -- a zero or negative measure collapses the
       column, and in pages the pitch with it. */
    function setMeasure(v) {
      return reflow(function () {
        var n = parseFloat(v);
        state.measure = isNaN(n) ? 38 : Math.max(16, Math.min(60, n));
      });
    }
    function setAlign(v) {
      return reflow(function () {
        state.align = (v === 'left' || v === 'justify') ? v : 'default';
      });
    }
    /* Through reflow() like every other re-render: both of these are things a
       reader does mid-chapter to check the passage in front of them, and going
       straight to show() left restoreScroll null, so the passage they were
       checking scrolled away to the top of the chapter. */
    function setQuotes(v) {
      return reflow(function () { state.quotes = !!v; });
    }
    function setShowMarks(v) {
      return reflow(function () { state.showMarks = v; });
    }

    /* 'converted' or 'original'. The original is rendered from the text kept
     * aside before conversion, so switching costs no re-parse of the file.
     * A glance is the app's doing and not the reader's, and is not remembered:
     * a phone put away in the middle of one would open the book untranslated. */
    var glancing = false;
    function setSource(which, glance) {
      return reflow(function () {
        glancing = !!glance;
        state.source = which === 'original' ? 'original' : 'converted';
      });
    }

    /* The end of the book, however it is being read: 1 where the text runs out
     * and it has been read, 2 where the seal's place is on screen as well. */
    var CLEAR = 24;           // px of page still to go that hide none of it
    function ending() {
      if (state.index !== spineItems().length - 1) return 0;
      if (scroll.kind !== 'paged') {
        return scroll.atEnd(CLEAR) ? 2 : scroll.atEnd(foot.offsetHeight) ? 1 : 0;
      }
      if (atLastPage()) return 2;
      return foot.className && scroll.top() + 2 * scroll.extent() >= scroll.contentExtent() - 2 ? 1 : 0;
    }
    /* And the beginning: the first page, or anywhere in the first twentieth,
     * since the contents list leads straight past the cover to chapter one. Not
     * while the page is being laid out again, when everything is at the top. */
    function atBeginning() {
      if (away || ending() || geometry() !== lastGeom) return false;
      var p = progress();
      return (state.index === 0 && scroll.top() <= 2) || (p !== null && p < 0.05);
    }

    return {
      state: state,
      setQuotes: setQuotes,
      mount: mount,
      shadow: shadow,
      content: content,
      on: on,
      show: show,
      goToPath: goToPath,
      next: next,
      prev: prev,
      nextPage: nextPage,
      prevPage: prevPage,
      setPaged: setPaged,
      repaginate: repaginate,
      setFontStyle: setFontStyle,
      fontStack: fontStack,
      setFontScale: setFontScale,
      setLineHeight: setLineHeight,
      setMeasure: setMeasure,
      setAlign: setAlign,
      setShowMarks: setShowMarks,
      setSource: setSource,
      overrides: function () { return state.overrides; },
      /* Crossing the breakpoint changes which element scrolls, and the reader
       * picked one when it was built. Swapping it beats rebuilding the reader:
       * the listener moves across and the caller puts the position back. */
      setScroller: function (factory) {
        scroll.unlisten(onScroll);
        scrollerFactory = factory || null;
        /* Paged wins: it is the mode the reader is actually in, and the width
           factory knows nothing about it. Leaving focus mode clears it first,
           and comes back through the factory remembered here. */
        scroll = state.paged ? pagedScroller(mount) : baseScroller();
        scroll.listen(onScroll);
        if (lastAnchor) restoreAnchor(lastAnchor);
        return scroll.kind;
      },
      scrollerKind: function () { return scroll.kind; },
      atBookStart: atBookStart,
      atBookEnd: atBookEnd,
      ending: ending,
      atBeginning: atBeginning,
      setFinished: setFinished,
      stamp: stamp,
      drawSeal: drawSeal,
      atChapterEnd: atChapterEnd,
      atChapterStart: atChapterStart,
      bookmarks: function () { state.bookmarks.forEach(findWords); return state.bookmarks.slice(); },
      bookmarkAt: bookmarkAt,
      placeOf: placeOf,
      reached: reached,
      toggleBookmark: toggleBookmark,
      picked: picked,
      keptIn: keptIn,
      keepWords: keepWords,
      keptLines: keptLines,
      removeBookmark: removeBookmark,
      goToBookmark: goToBookmark,
      progress: progress,
      pagePosition: pagePosition,
      back: back,
      trailDepth: function () { return trail.length; },
      resume: function () {
        restoreScroll = saved.anchor || null;
        return show(saved.index || 0);
      },
      captureAnchor: captureAnchor,
      restoreAnchor: restoreAnchor,
      /* Wrapped rather than exposed raw: a move the READER asked for ends the
         run of adjustments, while the same helpers called from inside a
         re-render must not. */
      scrollBy: function (delta) { navigated(); return scrollBy(delta); },
      scrollToStart: function () { navigated(); return scrollToStart(); },
      scrollToEnd: function () { navigated(); return scrollToEnd(); },
      viewportExtent: viewportExtent,
      scrollPosition: scrollPosition,
      destroy: function () {
        scroll.unlisten(onScroll);
        window.removeEventListener('wheel', onWheel);
        window.removeEventListener('touchstart', onTouchStart);
        window.removeEventListener('touchmove', onTouchMove);
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchCancel);
        touches++;
        unfreeze();
        /* Still waiting for the scroll to settle: that place is not saved yet. */
        if (scrollTimer) { clearTimeout(scrollTimer); scrollTimer = null; persist(); }
        resources.revokeAll();
        W.putOut(glow);
        mount.remove();
      }
    };
  }

  App.reader = App.reader || {};
  App.reader.create = create;
  App.reader.hashKey = hashKey;
  /* Read to the end, by the id the shelf knows a book by: when, or `true` if
   * that was not kept. */
  App.reader.finishedAt = function (id) { return finishedIn(createStore(id).read()); };
  /* For one taken off the shelf: added again it is a book to read, from its
   * beginning. Its bookmarks and corrections are kept. */
  App.reader.unfinish = function (id) {
    var store = createStore(id), was = store.read();
    if (!was.finished) return;
    was.finished = false;
    was.index = 0;
    was.anchor = null;
    store.write(was);
  };
  App.reader.EDGE_PUSH = EDGE_PUSH;
  App.reader.EDGE_COOLDOWN = EDGE_COOLDOWN;
  App.reader.alignCss = alignCss;
  App.reader.elementScroller = elementScroller;
  App.reader.documentScroller = documentScroller;
})(window.App = window.App || {});
