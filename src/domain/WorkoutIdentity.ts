// The previous importer used import:<owner hash>:<SHA-256('tyaga|'+id)[0..24]>.
// A different device can have a different owner hash. Only compare IDs from
// the current account, and require proof of the source ID, never similar sets.
export const legacyWorkoutId = /^import:[0-9a-f]{24}:([0-9a-f]{24})$/;

async function sourceHash(id: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tyaga|${id}`));
  return [...new Uint8Array(bytes, 0, 12)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Relate a legacy key to its original, retaining an existing physical ID. */
export async function workoutAliases(incoming: string[], existing: string[]) {
  const known = new Set(existing);
  const incomingIds = new Set(incoming);
  const ids = [...new Set([...existing, ...incoming])];
  const old = new Map<string, string>();
  for (const id of ids) {
    const hash = legacyWorkoutId.exec(id)?.[1];
    if (hash && !old.has(hash)) old.set(hash, id);
  }
  const aliases = new Map<string, string>();
  if (!old.size) return aliases;
  // Only an incoming legacy ID needs the reverse search over existing IDs.
  const reverse = incoming.some(id => !known.has(id) && legacyWorkoutId.test(id));
  const candidates = reverse ? ids : [...incomingIds];
  for (let i = 0; i < candidates.length; i += 100) {
    await Promise.all(candidates.slice(i, i + 100).map(async id => {
      const previous = old.get(await sourceHash(id));
      if (!previous) return;
      if (!known.has(id) && known.has(previous)) aliases.set(id, previous);
      else if (!known.has(previous) && incomingIds.has(previous)) aliases.set(previous, id);
    }));
  }
  return aliases;
}
