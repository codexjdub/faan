/* The screen, kept on while a book is being read. A page takes longer to read
 * than a phone waits for a touch before it goes dark.
 *
 * Only for so long after the last touch: a phone put down with a book open is
 * to go to sleep like any other. Where the browser cannot do this, or will not
 * (a low battery is one reason), nothing is different from before. */
(function (App) {
  'use strict';

  var api = { REST: 5 * 60 * 1000 };
  var reading = function () { return false; };
  var lock = null, asking = false, timer = null;

  function rest() {
    clearTimeout(timer);
    timer = null;
    if (lock) lock.release().catch(function () { /* already gone */ });
    lock = null;
  }

  /* Someone is here. Asked for again at each touch if there is no lock, since
     the system takes it back whenever the app is left, and Safari gives one
     only in answer to a touch. */
  function stir() {
    if (!navigator.wakeLock || document.hidden || !reading()) return;
    clearTimeout(timer);
    timer = setTimeout(rest, api.REST);
    if (lock || asking) return;
    asking = true;
    navigator.wakeLock.request('screen').then(function (got) {
      asking = false;
      /* The book was closed while it was being asked for. */
      if (!timer || !reading()) { got.release().catch(function () {}); return; }
      lock = got;
      got.addEventListener('release', function () { if (lock === got) lock = null; });
    }, function () { asking = false; });
  }

  api.start = function (isReading) {
    reading = isReading;
    ['touchend', 'click', 'keydown', 'wheel'].forEach(function (name) {
      window.addEventListener(name, stir, { capture: true, passive: true });
    });
    document.addEventListener('visibilitychange', stir);
  };
  api.stir = stir;
  api.rest = rest;
  App.awake = api;
})(window.App = window.App || {});
