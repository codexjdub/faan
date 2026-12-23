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
     will collapse its own chrome; above it an inner container does. The inset
     is the bar across the top, which the anchor measures from -- without it a
     restored position sits that far underneath it. */
  function scrollerFor() {
    /* The bar's height whether or not it is currently tucked. Letting the
       inset follow the tuck made capture and restore disagree by 57px
       whenever the two happened on opposite sides of a scroll: a constant is
       slightly conservative while the bar is away, and always consistent. */
    function inset() { return el.topbar ? el.topbar.offsetHeight : 0; }
    if (isNarrowScreen()) return function () { return App.reader.documentScroller(inset); };
    return function (mount) { return App.reader.elementScroller(mount.parentNode, inset); };
  }

  /* Decided here for the same reason the scroller is: the breakpoint lives on
     this side, not in the reader. A phone gets a flat margin above and below
     the page, where the share of the window the reader works out for a wider
     one would cost it a line or two. Above the breakpoint, zero: that share. */
  var PHONE_PAGE_MARGIN = 32;
  function pageMarginFor() {
    return isNarrowScreen() ? PHONE_PAGE_MARGIN : 0;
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

  function show(node, visible) { node.classList.toggle('hidden', !visible); }

  /* The fixed chrome's height, written where the stylesheet can reach it.
     Both strips are position: fixed, so the reading column reserves
     their height as padding -- and that reservation used to be two literals,
     58px each, measured by hand. One of them went stale the moment the bar's
     padding moved and left 7px of every chapter underneath the bar. This is
     the same measurement the scroller's inset already takes; taking it once
     and publishing it means the two cannot disagree.

     A zero is not a measurement. Both strips are hidden while the landing page
     is up, so the first call of all reads 0 for each -- publishing that
     reserves nothing and puts the opened book straight under the bar. Only a
     real height is written, and the CSS fallback holds until one exists. */
  function syncChrome() {
    var root = document.documentElement.style;
    var top = el.topbar ? el.topbar.offsetHeight : 0;
    var bottom = el.pager ? el.pager.offsetHeight : 0;
    /* Without the strip an iPhone keeps for its home indicator, which comes
       and goes with Safari's own bar. The stylesheet adds that itself. */
    if (bottom) {
      var pad = window.getComputedStyle(el.pager);
      bottom -= Math.round(parseFloat(pad.paddingBottom) - parseFloat(pad.paddingTop));
    }
    if (top) root.setProperty('--chrome-top', top + 'px');
    if (bottom) root.setProperty('--chrome-bottom', bottom + 'px');
  }


  /* Written to both lines: the landing page's own, and the reader's, since the
     landing one is hidden the moment a book opens.

     A message that reports something done, rather than work under way, is
     given a hold and goes by itself. The reader's line floats over the text
     (see .status-line), so one that stayed -- the export's, which nothing ever
     cleared -- would sit on the page for good. A later message cancels the
     hold, so it can never clear words it did not write. */
  var NOTE_MS = 5000, WARN_MS = 8000;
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
          reader.goToPath(n.path, n.fragment);
          if (api.setDrawer) api.setDrawer(false);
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

  function titleFor(book, useOriginal) {
    var meta = useOriginal && book.metadata.original ? book.metadata.original : book.metadata;
    return meta.title || current.filename;
  }

  /* Re-label the chrome for whichever text is on screen. */
  function syncMarksLabel() {
    if (!el.toggleMarks || !current.reader) return;
    var on = current.reader.state.showMarks;
    el.toggleMarks.textContent = S(on ? 'panel.marks.hide' : 'panel.marks.show');
    el.toggleMarks.classList.toggle('active', on);
    el.toggleMarks.setAttribute('aria-pressed', String(!!on));
  }


  function syncSource() {
    var original = current.reader && current.reader.state.source === 'original';
    el.toggleSource.textContent =
      S(original ? 'reader.source.converted' : 'reader.source.original');
    el.toggleSource.classList.toggle('active', original);
    el.toggleSource.setAttribute('aria-pressed', String(!!original));
    el.banner.classList.toggle('hidden', !original);
    el.toggleMarks.disabled = original;
    if (current.book) {
      el.title.textContent = titleFor(current.book, original);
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

  /* The list outruns the sidebar on any real book -- 69 entries in the sample,
     where chapter 31 sits 941px down and chapter 61 over 2000 -- so opening
     目錄 mid-book showed the beginning and left you to hunt for where you are.
     `nearest` is what keeps it from being annoying: an entry already on screen
     does not move, so clicking through the list never makes it jump. */
  function revealCurrentInToc() {
    var current = el.toc.querySelector('a.current');
    if (current && current.scrollIntoView) current.scrollIntoView({ block: 'nearest' });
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

  function renderBookmarks() {
    if (!el.bookmarks) return;
    var marks = current.reader ? current.reader.bookmarks() : [];
    show(el.bookmarks, marks.length > 0);
    el.bookmarkList.textContent = '';
    marks.forEach(function (bm) {
      var row = document.createElement('div');
      row.className = 'bookmark-row';

      var go = document.createElement('button');
      go.type = 'button';
      go.className = 'go';
      var label = document.createElement('span');
      label.className = 'label';
      var said = quoted(bm.label);
      var chapter = chapterFor(bm.path), name = chapter.name;
      /* Made at the head of a chapter, a bookmark is labelled with the heading,
         which is the chapter's name again: the same words on both lines. Then
         one line, whichever of the two says more. One made under 原文 has the
         heading in simplified, which is still the same name, and is given in
         the form the rest of the list is in. */
      var same = sameWords(said, name);
      var once = same || sameWords(said, chapter.original);
      label.textContent = !once ? (said || S('bookmark.unlabelled'))
        : (same && words(said).length > words(name).length ? said : name);
      go.appendChild(label);
      if (!once) {
        var where = document.createElement('span');
        where.className = 'where';
        where.textContent = name;
        go.appendChild(where);
      }
      go.addEventListener('click', function () {
        current.reader.goToBookmark(bm);
        if (api.setDrawer) api.setDrawer(false);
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
  }

  /* Whether the spot on screen is one of them. Asked on every scroll, with the
     progress figure, so the button is right without anyone pressing it. */
  function syncBookmark() {
    if (!el.toggleBookmark) return;
    var on = !!(current.reader && current.reader.bookmarkAt());
    el.toggleBookmark.classList.toggle('active', on);
    el.toggleBookmark.setAttribute('aria-pressed', String(on));
    el.toggleBookmark.title = S(on ? 'bar.bookmark.remove.title' : 'bar.bookmark.title');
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

  async function loadBuffer(buffer, filename) {
    clearError();
    setStatus(S('status.reading', { name: filename }));

    var book;
    try {
      book = await App.parse.load(buffer);
    } catch (e) {
      /* The parser's and the zip library's words are English and meant for
         whoever is debugging -- "Can't find end of central directory : is this
         a zip file ?" and a URL -- in an interface that is otherwise Chinese.
         They go to the console; the reader is told what they mean. */
      if (window.console) console.warn(e);
      setStatus('');
      showError(S(e && e.code === 'drm' ? 'error.drm' : 'error.notEpub'));
      return;
    }

    setStatus(S('status.converting'));
    await new Promise(function (r) { setTimeout(r, 0); });   // let the status paint

    try {
      await App.convert.book(book, current.presetId, function (fraction, path) {
        setStatus(S('status.converting.pct', { pct: Math.round(fraction * 100) }));
      });
    } catch (e) {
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

    /* Only now, with the new book read and converted, does the one on screen
       close. Closing it first meant a file that failed either step left the
       reader torn down under the old title and contents -- a blank page --
       with its error sent to the landing page, which is hidden while reading. */
    if (current.reader) { current.reader.destroy(); current.reader = null; }

    current.book = book;
    current.buffer = buffer;
    current.filename = filename;

    el.title.textContent = book.metadata.title || filename;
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

    /* Chapter count plus how far through the book, which the index alone does
       not tell you when chapters differ in length by an order of magnitude. */
    var pos = { index: 0, total: 0 };
    function renderPosition() {
      var pct = current.reader ? current.reader.progress() : null;
      var page = current.reader ? current.reader.pagePosition() : null;
      /* Three facts, not two spellings of one. The page counts this CHAPTER
         and the percentage measures the whole BOOK, so showing pages instead
         of the percentage -- which is what paginating did at first -- quietly
         took away the only number that says how much of the book is left.
         Digits either way, so neither needs a word in either language. */
      var tail = (page ? ' · ' + page.page + '/' + page.pages : '') +
                 (pct === null ? '' : ' · ' + Math.round(pct * 100) + '%');
      el.position.textContent = (pos.index + 1) + ' / ' + pos.total + tail;
      /* The bar's own ground draws the same figure the text just spelled out,
         from the same variable, so the two cannot drift apart. Kept to two
         decimals rather than rounded like the text: this one is a length, and
         a whole book stepping 1% at a time would visibly jump. */
      if (el.pager) {
        el.pager.style.setProperty('--read',
          pct === null ? '0%' : (pct * 100).toFixed(2) + '%');
      }
      /* Here rather than on the chapter event, because paginating, the ends of
         the book are reached by turning a page and no chapter event fires. Left
         on the chapter event with a `!paged` guard, both buttons stayed lit and
         inert at the last page of the last chapter -- clicking did nothing and
         nothing said so. */
      if (!current.reader) return;
      el.prev.disabled = current.reader.atBookStart();
      el.next.disabled = current.reader.atBookEnd();
      syncBookmark();
    }

    reader.on('chapter', function (e) {
      reader.state.path = e.path;
      pos.index = e.index;
      pos.total = e.total;
      /* A new chapter starts at the top, so on a phone that scrolls the pager
         belongs on screen. Everywhere else the bars answer to the pointer or
         to a tap, and turning into a chapter is neither. */
      if (api.tuckPager && isNarrowScreen() && !reader.state.paged) api.tuckPager(false);
      if (api.pageTurned) api.pageTurned();
      /* Where the render LEFT the page, not zero. The position has already been
         put back by the time this fires, but its scroll event has not arrived
         yet -- and measured against zero that event reads as the reader having
         scrolled down the whole way, which tucked both strips. Reopening a
         book part way through showed a phone nothing but text. */
      lastViewerScroll = api.readingTop ? api.readingTop() : 0;
      renderPosition();
      highlightToc(e.path);
      renderBookmarks();
    });
    reader.on('progress', function () {
      renderPosition();
      highlightToc(reader.state.path);
      if (api.pageTurned) api.pageTurned();
    });
    /* The list changes only when a bookmark does; the BUTTON changes as the
       reader moves, which is why the two are separate. */
    reader.on('bookmarks', function () { renderBookmarks(); syncBookmark(); });
    /* Only offered once a link has actually been followed -- a button that is
       usually inert is worse than no button. */
    reader.on('trail', function (e) { el.back.hidden = e.depth === 0; });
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
    setShelfOpen(false);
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
        return renderLibrary().then(renderShelf);
      });
    }

    show(el.landing, false);
    show(el.chrome, true);
    /* Now that both strips are laid out, and not before: see syncChrome. */
    syncChrome();
    setStatus('');

    await reader.resume();
    populateFontStyles(bookLanguage(book), current.presetId);
    el.fontStyle.value =
      App.readingFonts.effectiveStyle(reader.state.fontStyle, bookLanguage(book));
    syncMarksLabel();
    el.lineHeight.value = reader.state.lineHeight;
    el.measure.value = reader.state.measure;
    el.align.value = reader.state.align;
    syncQuotes();
    syncSource();
    if (api.syncPaged) api.syncPaged();
    if (api.barsOnOpen) api.barsOnOpen();
  }

  /* ---- saved books ---- */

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
      var bytes = await App.library.load(entry.id);
      if (!bytes) throw new Error(S('error.gone'));
      await loadBuffer(bytes, entry.title);
      ok = true;
    } catch (e) {
      setStatus('');
      showError(S('error.open', { message: e.message }));
    }
    if (row) row.classList.remove('busy');
    opening = false;
    return ok;
  }

  async function storedBooks() {
    try { return await App.library.list(); } catch (e) { return []; }
  }

  /* The character that stands in for a missing cover.
   *
   * Leading decoration is stripped, because 《圍城》 filed under 《 distinguishes
   * nothing -- and neither does 【完結】圍城 under 【. Matching "not a letter or
   * a digit" rather than listing the brackets is what keeps that true: the
   * enumerated list this started as held 《「〈 and missed 【『〔（, which are the
   * ones a scraped Chinese title actually carries.
   *
   * A whole bracketed GROUP goes too, but only when something follows it, and
   * that condition is the entire rule: 【完結】圍城 is a tag stuck in front of a
   * title, so a shelf of them would otherwise agree on 完 instead of agreeing
   * on 【 -- the same collapse, one character along -- while 《圍城》 is the
   * title itself wearing brackets and must keep 圍.
   *
   * Brackets only, never quotation marks: 【】（）〔〕 tag a title from outside,
   * but “ ” open a word INSIDE one, so `The “Genius” Myth` belongs to G and
   * not to M. Those fall to the character strip above instead.
   *
   * An English article is stripped too, since "The Left Hand of Darkness" and
   * "The Dispossessed" both coming out as T is the one thing a placeholder
   * must not do. It needs the book's LANGUAGE: a leading "A" is an article in
   * English and a preposition in Spanish, so "A sangre fría" would file under
   * S. Only a book that says it is English gets the rule.
   *
   * The two strips alternate until the string stops changing. Running either
   * once leaves the other's leftovers: brackets-then-article sent
   * `The “Genius” Myth` to “, and article-then-brackets would send
   * `《The Dispossessed》` to T.
   *
   * Array.from, not charAt: a title can open with an astral character -- 𠮟,
   * or 𡻕, which is in this app's own ambiguity table under 岁 -- and taking
   * one code UNIT of a surrogate pair paints a replacement box. Same hazard,
   * same fix, as reader/nav.js.
   *
   * A title that survives none of this leaves the frame empty, which is still
   * the right width. */
  var BRACKETED_PREFIX = /^\p{Ps}\P{Pe}*\p{Pe}\s*(?=[\p{L}\p{N}])/u;
  var LEADING_DECORATION = /^[^\p{L}\p{N}]+/u;
  var ENGLISH_ARTICLE = /^(the|a|an)\s+/i;
  function initialOf(title, language) {
    var english = /^en/i.test(String(language || ''));
    var t = String(title || ''), prev;
    do {
      prev = t;
      t = t.replace(BRACKETED_PREFIX, '').replace(LEADING_DECORATION, '');
      if (english) t = t.replace(ENGLISH_ARTICLE, '');
    } while (t !== prev);
    return (Array.from(t)[0] || '').toUpperCase();
  }

  /* The landing page's library and the reader's shelf are one list in two
   * sets of clothes: same rows, same removal, different class names, subtitle
   * and pick action. The class names stay distinct because the two are
   * styled — and tested — separately. */
  /* Blob URLs are per render and per list -- the two lists render
     independently. Kept out of renderRows so the paths that return WITHOUT
     rendering can release the previous batch too: removing your last book
     returns early on an empty list, which used to leave that book's cover
     decoded and pinned for the life of the page. */
  function releaseCovers(list) {
    (list.__covers || []).forEach(URL.revokeObjectURL);
    list.__covers = [];
  }

  function renderRows(config, books, currentId) {
    releaseCovers(config.list);
    config.list.textContent = '';
    books.forEach(function (entry) {
      /* What this book is called, decided once. The initial used to come from
         the raw title while the name beside it used the fallback, so an
         untitled book got "（未命名）" in the text and an empty box next to it --
         two answers to one question, ten lines apart. */
      var shown = entry.title || S('shelf.untitled');

      var row = document.createElement('div');
      row.className = config.row + (entry.id === currentId ? ' current' : '');

      var pick = document.createElement('button');
      pick.type = 'button';
      pick.className = config.pick;

      /* byteLength, not truthiness: a zero-length Uint8Array is an object and
         so is truthy, and a 0-byte cover.png in the manifest would take the
         image branch and draw an empty frame with no initial in it -- the
         degraded row this whole change exists to remove. */
      if (entry.cover && entry.cover.byteLength !== 0) {
        var img = document.createElement('img');
        img.className = 'cover';
        img.alt = '';
        img.loading = 'lazy';
        var url = URL.createObjectURL(
          new Blob([entry.cover], { type: entry.coverType || 'image/jpeg' }));
        config.list.__covers.push(url);
        img.src = url;
        pick.appendChild(img);
      } else {
        /* A book with no cover still occupies the cover's box. Leaving it out
           started the title 46px left of its neighbours' in the library list
           and 34px in the shelf, so a list holding both kinds had no straight
           edge to read down. */
        var blank = document.createElement('span');
        blank.className = 'cover blank';
        blank.setAttribute('aria-hidden', 'true');   /* the title is right beside it */
        blank.textContent = initialOf(shown, entry.language);
        pick.appendChild(blank);
      }

      /* Title and subtitle share a column so the cover can sit beside them
         rather than above: the shelf's button stacks its children. */
      var text = document.createElement('span');
      text.className = 'text';
      var name = document.createElement('span');
      name.className = config.name;
      name.textContent = shown;
      var meta = document.createElement('span');
      meta.className = config.meta;
      meta.textContent = config.subtitle(entry, currentId);
      text.appendChild(name);
      text.appendChild(meta);
      pick.appendChild(text);
      pick.addEventListener('click', function () { config.onPick(entry, row); });

      var drop = document.createElement('button');
      drop.type = 'button';
      drop.className = config.drop;
      drop.textContent = '×';
      drop.title = S('shelf.remove');
      drop.setAttribute('aria-label', S('shelf.removeNamed', { title: shown }));
      drop.addEventListener('click', async function (ev) {
        ev.stopPropagation();
        await App.library.remove(entry.id);
        await renderLibrary();
        await renderShelf();
      });

      row.appendChild(pick);
      row.appendChild(drop);
      config.list.appendChild(row);
    });
  }

  /* ---- 封面: the picture that comes out of a book -------------------------
     Everything else about that theme is in the stylesheet. --wash is not: it
     is the cover of whatever you read last, so the page -- the reading page
     included -- is tinted by what you are actually reading.

     The picture goes through a 24x36 canvas and reaches CSS as a data URI --
     the browser's own upscaling is the blur. That is about 1.8KB, costs a
     phone nothing next to a 60px filter, and leaves no object URL behind;
     releaseCovers() above exists because that last part is easy to get wrong.

     It was going to set --accent from the cover too, so the app's one accent
     would be the book's own colour. Measured against the only two real covers
     to hand, that does not work: one is achromatic -- no colour above sat 0.25
     anywhere in it, at any sampling resolution -- and on the other the most
     common saturated colour is 6% of the image and muddy, still 6% at 128x192,
     so it is not a resolution problem. An accent that comes out grey is worse
     than a chosen one. Clearing still happens first and unconditionally: an
     inline custom property on :root outranks every theme block in the sheet,
     so a --wash left behind would paint the next theme's page too. */
  var washedId = null;

  function clearWash() {
    document.documentElement.style.removeProperty('--wash');
    washedId = null;
  }

  async function paintWash(books) {
    if (App.theme.current() !== 'cover') { clearWash(); return; }
    if (!books) books = await storedBooks();
    /* The book you are in, and only that one: list() is sorted
       most-recently-opened first, so it is the first record. This used to walk
       on past a book with no cover to the next one that had one, which washed
       the pages of a coverless book with some other book's art -- the one
       thing the theme must not do. No cover is the plain ground.
       byteLength, not truthiness -- the same 0-byte cover the shelf guards
       against would otherwise wash the page with nothing. */
    var book = books[0];
    if (!book || !book.cover || !book.cover.byteLength) { clearWash(); return; }
    if (book.id === washedId) return;
    try {
      var bmp = await createImageBitmap(
        new Blob([book.cover], { type: book.coverType || 'image/jpeg' }));
      var cv = document.createElement('canvas');
      cv.width = 24; cv.height = 36;
      var ctx = cv.getContext('2d');
      ctx.drawImage(bmp, 0, 0, 24, 36);
      /* Then averaged with its own neighbours, 49 copies each a pixel apart.
         The browser smooths this up to the whole window by drawing straight
         lines between pixels, so one dark pixel beside a light one -- a stroke
         of a large title -- came out as a hard-cornered blob fifty pixels
         across, sitting behind the text. The nth copy goes on at 1/n, which is
         a running mean. Six pixels oversize, so no offset uncovers an edge. */
      var soft = document.createElement('canvas');
      soft.width = 24; soft.height = 36;
      var sctx = soft.getContext('2d'), n = 0;
      for (var dy = -6; dy <= 0; dy++) {
        for (var dx = -6; dx <= 0; dx++) {
          sctx.globalAlpha = 1 / ++n;
          sctx.drawImage(cv, dx, dy, 30, 42);
        }
      }
      var uri = 'url(' + soft.toDataURL('image/jpeg', 0.9) + ')';
      /* Checked again on the way OUT, not just on the way in. Decoding is
         asynchronous and the theme can change while it runs, so a paint begun
         for 封面 can land after you have already left it: clearing first cannot
         cancel work already in flight, and the property it writes outranks
         every theme block in the sheet. Reproduced at an 8ms gap. */
      if (App.theme.current() !== 'cover') { clearWash(); return; }
      document.documentElement.style.setProperty('--wash', uri);
      washedId = book.id;
    } catch (e) {
      /* A cover the decoder will not take is not worth a broken page -- and
         is remembered as tried, which clearWash() alone would not do. It nulls
         washedId, so the one cover that can never work would be the only one
         re-decoded on every render, for as long as it stayed the book you were
         in. Leaving the theme clears the memo and allows one more attempt. */
      clearWash();
      washedId = book.id;
    }
  }

  /* The two opening screens. Nothing shows until the shelf has been read, or a
     reader with books would see the empty one flash past first. */
  function settleLanding(books) {
    el.landing.classList.toggle('has-books', books);
    el.landing.classList.remove('pending');
  }

  async function renderLibrary() {
    if (!App.library.available()) {
      releaseCovers(el.libraryList); show(el.library, false); settleLanding(false);
      await paintWash([]); return;
    }

    var books = await storedBooks();
    if (!books.length) {
      releaseCovers(el.libraryList); show(el.library, false); settleLanding(false);
      await paintWash([]); return;
    }

    renderRows({
      list: el.libraryList,
      row: 'library-row', pick: 'open', name: 'name', meta: 'meta', drop: 'remove',
      subtitle: function (entry) {
        return formatSize(entry.size) +
          (entry.lastOpenedAt ? ' · ' + formatWhen(entry.lastOpenedAt) : '');
      },
      onPick: openStored
    }, books, null);

    /* Added up from the rows above, so the total IS the rows and can be
       checked by eye. It used to come from navigator.storage.estimate(),
       which answers a different question -- everything this origin has
       stored, including the 1.6MB app itself and, on WebKit, IndexedDB space
       the browser has not reclaimed yet. One 382KB book read as 17.2MB under
       a line that says it is reporting the books. Covers are stored beside a
       book but are not counted: they are not the book, and counting them
       would break the match with the rows. */
    var bytes = books.reduce(function (n, b) { return n + (b.size || 0); }, 0);
    el.libraryNote.textContent = S('library.count', {
      n: books.length,
      size: bytes ? S('library.usage', { size: formatSize(bytes) }) : ''
    });
    show(el.library, true);
    settleLanding(true);
    /* Handed the list this function already read, rather than reading it
       again: two IndexedDB round trips to paint one background. */
    await paintWash(books);
  }

  /* ---- the shelf, inside the reader ----
   *
   * The shelf opens from its own button on the bar rather than sharing the
   * sidebar with the table of contents: they answer different questions --
   * "where am I in this book" versus "which book" -- and nesting one inside
   * the other made the second hard to find.
   */
  function setShelfOpen(open) {
    el.shelfPanel.classList.toggle('hidden', !open);
    el.toggleShelf.classList.toggle('active', open);
    el.toggleShelf.setAttribute('aria-expanded', String(open));
    if (open) renderShelf();
  }

  async function switchToBook(entry) {
    if (current.book && App.library.idFor(current.book) === entry.id) {
      setShelfOpen(false);
      return;
    }
    if (await openStored(entry)) setShelfOpen(false);
  }

  async function renderShelf() {
    if (!el.shelfPanel) return;
    if (!App.library.available()) {
      releaseCovers(el.shelfList);
      el.shelfList.textContent = '';
      el.shelfNote.textContent = App.library.reason();
      return;
    }

    var books = await storedBooks();
    var currentId = current.book ? App.library.idFor(current.book) : null;

    renderRows({
      list: el.shelfList,
      row: 'shelf-row', pick: 'pick', name: 't', meta: 's', drop: 'drop',
      subtitle: function (entry, id) {
        return formatSize(entry.size) + (entry.id === id ? ' · ' + S('shelf.reading') : '');
      },
      onPick: switchToBook
    }, books, currentId);

    el.shelfNote.textContent = books.length
      ? S('shelf.count', { n: books.length })
      : S('shelf.empty');
  }

  function readFile(file) {
    var reader = new FileReader();
    reader.onload = function () { loadBuffer(reader.result, file.name); };
    reader.onerror = function () { showError(S('error.unreadable')); };
    reader.readAsArrayBuffer(file);
  }

  /* ---- export ---- */

  async function doExport() {
    if (!current.book) return;
    el.exportRun.disabled = true;
    setStatus(S('status.exporting'));
    try {
      /* Covers the archive write, which is the slow part on a large book.
         The passes before it are fast enough not to need their own reporting. */
      var summary = await App.export.buildFile(current.book, {
        overrides: current.reader ? current.reader.overrides() : {},
        punctuation: quotesOn(),
        format: current.format
      }, function (fraction) {
        setStatus(S('status.exporting.pct', { pct: Math.round(fraction * 100) }));
      });
      App.export.download(summary.blob, App.export.filenameFor(current.book, current.format));
      setStatus(S('status.exported', { name: App.export.filenameFor(current.book, current.format) }) +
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
    el.title = $('bookTitle');
    el.viewer = $('viewer');
    el.toc = $('toc');
    el.bookmarks = $('bookmarks');
    el.bookmarkList = $('bookmarkList');
    el.toggleBookmark = $('toggleBookmark');
    el.shelfPanel = $('shelfPanel');
    el.shelfList = $('shelfList');
    el.shelfNote = $('shelfNote');
    el.toggleShelf = $('toggleShelf');
    el.openNew = $('openNew');
    el.sidebar = $('sidebar');
    el.prev = $('prev');
    el.pager = document.querySelector('.pager');
    el.topbar = $('topbar');
    el.back = $('back');
    el.next = $('next');
    el.position = $('position');
    el.docBtn = $('docBtn');
    el.reportPanel = $('reportPanel');
    el.reportBody = $('reportBody');
    el.swatches = $('swatches');
    el.themeLanding = $('themeLanding');
    el.toggleSource = $('toggleSource');
    el.toggleVim = $('toggleVim');
    el.toggleFocus = $('toggleFocus');
    el.togglePaged = $('togglePaged');
    el.lang = $('lang');
    /* By id, like every other piece of chrome. The one element reached for by
       class was the bar, and a rename would have returned null and silently
       zeroed an inset rather than failing. */
    el.app = $('app');
    el.fontStyle = $('fontStyle');
    el.lineHeight = $('lineHeight');
    el.measure = $('measure');
    el.align = $('align');
    el.exportFormat = $('exportFormat');
    el.docPanel = $('docPanel');
    el.exportRun = $('exportRun');
    el.toggleSidebar = $('toggleSidebar');
    el.aaBtn = $('aaBtn');
    el.aaPanel = $('aaPanel');
    el.backdrop = $('drawerBackdrop');
    el.toggleMarks = $('toggleMarks');
    el.banner = $('originalBanner');

    /* The page that comes back is the shelf, not the chapter that was left. */
    try { window.history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
    App.strings.markDocument();
    App.strings.apply(document);
    document.title = '繁花似錦 — ' + S('app.tagline');

    /* Every option list is a named function, because each one has to be built
       twice: once at startup, and again whenever the interface language
       changes. Inline, they were unreachable from anywhere but init(). */
    function populateThemes() {
      el.themeLanding.textContent = '';
      el.swatches.textContent = '';
      App.theme.THEMES.forEach(function (t) {
        var opt = document.createElement('option');
        opt.value = t.id;
        opt.textContent = S(t.labelKey);
        el.themeLanding.appendChild(opt);

        var dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'swatch';
        dot.dataset.id = t.id;
        dot.title = S(t.labelKey);
        dot.setAttribute('aria-label', dot.title);
        dot.setAttribute('data-keep-open', '');
        dot.addEventListener('click', function () { onThemeChange(t.id); });
        el.swatches.appendChild(dot);
      });
      syncTheme();
    }
    function syncTheme() {
      var id = App.theme.current();
      el.themeLanding.value = id;
      Array.prototype.forEach.call(el.swatches.children, function (dot) {
        dot.setAttribute('aria-pressed', String(dot.dataset.id === id));
      });
    }
    populateThemes();

    function onThemeChange(value) {
      App.theme.apply(value);
      syncTheme();
      /* Both directions: on to 封面 this paints the wash, and off it strips the
         inline --wash that would otherwise outrank the theme you just chose.
         Fire and forget -- nothing below waits on a background, this is a DOM
         event handler rather than an async function, and paintWash swallows
         its own decode failures, so there is nothing here to reject. */
      paintWash();
    }
    el.themeLanding.addEventListener('change', function () { onThemeChange(this.value); });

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
    /* The shelf answers "which book", and opening a file is the same question.
       The panel stays open behind the picker; loadBuffer closes it. */
    el.openNew.addEventListener('click', function () { el.fileInput.click(); });
    /* Opening the picker programmatically dispatches a click on the input,
       which bubbles to the document handler and closed the shelf underneath.
       Nothing needs this event beyond the input itself. */
    el.fileInput.addEventListener('click', function (ev) { ev.stopPropagation(); });
    el.fileInput.addEventListener('change', function () {
      if (el.fileInput.files[0]) readFile(el.fileInput.files[0]);
      /* Or choosing the same file again would be no change, and say nothing. */
      el.fileInput.value = '';
    });

    ['dragenter', 'dragover'].forEach(function (name) {
      document.addEventListener(name, function (ev) {
        ev.preventDefault();
        el.dropzone.classList.add('over');
      });
    });
    ['dragleave', 'drop'].forEach(function (name) {
      document.addEventListener(name, function (ev) {
        ev.preventDefault();
        if (name === 'dragleave' && ev.relatedTarget) return;
        el.dropzone.classList.remove('over');
      });
    });
    document.addEventListener('drop', function (ev) {
      ev.preventDefault();
      var file = ev.dataTransfer && ev.dataTransfer.files[0];
      if (file) readFile(file);
    });

    renderLibrary();
    /* Should the browser never answer about the shelf, the page still opens. */
    setTimeout(function () { el.landing.classList.remove('pending'); }, 1500);

    /* Three dropdowns on one bar, so they share the rules: one open at a time,
       any outside click closes them, and a click inside keeps them open. */
    var dropdowns = [
      { btn: el.toggleShelf, panel: el.shelfPanel, onOpen: renderShelf },
      { btn: el.aaBtn, panel: el.aaPanel },
      { btn: el.docBtn, panel: el.docPanel }
    ];

    function setDropdown(entry, open) {
      entry.panel.classList.toggle('hidden', !open);
      entry.btn.classList.toggle('active', open);
      entry.btn.setAttribute('aria-expanded', String(open));
      if (open && entry.onOpen) entry.onOpen();
    }

    function closeDropdowns(except) {
      dropdowns.forEach(function (d) { if (d !== except) setDropdown(d, false); });
    }

    dropdowns.forEach(function (entry) {
      entry.btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var open = entry.panel.classList.contains('hidden');
        closeDropdowns(entry);
        setDropdown(entry, open);
      });
      entry.panel.addEventListener('click', function (ev) { ev.stopPropagation(); });
    });
    document.addEventListener('click', function () { closeDropdowns(null); });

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

    el.preset.addEventListener('change', function () { current.presetId = el.preset.value; });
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
      current.presetId = el.presetTop.value;
      el.preset.value = current.presetId;
      if (current.buffer) loadBuffer(current.buffer, current.filename);
    });

    el.back.addEventListener('click', function () { current.reader.back(); });
    /* Pages while paginating, chapters otherwise -- the reader decides, so
       nothing here has to know which mode is in force. */
    el.prev.addEventListener('click', function () { current.reader.prevPage(); });
    el.next.addEventListener('click', function () { current.reader.nextPage(); });


    /* The contents lie over the page at every width and start closed. Below
     * the breakpoint they are a drawer over the whole screen, with a backdrop
     * to drive; above it they fill the margin between the two bars. */
    var isNarrow = isNarrowScreen;

    /* Two classes, each owned by its side of the breakpoint: `.open` shows the
     * phone's drawer, `.hidden` closes the desktop's. Closed is the default of
     * both, in the stylesheet and in the markup, so a wrong width reading at
     * startup cannot strand either. */
    function setDrawer(open) {
      if (isNarrow()) {
        el.sidebar.classList.toggle('open', open);
        el.backdrop.classList.toggle('hidden', !open);
      } else {
        el.sidebar.classList.toggle('hidden', !open);
        el.backdrop.classList.add('hidden');
      }
      el.toggleSidebar.setAttribute('aria-expanded', String(open));
      /* Opening it is the other moment it matters: the highlight may have moved
         several times while the drawer was shut. */
      if (open) revealCurrentInToc();
    }

    function drawerOpen() {
      return isNarrow()
        ? el.sidebar.classList.contains('open')
        : !el.sidebar.classList.contains('hidden');
    }

    el.toggleSidebar.setAttribute('aria-expanded', String(drawerOpen()));
    el.toggleSidebar.addEventListener('click', function () {
      setDrawer(!drawerOpen());
      closeDropdowns(null);
    });
    el.backdrop.addEventListener('click', function () { setDrawer(false); });

    /* The bars get out of the way while you read. What brings them back is
       whatever the hand is on: a mouse near the top or bottom edge, a finger
       scrolling back up, or, on pages, where nothing scrolls, a tap on the
       text. They lie over the page and never move it. */
    function anyDropdownOpen() {
      return dropdowns.some(function (d) { return !d.panel.classList.contains('hidden'); });
    }

    /* Both strips move together: hiding one and leaving the other looks like a
       glitch rather than a decision. They stay while a panel is open, which
       hangs off the bar, and on a desktop while the contents are, which hang
       between the two. */
    function tuckPager(hide) {
      var tuck = !!hide && !anyDropdownOpen() && !(drawerOpen() && !isNarrow());
      el.pager.classList.toggle('tucked', tuck);
      el.topbar.classList.toggle('tucked', tuck);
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

    var EDGE = 60;             // how near an edge summons its strip back
    var nearEdge = false, byMouse = true;

    function onReadingScroll() {
      /* In focus mode the strips are hidden because they were asked to be, so
         scrolling neither hides nor reveals them; only the pointer does. */
      if (focusMode.on || !current.reader) return;
      var at = readingScroll();
      var delta = at.top - lastViewerScroll;
      if (Math.abs(delta) < 8) return;          /* ignore jitter and bounce */
      lastViewerScroll = at.top;
      if (pagedOn()) return;
      if (!isNarrow() && byMouse) { tuckPager(!nearEdge); return; }
      tuckPager(at.top + at.visible >= at.full - 8 ? false : delta > 0);
    }

    /* Pages have no scroll to go by. Turning one with the keyboard is reading
       on; pressing the pager's own button, with the pointer on it, is not. */
    var lastPage = '';
    function pageAt() {
      var p = current.reader && current.reader.pagePosition();
      return p ? current.reader.state.index + ':' + p.page : '';
    }
    api.pageTurned = function () {
      var at = pageAt();
      if (at === lastPage) return;
      lastPage = at;
      if (at && !focusMode.on && !isNarrow() && byMouse) tuckPager(!nearEdge);
    };
    api.barsOnOpen = function () {
      lastPage = pageAt();
      if (!focusMode.on) tuckPager(false);
    };
    el.viewer.addEventListener('scroll', onReadingScroll, { passive: true });
    window.addEventListener('scroll', onReadingScroll, { passive: true });

    api.tuckPager = tuckPager;
    api.readingTop = function () { return readingScroll().top; };

    /* ---- focus mode ----
     *
     * The reading column alone: both strips slide off, the table of contents
     * closes, and the browser goes fullscreen so its tabs and bookmarks go with
     * them. Nothing is stranded by the missing pager -- the arrow keys and
     * PageUp/PageDown change chapter whether or not vim mode is on.
     *
     * Desktop only, and gated twice. Below the breakpoint the bar and the pager
     * already tuck themselves away as you read, so there would be nothing left
     * for this to hide; iOS Safari also refuses requestFullscreen for anything
     * but a video, which is the one place it would have mattered most.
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

      if (on) {
        closeDropdowns(null);
        setDrawer(false);
      }
      focusMode.on = on;
      el.app.classList.toggle('focus', on);
      tuckPager(on);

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
         pager offering 下一章 while the button advances one page would lie. */
      el.prev.textContent = S(on ? 'pager.prevPage' : 'pager.prev');
      el.next.textContent = S(on ? 'pager.nextPage' : 'pager.next');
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

    /* The empty margins either side of the page turn it: the only control a
       paged view needs, and the only one it shows. A click inside the column
       falls through to the reader, where the marks and links live. */
    el.viewer.addEventListener('click', function (ev) {
      if (!pagedOn() || anyDropdownOpen() || (drawerOpen() && !isNarrow())) return;
      var box = current.reader.mount.getBoundingClientRect();
      if (ev.clientX < box.left) current.reader.prevPage();
      else if (ev.clientX > box.right) current.reader.nextPage();
    });

    /* Turning pages by touch, which the margin click above cannot do: it needs
       empty space beside the column, and a phone has none -- the mount fills
       the viewer, and the 48px gutter is the gap BETWEEN pages, off screen.

       A swipe rather than zones over the text. The marks and links in the text
       are tapped, and the handler above goes out of its way to let a tap reach
       them; zones would take that back, and a mark near the edge would turn
       the page instead of opening.

       Touches that BEGIN within a thumb's width of either edge are left alone:
       iOS Safari owns that strip for back and forward, and a page turn started
       there leaves the app rather than turning anything. Listeners are passive
       -- nothing scrolls while paginating, so there is nothing to prevent. */
    var EDGE_GUARD = 24, SWIPE_MIN = 45;
    var swipeFrom = null;
    el.viewer.addEventListener('touchstart', function (ev) {
      swipeFrom = null;
      if (!pagedOn() || ev.touches.length !== 1) return;
      var t = ev.touches[0];
      if (t.clientX < EDGE_GUARD || t.clientX > window.innerWidth - EDGE_GUARD) return;
      swipeFrom = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    el.viewer.addEventListener('touchend', function (ev) {
      var from = swipeFrom;
      swipeFrom = null;
      if (!from || !pagedOn() || !current.reader) return;
      var t = ev.changedTouches && ev.changedTouches[0];
      if (!t) return;
      var dx = t.clientX - from.x, dy = t.clientY - from.y;
      /* Short of the threshold it was a tap, and steeper than 45 degrees it
         was a drag down the page -- neither is a page turn. */
      if (Math.abs(dx) < SWIPE_MIN || Math.abs(dy) > Math.abs(dx)) return;
      if (dx < 0) current.reader.nextPage(); else current.reader.prevPage();
      if (!focusMode.on) tuckPager(true);
    }, { passive: true });

    /* A mouse asks for the bars by approaching the edge they live on, as a
       video player does it. Toggling a class to the value it already holds
       costs nothing, so this can run on every move. */
    document.addEventListener('pointermove', function (ev) {
      if (ev.pointerType !== 'mouse') return;
      byMouse = true;
      if (ev.buttons) return;              /* selecting text, not asking for a bar */
      nearEdge = ev.clientY <= EDGE || ev.clientY >= window.innerHeight - EDGE;
      if (!isNarrow() && current.reader) tuckPager(!nearEdge);
    });
    document.addEventListener('pointerdown', function (ev) {
      byMouse = ev.pointerType === 'mouse';
    }, true);
    /* The keyboard has no edge to approach: reaching one of their buttons is
       asking for them. */
    [el.topbar, el.pager].forEach(function (bar) {
      bar.addEventListener('focusin', function (ev) {
        if (ev.target.matches(':focus-visible')) tuckPager(false);
      });
    });

    /* Nor has a finger: a tap on plain text shows the bars and puts them away.
       Not a tap that did something already -- a link and a mark both say so
       through preventDefault -- nor one that ends a selection, nor one in the
       margin, which turns the page. A phone that is scrolling needs none of
       this, and a mouse has the edges. */
    el.viewer.addEventListener('click', function (ev) {
      if (!current.reader || ev.defaultPrevented) return;
      if (drawerOpen() && !isNarrow()) { setDrawer(false); return; }
      if (focusMode.on || anyDropdownOpen()) return;
      if (isNarrow() ? !pagedOn() : byMouse) return;
      var box = current.reader.mount.getBoundingClientRect();
      if (pagedOn() && (ev.clientX < box.left || ev.clientX > box.right)) return;
      var root = current.reader.shadow;
      var sel = root.getSelection ? root.getSelection() : window.getSelection();
      if (sel && !sel.isCollapsed) return;
      tuckPager(!el.topbar.classList.contains('tucked'));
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
      syncChrome();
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
      tuckPager(false);
      syncExportLabel();
      /* The preference outlives the width. It used to be dropped on the way
         down -- a phone could not paginate -- and restored on the way back up;
         now it simply holds, and the layout either side of the breakpoint
         gives the column a box to break into. */
      applyPaged(pagedPref());
      syncFocus();
      el.sidebar.classList.remove('open');
      el.sidebar.classList.add('hidden');
      el.backdrop.classList.add('hidden');
      el.toggleSidebar.setAttribute('aria-expanded', String(drawerOpen()));
    }
    if (narrowQuery.addEventListener) narrowQuery.addEventListener('change', settleForWidth);
    else if (narrowQuery.addListener) narrowQuery.addListener(settleForWidth);

    /* Re-settle on resize as well. A frame laid out before it reaches its
     * final width evaluates as narrow at init, and if the media-query change
     * event is missed the sidebar stays collapsed on a wide window. Only acts
     * when the breakpoint side actually changed, so it stays cheap. */
    var wasNarrow = isNarrow();
    /* Column geometry is in pixels, so a resized window has to re-derive it.
       Debounced because a drag fires this continuously and each one re-renders
       the chapter; the reader ignores the call unless it is paginating. */
    var repaginateTimer = null;
    window.addEventListener('resize', function () {
      if (isNarrow() !== wasNarrow) { wasNarrow = isNarrow(); settleForWidth(); }
      if (repaginateTimer) clearTimeout(repaginateTimer);
      repaginateTimer = setTimeout(function () {
        /* Inside the debounce: reading offsetHeight forces layout, and a drag
           fires this continuously. The bar only changes height when the
           breakpoint moves or a title rewraps, and settleForWidth covers the
           first of those. */
        syncChrome();
        if (current.reader) current.reader.repaginate();
      }, 150);
    });
    syncChrome();
    $('toggleReport').addEventListener('click', function () {
      el.reportPanel.classList.toggle('hidden');
    });
    $('reportClose').addEventListener('click', function () {
      el.reportPanel.classList.add('hidden');
    });
    current.keys = App.keys.create({
      reader: function () { return current.reader; },
      toggleToc: function () { el.toggleSidebar.click(); },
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

    api.drawerOpen = drawerOpen;
    api.setDrawer = setDrawer;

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
      syncMarksLabel();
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
      syncBookmark();
      renderLibrary();
      renderShelf();
      if (!current.reader) document.title = '繁花似錦 — ' + S('app.tagline');
    }

    /* One button, two languages: press it and you are in the other one. Its own
       label is filled by apply() during relabel(), like every other label. */
    el.lang.addEventListener('click', function () {
      App.strings.setLocale(App.strings.locale() === 'zh' ? 'en' : 'zh');
      relabel();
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
      var next = current.reader.state.source === 'original' ? 'converted' : 'original';
      await current.reader.setSource(next);
      syncSource();
    });
    /* One button both ways. The list it feeds is in the sidebar, usually shut,
       so the press has to say what it did somewhere the reader is looking:
       the status line, just above the pager. */
    el.toggleBookmark.addEventListener('click', function () {
      if (!current.reader) return;
      var result = current.reader.toggleBookmark();
      if (!result) return;
      setStatus(S(result.added ? 'bookmark.added' : 'bookmark.removed'), 1600);
    });

    $('toggleMarks').addEventListener('click', function () {
      var next = !current.reader.state.showMarks;
      current.reader.setShowMarks(next);
      syncMarksLabel();
    });
    $('fontBigger').addEventListener('click', function () {
      current.reader.setFontScale(Math.min(2.2, current.reader.state.fontScale + 0.1));
    });
    $('fontSmaller').addEventListener('click', function () {
      current.reader.setFontScale(Math.max(0.7, current.reader.state.fontScale - 0.1));
    });

    document.addEventListener('keydown', function (ev) {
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
      if (anyDropdownOpen()) { closeDropdowns(null); return; }
      /* The report first: it is the nearest thing to close, and it had no way
         out where it sits -- the only control that shut it was the one that
         opened it, back inside the 文稿 panel. */
      if (!el.reportPanel.classList.contains('hidden')) {
        el.reportPanel.classList.add('hidden');
        return;
      }
      if (drawerOpen()) { setDrawer(false); return; }
      if (focusMode.on) setFocus(false);
    });
  }

  App.ui = { init: init, loadBuffer: loadBuffer, current: current,
             highlightToc: highlightToc,
             drawerOpen: function () { return el.sidebar && api.drawerOpen(); },
             focusOn: function () { return !!api.focusOn && api.focusOn(); },
             setFocus: function (on) { if (api.setFocus) api.setFocus(on); },
             renderLibrary: renderLibrary, renderShelf: renderShelf,
             initialOf: initialOf, repaintWash: paintWash,
             setShelfOpen: setShelfOpen, switchToBook: switchToBook };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window.App = window.App || {});
