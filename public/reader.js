/* Anchor navigation on the essay pages.
 * Some in-app browsers navigate to /read/...#heading without scrolling, so
 * re-apply the fragment after parse and after the final layout pass. */
(function () {
  function scrollToHash() {
    if (!location.hash) return;
    var id;
    try {
      id = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }
    var target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ block: "start" });
  }

  window.addEventListener("hashchange", scrollToHash);
  window.addEventListener("load", scrollToHash, { once: true });
  scrollToHash();
})();
