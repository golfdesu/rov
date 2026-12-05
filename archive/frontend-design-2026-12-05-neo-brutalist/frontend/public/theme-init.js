(function () {
  try {
    var stored = localStorage.getItem("minidraft_theme");
    document.documentElement.dataset.theme = stored === "dark" ? "dark" : "light";
  } catch {
    document.documentElement.dataset.theme = "light";
  }
})();
