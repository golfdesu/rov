import { useEffect,useState } from "react";
import { getJson } from "../api/client";
import type { Hero } from "../types/draft";


let cachedHeroesCatalog: { heroes: Hero[]; isFallback: boolean } | null = null;
let inflightHeroesPromise: Promise<{ heroes: Hero[]; isFallback: boolean }> | null = null;

export async function fetchHeroCatalogOnce(): Promise<{ heroes: Hero[]; isFallback: boolean }> {
  if (cachedHeroesCatalog) return cachedHeroesCatalog;
  if (inflightHeroesPromise) return inflightHeroesPromise;

  inflightHeroesPromise = (async () => {
    try {
      const data = await getJson<{ hero_details?: Hero[] }>("/heroes");
      if (data.hero_details && data.hero_details.length > 0) {
        const res = { heroes: data.hero_details, isFallback: false };
        cachedHeroesCatalog = res;
        return res;
      }
    } catch (err) {
      console.warn("Could not fetch /heroes from FastAPI, falling back to local images:", err);
    }

    const images = await getJson<Record<string, string>>("/hero_images.json");
    const heroes = Object.entries(images).map(([name, image_url], idx) => ({
      id: idx,
      name,
      role: "Fighter" as const,
      lane: "DS_Lane (ออฟเลน)",
      tier: "A" as const,
      image_url,
    }));
    // Never cache the fallback catalog permanently so a transient /heroes outage recovers on the next load.
    return { heroes, isFallback: true };
  })().finally(() => {
    inflightHeroesPromise = null;
  });

  return inflightHeroesPromise;
}

export function useHeroCatalog() {
  const [heroes, setHeroes] = useState<Hero[]>(() => cachedHeroesCatalog?.heroes ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(() => cachedHeroesCatalog === null);
  const [isFallback, setIsFallback] = useState<boolean>(() => cachedHeroesCatalog?.isFallback ?? false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchHeroCatalogOnce()
      .then((res) => {
        if (!cancelled) {
          setHeroes(res.heroes);
          setIsFallback(res.isFallback);
        }
      })
      .catch(() => {
        if (!cancelled) setError("โหลดข้อมูลฮีโร่ไม่สำเร็จ");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { heroes, isLoading, isFallback, error };
}
