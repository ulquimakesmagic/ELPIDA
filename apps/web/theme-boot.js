// Applies the remembered colour theme before first paint (a classic script, so it runs before the
// stylesheet-driven render; the CSP allows only same-origin scripts, not inline ones).
(function () {
  // Light by default (Malik, 23 December 2026); dark only once the visitor picks it. The old 'elpida:theme' key was
  // written on every visit, so it does not show a choice and is not read.
  var theme = null;
  try { theme = localStorage.getItem('elpida:theme-choice'); } catch (e) {}
  if (theme !== 'light' && theme !== 'dark') theme = 'light';
  document.documentElement.setAttribute('data-theme', theme);
  try { if (localStorage.getItem('elpida:dock') === 'pinned') document.documentElement.setAttribute('data-dock-pinned', ''); } catch (e) {}
})();
