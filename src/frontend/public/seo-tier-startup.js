(() => {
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
