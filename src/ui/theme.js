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
    /* The only theme whose colours are not all in the stylesheet: the page
       takes a wash from the cover of whatever you read last, painted by
       paintWash() in ui/app.js, behind the reading page as well as the
       landing. The palette there is what it falls back to with no books. */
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

  App.theme = {
    THEMES: THEMES,
    apply: apply,
    stored: stored,
    current: current,
    isValid: isValid,
    DEFAULT: DEFAULT,
    init: function () { return apply(stored()); }
  };

  App.theme.init();
})(window.App = window.App || {});
