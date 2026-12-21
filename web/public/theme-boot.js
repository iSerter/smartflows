(function () {
  var pref = 'system';
  try {
    var stored = window.localStorage.getItem('sf.theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      pref = stored;
    }
  } catch (e) {
    pref = 'system';
  }

  var systemDark = false;
  try {
    systemDark = Boolean(
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    );
  } catch (e) {
    systemDark = false;
  }

  var resolved = pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
  var root = document.documentElement;
  if (resolved === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  root.style.colorScheme = resolved;
})();
