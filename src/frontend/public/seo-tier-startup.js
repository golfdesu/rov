(() => {
  // Interactive JS browsers render the live React app directly without flashing the static SEO prerender.
  // If the main app bundle fails to mount (offline/blocked/500), reveal the static prerender again.
  document.documentElement.setAttribute("data-js", "");
  window.setTimeout(() => {
    const root = document.getElementById("root");
    if (!root || root.childNodes.length === 0) {
      document.documentElement.removeAttribute("data-js");
    }
  }, 2500);
  // Keep the storage key in step with useTierListViewState.ts.
  let view;
  try {
    view = JSON.parse(window.sessionStorage.getItem("minidraft_tier_view_v1") ?? "null");
  } catch {
    return;
  }
  if (view?.mode === "custom") {
    document.documentElement.setAttribute("data-tier-resume", "");
  }
})();
