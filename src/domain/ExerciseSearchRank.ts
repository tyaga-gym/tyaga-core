import { matchesExerciseSearch, normalizeExerciseSearch } from "../lib/search";

/**
 * Порядок результатов поиска упражнений: по близости к запросу, а не по алфавиту.
 * 0 — название совпало с запросом целиком; 1 — все слова запроса есть в названии целыми словами и название
 * ими начинается (чем меньше лишних слов, тем выше); 2 — название начинается с запроса («присед» → «Приседания…»);
 * 3 — слова запроса есть целыми словами, но не в начале названия («Обратный V-присед»); 4 — слова запроса — начала
 * слов названия; 5 — совпадение только по псевдонимам и обрывкам слов.
 * Короткий общий запрос из одного слова («присед», «тяга», «жим») сначала собирает основные штанговые движения, затем проверенные базовые упражнения
 * и те, что пользователь уже делал, затем названия, которые начинаются с запроса, с наименьшим числом лишних слов
 * («Приседания» выше «Присед на ящик одной ногой»), и только потом — всё остальное; для запросов из нескольких слов («жим лёжа»)
 * порядок прежний. Внутри одной ступени при равном числе лишних слов базовые движения (основные лифты со штангой) идут раньше,
 * затем проверенные записи, затем более короткие названия.
 */
export type SearchRank = number[];

const words = (text: string) => normalizeExerciseSearch(text).split(" ").filter(Boolean);

type SearchableExercise = { id: string; name: string; nameEn: string; aliases?: string[] };

// Search-only preferences for complete queries, not aliases used to identify
// exercise records during import. Ambiguous phrases keep their other matches.
const naturalQueries = new Map<string, readonly string[]>([
  ["жим гантелей", ["flat-db-press", "incline-db", "ohp"]],
  ["рдл", ["rdl", "db-rdl"]],
  ["rdl", ["rdl", "db-rdl"]],
  ["тяга блока", ["lat-pulldown", "row"]],
  ["тяга нижнего блока", ["row", "row-single-cable"]],
]);

export class ExerciseSearchRank {
  static matching<T extends SearchableExercise>(items: readonly T[], query: string): T[] {
    const preferredIds = naturalQueries.get(normalizeExerciseSearch(query));
    return items.filter((exercise) => preferredIds?.includes(exercise.id) ||
      matchesExerciseSearch(`${exercise.name} ${exercise.nameEn} ${(exercise.aliases ?? []).join(" ")}`, query));
  }

  private static preferred<T extends SearchableExercise>(items: readonly T[], query: string): T[] {
    const ids = naturalQueries.get(normalizeExerciseSearch(query));
    return ids?.flatMap((id) => items.filter((exercise) => exercise.id === id)) ?? [];
  }

  static preferKnown<T extends SearchableExercise>(items: T[], query: string): T[] {
    const preferred = this.preferred(items, query);
    if (!preferred.length) return items;
    const ids = new Set(preferred.map((exercise) => exercise.id));
    return [...preferred, ...items.filter((exercise) => !ids.has(exercise.id))];
  }

  static exactName(exercise: SearchableExercise, query: string): string | undefined {
    if (!query) return undefined;
    return [exercise.name, exercise.nameEn, ...(exercise.aliases ?? [])]
      .find((name) => normalizeExerciseSearch(name) === query);
  }

  static withCuratedMatches<T extends SearchableExercise & { recording: { e1rmEligible?: boolean } }>(
    server: T[], local: T[], query: string,
  ): T[] {
    const normalized = normalizeExerciseSearch(query);
    const preferred = this.preferred(local, query);
    const preferredIds = new Set(preferred.map((exercise) => exercise.id));
    const exact = local.filter((exercise) => !preferredIds.has(exercise.id) && this.exactName(exercise, normalized) !== undefined);
    const base = this.withCoreFirst(server, local, query, normalizeExerciseSearch);
    const first = [...preferred, ...exact];
    if (!first.length) return base;
    const names = new Set(first.map((exercise) => normalizeExerciseSearch(exercise.name)));
    return [...first, ...base.filter((exercise) => !names.has(normalizeExerciseSearch(exercise.name)))];
  }
  static rank(query: string, name: string, editorial = false, prominent = false, preferred = false, core = false): SearchRank {
    const wanted = words(query);
    const own = words(name);
    const length = own.join(" ").length;
    const notEditorial = editorial ? 0 : 1, notProminent = prominent ? 0 : 1;
    const outsider = wanted.length === 1 && !(editorial || preferred) ? 1 : 0;
    if (!wanted.length) return [outsider, 0, 0, notProminent, notEditorial, length, 0, 0];
    const phrase = wanted.join(" ");
    const full = own.join(" ");
    const extraWords = Math.max(0, own.length - wanted.length);
    let tier: number;
    if (full === phrase) tier = 0;
    else if (wanted.every((token) => own.includes(token))) tier = wanted.some((token) => own[0]?.startsWith(token)) ? 1 : 3;
    else if (full.startsWith(phrase)) tier = 2;
    else if (wanted.every((token) => own.some((word) => word.startsWith(token)))) tier = 4;
    else tier = 5;
    // Только псевдоним или обрывок слова: длина названия ничего не говорит о близости — оставляем алфавитный порядок.
    if (tier === 5) return wanted.length === 1 ? [2, outsider, 5, 1, notEditorial, 0, 0, 0] : [outsider, 5, 0, 1, notEditorial, 0, 0, 0];
    // Общее слово («присед»): простое «Приседания» выше экзотики «Присед на ящик одной ногой» — сначала проверенные
    // базовые, потом число лишних слов, и только затем ступень совпадения.
    if (wanted.length === 1) return [core ? 0 : 1, outsider, notProminent, tier <= 2 ? 0 : 1, extraWords, tier, notEditorial, length];
    return [outsider, tier, extraWords, notProminent, notEditorial, length, 0, 0];
  }

  static compare(a: SearchRank, b: SearchRank): number {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  }

  /**
   * Основное движение в чужом каталоге: его название — начало названия одного из основных штанговых движений
   * приложения («Становая тяга» → «Становая тяга со штангой», «Приседания» → «Приседания со штангой»).
   */
  /** Основное штанговое движение приложения (проверенное, 1ПМ считается, в названии — штанга). */
  static isCore(exercise: { name: string; recording: { e1rmEligible?: boolean } }): boolean {
    return exercise.recording.e1rmEligible === true && /штанг/i.test(exercise.name);
  }

  static isBasic(name: string, basics: readonly string[]): boolean {
    const own = words(name).join(" ");
    return !!own && basics.some((basic) => basic === own || basic.startsWith(own + " "));
  }

  /**
   * «База» по общему слову («присед», «тяга»): в каталоге с сервера нет простых «Приседаний со штангой», они есть только в основных
   * упражнениях приложения. Для запроса из одного слова основные штанговые движения идут первыми, затем ответ сервера;
   * одноимённые записи сервера не повторяются. Для запросов из нескольких слов («жим лёжа») ответ не меняется.
   */
  static withCoreFirst<T extends { name: string }>(
    server: T[],
    local: Array<T & { recording: { e1rmEligible?: boolean } }>,
    query: string,
    normalize: (text: string) => string = (text) => text.toLowerCase(),
  ): T[] {
    if (words(query).length !== 1) return server;
    const core = local.filter((exercise) => ExerciseSearchRank.isCore(exercise));
    if (!core.length) return server;
    const taken = new Set(core.map((exercise) => normalize(exercise.name)));
    return [...core, ...server.filter((exercise) => !taken.has(normalize(exercise.name)))];
  }

  /** Стабильная сортировка: одинаково близкие остаются в исходном порядке. */
  static sort<T>(items: T[], query: string, nameOf: (item: T) => string, editorialOf: (item: T) => boolean = () => false, prominentOf: (item: T) => boolean = () => false, preferredOf: (item: T) => boolean = () => false, coreOf: (item: T) => boolean = () => false): T[] {
    if (!words(query).length) return items;
    return items
      .map((item, index) => ({ item, index, rank: this.rank(query, nameOf(item), editorialOf(item), prominentOf(item), preferredOf(item), coreOf(item)) }))
      .sort((a, b) => this.compare(a.rank, b.rank) || a.index - b.index)
      .map((entry) => entry.item);
  }
}
