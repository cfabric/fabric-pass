/** IDEA-172's invitation to the Istanbul workshop (5–8 December 2026; IDEA-173) — one
 * link to its week schedule, shown above the header on every page. Brought
 * back from IDEA-161 (Sofia, removed in IDEA-164). Full page width like the
 * header and footer, with its text kept in the same column via
 * `.workshop-banner-inner` (see globals.css). */
export function WorkshopBanner() {
  return (
    <aside className="workshop-banner" aria-label="Workshop">
      <div className="workshop-banner-inner">
        <a href="https://talks.cfabric.org/cf-istanbul-2026/week/">Workshop in Istanbul, 5–8 December — week schedule →</a>
      </div>
    </aside>
  )
}
