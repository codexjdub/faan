/* The few things in the app that move, and only at its turning points: a book
 * opened or put back, simplified becoming traditional, a book taken off the
 * shelf, the last page of one. Nothing here moves while anyone is reading.
 *
 * Every one of them wraps a change that has to happen anyway. Where the browser
 * has no view transitions, or the reader has asked for less motion, the change
 * is simply made. */
(function (App) {
  'use strict';

  var root = document.documentElement;
  var latest = null, called = '';     // the one running, and its name

  function still() {
    return !!(window.matchMedia &&
              window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function able() { return !!document.startViewTransition && !document.hidden && !still(); }

  /* Settles when the CHANGE is made, not when the picture of it has finished
     moving, so nothing waits on an animation. `name` is a class on <html> for
     as long as it runs; the stylesheet has the rest. */
  function turn(name, change, ready, over) {
    if (!able()) return Promise.resolve().then(change);
    return new Promise(function (resolve, reject) {
      var made = null;
      function once() {
        if (!made) { made = Promise.resolve().then(change); made.then(resolve, reject); }
        return made;
      }
      var run;
      /* One at a time: a second cuts the first short, name and all. */
      if (called) root.classList.remove(called);
      root.classList.add(called = name);
      try { run = latest = document.startViewTransition(once); } catch (e) {
        root.classList.remove(name);
        latest = null; called = '';
        once();
        return;
      }
      /* The browser calls back on its next frame, and a page it is not drawing
         has none. Opening a book does not depend on a picture. */
      setTimeout(once, 500);
      function done() {
        if (latest === run) { latest = null; called = ''; root.classList.remove(name); }
        if (over) over();
      }
      run.finished.then(done, done);
      run.ready.then(function () { if (ready) ready(); }, function () { /* skipped */ });
      run.updateCallbackDone.catch(function () { /* already rejected, above */ });
    });
  }

  function onScreen(el) {
    var r = el && el.isConnected && el.getBoundingClientRect();
    return r && r.width && r.bottom > 0 && r.top < window.innerHeight ? r : null;
  }

  /* From where the cover stands on the shelf to where it fills the screen. */
  function grow(r, backwards) {
    var k = Math.max(window.innerWidth / r.width, window.innerHeight / r.height);
    var at = ['translate(' + r.left + 'px, ' + r.top + 'px)',
              'translate(' + (window.innerWidth - r.width * k) / 2 + 'px, ' +
                             (window.innerHeight - r.height * k) / 2 + 'px) scale(' + k + ')'];
    root.animate({ transform: backwards ? at.reverse() : at, transformOrigin: ['0 0', '0 0'] },
                 { duration: 500, easing: 'cubic-bezier(.4, 0, .2, 1)', fill: 'both',
                   pseudoElement: '::view-transition-group(book)' });
  }

  /* Into a book, through its cover. */
  function open(cover, change) {
    var from = able() && onScreen(cover);
    if (!from) return Promise.resolve().then(change);
    cover.style.viewTransitionName = 'book';
    return turn('opening', function () {
      cover.style.viewTransitionName = '';
      return change();
    }, function () { grow(from); });
  }

  /* And back to its place on the shelf, which is only known once the shelf is
     there: `find` is asked for the cover then. The seal on a finished book is
     not part of the picture that travels, so it waits for that to land, and the
     first time it is stamped. */
  function close(change, find, stamp) {
    if (!able()) return Promise.resolve().then(change);
    var cover = null, to = null, seal = null;
    return turn('closing', async function () {
      await change();
      cover = find();
      await drawn([cover]);
      to = onScreen(cover);
      if (!to) return;
      cover.style.viewTransitionName = 'book';
      seal = cover.parentNode.querySelector('.seal');
      if (seal) seal.style.visibility = 'hidden';
    }, function () { if (to) grow(to, true); },
    function () {
      if (cover) cover.style.viewTransitionName = '';
      if (!seal) return;
      seal.style.visibility = '';
      once(seal, stamp ? 'stamped' : 'back');
    });
  }

  /* A small movement of one thing that is already where it belongs. `name` is a
     class on it for as long as that takes; the stylesheet has the rest. */
  function once(el, name) {
    if (!able()) return;
    el.classList.remove(name);
    void el.offsetWidth;                     // or a second press is still the first
    el.classList.add(name);
    el.addEventListener('animationend', function () { el.classList.remove(name); }, { once: true });
  }

  /* A picture that has only just been put on the page is an empty box until it
     is decoded. Not waited for long: a cover is not worth a pause. */
  function drawn(pictures) {
    return Promise.race([
      Promise.all(pictures.map(function (p) {
        return p && p.decode ? p.decode().catch(function () { /* broken */ }) : null;
      })),
      new Promise(function (r) { setTimeout(r, 200); })
    ]);
  }

  /* One book leaves the shelf and the rest close up. `rows` is asked twice,
     because drawing the shelf again makes new ones; a book is known by its id. */
  function remove(gone, rows, change) {
    if (!able()) return Promise.resolve().then(change);
    var names = {}, named = [];
    function name(row) {
      if (!onScreen(row)) return;
      var id = row.dataset.id;
      if (!names[id]) names[id] = row === gone ? 'gone' : 'shelf-' + Object.keys(names).length;
      row.style.viewTransitionName = names[id];
      named.push(row);
    }
    rows().forEach(name);
    return turn('removing', async function () {
      await change();
      var now = rows();
      await drawn(now.filter(onScreen).map(function (r) { return r.querySelector('img'); }));
      now.forEach(name);
    }, null, function () {
      named.forEach(function (row) { row.style.viewTransitionName = ''; });
    });
  }

  /* Things that make way for another: each from where it was to where it is. */
  function shift(things, change) {
    var was = still() || !root.animate ? [] : things.map(function (t) { return t.getBoundingClientRect(); });
    change();
    was.forEach(function (from, i) {
      things[i].getAnimations().forEach(function (a) { a.cancel(); });
      var to = things[i].getBoundingClientRect();
      var x = from.left - to.left, y = from.top - to.top;
      if (!x && !y) return;
      things[i].animate([{ transform: 'translate(' + x + 'px, ' + y + 'px)' }, { transform: 'none' }],
                        { duration: 250, easing: 'cubic-bezier(.3, 0, .2, 1)' });
    });
  }

  /* The end of a book. Seven petals off the flower, up and away to the left:
     how far, how high, and how long after the first. */
  var PETALS = [[-300, -170, 0], [-215, -250, 140], [-330, -330, 260], [-120, -200, 380],
                [-250, -90, 480], [-180, -360, 620], [-70, -300, 760]];
  function petals(flower) {
    if (still() || document.hidden || !root.animate) return;
    var r = flower.getBoundingClientRect();
    if (!r.width) return;
    var x = r.left + r.width / 2, y = r.top + r.height / 2;
    var high = Math.min(1, window.innerHeight / 640);    // a phone on its side
    PETALS.forEach(function (to, i) {
      var p = document.createElement('i');
      p.className = 'petal';
      p.setAttribute('aria-hidden', 'true');
      p.style.left = x + 'px';
      p.style.top = y + 'px';
      document.body.appendChild(p);
      var gone = function () { p.remove(); };
      p.animate([
        { transform: 'translate(-50%, -50%) scale(.4)', opacity: 0 },
        { opacity: .95, offset: .12 },
        { transform: 'translate(' + to[0] * .45 + 'px, ' + to[1] * .75 * high + 'px) rotate(' +
                     (150 + i * 30) + 'deg)', opacity: .9, offset: .5 },
        { transform: 'translate(' + to[0] + 'px, ' + to[1] * high + 'px) rotate(' +
                     (330 + i * 40) + 'deg) scale(.8)', opacity: 0 }
      ], { duration: 2400, delay: to[2], easing: 'ease-out', fill: 'both' })
        .finished.then(gone, gone);
    });
  }

  App.motion = { able: able, turn: turn, open: open, close: close, remove: remove, petals: petals,
                 once: once, shift: shift, onScreen: onScreen };
})(window.App = window.App || {});
