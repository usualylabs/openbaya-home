// Apply the saved theme before anything draws, so there is no flash of the old one.
document.documentElement.dataset.theme = localStorage.getItem("openbaya.theme") || "forest";
