// Apply the saved theme before anything draws, so there is no flash of the old one.
document.documentElement.dataset.theme = localStorage.getItem("openbaya.theme") || "forest";
// iPhones zoom the page when a small field is tapped; this stops that, and they still allow
// pinch zoom. Other phones would lose pinch zoom to it, so they don't get it.
if (/iPhone|iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  document.querySelector('meta[name="viewport"]').content += ", maximum-scale=1";
