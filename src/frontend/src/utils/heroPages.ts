/** Same rule as hero_slug in server/rov-core/src/seo/mod.rs: "Kil'Groth" -> kilgroth, "Flowborn (Mage)" -> flowborn-mage. */
export function heroSlug(name: string): string {
  return name.toLowerCase().replaceAll("'", "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function heroPath(name: string): string {
  return `/counter/${heroSlug(name)}`;
}

/** The slug of a hero page, or null on any other page. */
export function heroSlugFromPath(pathname: string): string | null {
  return /^\/counter\/([^/]+)\/?$/.exec(pathname)?.[1] ?? null;
}
