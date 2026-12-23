export interface SectionJumpItem {
  id: string;
  title: string;
}

/** Scrollspy helper shared by continuous-scroll dashboards (Admin & Scrim Analytics). */
export function findActiveReportSection(root: HTMLElement, fallback: string): string {
  const marker = root.getBoundingClientRect().top + 65;
  const reports = Array.from(root.querySelectorAll<HTMLElement>("[data-report]"));
  const focused = reports.find((report) => report.contains(document.activeElement));
  const selected =
    root.scrollTop + root.clientHeight >= root.scrollHeight - 1
      ? focused && focused.getBoundingClientRect().top >= marker - 65
        ? focused
        : reports.at(-1)
      : reports.filter((report) => report.getBoundingClientRect().top <= marker).at(-1);
  return selected?.dataset.report ?? fallback;
}

export function scrollToReportSection(root: HTMLElement | null, id: string): void {
  const target = root?.querySelector<HTMLElement>(`[data-report="${id}"]`);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start", behavior: "smooth" });
}

interface SectionJumpNavProps {
  sections: readonly SectionJumpItem[];
  activeId: string;
  onSelect: (id: string) => void;
  navLabel: string;
  selectLabel: string;
}

/** Sticky section jump navigation: left sidebar on xl+ viewports, compact select bar on smaller screens. */
export function SectionJumpNav({
  sections,
  activeId,
  onSelect,
  navLabel,
  selectLabel,
}: SectionJumpNavProps) {
  return (
    <nav aria-label={navLabel} className="sticky top-0 z-20 min-w-0 bg-bg py-1 xl:py-0">
      <select
        className="min-h-10 w-full border border-line bg-panel px-3 text-base font-semibold text-gold sm:text-sm xl:hidden"
        aria-label={selectLabel}
        value={activeId}
        onChange={(event) => onSelect(event.target.value)}
      >
        {sections.map(({ id, title }) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
      <div className="hidden min-w-0 gap-1 xl:grid">
        {sections.map(({ id, title }) => (
          <button
            key={id}
            type="button"
            aria-current={activeId === id ? "location" : undefined}
            onClick={() => onSelect(id)}
            className="min-h-10 border-l-2 border-transparent px-3 text-left text-sm font-semibold text-muted transition-colors hover:bg-panel hover:text-ink aria-[current=location]:border-gold aria-[current=location]:bg-gold/10 aria-[current=location]:text-gold"
          >
            {title}
          </button>
        ))}
      </div>
    </nav>
  );
}
