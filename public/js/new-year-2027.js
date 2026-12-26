(() => {
  const banner = document.getElementById("hc24-new-year");
  if (!banner) return;
  // 30 Dec 2026 through 7 Jan 2027, inclusive, in mainland Spain (CET).
  const start = Date.parse("2026-12-29T23:00:00Z");
  const end = Date.parse("2027-01-07T23:00:00Z");
  const now = Date.now();
  if (now < start || now >= end) return;
  const key = "hc24-new-year-2027-dismissed";
  try { if (sessionStorage.getItem(key) === "1") return; } catch {}
  banner.hidden = false;
  banner.querySelector("button")?.addEventListener("click", () => {
    banner.hidden = true;
    try { sessionStorage.setItem(key, "1"); } catch {}
  });
})();
