export function normalizeSearch(text: string) {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[—–\-.,()/:'"«»]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
export function normalizeExerciseSearch(text: string) {
  return normalizeSearch(text.replace(/[‐‑‒−]/g, "-"))
    .replace(/(^| )[tт] *гриф/g, "$1т гриф")
    .replace(/\btbar\b/g, "t bar");
}

export function matchesExerciseSearch(text: string, query: string) {
  return matchesSearch(text, query, normalizeExerciseSearch);
}

export function matchesSearch(text: string, query: string, normalize = normalizeSearch) {
  const haystack = normalize(text);
  return normalize(query)
    .split(" ")
    .every((token) => haystack.includes(token));
}
