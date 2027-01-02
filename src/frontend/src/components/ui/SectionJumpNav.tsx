import { useEffect, type RefObject } from "react";

export interface SectionJumpItem {
  id: string;
  title: string;
}

/** Scrollspy hook backed by IntersectionObserver (zero synchronous layout reads on every scroll frame). */
export function useReportSectionSpy(
  rootRef: RefObject<HTMLElement | null>,
  sectionIds: readonly string[],
  onActiveChange: (id: string) => void,
): void {
  const idsKey = sectionIds.join("|");
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const reports = Array.from(root.querySelectorAll<HTMLElement>("[data-report]"));
    if (reports.length === 0) return;

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.report;
          if (!id) continue;
          if (entry.isIntersecting) visible.add(id);
          else visible.delete(id);
        }
        const firstVisible = reports.find((el) => el.dataset.report && visible.has(el.dataset.report));
        if (firstVisible?.dataset.report) {
          onActiveChange(firstVisible.dataset.report);
        }
      },
      { root, rootMargin: "-64px 0px -55% 0px", threshold: 0 },
    );

    for (const el of reports) observer.observe(el);
    return () => observer.disconnect();
  }, [rootRef, idsKey, onActiveChange]);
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
