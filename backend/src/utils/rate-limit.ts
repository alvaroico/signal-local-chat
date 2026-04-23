type WindowEntry = {
  count: number;
  resetAt: number;
};

const byKey = new Map<string, WindowEntry>();

export function allowWithinWindow(key: string, maxHits: number, windowMs: number): boolean {
  const now = Date.now();
  const current = byKey.get(key);

  if (!current || current.resetAt <= now) {
    byKey.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }

  if (current.count >= maxHits) {
    return false;
  }

  current.count += 1;
  return true;
}
