/* Application shell: drop a book in, read it converted, export if wanted. */
(function (App) {
  'use strict';

  var el = {};
  var api = {};      // internals exposed for tests
  var lastViewerScroll = 0;
  var current = { buffer: null, filename: '', book: null, reader: null, presetId: 'hk',
                  format: 'epub', fontReport: [] };

  function $(id) { return document.getElementById(id); }
  function S(key, vars) { return App.strings.get(key, vars); }
  /* One breakpoint, written once. It was spelled out in four places here --
     two identical functions, an inline copy and the MediaQueryList -- plus
     twice in the stylesheet, where 701 is its complement. Moving it meant
     remembering all six, and a JS/CSS disagreement of one pixel is a width
     at which the desktop layout is on screen while this still says phone.
     The stylesheet cannot share the constant, so the audit checks it. */
  var NARROW = '(max-width: 700px)';
  var narrowQuery = window.matchMedia(NARROW);
  function isNarrowScreen() { return narrowQuery.matches; }

  /* A reading preference like the font size, but kept here rather than with the
   * reader's own prefs because the layout it asks for is not always available.
   * A phone has no fixed-height reading box to break pages in, and opening a
   * book on one must not overwrite the answer given on a desktop. */
  var PAGED_KEY = 'epub-tc:paged';
  /* Remembered here too, because this is the one preference that is re-read
   * mid-session -- settleForWidth asks for it again every time the breakpoint
   * moves. Where localStorage refuses (Safari at file://, private windows), a
   * dropped write used to mean pagination switched ITSELF off on the next
   * crossing, while the line width beside it in the same panel survived: the
   * reader's own prefs keep an in-memory copy and this did not. */
  var pagedMemory = null;
  function pagedPref() {
    try {
      var raw = window.localStorage.getItem(PAGED_KEY);
      if (raw !== null) return raw === '1';
    } catch (e) { /* fall through to memory */ }
    return pagedMemory === null ? false : pagedMemory;
  }
  function storePagedPref(on) {
    pagedMemory = !!on;
    try { window.localStorage.setItem(PAGED_KEY, on ? '1' : '0'); } catch (e) { /* ignore */ }
  }

  /* Which element scrolls is a layout decision, so it is made here rather than
     in the reader: below the breakpoint the document scrolls, so the browser
     will collapse its own chrome; above it an inner container does. A position
     is measured from the inset, so a restored line has the same air above it
     that the first line of a chapter does. */
  function scrollerFor() {
    /* The room the page keeps clear above its first line, read off the page
       itself, so that the two cannot disagree. The same whether the slip is
       out or not: when this followed the bars, capture and restore differed by
       57px whenever they fell on opposite sides of a scroll. */
    function insetOf(mount) {
      return function () { return parseFloat(window.getComputedStyle(mount).paddingTop) || 0; };
    }
    if (isNarrowScreen()) {
      return function (mount) { return App.reader.documentScroller(insetOf(mount)); };
    }
    return function (mount) { return App.reader.elementScroller(mount.parentNode, insetOf(mount)); };
  }

  /* Decided here for the same reason the scroller is: the breakpoint lives on
     this side, not in the reader. A phone gets a flat margin above and below
     the page, where the share of the window the reader works out for a wider
     one would cost it a line or two. Held sideways it is as wide as a small
     window and has no height to share out at all. Otherwise zero: that share. */
  var PHONE_PAGE_MARGIN = 32, SIDEWAYS_PAGE_MARGIN = 24, SIDEWAYS = 500;
  function pageMarginFor() {
    return isNarrowScreen() ? PHONE_PAGE_MARGIN
         : window.innerHeight < SIDEWAYS ? SIDEWAYS_PAGE_MARGIN : 0;
  }

  /* Words from the book that the interface repeats -- contents entries and
     bookmarks -- in the quotes the page is using. */
  function quotesOn() {
    return !!(current.reader && current.reader.state.quotes) &&
           App.readingFonts.isHan(bookLanguage(current.book));
  }
  function quoted(text) {
    return text && quotesOn() ? App.punct.convertText(text, App.punct.createState()) : text;
  }

  /* Which traditional, kept like every other choice. */
  var TARGET_KEY = 'epub-tc:target';
  function storedTarget() {
    var id = null;
    try { id = window.localStorage.getItem(TARGET_KEY); } catch (e) { /* the default, then */ }
    return id ? App.convert.presetById(id).id : 'hk';
  }
  function setTarget(id) {
    current.presetId = el.preset.value = el.presetTop.value = id;
    try { window.localStorage.setItem(TARGET_KEY, id); } catch (e) { /* ignore */ }
  }

  function show(node, visible) { node.classList.toggle('hidden', !visible); }

  /* Written to both lines: the landing page's own, and the reader's, since the
     landing one is hidden the moment a book opens.

     A message that reports something done, rather than work under way, is
     given a hold and goes by itself. The reader's line floats over the text
     (see .status-line), so one that stayed -- the export's, which nothing ever
     cleared -- would sit on the page for good. A later message cancels the
     hold, so it can never clear words it did not write. */
  var NOTE_MS = 5000, WARN_MS = 8000, ASK_MS = 4000;
  var statusTimer = null;

  function setStatus(text, holdMs) {
    clearTimeout(statusTimer);
    statusTimer = null;
    var value = text || '';
    el.status.textContent = value;
    if (el.readerStatus) {
      el.readerStatus.textContent = value;
      el.readerStatus.classList.remove('warn');
    }
    if (value && holdMs) statusTimer = setTimeout(function () { setStatus(''); }, holdMs);
  }

  var errorTimer = null;

  function showError(message) {
    clearError();
    el.error.textContent = message;
    show(el.error, true);
    /* Over the shelf it lies on top of the books, so it goes by itself. The
       empty screen has a place for it, and keeps it. */
    if (el.landing.classList.contains('has-books')) errorTimer = setTimeout(clearError, WARN_MS);
    /* That box is on the landing page, which is hidden once a book is open, so
       an error raised while reading -- a file that will not open, an export
       that fails -- used to go nowhere at all. The reader's line says it too,
       as a warning. */
    if (el.readerStatus && el.landing.classList.contains('hidden')) {
      setStatus(message, WARN_MS);
      el.status.textContent = '';
      el.readerStatus.classList.add('warn');
    }
  }

  function clearError() { clearTimeout(errorTimer); show(el.error, false); }

  /* ---- TOC ---- */

  function buildToc(book, reader, useOriginal) {
    function list(nodes) {
      var ul = document.createElement('ul');
      nodes.forEach(function (n) {
        var li = document.createElement('li');
        var a = document.createElement('a');
        var label = useOriginal && n.originalLabel !== undefined ? n.originalLabel : n.label;
        a.textContent = (useOriginal ? label : quoted(label)) || S('shelf.untitled');
        a.href = '#';
        a.dataset.path = n.path;
        /* Both forms, whichever is on show: the bookmarks need them. */
        a.dataset.name = quoted(n.label) || S('shelf.untitled');
        a.dataset.original = n.originalLabel || '';
        a.dataset.fragment = n.fragment || '';
        a.addEventListener('click', function (ev) {
          ev.preventDefault();
          reader.goToPath(n.path, n.fragment, 'contents');
          if (api.closeWindows) api.closeWindows();
        });
        li.appendChild(a);
        if (n.children && n.children.length) li.appendChild(list(n.children));
        ul.appendChild(li);
      });
      return ul;
    }
    el.toc.textContent = '';
    if (!book.toc.length) {
      var p = document.createElement('p');
      p.className = 'hint';
      p.textContent = S('toc.empty');
      el.toc.appendChild(p);
      return;
    }
    el.toc.appendChild(list(book.toc));
  }

  /* Rebuilt per book: the typeface names only mean something in the script the
     book is written in, and 楷書 has no Latin counterpart to offer. */
  function populateFontStyles(language, presetId) {
    el.fontStyle.textContent = '';
    App.readingFonts.availableStyles(language, presetId).forEach(function (f) {
      var opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.label;
      opt.title = f.note;
      el.fontStyle.appendChild(opt);
    });
  }

  function bookLanguage(book) {
    var meta = book.metadata || {};
    return (meta.original && meta.original.language) || meta.language || '';
  }

  /* Two switches, and a switch keeps its name: the knob says which way it is. */
  function syncMarks() {
    if (!el.toggleMarks || !current.reader) return;
    var on = current.reader.state.showMarks;
    el.toggleMarks.setAttribute('aria-pressed', String(!!on));
  }


  function syncSource() {
    var original = current.reader && current.reader.state.source === 'original';
    el.toggleSource.setAttribute('aria-pressed', String(!!original));
    el.banner.classList.toggle('hidden', !original);
    el.toggleMarks.disabled = original;
    if (current.reader) {
      buildToc(current.book, current.reader, original);
      highlightToc(current.reader.state.path || '');
    }
  }

  function syncQuotes() {
    if (!current.reader) return;
    el.toggleQuotes.setAttribute('aria-pressed', String(current.reader.state.quotes));
  }

  function highlightToc(path) {
    /* One entry, though several may point into the same document: the last of
       them you have come to. */
    var links = el.toc.querySelectorAll('a'), was = el.toc.querySelector('a.current'), at = null;
    for (var i = 0; i < links.length; i++) {
      if (links[i].dataset.path !== path) continue;
      if (!at || (current.reader && links[i].dataset.fragment &&
                  current.reader.reached(links[i].dataset.fragment))) at = links[i];
    }
    if (at === was) return;
    if (was) was.classList.remove('current');
    if (at) at.classList.add('current');
    revealCurrentInToc();
  }

  /* The list outruns its window on any real book -- 69 entries in the sample,
     where chapter 31 sits 941px down and chapter 61 over 2000 -- so opening
     目錄 mid-book showed the beginning and left you to hunt for where you are.
     `nearest` is what keeps it from being annoying: an entry already on screen
     does not move, so clicking through the list never makes it jump. Opening it
     is the exception, and puts where you are in the middle: from the far end it
     came to rest on the last line, with nothing of what comes next. */
  function revealCurrentInToc(block) {
    var current = el.toc.querySelector('a.current');
    if (!current || !current.scrollIntoView) return;
    /* The bookmarks are pinned over the head of the list, and a row brought to
       the top of it went in under them: jump back from chapter 52 to 31 and
       where you are was the one thing not showing. */
    el.bookmarks.parentNode.style.scrollPaddingTop = el.bookmarks.offsetHeight + 'px';
    current.scrollIntoView({ block: block || 'nearest' });
  }

  /* ---- bookmarks ---- */

  /* The chapter's name as the table of contents gives it, since that is the
     name the reader has already been shown. Read off the built list rather
     than from book.toc, which is a tree and would need walking.

     The converted name, and not whatever the entry is showing. Under 原文 that
     is the simplified one, and the two lists are redrawn at different moments:
     bookmarks came back from 原文 with simplified chapter names, and turning a
     chapter while in it put both forms on one row. */
  function chapterFor(path) {
    var link = el.toc.querySelector('a[data-path="' + (window.CSS && CSS.escape
      ? CSS.escape(path) : path) + '"]');
    return link ? { name: link.dataset.name, original: link.dataset.original }
                : { name: '', original: '' };
  }

  /* A name with its spacing, its quotes and a cut-off ending taken away: a
     bookmark's label is its first few dozen characters with … added, and a
     heading and the contents entry for it rarely agree on spaces. The quotes
     follow a switch, so a bookmark can be older than the ones on screen. */
  function words(s) {
    return String(s || '').replace(/[\s\u3000“”‘’「」『』]+/g, '').replace(/…$/, '');
  }
  function sameWords(a, b) {
    var x = words(a), y = words(b);
    return !!x && !!y && (x.indexOf(y) === 0 || y.indexOf(x) === 0);
  }

  /* What a bookmark is called, and the chapter it is in.

     Made at the head of a chapter it is labelled with the heading, which is the
     chapter's name again: the same words on both lines. Then one line, whichever
     of the two says more. One made under 原文 has the heading in simplified,
     which is still the same name, and is given in the form the rest of the list
     is in. Words that were picked out are what they are, and may be the first
     two of the chapter's name without being it. */
  function saying(bm) {
    var label = quoted(bm.label), chapter = chapterFor(bm.path), name = chapter.name;
    var alike = bm.picked ? function (a, b) { return words(a) === words(b); } : sameWords;
    var same = alike(label, name);
    if (!same && !alike(label, chapter.original)) {
      return { label: label || S('bookmark.unlabelled'), where: name };
    }
    return { label: same && words(label).length > words(name).length ? label : name, where: '' };
  }

  function renderBookmarks() {
    if (!el.bookmarks) return;
    var marks = current.reader ? current.reader.bookmarks() : [];
    show(el.bookmarks, marks.length > 0);
    el.bookmarkList.textContent = '';
    marks.forEach(function (bm) {
      var row = document.createElement('div');
      row.className = 'bookmark-row';

      var go = document.createElement('button'), said = saying(bm);
      go.type = 'button';
      go.className = 'go';
      ['label', 'where'].forEach(function (part) {
        if (!said[part]) return;
        var line = document.createElement('span');
        line.className = part;
        line.textContent = said[part];
        go.appendChild(line);
      });
      go.addEventListener('click', function () {
        current.reader.goToBookmark(bm);
        if (api.closeWindows) api.closeWindows();
      });

      var drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'drop';
      drop.textContent = '×';
      drop.title = S('bookmark.removeNamed', { label: bm.label || S('bookmark.unlabelled') });
      drop.setAttribute('aria-label', drop.title);
      drop.addEventListener('click', function () {
        current.reader.removeBookmark(bm);
      });

      row.appendChild(go);
      row.appendChild(drop);
      el.bookmarkList.appendChild(row);
    });
    growLeaves(marks);
    layBeside();
    syncBookmark();
  }

  /* And on the thread, a leaf at the place of each. */
  var leaves = [];
  function growLeaves(marks) {
    leaves.forEach(function (leaf) { leaf.el.remove(); });
    leaves = marks.map(function (bm) {
      return { bookmark: bm, at: current.reader.placeOf(bm), el: document.createElement('i') };
    }).filter(function (leaf) { return leaf.at !== null; });
    leaves.forEach(function (leaf) {
      leaf.el.className = 'leaf';
      leaf.el.style.top = (leaf.at * 100).toFixed(2) + '%';
      el.run.appendChild(leaf.el);
    });
  }
  /* None where the blossom is, which covers 13px either way: a leaf is drawn
     from 8px above its place to 3 below. Before the book is shown the thread
     has no height. */
  function partLeaves(here) {
    if (!leaves.length) return;
    var read = current.reader.progress(), tall = el.run.clientHeight || window.innerHeight;
    leaves.forEach(function (leaf) {
      var below = (leaf.at - read) * tall;
      show(leaf.el, leaf.bookmark !== here && (below < -16 || below > 21));
    });
  }

  /* And in the margin, by a line that one is on only to keep the place. In the
     box that scrolls, so that it goes along with the text by itself; and put
     there again whenever the text is found to have changed its size. */
  var beside = [];
  function layBeside() {
    beside.forEach(function (leaf) { leaf.remove(); });
    var box = el.viewer.getBoundingClientRect(), room = 15;
    beside = (current.reader ? current.reader.keptLines() : []).filter(function (line) {
      return line.left - box.left >= room;
    }).map(function (line) {
      var leaf = document.createElement('i');
      leaf.className = 'leaf beside';
      leaf.style.left = (line.left - box.left - room) + 'px';
      leaf.style.top = (line.middle - box.top + el.viewer.scrollTop) + 'px';
      el.viewer.appendChild(leaf);
      return leaf;
    });
  }
  var textSize = window.ResizeObserver ? new ResizeObserver(layBeside) : null;

  /* Whether one can be seen on the page, or, while words are selected, whether
     they are in one. Asked on every scroll, with the progress figure, so the
     button is right without anyone pressing it. */
  function syncBookmark() {
    if (!el.toggleBookmark) return;
    var here = current.reader && current.reader.bookmarkAt(), chosen = api.chosen && api.chosen();
    var on = !!(chosen ? current.reader.keptIn(chosen) : here);
    partLeaves(here);
    el.toggleBookmark.classList.toggle('active', on);
    el.spine.classList.toggle('kept', !!here);
    el.toggleBookmark.setAttribute('aria-pressed', String(on));
    el.toggleBookmark.title = S(on ? 'bar.bookmark.remove.title' : 'bar.bookmark.title');
    el.bookmarkWord.textContent = S(on ? 'bar.bookmark.on' : 'bar.bookmark');
  }

  /* ---- report ---- */

  function renderReport(book, fontReport) {
    var r = book.report;
    var dl = document.createElement('dl');
    function row(term, value) {
      var dt = document.createElement('dt'); dt.textContent = term;
      var dd = document.createElement('dd'); dd.textContent = value;
      dl.appendChild(dt); dl.appendChild(dd);
    }
    /* Looked up now, not r.preset.label: that was fixed in whichever language
       the interface spoke when the book was converted. */
    row(S('report.target'), S('preset.' + r.preset.id) + ' (' + r.preset.lang + ')');
    row(S('report.documents'), String(r.documents));
    row(S('report.nodes'), String(r.changedNodes));
    row(S('report.marks'), String(r.markCount));
    if (r.unalignedNodes) {
      row(S('report.unmarked'), S('report.unmarked.why', { n: r.unalignedNodes }));
    }

    el.reportBody.textContent = '';
    el.reportBody.appendChild(dl);

    function notice(text, ok) {
      var d = document.createElement('div');
      d.className = 'notice' + (ok ? ' ok' : '');
      d.textContent = text;
      el.reportBody.appendChild(d);
    }

    if (r.markCount) notice(S('report.marks.note'), true);

    (fontReport || []).forEach(function (f) {
      if (f.latin) return;
      if (f.error) {
        notice(S('report.font.unreadable', { path: f.path, error: f.error }));
      } else if (!f.ok) {
        notice(S('report.font.partial', {
          family: f.family || f.path,
          pct: Math.round(f.coverage * 100),
          sample: f.missingSample.length
            ? S('report.font.sample', { chars: f.missingSample.join(' ') }) : ''
        }));
      } else {
        notice(S('report.font.ok', { family: f.family || f.path }), true);
      }
    });

    var obfuscated = book.encryption.obfuscatedFonts.length;
    if (obfuscated) notice(S('report.font.obfuscated', { n: obfuscated }), true);

    var images = 0;
    book.manifest.forEach(function (i) { if (/^image\//.test(i.mediaType)) images++; });
    if (images) notice(S('report.images', { n: images }));

    r.warnings.forEach(function (w) { notice(w); });

  }

  /* ---- loading ---- */

  /* `how` says where the book came from, for what is seen on the way in: a row
     of the shelf, or a file just added. */
  var loads = 0;      // the latest is the one that counts
  async function loadBuffer(buffer, filename, how) {
    var mine = ++loads;
    clearError();
    setStatus(S('status.reading', { name: filename }));

    var book;
    try {
      book = await App.parse.load(buffer);
    } catch (e) {
      if (mine !== loads) return;
      /* The parser's and the zip library's words are English and meant for
         whoever is debugging -- "Can't find end of central directory : is this
         a zip file ?" and a URL -- in an interface that is otherwise Chinese.
         They go to the console; the reader is told what they mean. */
      if (window.console) console.warn(e);
      setStatus('');
      showError(S(e && e.code === 'drm' ? 'error.drm' : 'error.notEpub'));
      return;
    }

    if (mine !== loads) return;
    setStatus(S('status.converting'));
    await new Promise(function (r) { setTimeout(r, 0); });   // let the status paint

    try {
      await App.convert.book(book, current.presetId, function (fraction, path) {
        if (mine === loads) setStatus(S('status.converting.pct', { pct: Math.round(fraction * 100) }));
      });
    } catch (e) {
      if (mine !== loads) return;
      setStatus('');
      showError(S('error.convert', { message: e.message }));
      return;
    }

    var fontReport = [];
    try {
      fontReport = await App.fonts.analyze(book);
    } catch (e) {
      fontReport = [];
    }

    /* A file added again is not a new book. */
    var fresh = !!(how && how.added) &&
      !(await allBooks()).some(function (b) { return b.id === App.library.idFor(book); });
    var face = await App.library.coverOf(book);
    var look = await lookFor(face.cover, face.coverType);
    if (mine !== loads) return;
    var enter = async function () {
      if (mine !== loads) return;
      await openBook(book, buffer, filename, fontReport, fresh, look);
      if (how) App.motion.once(el.spine, 'finding');
    };
    if (!how || !how.row) return enter();
    how.row.classList.remove('busy');       // or it is a faded cover that opens
    return App.motion.open(how.row.querySelector('.cover'), enter);
  }

  async function openBook(book, buffer, filename, fontReport, fresh, look) {
    /* Only now, with the new book read and converted, does the one on screen
       close. Closing it first meant a file that failed either step left the
       reader torn down under the old title and contents -- a blank page --
       with its error sent to the landing page, which is hidden while reading. */
    if (current.reader) { current.reader.destroy(); current.reader = null; }

    current.book = book;
    current.buffer = buffer;
    current.filename = filename;

    document.title = (book.metadata.title || filename) + ' — 繁花似錦';

    /* Focus mode borrows pages for as long as it runs, and it outlives the book
       -- opening another title from the shelf does not leave it. Consulting
       only the stored preference built the new reader scrolling while the mode
       was still on, so the chrome stayed hidden over a view with no pages in
       it: the one thing the mode exists to do, gone. */
    var wantPaged = pagedPref() || !!(api.focusOn && api.focusOn());
    /* Before create(), not after: on a phone this class is what gives the
       column a box with a height to break into, and the first render measures
       that box. Set afterwards, the first chapter came up as one tall page. */
    el.app.classList.toggle('paged', wantPaged);
    var reader = App.reader.create(el.viewer, book, {
      scroller: scrollerFor(),
      pageMargin: pageMarginFor,
      paged: wantPaged
    });
    current.reader = reader;

    var pos = { index: 0, total: 0 };
    function renderPosition() {
      var pct = current.reader ? current.reader.progress() : null;
      var page = current.reader ? current.reader.pagePosition() : null;
      /* What the two buttons either side of it step through: chapters, or the
         pages of this one. How far through the BOOK is the spine's to say, and
         only the spine's: spelled out here as well it was one fact twice. */
      el.position.textContent = page ? page.page + ' / ' + page.pages
                                     : (pos.index + 1) + ' / ' + pos.total;
      /* Two decimals, because this is a length: a whole book stepping 1% at a
         time would visibly jump. A book with no text to measure has no place
         to mark, and gets no blossom rather than one stuck at the top. */
      el.spine.classList.toggle('blank', pct === null);
      el.spine.style.setProperty('--read', pct === null ? '0%' : (pct * 100).toFixed(2) + '%');
      el.spine.setAttribute('aria-label',
        pct === null ? '' : S('spine.read', { pct: Math.round(pct * 100) }));
      /* Here rather than on the chapter event, because paginating, the ends of
         the book are reached by turning a page and no chapter event fires. Left
         on the chapter event with a `!paged` guard, both buttons stayed lit and
         inert at the last page of the last chapter -- clicking did nothing and
         nothing said so. */
      if (!current.reader) return;
      noticeEnd();
      el.prev.disabled = current.reader.atBookStart();
      el.next.disabled = current.reader.atBookEnd();
      syncBookmark();
    }

    api.renderPosition = renderPosition;

    /* Read to the end, once for each book. Reaching it is what counts: a book
       opened there, or a jump there from the contents, is not finishing it.
       Back at the beginning it is a book being read again, and not finished. */
    var wasEnd = 2;
    function noticeEnd() {
      var end = reader.ending();
      if (end && !wasEnd && !reader.state.finished) {
        reader.setFinished(true);
        justFinished = true;
      } else if (reader.state.finished && reader.atBeginning()) {
        reader.setFinished(false);
        justFinished = false;
      }
      var seal = end === 2 && reader.stamp();
      if (seal) {
        App.motion.once(seal, 'stamped');
        App.motion.petals(el.spine.querySelector('.blossom'));
      }
      wasEnd = end;
    }

    reader.on('chapter', function (e) {
      if (Math.abs(e.index - pos.index) > 1) wasEnd = 2;
      reader.state.path = e.path;
      pos.index = e.index;
      pos.total = e.total;
      /* A new chapter starts at the top, so on a phone that scrolls the slip
         belongs on screen. Everywhere else it answers to the pointer or to a
         tap, and turning into a chapter is neither. */
      if (api.tuckSlip && isNarrowScreen() && !reader.state.paged) api.tuckSlip(false);
      if (api.pageTurned) api.pageTurned();
      if (api.closeNote) api.closeNote();
      if (api.letGo) api.letGo();
      /* Where the render LEFT the page, not zero. The position has already been
         put back by the time this fires, but its scroll event has not arrived
         yet -- and measured against zero that event reads as the reader having
         scrolled down the whole way, which tucked the slip. Reopening a
         book part way through showed a phone nothing but text. */
      lastViewerScroll = api.readingTop ? api.readingTop() : 0;
      renderPosition();
      highlightToc(e.path);
      renderBookmarks();
    });
    reader.on('progress', function () {
      renderPosition();
      if (reader.state.paged) layBeside();
      highlightToc(reader.state.path);
      if (api.pageTurned) api.pageTurned();
    });
    /* The list changes only when a bookmark does; the BUTTON changes as the
       reader moves, which is why the two are separate. */
    reader.on('bookmarks', renderBookmarks);
    if (textSize) { textSize.disconnect(); textSize.observe(reader.content); }
    /* Only offered once there is somewhere to go back to: a link has been
       followed, or a place chosen from the contents. A button that is usually
       inert is worse than no button. */
    reader.on('trail', function (e) { el.back.hidden = e.depth === 0; });
    reader.on('note', function (e) { api.openNote(e); });
    reader.on('external', function (e) {
      setStatus(S('status.external', { href: e.href }), NOTE_MS);
    });
    reader.on('missing', function (e) {
      setStatus(S('status.missing', { path: e.path }), NOTE_MS);
    });

    /* A book with no Chinese in it has nothing to convert, and these would each
       do nothing to it. */
    var han = App.readingFonts.isHan(bookLanguage(book));
    var converts = han || book.report.changedNodes > 0;
    show(el.toggleQuotes, han);
    [el.presetTop.parentNode, el.toggleSource, el.toggleMarks].forEach(function (n) {
      show(n, converts);
    });

    buildToc(book, reader, reader.state.source === 'original');
    /* Kept, so a language switch can rebuild the panel: the report is built
       in JS, and its heading is a data-i18n attribute, so without this the
       panel showed a translated heading over an untranslated body. */
    current.fontReport = fontReport;
    renderReport(book, fontReport);

    /* Store the ORIGINAL bytes, not the converted ones: reopening should
     * start from the source so the preset can still be changed. */
    if (App.library.available()) {
      App.library.requestPersistence();
      App.library.save(book, buffer, filename).then(function (r) {
        if (!r.saved && r.reason) setStatus(r.reason, WARN_MS);
        return renderLibrary();
      });
    }

    /* With the page it is for, not after it. */
    tintedBy = App.library.idFor(book);
    App.theme.tint(look);
    show(el.landing, false);
    show(el.chrome, true);
    setStatus('');

    await reader.resume();
    populateFontStyles(bookLanguage(book), current.presetId);
    el.fontStyle.value =
      App.readingFonts.effectiveStyle(reader.state.fontStyle, bookLanguage(book));
    syncMarks();
    el.lineHeight.value = reader.state.lineHeight;
    el.measure.value = reader.state.measure;
    [el.lineHeight, el.measure].forEach(fillTrack);
    el.align.value = reader.state.align;
    syncQuotes();
    syncSource();
    if (api.syncPaged) api.syncPaged();
    if (api.slipOnOpen) api.slipOnOpen();
    App.awake.stir();
    if (fresh && converts) showTurning(reader);
  }

  /* What the app does, seen once: the first page of a new book as it came, and
     then turning traditional from the top down. The first page with anything on
     it that changes, since a book often opens on a picture of its cover. */
  var GLANCE_MS = 800;
  function showTurning(reader) {
    if (!App.motion.able()) return;
    var state = 'waiting';
    function head() { return reader.content.textContent.trim().slice(0, 200); }
    async function look() {
      if (state !== 'waiting' || current.reader !== reader ||
          reader.state.source === 'original') return;
      state = 'looking';
      var after = head();
      await reader.setSource('original', true);
      if (head() === after) {
        await reader.setSource('converted');
        state = 'waiting';
        return;
      }
      state = 'seen';
      setTimeout(function () {
        if (current.reader !== reader || reader.state.source !== 'original') return;
        App.motion.turn('turning', function () { return reader.setSource('converted'); });
      }, GLANCE_MS);
    }
    reader.on('chapter', look);
    return look();
  }

  /* ---- saved books ---- */

  /* How much of a slider's line is filled. The stylesheet draws it, and only
     the script knows where the knob is. */
  function fillTrack(range) {
    range.style.setProperty('--at', (range.value - range.min) / (range.max - range.min));
  }

  function formatSize(bytes) {
    return bytes >= 1048576
      ? (bytes / 1048576).toFixed(1) + ' MB'
      : Math.round(bytes / 1024) + ' KB';
  }

  function formatWhen(ts) {
    if (!ts) return '';
    var days = Math.floor((Date.now() - ts) / 86400000);
    if (days <= 0) return S('library.today');
    if (days === 1) return S('library.yesterday');
    if (days < 30) return S('library.days', { n: days });
    return new Date(ts).toLocaleDateString();
  }

  /* Opening a stored book is just the ordinary open path with bytes from
   * IndexedDB, so it converts with the currently selected preset and lands at
   * its own saved position. */
  var opening = false;
  async function openStored(entry, row) {
    if (opening) return false;
    opening = true;
    clearError();
    if (row) row.classList.add('busy');
    setStatus(S('status.opening', { title: entry.title }));
    var ok = false;
    try {
      var bytes = isCurrent(entry.id) ? current.buffer : await App.library.load(entry.id);
      if (!bytes) throw new Error(S('error.gone'));
      await loadBuffer(bytes, entry.title, { row: row });
      ok = true;
    } catch (e) {
      setStatus('');
      showError(S('error.open', { message: e.message }));
    }
    if (row) row.classList.remove('busy');
    opening = false;
    return ok;
  }

  function isCurrent(id) {
    return !!current.book && App.library.idFor(current.book) === id;
  }

  /* Every book there is to open: the stored ones, and the one you are in when
     the browser would not store it. Without that, leaving it for the front
     page would be losing it. */
  async function allBooks() {
    var books = [];
    try { books = await App.library.list(); } catch (e) { /* none, then */ }
    if (!current.book || books.some(function (b) { return isCurrent(b.id); })) return books;
    return [currentEntry()].concat(books);
  }
  function currentEntry() {
    var meta = current.book.metadata;
    return { id: App.library.idFor(current.book), title: meta.title || current.filename,
             language: meta.language, size: current.buffer.byteLength, unsaved: true };
  }

  /* A book with no cover is bound in one of five cloths, and always the same
     one: told by its id, so it keeps its colour as the shelf changes order. */
  var CLOTHS = 5;
  function clothOf(id) {
    var n = 0;
    Array.prototype.forEach.call(String(id), function (c) { n = (n * 31 + c.charCodeAt(0)) % 9973; });
    return n % CLOTHS;
  }

  /* Blob URLs are per render. Kept out of renderRows so the path that returns
     WITHOUT rendering can release the previous batch too: removing your last
     book returns early on an empty list, which used to leave that book's cover
     decoded and pinned for the life of the page. */
  var coverUrls = [];
  function releaseCovers() {
    coverUrls.forEach(URL.revokeObjectURL);
    coverUrls = [];
  }

  function shelfRows() {
    return Array.prototype.slice.call(el.libraryList.children);
  }
  function rowOfCurrent() {
    return shelfRows().filter(function (r) { return isCurrent(r.dataset.id); })[0];
  }

  function renderRows(books) {
    releaseCovers();
    el.libraryList.textContent = '';
    books.forEach(function (entry) {
      var shown = entry.title || S('shelf.untitled');

      var row = document.createElement('div');
      row.className = 'library-row';
      row.dataset.id = entry.id;

      var pick = document.createElement('button');
      pick.type = 'button';
      pick.className = 'open';

      /* byteLength, not truthiness: a zero-length Uint8Array is an object and
         so is truthy, and a 0-byte cover.png in the manifest would take the
         image branch and draw an empty frame. */
      var face = document.createElement('span');
      face.className = 'face';
      pick.appendChild(face);
      if (entry.cover && entry.cover.byteLength !== 0) {
        var img = document.createElement('img');
        img.className = 'cover';
        img.alt = '';
        img.loading = 'lazy';
        var url = URL.createObjectURL(
          new Blob([entry.cover], { type: entry.coverType || 'image/jpeg' }));
        coverUrls.push(url);
        img.src = url;
        face.appendChild(img);
      } else {
        /* A book with no cover still occupies the cover's box, or it would
           not stand on the shelf with the others. */
        var blank = document.createElement('span');
        blank.className = 'cover blank cloth-' + clothOf(entry.id);
        blank.setAttribute('aria-hidden', 'true');   /* the title is right beside it */
        face.classList.add('bound');
        face.appendChild(blank);
      }

      var text = document.createElement('span');
      text.className = 'text';
      var name = document.createElement('span');
      name.className = 'name';
      name.textContent = shown;
      var meta = document.createElement('span');
      meta.className = 'meta';
      var finished = App.reader.finishedAt(entry.id);
      var when = finished === true ? S('shelf.finished')
        : finished ? S('shelf.finishedOn', { when: App.strings.dayShort(finished) })
        : isCurrent(entry.id) ? S('shelf.reading') : formatWhen(entry.lastOpenedAt);
      meta.textContent = formatSize(entry.size) + (when ? ' · ' + when : '');
      text.appendChild(name);
      text.appendChild(meta);
      pick.appendChild(text);
      /* A seal, as readers used to put in a book they had got to the end of.
         It is a drawing that happens to be of two characters, so it is the same
         in either language and a screen reader is told what it means. */
      if (finished) {
        var seal = document.createElement('span');
        seal.className = 'seal';
        seal.setAttribute('role', 'img');
        seal.setAttribute('aria-label', S('shelf.finished'));
        seal.textContent = '讀畢';
        face.appendChild(seal);
      }
      pick.addEventListener('click', function () { openStored(entry, row); });

      var drop = document.createElement('button');
      drop.type = 'button';
      drop.className = 'remove';
      drop.title = S('shelf.remove');
      var ask = function (on) {
        row.classList.toggle('asking', on);
        drop.textContent = on ? S('shelf.ask') : '×';
        drop.setAttribute('aria-label',
          S(on ? 'shelf.askNamed' : 'shelf.removeNamed', { title: shown }));
      };
      ask(false);
      drop.addEventListener('click', async function (ev) {
        ev.stopPropagation();
        /* The first press asks and the second is the answer. Left alone it
           goes back by itself: iOS does not focus a button that is tapped, so
           there is no blur to wait for. */
        if (!row.classList.contains('asking')) {
          ask(true);
          setTimeout(function () { ask(false); }, ASK_MS);
          return;
        }
        await App.library.remove(entry.id);
        App.reader.unfinish(entry.id);
        if (isCurrent(entry.id)) current.book = current.buffer = null;
        await App.motion.remove(row, shelfRows, renderLibrary);
      });

      row.appendChild(pick);
      row.appendChild(drop);
      el.libraryList.appendChild(row);
    });
  }

  /* A book held over the page has a place made for it at the head of the shelf,
     which is where it will stand. Not when that is scrolled out of sight. */
  var gap = null;
  function makeRoom(on) {
    if (on === !!(gap && gap.isConnected)) return;
    var rows = shelfRows();
    if (!on) {
      App.motion.shift(rows.filter(function (r) { return r !== gap; }), function () { gap.remove(); });
      gap = null;
      return;
    }
    if (!rows.length || !App.motion.onScreen(rows[0])) return;
    gap = document.createElement('div');
    gap.className = 'library-row gap';
    gap.setAttribute('aria-hidden', 'true');
    gap.innerHTML = '<span class="open"><span class="face bound"><i class="cover"></i></span>' +
                    '<span class="text"><span class="name"></span></span></span>';
    gap.querySelector('.name').textContent = S('shelf.here');
    App.motion.shift(rows, function () { el.libraryList.prepend(gap); });
  }

  /* ---- 封面 ----

     The cover of the book you are in, behind its pages. It is kept in step with
     the book whatever theme is on, so that changing to 封面 has nothing to wait
     for. */
  async function lookFor(cover, type) {
    /* byteLength, not truthiness -- the same 0-byte cover the shelf guards
       against. No cover, or one the browser cannot read, is the plain page. */
    if (!cover || !cover.byteLength) return null;
    try {
      return App.theme.lookOf(await createImageBitmap(new Blob([cover], { type: type || 'image/jpeg' })));
    } catch (e) { return null; }
  }

  /* The book you are in, and only that one: the shelf is sorted by when each
     was last opened, so it is the first. Its cover is on already when it was
     opened here. */
  var tintedBy;                 // its id; null for an empty shelf
  async function tintFromShelf(books) {
    var book = (books || await allBooks())[0] || null, id = book && book.id;
    if (id === tintedBy) return;
    tintedBy = id;
    var look = book ? await lookFor(book.cover, book.coverType) : null;
    if (tintedBy === id) App.theme.tint(look);    // or another came first
  }

  /* The two opening screens. Nothing shows until the shelf has been read, or a
     reader with books would see the empty one flash past first. */
  function settleLanding(books) {
    el.landing.classList.toggle('has-books', books);
    el.landing.classList.remove('pending');
  }

  async function renderLibrary() {
    var books = await allBooks();
    if (!books.length) {
      releaseCovers(); show(el.library, false); settleLanding(false);
      await tintFromShelf(books); return;
    }

    renderRows(books);

    /* Added up from the rows above, so the total IS the rows and can be
       checked by eye. It used to come from navigator.storage.estimate(),
       which answers a different question -- everything this origin has
       stored, including the 1.6MB app itself and, on WebKit, IndexedDB space
       the browser has not reclaimed yet. One 382KB book read as 17.2MB under
       a line that says it is reporting the books. Covers are stored beside a
       book but are not counted: they are not the book, and counting them
       would break the match with the rows. */
    var stored = books.filter(function (b) { return !b.unsaved; });
    var bytes = stored.reduce(function (n, b) { return n + (b.size || 0); }, 0);
    el.libraryNote.textContent = stored.length ? S('library.count', {
      n: stored.length,
      size: bytes ? S('library.usage', { size: formatSize(bytes) }) : ''
    }) : App.library.reason();
    show(el.library, true);
    await tintFromShelf(books);        // before it is seen
    settleLanding(true);
  }

  function nameLanding() { document.title = '繁花似錦 — ' + S('app.tagline'); }

  /* ---- 書架: back to the front page ----
   *
   * The book is closed on the way, not left open behind it. On a phone the one
   * document scrolls both, and a reader still listening would take the front
   * page's scrolling for its own and save that as your place. Opening a book
   * again takes about a tenth of a second.
   *
   * What it was made from stays in `current`: that is how the page knows which
   * book you came from, and how one the browser would not store can still be
   * gone back to.
   */
  var justFinished = false;      // since the shelf was last seen
  async function showLanding() {
    loads++;                     // a book still on its way in is not wanted now
    var stamp = justFinished;
    justFinished = false;
    /* Drawn first, so the covers do not blink; but not waited for long, since
       a browser may never answer about the shelf. */
    await Promise.race([renderLibrary(),
                        new Promise(function (r) { setTimeout(r, 500); })]);
    await App.motion.close(function () {
      if (!current.reader) return;
      current.reader.destroy();
      current.reader = null;
      layBeside();
      App.awake.rest();
      setStatus('');
      show(el.chrome, false);
      show(el.landing, true);
      el.app.classList.remove('paged');
      nameLanding();
      window.scrollTo(0, 0);
      el.landing.focus({ preventScroll: true });
    }, function () {
      var row = current.book && rowOfCurrent();
      return row && row.querySelector('.cover');
    }, stamp);
  }

  function readFile(file) {
    var reader = new FileReader();
    reader.onload = function () { loadBuffer(reader.result, file.name, { added: true }); };
    reader.onerror = function () { showError(S('error.unreadable')); };
    reader.readAsArrayBuffer(file);
  }

  /* ---- export ---- */

  async function doExport() {
    var book = current.book, format = current.format;
    if (!book) return;
    var name = App.export.filenameFor(book, format);
    el.exportRun.disabled = true;
    setStatus(S('status.exporting'));
    try {
      /* Covers the archive write, which is the slow part on a large book.
         The passes before it are fast enough not to need their own reporting. */
      var summary = await App.export.buildFile(book, {
        overrides: current.reader ? current.reader.overrides() : {},
        punctuation: quotesOn(),
        format: format
      }, function (fraction) {
        setStatus(S('status.exporting.pct', { pct: Math.round(fraction * 100) }));
      });
      App.export.download(summary.blob, name);
      setStatus(S('status.exported', { name: name }) +
                (summary.overrides ? S('status.exported.corrections', { n: summary.overrides }) : '') +
                (summary.fontsStripped.length
                  ? S('status.exported.fonts', { n: summary.fontsStripped.length }) : ''),
                NOTE_MS);
    } catch (e) {
      /* Cleared before, not after: the error now shows on this same line. */
      setStatus('');
      showError(S('error.export', { message: e.message }));
    }
    el.exportRun.disabled = false;
  }

  /* ---- wiring ---- */

  function init() {
    el.landing = $('landing');
    el.chrome = $('chrome');
    el.dropzone = $('dropzone');
    el.fileInput = $('fileInput');
    el.preset = $('preset');
    el.presetTop = $('presetTop');
    el.toggleQuotes = $('toggleQuotes');
    el.library = $('library');
    el.libraryList = $('libraryList');
    el.libraryNote = $('libraryNote');
    el.status = $('status');
    el.readerStatus = $('readerStatus');
    el.error = $('error');
    el.viewer = $('viewer');
    el.toc = $('toc');
    el.bookmarks = $('bookmarks');
    el.bookmarkList = $('bookmarkList');
    el.toggleBookmark = $('toggleBookmark');
    el.bookmarkWord = $('bookmarkWord');
    el.keepWords = $('keepWords');
    el.leafNote = $('leafNote');
    el.contents = $('contents');
    el.prev = $('prev');
    el.slip = $('slip');
    el.spine = $('spine');
    el.run = el.spine.querySelector('.run');
    el.back = $('back');
    el.next = $('next');
    el.position = $('position');
    el.docBtn = $('docBtn');
    el.reportPanel = $('reportPanel');
    el.reportBody = $('reportBody');
    el.notePanel = $('notePanel');
    el.noteTitle = $('noteTitle');
    el.noteBody = $('noteBody');
    el.swatches = Array.prototype.slice.call(document.querySelectorAll('.swatches'));
    el.toggleSource = $('toggleSource');
    el.toggleVim = $('toggleVim');
    el.toggleFocus = $('toggleFocus');
    el.togglePaged = $('togglePaged');
    el.lang = $('lang');
    el.langLanding = $('langLanding');
    el.app = $('app');
    el.fontStyle = $('fontStyle');
    el.lineHeight = $('lineHeight');
    el.measure = $('measure');
    el.align = $('align');
    el.exportFormat = $('exportFormat');
    el.docPanel = $('docPanel');
    el.exportRun = $('exportRun');
    el.toggleContents = $('toggleContents');
    el.toggleReport = $('toggleReport');
    el.aaBtn = $('aaBtn');
    el.aaPanel = $('aaPanel');
    el.toggleMarks = $('toggleMarks');
    el.banner = $('originalBanner');

    /* The page that comes back is the shelf, not the chapter that was left. */
    try { window.history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
    App.strings.markDocument();
    App.strings.apply(document);
    nameLanding();

    /* Every option list is a named function, because each one has to be built
       twice: once at startup, and again whenever the interface language
       changes. Inline, they were unreachable from anywhere but init(). */
    function populateThemes() {
      /* Two sets, the front page's and the one in Aa, which is out of reach
         there. */
      el.swatches.forEach(function (set) {
        set.textContent = '';
        App.theme.THEMES.forEach(function (t) {
          var dot = document.createElement('button');
          dot.type = 'button';
          dot.className = 'swatch';
          dot.dataset.id = t.id;
          dot.textContent = S(t.labelKey);
          dot.setAttribute('data-keep-open', '');
          dot.addEventListener('click', function () { onThemeChange(t.id); });
          set.appendChild(dot);
        });
      });
      syncTheme();
    }
    function syncTheme() {
      var id = App.theme.current();
      el.swatches.forEach(function (set) {
        Array.prototype.forEach.call(set.children, function (dot) {
          dot.setAttribute('aria-pressed', String(dot.dataset.id === id));
        });
      });
    }
    populateThemes();

    function onThemeChange(value) {
      App.theme.apply(value);
      syncTheme();
    }

    current.presetId = storedTarget();
    function populatePresets() {
      [el.preset, el.presetTop].forEach(function (select) { select.textContent = ''; });
      App.convert.presets().forEach(function (p) {
        [el.preset, el.presetTop].forEach(function (select) {
          var opt = document.createElement('option');
          opt.value = p.id;
          opt.textContent = p.label;
          opt.title = p.note;
          select.appendChild(opt);
        });
      });
      el.preset.value = current.presetId;
      el.presetTop.value = current.presetId;
    }
    populatePresets();

    el.dropzone.addEventListener('click', function () { el.fileInput.click(); });
    el.fileInput.addEventListener('change', function () {
      if (el.fileInput.files[0]) readFile(el.fileInput.files[0]);
      /* Or choosing the same file again would be no change, and say nothing. */
      el.fileInput.value = '';
    });

    /* Out by an edge of the window it is gone at once. Otherwise by the silence,
       `dragover` coming for as long as something is held here: Safari says
       `dragleave` at every element passed on the way, and never where to. */
    var HELD_MS = 600, dragging = 0;
    function held(on) {
      clearTimeout(dragging);
      if (on) dragging = setTimeout(held, HELD_MS);
      el.dropzone.classList.toggle('over', !!on);
      makeRoom(!!on && !current.reader);
    }
    ['dragenter', 'dragover'].forEach(function (name) {
      document.addEventListener(name, function (ev) {
        ev.preventDefault();
        var types = ev.dataTransfer && ev.dataTransfer.types;
        if (types && Array.prototype.indexOf.call(types, 'Files') >= 0) held(true);
      });
    });
    document.addEventListener('dragleave', function (ev) {
      if (!ev.relatedTarget && (ev.clientX <= 0 || ev.clientY <= 0 ||
          ev.clientX >= window.innerWidth - 1 || ev.clientY >= window.innerHeight - 1)) held(false);
    });
    document.addEventListener('drop', function (ev) {
      ev.preventDefault();
      held(false);
      var file = ev.dataTransfer && ev.dataTransfer.files[0];
      if (file) readFile(file);
    });

    /* An iPhone shows nothing as pressed until something listens for a touch. */
    el.libraryList.addEventListener('touchstart', function () {}, { passive: true });

    App.awake.start(function () { return !!current.reader; });
    renderLibrary();
    /* Should the browser never answer about the shelf, the page still opens. */
    setTimeout(function () { el.landing.classList.remove('pending'); }, 1500);

    /* Five windows in one place, so they share the rules: one open at a time,
       any outside click closes them, and a click inside keeps them open. Two
       of the buttons are inside another window, which closes as theirs opens.
       A note has no button: it is opened by its number, in the text. Nor has
       what a leaf says, which is not in that place but beside the leaf. */
    var noteWindow = { btn: null, panel: el.notePanel, link: null, tucked: false };
    var leafWindow = { btn: null, panel: el.leafNote, bookmark: null, pointed: false };
    var dropdowns = [
      { btn: el.toggleContents, panel: el.contents, onOpen: function () { revealCurrentInToc('center'); } },
      { btn: el.aaBtn, panel: el.aaPanel },
      { btn: el.docBtn, panel: el.docPanel },
      { btn: el.toggleReport, panel: el.reportPanel },
      noteWindow,
      leafWindow
    ];

    function setDropdown(entry, open) {
      entry.panel.classList.toggle('hidden', !open);
      if (entry.btn) {
        entry.btn.classList.toggle('active', open);
        entry.btn.setAttribute('aria-expanded', String(open));
      }
      if (open && entry.onOpen) entry.onOpen();
    }

    function closeDropdowns(except) {
      var note = openDropdown() === noteWindow;
      dropdowns.forEach(function (d) { if (d !== except) setDropdown(d, false); });
      /* A note gives the page back as it was. */
      if (focusMode.on && !nearEdge || note && noteWindow.tucked) tuckSlip(true);
    }
    api.closeWindows = function () { closeDropdowns(null); };
    /* The page it belongs to has gone, and the slip answers to the new one. */
    api.closeNote = function () {
      noteWindow.tucked = false;
      if (openDropdown() === noteWindow) closeDropdowns(null);
      closeLeaf();
    };
    api.openNote = function (note) {
      closeDropdowns(null);
      el.noteTitle.textContent = (S('note.title') + ' ' + note.label).trim();
      el.noteBody.textContent = '';
      el.noteBody.appendChild(note.body);
      el.noteBody.lang = note.lang;
      el.noteBody.style.fontFamily = note.font.family;
      el.noteBody.style.setProperty('--scale', note.font.scale);
      noteWindow.link = note.link;
      noteWindow.tucked = el.slip.classList.contains('tucked');
      setDropdown(noteWindow, true);
      tuckSlip(false);
      el.notePanel.scrollTop = 0;
      el.notePanel.focus({ preventScroll: true });
    };
    $('noteClose').addEventListener('click', function () { closeDropdowns(null); });

    /* The leaf that a press or a pointer is on: anywhere on the strip and the
       bare margin beside it, a thumb's height for each, and the nearer of two. */
    function leafNear(x, y) {
      var found = null, off = 22;
      if (!current.reader || x < el.spine.getBoundingClientRect().left - 13) return null;
      leaves.forEach(function (leaf) {
        if (leaf.el.classList.contains('hidden')) return;
        var r = leaf.el.getBoundingClientRect(), d = Math.abs((r.top + r.bottom) / 2 - y);
        if (d <= off) { off = d; found = leaf; }
      });
      return found;
    }
    /* Its words, beside it. Pressing them goes there, and so does pressing the
       leaf again: with a mouse, which brings them up by pointing, the first. */
    function pressLeaf(leaf) {
      if (openDropdown() === leafWindow && leafWindow.bookmark === leaf.bookmark) goToLeaf();
      else openLeaf(leaf);
    }
    function openLeaf(leaf, pointed) {
      closeDropdowns(leafWindow);
      var said = saying(leaf.bookmark), r = leaf.el.getBoundingClientRect();
      el.leafNote.querySelector('.label').textContent = said.label;
      el.leafNote.querySelector('.where').textContent = said.where;
      leafWindow.bookmark = leaf.bookmark;
      leafWindow.pointed = !!pointed;
      setDropdown(leafWindow, true);
      var tall = el.leafNote.offsetHeight, cap = document.querySelector('.cap').offsetHeight;
      var foot = el.slip.classList.contains('tucked') ? window.innerHeight : el.slip.getBoundingClientRect().top;
      el.leafNote.style.top =
        Math.max(cap + 8, Math.min(foot - 8 - tall, (r.top + r.bottom - tall) / 2)) + 'px';
    }
    function goToLeaf() {
      var bookmark = leafWindow.bookmark;
      closeDropdowns(null);
      if (current.reader) current.reader.goToBookmark(bookmark);
    }
    function closeLeaf() { if (openDropdown() === leafWindow) closeDropdowns(null); }
    el.leafNote.addEventListener('click', goToLeaf);

    function openDropdown() {
      return dropdowns.filter(function (d) { return !d.panel.classList.contains('hidden'); })[0];
    }

    dropdowns.forEach(function (entry) {
      entry.panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      if (!entry.btn) return;
      entry.btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var open = entry.panel.classList.contains('hidden');
        closeDropdowns(entry);
        setDropdown(entry, open);
        /* Opened from the keyboard, with the slip away: it belongs under its
           window. */
        if (open) tuckSlip(false);
        /* The button has just gone with the window it was in, and the
           keyboard would have been left standing on it. */
        if (open && !el.slip.contains(entry.btn)) entry.panel.focus({ preventScroll: true });
      });
    });
    document.addEventListener('click', function (ev) {
      /* The slip is in use, and stays. */
      if (el.slip.contains(ev.target)) noteWindow.tucked = false;
      closeDropdowns(null);
    });
    $('toShelf').addEventListener('click', function () {
      closeDropdowns(null);
      showLanding();
    });

    /* A control that changes what you are looking at closes the panel, so you
       can see what it did. One that is adjusted by degrees -- the font size
       steps, and any select or slider -- leaves it open: closing after the
       first press means aiming at the button again for every step. */
    [el.aaPanel, el.docPanel].forEach(function (panel) {
      panel.addEventListener('click', function (ev) {
        if (ev.target.localName !== 'button') return;
        if (ev.target.hasAttribute('data-keep-open')) return;
        closeDropdowns(null);
      });
    });

    el.preset.addEventListener('change', function () {
      setTarget(el.preset.value);
    });
    /* For the page and for the file: what is exported is what was read. */
    el.toggleQuotes.addEventListener('click', function () {
      if (!current.reader) return;
      current.reader.setQuotes(!current.reader.state.quotes);
      syncQuotes();
      syncSource();
      renderBookmarks();
    });

    /* Changing the target re-converts from the ORIGINAL bytes: conversion
     * rewrites entries in place, so re-running it on an already-converted
     * book would compound the changes. */
    el.presetTop.addEventListener('change', function () {
      setTarget(el.presetTop.value);
      if (current.buffer) loadBuffer(current.buffer, current.filename);
    });

    el.back.addEventListener('click', function () { current.reader.back(); });
    /* Pages while paginating, chapters otherwise -- the reader decides, so
       nothing here has to know which mode is in force. */
    el.prev.addEventListener('click', function () { current.reader.prevPage(); });
    el.next.addEventListener('click', function () { current.reader.nextPage(); });


    var isNarrow = isNarrowScreen;

    /* The slip gets out of the way while you read. What brings it back is
       whatever the hand is on: a mouse near the bottom edge, a finger scrolling
       back up, or, on pages, where nothing scrolls, a tap on the text. It lies
       over the page and never moves it. It stays while a window is open, which
       stands on it, and while words are selected, which it has a ribbon for. */
    function tuckSlip(hide) {
      var open = openDropdown();
      el.slip.classList.toggle('tucked', !!hide && (!open || open === leafWindow) && !chosen);
    }

    /* Both, because which one moves depends on the breakpoint and the handler
       is cheap: whichever is not scrolling never fires. */
    /* Whichever element is doing the scrolling at this width -- the same
       decision scrollerFor() makes, asked the same way rather than inferred
       from whichever happens to be non-zero. */
    function readingScroll() {
      if (isNarrow()) {
        var doc = document.scrollingElement || document.documentElement;
        return { top: doc.scrollTop, visible: window.innerHeight, full: doc.scrollHeight };
      }
      return { top: el.viewer.scrollTop, visible: el.viewer.clientHeight,
               full: el.viewer.scrollHeight };
    }

    var EDGE = 60;             // how near the bottom edge summons the slip
    var nearEdge = false, byMouse = true;

    function onReadingScroll() {
      /* In focus mode the slip is hidden because it was asked to be, so
         scrolling neither hides nor reveals it; only the pointer does. */
      if (focusMode.on || !current.reader) return;
      var at = readingScroll();
      var delta = at.top - lastViewerScroll;
      if (Math.abs(delta) < 8) return;          /* ignore jitter and bounce */
      closeLeaf();
      lastViewerScroll = at.top;
      if (pagedOn()) return;
      if (!isNarrow() && byMouse) { tuckSlip(!nearEdge); return; }
      tuckSlip(at.top + at.visible >= at.full - 8 ? false : delta > 0);
    }

    /* Pages have no scroll to go by. Turning one with the keyboard is reading
       on; pressing the slip's own button, with the pointer on it, is not. */
    var lastPage = '';
    function pageAt() {
      var p = current.reader && current.reader.pagePosition();
      return p ? current.reader.state.index + ':' + p.page : '';
    }
    api.pageTurned = function () {
      var at = pageAt();
      if (at === lastPage) return;
      lastPage = at;
      closeLeaf();
      if (at && !focusMode.on && !isNarrow() && byMouse) tuckSlip(!nearEdge);
    };
    api.slipOnOpen = function () {
      lastPage = pageAt();
      if (!focusMode.on) tuckSlip(false);
    };
    el.viewer.addEventListener('scroll', onReadingScroll, { passive: true });
    window.addEventListener('scroll', onReadingScroll, { passive: true });

    api.tuckSlip = tuckSlip;
    api.readingTop = function () { return readingScroll().top; };

    /* ---- focus mode ----
     *
     * The page alone: the slip goes and stays gone, and the browser goes
     * fullscreen so its tabs and bookmarks go with it. Nothing is stranded --
     * the arrow keys and PageUp/PageDown turn the pages whether or not vim mode
     * is on.
     *
     * Desktop only, and gated twice. Below the breakpoint the slip already
     * tucks itself away as you read, so there would be nothing left for this to
     * hide; iOS Safari also refuses requestFullscreen for anything but a video,
     * which is the one place it would have mattered most.
     */
    var focusMode = { on: false };

    /* A rejected fullscreen promise with nobody listening is an unhandled
       rejection in the console, and it rejects for ordinary reasons: no user
       gesture behind the call, or a browser that simply declines. */
    function settle(promise) { if (promise && promise['catch']) promise['catch'](function () {}); }

    function goFullscreen() {
      var root = document.documentElement;
      var fn = root.requestFullscreen || root.webkitRequestFullscreen;
      if (!fn) return;
      try { settle(fn.call(root)); } catch (e) { /* not available */ }
    }

    function leaveFullscreen() {
      if (!document.fullscreenElement && !document.webkitFullscreenElement) return;
      var fn = document.exitFullscreen || document.webkitExitFullscreen;
      if (!fn) return;
      try { settle(fn.call(document)); } catch (e) { /* not available */ }
    }

    /* Focus mode turns pages on, which breaks the text anew: a pixel offset
       does not survive that and the content anchor does. Same reason the
       reader captures and restores around a font-size change. */
    function setFocus(on, anchor) {
      on = !!on;
      if (on === focusMode.on) return;
      if (on && isNarrow()) return;

      /* FIRST, before a single class changes: what follows re-breaks the
         column. Captured afterwards, the position would be read off a set of pages
         that were never on screen, and leaving focus mode landed a page early.
         A caller that has ALREADY moved the layout -- settleForWidth, off the
         breakpoint -- is past that point and passes its own. */
      if (anchor === undefined) {
        anchor = current.reader ? current.reader.captureAnchor() : null;
      }

      if (on) closeDropdowns(null);
      focusMode.on = on;
      el.app.classList.toggle('focus', on);
      tuckSlip(on);

      /* Focus mode BORROWS pages for as long as it runs and hands back what the
         preference asks for; it never writes that preference itself. Read on
         the way out rather than snapshotted on the way in, because 翻頁 stays
         live inside the mode: turning pages off in there wrote '0', and a
         snapshot taken at the door then turned them back on as you left,
         leaving reader, preference and button disagreeing three ways. When the
         preference is already what the reader is doing, the layout still has to
         be re-broken -- the reading box just changed size around it. */
      if (current.reader) {
        var want = on ? true : pagedPref();
        if (want === pagedOn()) current.reader.repaginate(anchor);
        else current.reader.setPaged(want, anchor);
      }
      if (on) goFullscreen(); else leaveFullscreen();
      syncFocus();
      syncPaged();
    }

    function syncFocus() {
      el.toggleFocus.classList.toggle('active', focusMode.on);
      el.toggleFocus.setAttribute('aria-pressed', String(focusMode.on));
      /* Nothing to disable: the button is not shown below the breakpoint at
         all. setFocus refuses there in any case, which is the guard that
         matters -- this only ever dressed the refusal. */
    }

    function pagedOn() {
      return !!(current.reader && current.reader.state.paged);
    }

    function syncPaged() {
      var on = pagedOn();
      el.togglePaged.classList.toggle('active', on);
      el.togglePaged.setAttribute('aria-pressed', String(on));
      /* The class the phone layout keys on, kept in step here as well as in
         applyPaged, because focus mode reaches setPaged directly. */
      el.app.classList.toggle('paged', on);
      /* Keyed on the LAYOUT, not on focus mode: pages can be on without it. A
         button named 下一章 that advances one page would lie. Drawn marks, so
         the name is what a pointer and a screen reader are given. */
      [[el.prev, on ? 'pager.prevPage' : 'pager.prev'],
       [el.next, on ? 'pager.nextPage' : 'pager.next']].forEach(function (p) {
        p[0].title = S(p[1]);
        p[0].setAttribute('aria-label', S(p[1]));
      });
    }
    api.syncPaged = syncPaged;

    /* Layout only. The stored preference is written where the reader asks for
       it, so a width change or focus mode can move the layout without
       answering for the reader. */
    function applyPaged(on) {
      if (!current.reader) return;
      if (on === pagedOn()) { syncPaged(); return; }
      /* The class BEFORE the re-render, for the same reason the first one is
         set before create(): on a phone it decides whether the reading box has
         a height, and setPaged measures that box as it breaks the column. */
      el.app.classList.toggle('paged', on);
      var p = current.reader.setPaged(on);
      if (p && p.then) p.then(syncPaged); else syncPaged();
    }

    el.togglePaged.addEventListener('click', function () {
      var want = !pagedOn();
      storePagedPref(want);
      applyPaged(want);
    });

    /* A press on the page that puts a window away does only that. The page is
       mostly things that answer a press -- links, marks, the margins -- and the
       one under the hand is there by accident. First in line, and nothing after
       it hears of the press. */
    el.viewer.addEventListener('click', function (ev) {
      var open = openDropdown(), leaf = leafNear(ev.clientX, ev.clientY);
      if (leaf && (!open || open === leafWindow) && !selecting()) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (!again(ev)) pressLeaf(leaf);
        return;
      }
      if (!open) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      closeDropdowns(null);
    }, true);

    /* Where a press turns the page: -1 back, 1 on, 0 neither.

       On a wide screen, the empty margins either side of the column; a click
       inside it falls through to the reader, where the marks and links live.
       A phone has no margins to speak of -- 16px on the left, which turned the
       page back while nothing anywhere turned it on -- so there it is the
       screen that is divided.

       What is between back and on is for the slip, and has to hold the middle of
       the screen with room on both sides of it, because that is what a reader
       aims at: when it was .3 to .55, a tap 20px right of the centre turned the
       page. On still starts short of x=250, where a thumb at rest comes down.
       The foot of the screen is for the slip as well, being where it lives, but
       only the last of it: a thumb turning pages rests low, and at .88 some of
       what it meant for the next page called the slip. */
    var BACK = .25, ON = .62, FOOT = .93;
    function sideAt(x, y) {
      if (isNarrow()) {
        if (y >= window.innerHeight * FOOT) return 0;
        var across = x / window.innerWidth;
        return across < BACK ? -1 : across < ON ? 0 : 1;
      }
      var box = current.reader.mount.getBoundingClientRect();
      return x < box.left ? -1 : x > box.right ? 1 : 0;
    }
    function turnPage(side) {
      if (side < 0) current.reader.prevPage(); else current.reader.nextPage();
      if (isNarrow()) tuckSlip(true);
    }
    /* Asked for as text: Safari calls a selection inside a shadow tree collapsed
       whatever is in it. */
    function selecting() { return !!String(window.getSelection() || ''); }

    /* When a finger was last dealt with below. A click that follows it is the
       same press again. */
    var dealt = -1000;
    function again(ev) { return ev.timeStamp - dealt < 500; }

    el.viewer.addEventListener('click', function (ev) {
      if (!pagedOn() || ev.defaultPrevented || again(ev) || selecting()) return;
      var side = sideAt(ev.clientX, ev.clientY);
      if (side) turnPage(side);
    });

    /* Turning pages by touch, by swiping or by tapping. A tap is judged here and
       not left to the click: Safari makes no click of one that slid 10px, as a
       thumb's often does, and it used to be 45 before it was a swipe, so that
       an ordinary tap could be neither. Whatever is not a tap now is a swipe.

       The marks and links in the text are tapped too, and come first. So does a
       selection: holding on to make one, and the tap that lets it go.

       Swipes that BEGIN within a thumb's width of either edge are left alone:
       iOS Safari owns that strip for back and forward, and a page turn started
       there leaves the app rather than turning anything. */
    var EDGE_GUARD = 24, SWIPE_MIN = 45, TAP_SLIDE = 20, TAP_MS = 450;
    var swipeFrom = null;
    el.viewer.addEventListener('touchstart', function (ev) {
      swipeFrom = null;
      if (!pagedOn() || ev.touches.length !== 1) return;
      var t = ev.touches[0];
      swipeFrom = { x: t.clientX, y: t.clientY, at: ev.timeStamp,
                    edge: t.clientX < EDGE_GUARD || t.clientX > window.innerWidth - EDGE_GUARD,
                    /* A press with something else to do: put a window away, or a
                       selection. */
                    taken: !!openDropdown() || selecting() };
    }, { passive: true });
    el.viewer.addEventListener('touchend', function (ev) {
      var from = swipeFrom;
      swipeFrom = null;
      if (!from || !pagedOn() || !current.reader) return;
      var t = ev.changedTouches && ev.changedTouches[0];
      if (!t) return;
      var dx = t.clientX - from.x, dy = t.clientY - from.y;
      if (isNarrow() && Math.abs(dx) < TAP_SLIDE && Math.abs(dy) < TAP_SLIDE) {
        var on = ev.composedPath()[0];
        if (openDropdown() || (on.closest && on.closest('a[href], .amb-mark'))) return;
        dealt = ev.timeStamp;
        if (from.taken || selecting() || ev.timeStamp - from.at > TAP_MS) return;
        ev.preventDefault();
        var leaf = leafNear(from.x, from.y);
        if (leaf) { pressLeaf(leaf); return; }
        var side = sideAt(from.x, from.y);         /* where it came down, not where it slid to */
        if (side) turnPage(side); else tuckSlip(!el.slip.classList.contains('tucked'));
        return;
      }
      /* Steeper than 45 degrees it was a drag down the page. */
      if (from.edge || Math.abs(dy) > Math.abs(dx)) return;
      if (Math.abs(dx) < (isNarrow() ? TAP_SLIDE : SWIPE_MIN)) return;
      api.closeNote();
      if (dx < 0) current.reader.nextPage(); else current.reader.prevPage();
      if (!focusMode.on) tuckSlip(true);
    });

    /* A mouse asks for the slip by approaching the edge it lives on, as a video
       player does it, and keeps it by being on it: it stands taller than the
       strip that summons it. Toggling a class to the value it already holds
       costs nothing, so this can run on every move. */
    document.addEventListener('pointermove', function (ev) {
      if (ev.pointerType !== 'mouse') return;
      byMouse = true;
      if (ev.buttons) return;              /* selecting text, not asking for it */
      nearEdge = ev.clientY >= window.innerHeight - EDGE || el.slip.contains(ev.target);
      if (!isNarrow() && current.reader) tuckSlip(!nearEdge);
      pointAt(ev);
    });
    document.addEventListener('pointerdown', function (ev) {
      byMouse = ev.pointerType === 'mouse';
      dragging = byMouse;
    }, true);
    ['pointerup', 'pointercancel'].forEach(function (name) {
      document.addEventListener(name, function () {
        if (dragging) lookSoon();
        dragging = false;
      }, true);
    });

    /* A mouse need only point at a leaf. What it says stays while the pointer is
       on its way there; and what was opened by a finger is not the mouse's to
       close, wherever that was left. */
    var leaving = null;
    function pointAt(ev) {
      var open = openDropdown();
      if (open && open !== leafWindow) return;
      var leaf = el.viewer.contains(ev.target) ? leafNear(ev.clientX, ev.clientY) : null;
      el.viewer.classList.toggle('at-leaf', !!leaf);
      if (leaf || el.leafNote.contains(ev.target)) {
        clearTimeout(leaving);
        leaving = null;
        if (leaf && !(open && leafWindow.bookmark === leaf.bookmark)) openLeaf(leaf, true);
      } else if (open && leafWindow.pointed && !leaving) {
        leaving = setTimeout(function () { leaving = null; closeLeaf(); }, 300);
      }
    }

    /* ---- words selected, to keep ----
     *
     * They bring the slip out, with a ribbon on it: an iPhone puts its own menu
     * beside the words, and nothing can be added to that. Asked about once the
     * selection has stopped changing, and not while a mouse is still drawing it.
     * A press on the ribbon lets go of the words before it is a click, so they
     * are remembered for a moment. */
    var chosen = null, wasTucked = false, letGo = null, looking = null, dragging = false;
    function lookSoon() {
      clearTimeout(looking);
      looking = setTimeout(lookChosen, 200);
    }
    function lookChosen() {
      if (dragging) return;
      var at = current.reader ? current.reader.picked() : null;
      if (at) choose(at);
      else if (chosen && !letGo) letGo = setTimeout(choose, 400, null);
    }
    function choose(at) {
      clearTimeout(letGo);
      letGo = null;
      var had = chosen;
      if (!at && !had) return;
      if (!had) wasTucked = el.slip.classList.contains('tucked');
      chosen = at;
      var kept = !!at && !!current.reader.keptIn(at);
      el.keepWords.hidden = !at;
      el.keepWords.classList.toggle('active', kept);
      el.keepWords.title = S(kept ? 'bar.keep.remove' : 'bar.keep');
      el.keepWords.setAttribute('aria-label', el.keepWords.title);
      /* Not on top of the words, nor of the handle that is dragged to take more
         of them; and once it has moved out of the way it stays there. */
      if (!at) el.slip.classList.remove('above');
      else if (at.bottom > el.slip.offsetTop - 24) el.slip.classList.add('above');
      if (at) tuckSlip(false);
      else if (wasTucked && !(byMouse && nearEdge)) tuckSlip(true);
      syncBookmark();
    }
    function keepChosen() {
      var result = current.reader.keepWords(chosen);
      window.getSelection().removeAllRanges();
      choose(null);
      return result;
    }
    document.addEventListener('selectionchange', lookSoon);
    api.chosen = function () { return chosen; };
    api.letGo = function () { choose(null); };
    el.keepWords.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    el.keepWords.addEventListener('click', function () {
      if (chosen && current.reader) sayKept(keepChosen());
    });
    function sayKept(result) {
      if (!result) return;
      if (result.added) App.motion.once(el.toggleBookmark, 'dropping');
      setStatus(S(result.added ? 'bookmark.added' : 'bookmark.removed'), 1600);
    }
    /* The keyboard has no edge to approach: reaching one of its buttons is
       asking for it. */
    el.slip.addEventListener('focusin', function (ev) {
      if (ev.target.matches(':focus-visible')) tuckSlip(false);
    });

    /* Nor has a finger: a tap on plain text shows the slip and puts it away.
       Not a tap that did something already -- a link and a mark both say so
       through preventDefault -- nor one that ends a selection, nor one that
       turns the page. A phone that is scrolling needs none of this, and a mouse
       has the edge. */
    el.viewer.addEventListener('click', function (ev) {
      if (!current.reader || ev.defaultPrevented || again(ev)) return;
      if (focusMode.on) return;
      if (isNarrow() ? !pagedOn() : byMouse) return;
      if ((pagedOn() && sideAt(ev.clientX, ev.clientY)) || selecting()) return;
      tuckSlip(!el.slip.classList.contains('tucked'));
    });

    /* Leaving fullscreen by the browser's own route -- its Esc, or the window
       button -- means leaving the mode, not sitting in it half-applied.
       Both spellings, because goFullscreen and leaveFullscreen both fall back
       to the prefixed calls: a browser that can only ENTER by the webkit route
       would otherwise have no way back out, which is the half-applied state
       this listener exists to prevent. */
    function onFullscreenChange() {
      if (document.fullscreenElement || document.webkitFullscreenElement) return;
      if (focusMode.on) setFocus(false);
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    el.toggleFocus.addEventListener('click', function () { setFocus(!focusMode.on); });
    syncFocus();
    api.setFocus = setFocus;
    api.focusOn = function () { return focusMode.on; };

    syncExportLabel();
    /* The button that does the work names the format, where the format is
       chosen. The bar's is only a way in, and says the same at every width. */
    function syncExportLabel() {
      el.exportRun.textContent =
        S('panel.export.run', { format: S('format.' + current.format) });
    }

    /* Crossing the breakpoint only has to clear transient state: the default
       for each layout already comes from CSS. */
    function settleForWidth() {
      /* The layout has just changed which element scrolls, so the reader is
         holding the wrong one. FIRST, because setFocus and applyPaged below
         both rebuild the scroller from the factory named here -- run last, they
         built it from the previous width's and briefly held a container that
         no longer scrolls. The reader keeps the place itself: capturing here
         would be too late, since the stylesheet has already relaid the page. */
      if (current.reader) current.reader.setScroller(scrollerFor());
      /* Focus mode is a desktop state, and the button that leaves it is not
         shown below the breakpoint.

         An explicit null anchor rather than none: the breakpoint has already
         moved, so there is no live position left to read and the reader should
         fall back to the one it settled on while the old layout was still up. */
      setFocus(false, null);
      closeDropdowns(null);
      tuckSlip(false);
      syncExportLabel();
      /* The preference outlives the width. It used to be dropped on the way
         down -- a phone could not paginate -- and restored on the way back up;
         now it simply holds, and the layout either side of the breakpoint
         gives the column a box to break into. */
      applyPaged(pagedPref());
      syncFocus();
    }
    if (narrowQuery.addEventListener) narrowQuery.addEventListener('change', settleForWidth);
    else if (narrowQuery.addListener) narrowQuery.addListener(settleForWidth);

    /* Re-settle on resize as well. A frame laid out before it reaches its
     * final width evaluates as narrow at init, and if the media-query change
     * event is missed the reader holds the wrong scroller. Only acts when the
     * breakpoint side actually changed, so it stays cheap. */
    var wasNarrow = isNarrow();
    /* Column geometry is in pixels, so a resized window has to re-derive it.
       Debounced because a drag fires this continuously and each one re-renders
       the chapter; the reader ignores the call unless it is paginating. */
    var repaginateTimer = null;
    window.addEventListener('resize', function () {
      if (isNarrow() !== wasNarrow) { wasNarrow = isNarrow(); settleForWidth(); }
      if (repaginateTimer) clearTimeout(repaginateTimer);
      repaginateTimer = setTimeout(function () {
        if (current.reader) current.reader.repaginate();
      }, 150);
    });
    $('reportClose').addEventListener('click', function () { closeDropdowns(null); });
    current.keys = App.keys.create({
      reader: function () { return current.reader; },
      toggleToc: function () { el.toggleContents.click(); },
      toggleSource: function () { el.toggleSource.click(); },
      toggleMarks: function () { if (!el.toggleMarks.disabled) el.toggleMarks.click(); },
      fontBigger: function () { $('fontBigger').click(); },
      fontSmaller: function () { $('fontSmaller').click(); },
      toggleFocus: function () { setFocus(!focusMode.on); }
    });

    /* The label is the table's now, filled by apply() like every other one --
       this was the last piece of interface text written in JS, and the sweep
       that looks for stragglers could never have caught it, "Vim" being Latin
       in both languages. */
    function syncVim() {
      var on = current.keys.isEnabled();
      el.toggleVim.classList.toggle('active', on);
      el.toggleVim.setAttribute('aria-pressed', String(on));
    }
    el.toggleVim.addEventListener('click', function () {
      current.keys.toggle();
      syncVim();
      if (current.keys.isEnabled()) current.keys.showHelp();
    });
    syncVim();

    populateFontStyles('', current.presetId);
    el.fontStyle.addEventListener('change', function () {
      if (current.reader) current.reader.setFontStyle(this.value);
    });
    /* Coalesced, like the resize that re-paginates. One drag of either slider
       fires `input` about five times, and each one re-renders the whole
       chapter: the five overlapping renders raced over the reader's single
       pending-anchor slot, four of them found it already taken and fell back to
       the top of the chapter, so dragging 行寬 threw the reader out of the
       passage it was meant to be adjusting. Only the last value matters, and
       at 3,000 paragraphs the four discarded renders cost ~95ms of the drag. */
    function slide(fn) {
      var timer = null;
      return function () {
        fillTrack(this);
        var value = parseFloat(this.value);
        if (timer) clearTimeout(timer);
        timer = setTimeout(function () {
          timer = null;
          if (current.reader) fn(value);
        }, 120);
      };
    }
    el.lineHeight.addEventListener('input', slide(function (v) {
      current.reader.setLineHeight(v);
    }));
    el.measure.addEventListener('input', slide(function (v) {
      current.reader.setMeasure(v);
    }));

    /* The one place that knows the whole interface.
     *
     * apply() only reaches markup carrying data-i18n, and a good half of the
     * chrome is neither: option lists built in JS, buttons that name their own
     * state, the shelf, the table of contents. Every one of them has to be
     * rebuilt here, and the test walks the interface afterwards looking for
     * anything left in the language we just left. */
    function relabel() {
      App.strings.apply(document);
      populateThemes();
      populatePresets();
      populateAligns();
      populateFormats();
      syncExportLabel();
      syncPaged();
      syncMarks();
      /* Rebuilds the table of contents and the title as well, which is where
         the "no table of contents" line lives. */
      syncSource();
      if (current.book && current.reader) {
        var wasFont = el.fontStyle.value;
        populateFontStyles(bookLanguage(current.book), current.presetId);
        if (wasFont) el.fontStyle.value = wasFont;
      }
      if (current.book) renderReport(current.book, current.fontReport);
      renderBookmarks();
      if (api.renderPosition) api.renderPosition();
      if (current.reader) current.reader.drawSeal();
      renderLibrary();
      if (!current.reader) nameLanding();
    }

    /* One button, two languages: press it and you are in the other one. Its own
       label is filled by apply() during relabel(), like every other label. In
       two places, because Aa is out of reach on the front page. */
    [el.lang, el.langLanding].forEach(function (button) {
      button.addEventListener('click', function () {
        App.strings.setLocale(App.strings.locale() === 'zh' ? 'en' : 'zh');
        relabel();
      });
    });

    /* "Publisher" is the default and the honest one: most EPUBs set their own
       alignment, and overriding it unasked is not this reader's business. */
    function populateAligns() {
      var was = el.align.value;
      el.align.textContent = '';
      ['default', 'left', 'justify'].forEach(function (id) {
        var opt = document.createElement('option');
        opt.value = id;
        opt.textContent = S('align.' + id);
        el.align.appendChild(opt);
      });
      if (was) el.align.value = was;
    }
    populateAligns();
    el.align.addEventListener('change', function () {
      if (current.reader) current.reader.setAlign(this.value);
    });

    /* EPUB first: it is what puts the book on a reader, and the rest are for
       getting the text somewhere else. */
    function populateFormats() {
      el.exportFormat.textContent = '';
      ['epub', 'html', 'md', 'txt'].forEach(function (id) {
        var opt = document.createElement('option');
        opt.value = id;
        opt.textContent = S('format.' + id);
        el.exportFormat.appendChild(opt);
      });
      el.exportFormat.value = current.format;
    }
    populateFormats();
    el.exportFormat.addEventListener('change', function () {
      current.format = this.value;
      syncExportLabel();
    });
    el.exportRun.addEventListener('click', doExport);

    el.toggleSource.addEventListener('click', async function () {
      if (!current.reader) return;
      await App.motion.turn('turning', async function () {
        if (!current.reader) return;
        await current.reader.setSource(
          current.reader.state.source === 'original' ? 'converted' : 'original');
        syncSource();
      });
    });
    /* One button both ways. The list it feeds is under it, and the button
       changes its word; the status line says it as well, for a screen reader. */
    el.toggleBookmark.addEventListener('click', function () {
      if (!current.reader) return;
      sayKept(chosen ? keepChosen() : current.reader.toggleBookmark());
    });

    $('toggleMarks').addEventListener('click', function () {
      var next = !current.reader.state.showMarks;
      current.reader.setShowMarks(next);
      syncMarks();
    });
    $('fontBigger').addEventListener('click', function () {
      current.reader.setFontScale(Math.min(2.2, current.reader.state.fontScale + 0.1));
    });
    $('fontSmaller').addEventListener('click', function () {
      current.reader.setFontScale(Math.max(0.7, current.reader.state.fontScale - 0.1));
    });

    document.addEventListener('keydown', function (ev) {
      /* From the front page, back to the book it was opened from. */
      if (ev.key === 'Escape' && !current.reader && current.book) {
        openStored(currentEntry(), rowOfCurrent());
        return;
      }
      if (!current.reader || !el.landing.classList.contains('hidden')) return;
      if (current.keys && current.keys.helpVisible()) return;
      /* Escape, and nothing else. The arrows and PageUp/PageDown were bound
         here too until reader/keys.js gave the same four keys to readers who do
         not use vim: both listeners sit on document, neither stops the other,
         so one press of ArrowRight turned TWO pages -- and at a chapter edge,
         skipped two chapters. ArrowDown was the tell, being bound in one place
         only. The text keys live with the rest of the keyboard now; what is
         left here is the one key that is about the chrome rather than the text.
         There is no form-field guard below any more because there is nothing
         left to guard -- anything added here wants one, and Escape stays above
         it, being the way out of focus mode wherever the keyboard happens to
         be. */
      if (ev.key !== 'Escape') return;
      var from = openDropdown();
      if (from) {
        /* Back to the button on the slip that leads there, if the keyboard was
           in the window that is closing, or to the number of the note. */
        var inside = from.panel.contains(document.activeElement);
        closeDropdowns(null);
        if (inside && from === noteWindow) from.link.focus({ preventScroll: true });
        else if (inside) (el.slip.contains(from.btn) ? from.btn : el.toggleContents).focus();
        return;
      }
      if (focusMode.on) setFocus(false);
    });
  }

  App.ui = { init: init, loadBuffer: loadBuffer, current: current,
             highlightToc: highlightToc,
             contentsOpen: function () { return !el.contents.classList.contains('hidden'); },
             focusOn: function () { return !!api.focusOn && api.focusOn(); },
             setFocus: function (on) { if (api.setFocus) api.setFocus(on); },
             renderLibrary: renderLibrary, showLanding: showLanding,
             tintFromShelf: tintFromShelf };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window.App = window.App || {});
