import { useEffect } from "react";

/** Keeps the tab title and the address that browsers share in step with the page. `null` leaves both alone. */
export function usePageMeta(title: string | null, path: string): void {
  useEffect(() => {
    if (title === null) return;
    document.title = title;
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (canonical) canonical.href = new URL(path, canonical.href).href;
  }, [title, path]);
}

/** Removes the server's copy of the page (src/backend/seo_pages.py) once the app shows its own. */
export function useDropPrerender(ready: boolean): void {
  useEffect(() => {
    if (ready) document.getElementById("prerender")?.remove();
  }, [ready]);
}
