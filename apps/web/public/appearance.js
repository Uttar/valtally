/* Blocking, same-origin first-paint preference. No financial storage or inline CSP exception. */
try {
  var valtallyMode = globalThis.localStorage.getItem('valtally.appearance.mode');
  if (valtallyMode === 'light' || valtallyMode === 'dark')
    globalThis.document.documentElement.dataset.appearance = valtallyMode;
} catch {
  /* The CSS system palette is the safe fallback when storage is denied. */
}
