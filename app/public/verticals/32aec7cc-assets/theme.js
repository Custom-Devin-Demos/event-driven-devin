// Applies the theme before first paint: ?theme=<name>, else the saved choice, else the default.
(function () {
  var THEMES = ['dark'];
  var DEFAULT = 'dark';
  var asked = new URLSearchParams(location.search).get('theme');
  var saved = null;
  try { saved = localStorage.getItem('theme'); } catch (e) { /* storage unavailable */ }
  var theme = THEMES.indexOf(asked) >= 0 ? asked : (THEMES.indexOf(saved) >= 0 ? saved : DEFAULT);
  document.documentElement.setAttribute('data-theme', theme);
  window.setTheme = function (name) {
    if (THEMES.indexOf(name) < 0) return false;
    document.documentElement.setAttribute('data-theme', name);
    try { localStorage.setItem('theme', name); } catch (e) { /* storage unavailable */ }
    return true;
  };
})();
