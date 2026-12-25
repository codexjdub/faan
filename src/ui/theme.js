/* Reading themes. The choice is app-wide, not per-book. */
(function (App) {
  'use strict';

  var KEY = 'epub-tc:theme';
  var DEFAULT = 'cover';

  /* Control labels are Chinese throughout; the prose that explains the tool
   * stays English. These appear in both the landing page and the reader. */
  /* Labels live in ui/strings.js; these carry the key. */
  var THEMES = [
    { id: 'light',  labelKey: 'theme.light'  },
    { id: 'sepia',  labelKey: 'theme.sepia'  },
    { id: 'green',  labelKey: 'theme.green'  },
    { id: 'grey',   labelKey: 'theme.grey'   },
    { id: 'dark',   labelKey: 'theme.dark'   },
    /* On the cover of the book you are in: tint(), below. */
    { id: 'cover',  labelKey: 'theme.cover'  }
  ];

  function isValid(id) {
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return true;
    return false;
  }

  /* Two that went on 2026-12-24, for whoever still has one chosen. 石板 becomes
     the calm light page that is left; 系統 becomes whichever of its two it was
     showing. */
  function replaced(id) {
    if (id === 'slate') return 'sepia';
    if (id === 'system') {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark' : 'light';
    }
    return id;
  }

  function stored() {
    try {
      var v = replaced(window.localStorage.getItem(KEY));
      return isValid(v) ? v : DEFAULT;
    } catch (e) { return DEFAULT; }
  }

  function apply(id) {
    if (!isValid(id)) id = DEFAULT;
    /* Every theme stamps an attribute, the default included: bare :root
     * carries its palette so the page paints correctly before scripts run. */
    document.documentElement.setAttribute('data-theme', id);
    try { window.localStorage.setItem(KEY, id); } catch (e) { /* ignore */ }
    return id;
  }

  function current() {
    return document.documentElement.getAttribute('data-theme') || DEFAULT;
  }

  /* ---- the colour of a cover, for 封面 ----
   *
   * The hue there is most of, stronger colour counting for more. Greys, near
   * enough, and what is all but black have none to speak of; a cover with
   * hardly anything else gets ink blue, or a white one would be a grey page.
   * Dark yellow is olive drab, so a yellow cover goes to bronze. */
  var INK = 262, BRONZE = 70;
  function light(v) { v /= 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }
  function hueOf(px) {
    var sums = [], coloured = 0, best = 0, hue = INK;
    for (var n = 0; n < 36; n++) sums.push(0);
    for (var i = 0; i < px.length; i += 4) {
      /* sRGB to OKLab, the space oklch() in the stylesheet is written in. */
      var r = light(px[i]), g = light(px[i + 1]), b = light(px[i + 2]);
      var l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
      var m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
      var s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
      var x = 1.9779984951 * l - 2.428592205 * m + .4505937099 * s;
      var y = .0259040371 * l + .7827717662 * m - .808675766 * s;
      var strength = Math.sqrt(x * x + y * y);
      if (strength < .04 || .2104542553 * l + .793617785 * m - .0040720468 * s < .15) continue;
      coloured++;
      sums[Math.floor((Math.atan2(y, x) * 180 / Math.PI + 360) / 10) % 36] += strength;
    }
    if (coloured < px.length / 4 * .04) return INK;
    /* Fifty degrees at a time: one colour, lit and in shadow, spreads as far.
       And the middle of what is in them, not of the fifty. */
    for (n = 0; n < 36; n++) {
      var all = 0, lean = 0;
      for (var k = -2; k <= 2; k++) {
        var part = sums[(n + k + 36) % 36];
        all += part; lean += part * k;
      }
      if (all > best) { best = all; hue = Math.round((n + lean / all) * 10 + 365) % 360; }
    }
    return hue > BRONZE && hue < 115 ? BRONZE : hue;
  }

  /* The cover, far out of focus, as the page behind the text. Its light is
   * pressed nearly flat, so that a line of text stands out about as much at the
   * foot of the page as at the head, and as much over a white cover as over a
   * black one; its colours less so, or every page would be grey. */
  var WIDE = 48, TALL = 72, SOFT = 8, GROUND = [14, 16, 20], LIGHT = .145, COLOUR = .32, CLOCK = 5;
  function smear(from, step, long) {        // each with SOFT more on either side, along a row or a column
    var to = new Float32Array(from.length);
    for (var i = 0; i < from.length; i++) {
      var at = step === 1 ? i % WIDE : Math.floor(i / WIDE), sum = 0;
      for (var k = -SOFT; k <= SOFT; k++) sum += from[i + (Math.max(0, Math.min(long - 1, at + k)) - at) * step];
      to[i] = sum / (2 * SOFT + 1);
    }
    return to;
  }
  function blur(px) {
    var parts = [0, 1, 2].map(function (c) {
      var part = new Float32Array(WIDE * TALL);
      for (var i = 0; i < part.length; i++) part[i] = px[i * 4 + c];
      for (var twice = 0; twice < 2; twice++) part = smear(smear(part, 1, WIDE), WIDE, TALL);
      return part;
    });
    var top = [0, 0, 0], room = WIDE * CLOCK;
    for (var i = 0; i < WIDE * TALL; i++) {
      var grey = .2126 * parts[0][i] + .7152 * parts[1][i] + .0722 * parts[2][i];
      parts.forEach(function (part, c) {
        part[i] = GROUND[c] + LIGHT * grey + COLOUR * (part[i] - grey);
        if (i < room) top[c] += part[i] / room;
      });
    }
    /* Level behind the clock, where an iPhone paints a strip of one colour, so
       that the page comes out from under it without a seam. */
    parts.forEach(function (part, c) {
      for (var i = 0; i < part.length; i++) {
        var level = Math.max(0, Math.min(1, 2 - Math.floor(i / WIDE) / CLOCK));
        px[i * 4 + c] = part[i] + (top[c] - part[i]) * level;
      }
    });
    for (i = 3; i < px.length; i += 4) px[i] = 255;
    return 'rgb(' + top.map(Math.round).join(', ') + ')';
  }
  function lookOf(picture) {
    var canvas = document.createElement('canvas');
    canvas.width = WIDE; canvas.height = TALL;
    var on = canvas.getContext('2d', { willReadFrequently: true });
    on.drawImage(picture, 0, 0, WIDE, TALL);
    var image = on.getImageData(0, 0, WIDE, TALL);
    var look = { hue: hueOf(image.data), top: blur(image.data) };
    on.putImageData(image, 0, 0);
    look.cover = 'url(' + canvas.toDataURL() + ')';
    return look;
  }

  /* On the page, or off it with null. Kept, so that the app opens in it instead
     of changing to it once the shelf has been read. */
  var LOOK_KEY = 'epub-tc:look';
  function tint(look) {
    var root = document.documentElement;
    root.classList.toggle('tinted', !!look);
    [['--hue', 'hue'], ['--cover-top', 'top'], ['--cover', 'cover']].forEach(function (p) {
      if (look) root.style.setProperty(p[0], look[p[1]]); else root.style.removeProperty(p[0]);
    });
    try {
      if (look) window.localStorage.setItem(LOOK_KEY, JSON.stringify(look)); else window.localStorage.removeItem(LOOK_KEY);
    } catch (e) { /* ignore */ }
  }
  function storedLook() {
    try {
      var look = JSON.parse(window.localStorage.getItem(LOOK_KEY));
      return look && look.cover ? look : null;
    } catch (e) { return null; }
  }

  App.theme = {
    THEMES: THEMES,
    apply: apply,
    stored: stored,
    current: current,
    isValid: isValid,
    DEFAULT: DEFAULT,
    lookOf: lookOf,
    tint: tint,
    init: function () { tint(storedLook()); return apply(stored()); }
  };

  App.theme.init();
})(window.App = window.App || {});
