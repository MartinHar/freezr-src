/** `~/Pictures/Freezr` instead of `/Users/me/Pictures/Freezr`. */
export function shortPath(path: string, home: string | null): string {
  if (home && (path === home || path.startsWith(home + "/"))) return "~" + path.slice(home.length);
  return path;
}

/** Home folder guessed from the default save folder (`<home>/Pictures/Freezr`). */
export function homeFrom(defaultFolder: string | null): string | null {
  const m = defaultFolder?.match(/^(\/(?:Users|home)\/[^/]+)\//);
  return m ? m[1] : null;
}
