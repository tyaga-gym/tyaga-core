import {
  ANATOMICAL_MUSCLES,
  type AnatomicalMuscle,
  type Muscle,
} from "./muscles";
import type {
  Equipment,
  Exercise,
  MuscleRole,
  RecordingSpec,
} from "../lib/types";

// Release 3 is ADDITIVE. It only adds movements that the five-day upper/lower
// programme needs and that the 31 entries of release 2 do not cover. Release 2
// (catalog-v2.ts) stays frozen: "Release 2 is immutable once published.
// Corrections belong in catalog-v3." — which means v3 is the right place for
// NEW curated ids, not for rewriting v2 records. No v2 id is redefined here.
//
// Everything below is editorial: muscle roles are an anatomical inference from
// joint function, not measured shares, EMG percentages or 1RM values, and no
// entry claims review by a clinician or coach. Every limitation states what this
// record cannot tell you.
const bar: RecordingSpec = {
  loadMode: "total_external",
  implementCount: 1,
  laterality: "bilateral",
  repsMode: "total",
  e1rmEligible: true,
};
const pair: RecordingSpec = {
  ...bar,
  loadMode: "per_implement",
  implementCount: 2,
};
const single: RecordingSpec = { ...pair, implementCount: 1 };
const oneSide: RecordingSpec = {
  ...single,
  laterality: "unilateral",
  repsMode: "per_side",
};
const machine: RecordingSpec = {
  ...bar,
  loadMode: "machine_stack",
  e1rmEligible: false,
};
// One recording for ONE-ARM cable/machine work: the single implement and per-side
// reps of `oneSide`, but with the stack load mode of `machine`. A cable handle is
// a machine stack, not a dumbbell, so it must not be labelled "кг одной гантели"
// or produce a 1RM estimate — same rule every cable entry of release 2 follows.
const oneSideStack: RecordingSpec = {
  ...machine,
  implementCount: 1,
  laterality: "unilateral",
  repsMode: "per_side",
};
const body: RecordingSpec = {
  ...bar,
  loadMode: "bodyweight",
  e1rmEligible: false,
};
const added: RecordingSpec = { ...body, loadMode: "added_bodyweight" };
const hamstrings: AnatomicalMuscle[] = [
  "biceps-femoris-long",
  "semitendinosus",
  "semimembranosus",
];
const flexors: AnatomicalMuscle[] = [
  "biceps-brachii",
  "brachialis",
  "brachioradialis",
];
const retractors: AnatomicalMuscle[] = ["trapezius-middle", "rhomboids"];
const trunk: AnatomicalMuscle[] = [
  "rectus-abdominis",
  "obliques",
  "erector-spinae",
];
type Definition = {
  id: string;
  name: string;
  nameEn: string;
  familyId: string;
  equipment: Equipment;
  recording: RecordingSpec;
  variant: string;
  jointActions: string[];
  primary: AnatomicalMuscle[];
  assistant?: AnatomicalMuscle[];
  stabilizer?: AnatomicalMuscle[];
  moderate?: AnatomicalMuscle[];
  evidence?: string[];
  tip: string;
  limitations?: string;
};
function entry(d: Definition): Exercise {
  const roles = (
    ids: AnatomicalMuscle[],
    role: MuscleRole["role"],
  ): MuscleRole[] =>
    ids.map((muscleId) => {
      const zone = ANATOMICAL_MUSCLES.find((m) => m.id === muscleId)!.zone;
      const source =
        muscleId === "erector-spinae"
          ? "anatomy-back"
          : zone === "core"
            ? "anatomy-trunk"
            : ["quads", "hamstrings", "glutes", "calves"].includes(zone)
              ? "anatomy-lower"
              : "anatomy-upper";
      return {
        muscleId,
        role,
        confidence: d.moderate?.includes(muscleId) ? "moderate" : "high",
        basis: "anatomical-inference",
        sources: [source],
      };
    });
  const muscles = [
    ...roles(d.primary, "primary"),
    ...roles(d.assistant ?? [], "assistant"),
    ...roles(d.stabilizer ?? [], "stabilizer"),
  ];
  const zones = (role: MuscleRole["role"]) =>
    [
      ...new Set(
        muscles
          .filter((m) => m.role === role)
          .map(
            (m) => ANATOMICAL_MUSCLES.find((x) => x.id === m.muscleId)!.zone,
          ),
      ),
    ] as Muscle[];
  return {
    id: d.id,
    name: d.name,
    nameEn: d.nameEn,
    familyId: d.familyId,
    catalogRevision: 3,
    equipment: d.equipment,
    recording: d.recording,
    bodyweight: [
      "bodyweight",
      "added_bodyweight",
      "assisted_bodyweight",
    ].includes(d.recording.loadMode),
    primary: zones("primary"),
    secondary: zones("assistant").filter((z) => !zones("primary").includes(z)),
    muscles,
    variant: d.variant,
    jointActions: d.jointActions,
    tip: d.tip,
    evidence: d.evidence ?? [],
    limitations:
      d.limitations ??
      "Роли — редакционный вывод из суставных функций. Доля нагрузки, рост и восстановление не измеряются; техника и амплитуда меняют участие.",
    provenance: {
      curator: "Tyaga v3",
      reviewedAt: null,
      license: "MITNC-1.0",
      reviewStatus: "editorial",
    },
  };
}

export const CATALOG_V3: Exercise[] = [
  entry({
    id: "incline-bar",
    name: "Жим штанги на наклонной скамье 30°",
    nameEn: "30-degree incline barbell bench press",
    familyId: "bench-press",
    equipment: "gym",
    recording: bar,
    variant:
      "Скамья 30°, штанга, общий вес грифа и блинов; отдельная запись от жима гантелей на наклонной.",
    jointActions: [
      "Сгибание и горизонтальное приведение плеча",
      "Разгибание локтя",
      "Вращение лопатки вверх",
    ],
    primary: ["pectoralis-major", "triceps-brachii"],
    assistant: ["deltoid-anterior"],
    stabilizer: ["rhomboids", "infraspinatus"],
    evidence: ["incline-emg"],
    tip: "Фиксируй наклон 30°. В нижней точке не позволяй плечам уходить вперёд.",
    limitations:
      "Наклон зафиксирован: 30° — это один вариант, жим под другим углом сюда не записывается. Исследование зависимости ЭМГ от угла скамьи проверено только по метаданным и не устанавливает распределение нагрузки этого варианта.",
  }),
  entry({
    id: "flat-db-press",
    name: "Жим гантелей лёжа на горизонтальной скамье",
    nameEn: "Flat dumbbell bench press",
    familyId: "bench-press",
    equipment: "dumbbells",
    recording: pair,
    variant:
      "Горизонтальная скамья, две гантели одновременно; вес одной гантели, один повтор обеими руками.",
    jointActions: ["Горизонтальное приведение плеча", "Разгибание локтя"],
    primary: ["pectoralis-major", "triceps-brachii"],
    assistant: ["deltoid-anterior"],
    stabilizer: ["infraspinatus"],
    evidence: ["bench-review"],
    tip: "Лопатки сведены, гантели опускаются в комфортную глубину. Вес — одной гантели, не суммы.",
    limitations:
      "Обзор ЭМГ относится к жиму штанги; для гантелей это контекст, а не измерение этого варианта. Свободные гантели требуют большего контроля траектории, чем гриф, но из этого не следует другой коэффициент нагрузки.",
  }),
  entry({
    id: "high-cable-fly",
    name: "Сведение в кроссовере с верхних блоков",
    nameEn: "High-to-low standing cable fly",
    familyId: "chest-fly",
    equipment: "gym",
    recording: { ...machine, implementCount: 2 },
    variant:
      "Оба блока выше плеч, руки сводятся сверху вниз; ввод — значение одного стека, как у кроссовера из выпуска 2.",
    jointActions: ["Горизонтальное приведение плеча"],
    primary: ["pectoralis-major"],
    assistant: ["deltoid-anterior"],
    stabilizer: ["infraspinatus", "rectus-abdominis"],
    moderate: ["deltoid-anterior"],
    tip: "Держи угол локтя постоянным и не меняй высоту блоков внутри сравнения весов.",
    limitations:
      "Высота блоков и наклон корпуса меняют момент по амплитуде, поэтому сравнимы только записи с одинаковой настройкой. Доля волокон грудной не измерялась; верхний и средний блоки — разные записи, а не прогрессия одной.",
  }),
  entry({
    id: "pec-deck-fly",
    name: "Сведение рук в тренажёре (пек-дек, «бабочка»)",
    nameEn: "Pec-deck chest fly",
    familyId: "chest-fly",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя, спина прижата к опоре, предплечья или рукояти сводятся перед грудью; ввод — значение стека тренажёра. Обратное движение на этом же тренажёре — отдельная запись: «Обратные разведения на заднюю дельту».",
    jointActions: ["Горизонтальное приведение плеча"],
    primary: ["pectoralis-major"],
    assistant: ["deltoid-anterior"],
    moderate: ["deltoid-anterior"],
    tip: "Не отрывай спину от опоры и не своди руки рывком. Для сравнения записей используй тот же тренажёр: ход рычагов и стек у производителей разные.",
    limitations:
      "Стеки тренажёров разных производителей несопоставимы, поэтому вес сравнивается только на том же аппарате. Доля волокон грудной не измерялась; роль передней дельты — анатомический вывод.",
  }),
  entry({
    id: "pulldown-reverse",
    name: "Тяга верхнего блока обратным хватом",
    nameEn: "Supinated-grip lat pulldown",
    familyId: "vertical-pull",
    equipment: "gym",
    recording: machine,
    variant:
      "Обратный (супинированный) хват примерно на ширине плеч, тяга перед собой; отдельная запись от прямого хвата.",
    jointActions: ["Приведение плеча", "Сгибание локтя"],
    primary: ["latissimus-dorsi", "teres-major"],
    assistant: [...flexors, "trapezius-lower"],
    stabilizer: ["infraspinatus"],
    moderate: ["trapezius-lower"],
    tip: "Начинай повтор с опускания лопаток, а не с рывка руками. Кисть не заваливай.",
    limitations:
      "Супинированный хват повышает требования к сгибателям локтя и к подвижности плеча и предплечья, поэтому при дискомфорте это не «та же тяга». Веса прямого и обратного хвата не сравниваются между собой.",
  }),
  entry({
    id: "row-v-grip",
    name: "Тяга горизонтального блока с узкой V-рукоятью",
    nameEn: "Close neutral-grip seated cable row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя, тяга к поясу за узкую V-рукоять (нейтральный хват), локти близко к корпусу; значение одного стека.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["erector-spinae"],
    tip: "Тяни рукоять к поясу, корпус держи неподвижным. Рывок делает повтор другим.",
    limitations:
      "Механика совпадает с записью «row» выпуска 2: различие только в конкретной V-рукояти. Это не два разных движения — не сравнивай их веса как разные упражнения и не суммируй объём дважды.",
  }),
  entry({
    id: "row-single-cable",
    name: "Тяга блока одной рукой сидя",
    nameEn: "Single-arm seated cable row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: oneSideStack,
    variant:
      "Одна рука, один блок, тяга к поясу сидя; вес одного стека, повторы на сторону, стороны записываются явно.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["erector-spinae", "obliques"],
    tip: "Не разворачивай корпус: разворот плеча превращает повтор в тягу другого вида.",
    limitations:
      "Односторонняя запись: вес — значение одного стека, повторы на сторону. Удержание корпуса от разворота реально, но прямого подхода на косые не заменяет.",
  }),
  entry({
    id: "pullover-cable",
    name: "Пуловер на верхнем блоке",
    nameEn: "Standing cable straight-arm pullover",
    familyId: "pullover",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя, рукоять на верхнем блоке, руки почти прямые, движение только в плечевом суставе; значение стека.",
    jointActions: ["Разгибание плеча", "Приведение плеча"],
    primary: ["latissimus-dorsi", "teres-major"],
    assistant: ["deltoid-posterior"],
    stabilizer: ["rectus-abdominis", "obliques"],
    moderate: ["deltoid-posterior"],
    tip: "Держи локти почти прямыми. Сгибание рук превращает повтор в тягу.",
    limitations:
      "Длинная головка трёхглавой тоже разгибает плечо, но каталог не делит её на головки, поэтому её помощь здесь не отмечена. Раскачка корпусом переносит работу с плеча на спину и делает вес несравнимым.",
  }),
  entry({
    id: "shrug-bar",
    name: "Шраги со штангой",
    nameEn: "Barbell shrug",
    familyId: "shrug",
    equipment: "gym",
    recording: bar,
    variant:
      "Стоя, штанга в опущенных руках, подъём плеч вверх без вращения; общий вес грифа и блинов.",
    jointActions: ["Подъём лопатки"],
    primary: ["trapezius-upper"],
    assistant: [...retractors],
    stabilizer: ["erector-spinae"],
    moderate: ["trapezius-middle", "rhomboids"],
    tip: "Поднимай плечи вверх, а не назад. Локти не сгибай — иначе часть нагрузки уходит с трапеции.",
    limitations:
      "Ремень или очень большой вес сокращают амплитуду, а рывок корпусом делает вес несравнимым между сериями. Доля верхней и средней трапеции не измерялась; средняя и ромбовидные отмечены с умеренной уверенностью.",
  }),
  entry({
    id: "shrug-db-incline",
    name: "Шраги с гантелями с наклоном 10°",
    nameEn: "Slight-incline dumbbell shrug",
    familyId: "shrug",
    equipment: "dumbbells",
    recording: pair,
    variant:
      "Корпус опирается на скамью с наклоном около 10°, две гантели; вес одной гантели.",
    jointActions: ["Подъём лопатки"],
    primary: ["trapezius-upper"],
    assistant: [...retractors],
    stabilizer: ["erector-spinae"],
    moderate: ["trapezius-middle", "rhomboids"],
    tip: "Опора корпусом убирает раскачку. Не подтягивай гантели к ушам.",
    limitations:
      "Опора снимает помощь ног и спины, поэтому веса не сравниваются со стоячим вариантом. Наклон 10° зафиксирован для новых записей: другая скамья — другой вариант.",
  }),
  entry({
    id: "rear-delt-fly",
    name: "Обратные разведения на заднюю дельту",
    nameEn: "Rear-delt fly on pec-deck or incline bench",
    familyId: "reverse-fly",
    equipment: "gym",
    recording: machine,
    variant:
      "Обратные разведения на тренажёре-пек-деке; здесь записывается вариант на тренажёре — значение стека.",
    jointActions: ["Горизонтальное отведение плеча", "Ретракция лопатки"],
    primary: ["deltoid-posterior"],
    assistant: [...retractors, "infraspinatus", "teres-minor"],
    moderate: ["trapezius-middle", "rhomboids", "infraspinatus", "teres-minor"],
    tip: "Веди движение локтями, а не кистями. Не своди лопатки раньше дельты.",
    limitations:
      "Запись соответствует тренажёру: вариант с гантелями на наклонной скамье имеет другое правило веса (вес одной гантели) и под этим id не записывается. Роль наружных ротаторов — анатомический вывод, а не измерение.",
  }),
  entry({
    id: "curl-preacher-ez",
    name: "Сгибания с EZ-штангой на скамье Скотта",
    nameEn: "EZ-bar preacher curl",
    familyId: "elbow-flexion",
    equipment: "gym",
    recording: bar,
    variant:
      "Скамья Скотта, EZ-гриф, плечо лежит на подушке; общий вес грифа и блинов.",
    jointActions: ["Сгибание локтя"],
    primary: ["biceps-brachii", "brachialis"],
    assistant: ["brachioradialis"],
    tip: "Не разгибай локоть до дискомфорта в нижней точке. Плечо остаётся на подушке.",
    limitations:
      "Подушка фиксирует плечо в согнутом положении, поэтому длинная головка двуглавой работает в укороченном положении — из этого не следует, что вариант «хуже». Хват EZ-грифа не равен прямому грифу, и веса между ними не сравниваются.",
  }),
  entry({
    id: "curl-incline-db",
    name: "Сгибания с гантелями сидя на наклонной",
    nameEn: "Incline-bench dumbbell curl",
    familyId: "elbow-flexion",
    equipment: "dumbbells",
    recording: pair,
    variant:
      "Сидя на наклонной скамье, руки свисают позади корпуса, две гантели; вес одной гантели.",
    jointActions: ["Сгибание локтя"],
    primary: ["biceps-brachii", "brachialis"],
    assistant: ["brachioradialis"],
    tip: "Не выводи локти вперёд, чтобы дожать повтор. Начинай из комфортного полного разгибания.",
    limitations:
      "Угол скамьи задаёт длину двуглавой в нижней точке, но конкретный наклон в записи не фиксируется и не измерялся. Записывается один повтор обеими руками; чередование рук потребовало бы другого правила.",
  }),
  entry({
    id: "curl-bar",
    name: "Подъём штанги на бицепс стоя",
    nameEn: "Standing barbell curl",
    familyId: "elbow-flexion",
    equipment: "gym",
    recording: bar,
    variant:
      "Стоя, прямой гриф, ладони вверх, ширина хвата задана грифом; общий вес грифа и блинов.",
    jointActions: ["Сгибание локтя"],
    primary: ["biceps-brachii", "brachialis"],
    assistant: ["brachioradialis"],
    stabilizer: ["rectus-abdominis"],
    tip: "Локти почти неподвижны. Отклон корпуса назад превращает повтор в другое движение.",
    limitations:
      "Прямой гриф задаёт фиксированную ширину хвата, поэтому при дискомфорте в запястьях это не тот же вариант, что EZ. Помощь корпусом и рывок делают вес несравнимым между сериями.",
  }),
  entry({
    id: "curl-reverse-ez",
    name: "Обратные сгибания с EZ-штангой",
    nameEn: "Prone-grip EZ-bar reverse curl",
    familyId: "elbow-flexion",
    equipment: "gym",
    recording: bar,
    variant:
      "EZ-гриф, ладони вниз (пронированный хват), стоя; общий вес грифа и блинов.",
    jointActions: ["Сгибание локтя"],
    primary: ["brachioradialis", "brachialis"],
    assistant: ["biceps-brachii"],
    stabilizer: ["rectus-abdominis"],
    tip: "Хват чуть уже обычного, кисть не заваливай. Меньший вес, чем в прямом подъёме, — ожидаем.",
    limitations:
      "Разгибателей запястья и пальцев в модели каталога нет, поэтому их участие здесь не учитывается: плечелучевая — единственный доступный идентификатор этой работы. Доли трёх сгибателей не задаются процентами.",
  }),
  entry({
    id: "skullcrusher-ez",
    name: "Французский жим с EZ-штангой лёжа на наклонной",
    nameEn: "Incline EZ-bar skull crusher",
    familyId: "elbow-extension",
    equipment: "gym",
    recording: bar,
    variant:
      "Лёжа на наклонной скамье, EZ-гриф над головой, движение только в локтях; общий вес грифа и блинов.",
    jointActions: ["Разгибание локтя"],
    primary: ["triceps-brachii"],
    evidence: ["overhead-triceps"],
    tip: "Плечи неподвижны, работает только локоть. Опускай гриф в комфортной амплитуде.",
    limitations:
      "Сравнение положений плеча проверено только по метаданным и выполнено на блоке, а не с EZ-грифом на наклонной скамье; переносить его результат на этот вариант нельзя. Наклон скамьи меняет длину трёхглавой — фиксируй угол.",
  }),
  entry({
    id: "extension-overhead-cable",
    name: "Разгибания с канатом из-за головы на блоке",
    nameEn: "Overhead rope triceps extension",
    familyId: "elbow-extension",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя спиной к верхнему блоку, канат, плечи подняты над головой; значение стека.",
    jointActions: ["Разгибание локтя"],
    primary: ["triceps-brachii"],
    stabilizer: ["rectus-abdominis", "erector-spinae"],
    evidence: ["overhead-triceps"],
    tip: "Держи локти рядом с головой и не разводи их в стороны. Корпус не прогибай.",
    limitations:
      "Исследование положения плеча проверено по метаданным; его протокол и настройки блока не переносятся на этот вариант. Доля головок трёхглавой записью не измеряется.",
  }),
  entry({
    id: "french-press-cable",
    name: "Французский жим в блоке",
    nameEn: "Cable French press",
    familyId: "elbow-extension",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя спиной к нижнему блоку, разгибание рук из-за головы с прямой рукоятью. Записывай вес на стеке один раз за обе руки.",
    jointActions: ["Разгибание локтя"],
    primary: ["triceps-brachii"],
    stabilizer: ["rectus-abdominis", "erector-spinae"],
    evidence: ["overhead-triceps"],
    tip: "Держи плечи у головы, разгибай локти без раскачки корпуса. Опускай рукоять подконтрольно.",
    limitations:
      "Нагрузка на рукояти зависит от устройства блока. Сравнивай вес на одном тренажёре с той же высотой крепления, а не с весом EZ-штанги.",
  }),
  entry({
    id: "extension-v-pushdown",
    name: "Разгибания на верхнем блоке с V-рукоятью",
    nameEn: "V-bar triceps pushdown",
    familyId: "elbow-extension",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя, V-рукоять на верхнем блоке, локти у корпуса, обе руки; значение стека.",
    jointActions: ["Разгибание локтя"],
    primary: ["triceps-brachii"],
    stabilizer: ["rectus-abdominis"],
    tip: "Не наклоняйся вперёд, чтобы дожать. Локти остаются на одном месте.",
    limitations:
      "Механика та же, что у записи «triceps-push» выпуска 2; различие — V-рукоять против прямой. Веса двух записей не сравнивай как разные движения, а объём не суммируй дважды.",
  }),
  entry({
    id: "shoulder-press-machine",
    name: "Жим в тренажёре сидя на дельты",
    nameEn: "Seated machine shoulder press",
    familyId: "overhead-press",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя в тренажёре со спинкой, обе руки движутся по заданной траектории; отображаемое значение стека.",
    jointActions: [
      "Подъём плеча",
      "Разгибание локтя",
      "Вращение лопатки вверх",
    ],
    primary: ["deltoid-anterior", "deltoid-middle", "triceps-brachii"],
    assistant: ["serratus-anterior", "trapezius-upper", "trapezius-lower"],
    stabilizer: ["infraspinatus"],
    moderate: ["trapezius-lower"],
    tip: "Настрой сиденье под уровень плеч. Не выжимай через дискомфорт в плече.",
    limitations:
      "Тренажёр задаёт траекторию, поэтому килограммы стека не сравниваются с гантелями или штангой: другая машина — другие цифры. Запись не различает настройку сиденья и хвата.",
  }),
  entry({
    id: "lateral-cable-single",
    name: "Махи в сторону в кроссовере одной рукой",
    nameEn: "Single-arm low-pulley lateral raise",
    familyId: "shoulder-abduction",
    equipment: "gym",
    recording: oneSideStack,
    variant:
      "Одна рука, блок ниже плеча, отведение руки в сторону; вес одного стека, повторы на сторону.",
    jointActions: ["Отведение плеча", "Вращение лопатки вверх"],
    primary: ["deltoid-middle"],
    assistant: ["supraspinatus", "trapezius-upper", "serratus-anterior"],
    stabilizer: ["infraspinatus", "obliques"],
    moderate: ["trapezius-upper"],
    tip: "Не наклоняй корпус, чтобы поднять вес выше. Высоту блока фиксируй.",
    limitations:
      "Высота блока и точка хвата меняют сопротивление по амплитуде, поэтому сравнимы только одинаковые настройки. Передняя и задняя дельты прямого зачёта не получают. Односторонняя запись не равна сумме двух рук в одном подходе.",
  }),
  entry({
    id: "woodchopper-cable",
    name: "Дровосек на верхнем блоке",
    nameEn: "Cable woodchopper",
    familyId: "rotation",
    equipment: "gym",
    recording: oneSideStack,
    variant:
      "Стоя, блок выше плеча, тяга по диагонали вниз через корпус; вес одного стека, повторы на сторону.",
    jointActions: ["Вращение позвоночника", "Боковое сгибание позвоночника"],
    primary: ["obliques"],
    assistant: ["rectus-abdominis"],
    stabilizer: ["erector-spinae"],
    moderate: ["rectus-abdominis"],
    tip: "Поворачивай корпус, а не тяни одной рукой. Стопы и колени держи устойчивыми.",
    limitations:
      "Запись не различает, где именно идёт вращение — в грудном отделе или тазом с опорой на ноги, а от этого сильно зависит вклад. Это односторонняя запись: вес одного стека, повторы на сторону.",
  }),
  entry({
    id: "ab-roller",
    name: "Ролик на пресс",
    nameEn: "Ab-wheel rollout",
    familyId: "anti-extension",
    equipment: "bodyweight",
    recording: body,
    variant:
      "Ролик на полу, колени или носки; полный цикл выката и возврата, вес тела без внешнего отягощения.",
    jointActions: [
      "Удержание нейтрального положения позвоночника",
      "Сгибание и разгибание плеча",
    ],
    primary: ["rectus-abdominis"],
    assistant: ["obliques"],
    stabilizer: ["latissimus-dorsi", "serratus-anterior"],
    moderate: ["obliques"],
    tip: "Держи рёбра вниз и не прогибай поясницу. Амплитуду ограничивай до комфортной.",
    limitations:
      "Ролика нет в перечне оборудования каталога, поэтому запись идёт как упражнение с весом тела: прогресс выражается повторами и амплитудой. Участие мышц, сгибающих бедро, в модели отсутствует, а прогиб в пояснице записью не фиксируется.",
  }),
  entry({
    id: "crunch-incline-plate",
    name: "Скручивания на наклонной скамье с блином",
    nameEn: "Weighted incline crunch",
    familyId: "trunk-flexion",
    equipment: "gym",
    recording: { ...bar, e1rmEligible: false },
    variant:
      "Наклонная скамья, стопы закреплены, блин у груди; ввод — вес блина, не масса тела.",
    jointActions: ["Сгибание позвоночника"],
    primary: ["rectus-abdominis"],
    assistant: ["obliques"],
    moderate: ["obliques"],
    tip: "Короткая амплитуда: поднимается верх спины, а не весь корпус.",
    limitations:
      "Вес — только блин; масса корпуса в запись не входит. Наклон скамьи и способ крепления стоп меняют механику, а вариант без веса — отдельная запись «crunch» выпуска 2. Оценка 1ПМ для этого движения не рассчитывается.",
  }),
  entry({
    id: "hanging-leg-raise",
    name: "Подъём ног в висе",
    nameEn: "Hanging leg raise",
    familyId: "leg-raise",
    equipment: "gym",
    recording: body,
    variant:
      "Вис на перекладине, подъём прямых или согнутых ног; вес тела без внешнего отягощения.",
    jointActions: ["Сгибание бедра", "Сгибание позвоночника"],
    primary: ["rectus-abdominis"],
    assistant: ["obliques", "rectus-femoris"],
    moderate: ["obliques", "rectus-femoris"],
    tip: "Начинай с подъёма коленей и наклона таза назад. Раскачка делает повтор другим.",
    limitations:
      "Подвздошно-поясничной мышцы в модели каталога нет, поэтому вклад сгибателей бедра здесь представлен только прямой бедра и систематически недооценён. Сила хвата и раскачка корпуса записью не фиксируются.",
  }),
  entry({
    id: "leg-extension",
    name: "Разгибания ног в тренажёре",
    nameEn: "Seated leg extension",
    familyId: "knee-extension",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя в тренажёре, колено разгибается, обе ноги; отображаемое значение или блины конкретной машины.",
    jointActions: ["Разгибание колена"],
    primary: ["quadriceps-vasti"],
    assistant: ["rectus-femoris"],
    moderate: ["rectus-femoris"],
    tip: "Настрой ось под колено и валик над стопой. Не бросай вес в нижней точке.",
    limitations:
      "В сидячем положении бедро согнуто, поэтому прямая бедра работает в укороченном положении — это другой вариант, чем присед или жим ногами, и вес не переносится между ними. Ось тренажёра и амплитуда меняют механику.",
  }),
  entry({
    id: "bulgarian-split-squat",
    name: "Болгарский сплит-присед с гантелями",
    nameEn: "Dumbbell Bulgarian split squat",
    familyId: "lunge",
    equipment: "dumbbells",
    recording: { ...oneSide, implementCount: 2 },
    variant:
      "Задняя стопа на скамье, опора на одну ногу, две гантели; вес одной гантели, повторы на сторону.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti", "gluteus-maximus"],
    assistant: ["adductor-magnus"],
    stabilizer: ["gluteus-medius", ...hamstrings, ...trunk],
    moderate: ["adductor-magnus", ...hamstrings],
    tip: "Не заваливай колено внутрь, корпус держи устойчиво. Записывай повторы на сторону.",
    limitations:
      "Высота скамьи и длина шага меняют наклон корпуса и вклад ягодичной и квадрицепса. Задняя нога помогает, но в объём не попадает, а стороны записываются явно.",
  }),
  entry({
    id: "back-extension",
    name: "Гиперэкстензия",
    nameEn: "45-degree back extension",
    familyId: "spinal-extension",
    equipment: "gym",
    recording: body,
    variant:
      "Скамья под 45°, таз на подушке, корпус опускается и поднимается до прямой линии; вес тела без внешнего отягощения.",
    jointActions: ["Разгибание позвоночника", "Разгибание бедра"],
    primary: ["erector-spinae"],
    assistant: ["gluteus-maximus", ...hamstrings],
    stabilizer: ["obliques"],
    moderate: ["gluteus-maximus", ...hamstrings],
    evidence: ["anatomy-back"],
    tip: "Поднимайся до прямой линии, без прогиба. Если поясница «клюёт», сократи амплитуду.",
    limitations:
      "Здесь учитываются только повторы без груза. Для работы с блином или гантелью выбери «Гиперэкстензия с весом».",
  }),
  entry({
    id: "back-extension-weighted",
    name: "Гиперэкстензия с весом",
    nameEn: "Weighted back extension",
    familyId: "spinal-extension",
    equipment: "gym",
    recording: added,
    variant:
      "На скамье под 45°, блин или гантель у груди. Вводи только вес отягощения, без массы тела.",
    jointActions: ["Разгибание позвоночника", "Разгибание бедра"],
    primary: ["erector-spinae"],
    assistant: ["gluteus-maximus", ...hamstrings],
    stabilizer: ["obliques"],
    moderate: ["gluteus-maximus", ...hamstrings],
    evidence: ["anatomy-back"],
    tip: "Прижми груз к груди. Поднимай корпус плавно до прямой линии с ногами, без переразгибания поясницы.",
    limitations:
      "Положение груза и угол скамьи меняют нагрузку. Для сравнения подходов сохраняй одну и ту же технику.",
  }),
  entry({
    id: "calf-standing-machine",
    name: "Подъём на носки стоя в тренажёре",
    nameEn: "Standing machine calf raise",
    familyId: "plantarflexion",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя в тренажёре, плечи под упором, колени почти прямые, обе ноги; значение стека.",
    jointActions: ["Подошвенное сгибание голеностопа"],
    primary: ["gastrocnemius", "soleus"],
    evidence: ["calf-position"],
    tip: "Полная комфортная амплитуда с паузой в верхней точке. Колени не сгибай — иначе это другой вариант.",
    limitations:
      "Это не подъём на носки без веса из выпуска 2 и не сидячий вариант: колени почти прямые. Сравнение стоячего и сидячего вариантов выполнено на внешней нагрузке в небольшой выборке и к конкретной машине напрямую не переносится.",
  }),
  // Release 3 additions for imported histories: the three barbell lifts that
  // Strong/Hevy/FitNotes export under their own names and that release 2
  // does not cover (its "ohp" is a seated DUMBBELL press, so a barbell
  // overhead press must NOT be mapped onto it). Additive: no v2 id changes.
  entry({
    id: "deadlift-bar",
    name: "Становая тяга со штангой",
    nameEn: "Conventional barbell deadlift",
    familyId: "hip-hinge",
    equipment: "gym",
    recording: bar,
    variant:
      "Классическая тяга с пола, штанга над серединой стопы, обе ноги; общий вес грифа и блинов.",
    jointActions: ["Разгибание бедра", "Разгибание колена"],
    primary: ["gluteus-maximus", ...hamstrings, "erector-spinae"],
    assistant: ["quadriceps-vasti", "adductor-magnus", "trapezius-upper"],
    stabilizer: ["rectus-abdominis", "obliques", "trapezius-middle"],
    moderate: ["quadriceps-vasti", "adductor-magnus", "trapezius-upper"],
    evidence: ["deadlift-review"],
    tip: "Держи штангу близко, спину нейтральной; тяни в момент, когда натянут гриф. Тяга с плинтов или в сумо — другие варианты.",
    limitations:
      "Доли ягодичных, задней поверхности бедра и выпрямителей спины зависят от стойки и длины рук и записью не измеряются. Сумо, трэп-гриф и тяга с плинтов — отдельные движения: их вес не сравнивай с этим.",
  }),
  entry({
    id: "row-bent-bar",
    name: "Тяга штанги в наклоне",
    nameEn: "Bent-over barbell row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: bar,
    variant:
      "Корпус наклонён примерно до горизонтали, штанга тянется к животу прямым хватом; общий вес грифа и блинов.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["erector-spinae", ...hamstrings],
    moderate: ["trapezius-middle", "rhomboids"],
    tip: "Угол корпуса держи одинаковым от повтора к повтору; рывок бёдрами делает повтор другим.",
    limitations:
      "Угол корпуса, хват и «читинг» меняют вклад широчайших и ромбовидных, а выпрямители спины работают как стабилизаторы и в прямой объём спины не входят. Тяга Пендлея и с упором на скамью — другие варианты.",
  }),
  entry({
    id: "ohp-bar",
    name: "Жим штанги стоя",
    nameEn: "Standing barbell overhead press",
    familyId: "overhead-press",
    equipment: "gym",
    recording: bar,
    variant:
      "Стоя, штанга от верха груди над головой без помощи ног; общий вес грифа и блинов. Жим с ног (push press) — другой вариант.",
    jointActions: [
      "Подъём плеча",
      "Разгибание локтя",
      "Вращение лопатки вверх",
    ],
    primary: ["deltoid-anterior", "deltoid-middle", "triceps-brachii"],
    assistant: ["serratus-anterior", "trapezius-upper", "trapezius-lower"],
    stabilizer: ["infraspinatus", "rectus-abdominis", "obliques", "erector-spinae"],
    tip: "Рёбра вниз, ягодицы напряжены; голова чуть уходит назад, пока штанга проходит лицо.",
    limitations:
      "Подключение ног и прогиб поясницы делают вес несравнимым между подходами. Вес сидя с гантелями (запись «ohp» выпуска 2) — другой вариант, переносить его вес нельзя.",
  }),
  // Release 3 additions for the Laid DUP programme (round 10): movements that its published table names and
  // that release 2/3 did not cover. Each is its own record: none is mapped onto a similar movement.
  entry({
    id: "push-press",
    name: "Жим штанги с ног (push press)",
    nameEn: "Barbell push press",
    familyId: "overhead-press",
    equipment: "gym",
    recording: { ...bar, e1rmEligible: false },
    variant:
      "Стоя, штанга от верха груди; короткий подсед и разгибание ног толкают штангу вверх, дальше работают плечи и руки; общий вес грифа и блинов.",
    jointActions: [
      "Разгибание колена и бедра",
      "Подъём плеча",
      "Разгибание локтя",
    ],
    primary: ["deltoid-anterior", "deltoid-middle", "triceps-brachii"],
    assistant: ["quadriceps-vasti", "gluteus-maximus", "serratus-anterior", "trapezius-upper"],
    stabilizer: ["rectus-abdominis", "obliques", "erector-spinae"],
    moderate: ["quadriceps-vasti", "gluteus-maximus"],
    tip: "Подсед короткий, толчок ногами и жим идут одним движением; штанга не уходит вперёд от лица.",
    limitations:
      "Вклад ног зависит от глубины подседа и от подхода к подходу меняется, поэтому вес жима с ног нельзя сравнивать с жимом стоя без помощи ног («ohp-bar»). Расчётный 1ПМ для него не считается.",
  }),
  entry({
    id: "dip-weighted",
    name: "Отжимания на брусьях с дополнительным весом",
    nameEn: "Weighted parallel-bar dip",
    familyId: "dip",
    equipment: "gym",
    recording: added,
    variant:
      "Упор на параллельных брусьях, корпус слегка наклонён вперёд; ввод — только дополнительный груз (пояс или гантель между ног), масса тела записывается отдельно.",
    jointActions: ["Горизонтальное приведение плеча", "Сгибание плеча", "Разгибание локтя"],
    primary: ["pectoralis-major", "triceps-brachii"],
    assistant: ["deltoid-anterior"],
    stabilizer: ["serratus-anterior", "rectus-abdominis"],
    moderate: ["serratus-anterior"],
    tip: "Опускайся до комфортной глубины плеча, не провисая в нижней точке. Груз закрепи так, чтобы он не раскачивался.",
    limitations:
      "Наклон корпуса смещает работу между грудью и трицепсом, а записью не измеряется. Дополнительный груз — не вся нагрузка системы «тело + груз», тренажёр-гравитрон и отжимания от скамьи — другие варианты.",
  }),
  entry({
    id: "fly-db-flat",
    name: "Разведения гантелей лёжа",
    nameEn: "Flat dumbbell fly",
    familyId: "chest-fly",
    equipment: "dumbbells",
    recording: { ...pair, e1rmEligible: false },
    variant:
      "Горизонтальная скамья, локти слегка согнуты и неподвижны, гантели идут дугой в стороны и обратно; вес одной гантели.",
    jointActions: ["Горизонтальное приведение плеча"],
    primary: ["pectoralis-major"],
    assistant: ["deltoid-anterior"],
    stabilizer: ["infraspinatus"],
    tip: "Опускай гантели до растяжения груди без боли в плече; угол в локтях не меняй.",
    limitations:
      "В нижней точке нагрузка на плечевой сустав максимальна, а у крайней амплитуды нет единого стандарта, поэтому вес сравнивай только при одинаковой глубине. Сведение в кроссовере и в пек-деке — другие движения.",
  }),
  entry({
    id: "row-yates",
    name: "Тяга Йейтса",
    nameEn: "Yates row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: bar,
    variant:
      "Корпус наклонён примерно на 45°, штанга обратным хватом тянется к низу живота; общий вес грифа и блинов.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["erector-spinae", ...hamstrings],
    moderate: ["trapezius-middle", "rhomboids"],
    tip: "Корпус почти не меняет угол, штанга идёт к низу живота; локти вдоль тела.",
    limitations:
      "Обратный хват сильнее включает сгибатели локтя, чем тяга штанги в наклоне («row-bent-bar»), а угол корпуса в 45° выше, чем в тяге до горизонтали, — веса этих двух записей не сравнивай. Рывок корпусом делает повтор другим.",
  }),
  entry({
    id: "deadlift-stiff",
    name: "Становая тяга на прямых ногах",
    nameEn: "Stiff-leg deadlift",
    familyId: "hip-hinge",
    equipment: "gym",
    recording: bar,
    variant:
      "Штанга, колени почти прямые, движение в тазобедренных суставах; в оригинальной таблице — со стоп на возвышении 2–3 дюйма (5–7 см); общий вес грифа и блинов.",
    jointActions: ["Разгибание бедра"],
    primary: [...hamstrings, "gluteus-maximus"],
    assistant: ["adductor-magnus"],
    stabilizer: ["erector-spinae", "rectus-abdominis", "obliques"],
    moderate: ["adductor-magnus"],
    evidence: ["deadlift-review"],
    tip: "Колени почти не сгибаются, штанга скользит вдоль ног; опускайся до растяжения задней поверхности бедра при ровной спине.",
    limitations:
      "От румынской тяги («rdl») отличается почти прямыми коленями и часто амплитудой с возвышения, поэтому вес не переносится. Выпрямители спины работают как стабилизаторы и в прямой объём спины не входят.",
  }),
  entry({
    id: "hammer-seated",
    name: "Молотковые сгибания сидя",
    nameEn: "Seated dumbbell hammer curl",
    familyId: "elbow-flexion",
    equipment: "dumbbells",
    recording: pair,
    variant:
      "Сидя на скамье со спинкой, нейтральный хват, две руки одновременно; вес одной гантели.",
    jointActions: ["Сгибание локтя"],
    primary: flexors,
    stabilizer: ["rectus-abdominis"],
    tip: "Сидя нельзя помочь корпусом: локти у боков, опускание под контролем.",
    limitations:
      "Опора спиной убирает раскачку, поэтому вес обычно ниже, чем в молотковых сгибаниях стоя («hammer»): записи не смешивай. Доли работы трёх сгибателей не задаются процентами.",
  }),
  entry({
    id: "lunge-bar",
    name: "Выпады со штангой",
    nameEn: "Barbell lunge",
    familyId: "lunge",
    equipment: "gym",
    recording: { ...bar, laterality: "unilateral", repsMode: "per_side", e1rmEligible: false },
    variant:
      "Штанга на спине, шаг вперёд или назад, корпус близок к вертикали; общий вес грифа и блинов, повторы на ногу.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti", "gluteus-maximus"],
    assistant: ["adductor-magnus"],
    stabilizer: ["gluteus-medius", ...hamstrings, ...trunk],
    moderate: ["adductor-magnus", ...hamstrings],
    tip: "Записывай повторы на ногу. Длина шага и положение штанги постоянны; сохраняй устойчивую опору.",
    limitations:
      "Длина шага, направление (вперёд или назад) и положение штанги меняют механику и нагрузку на колено. Выпады с гантелями («lunge-reverse») — другой вариант: их вес не переносится.",
  }),
  entry({
    id: "trap-bar-deadlift",
    name: "Становая тяга с трэп-грифом",
    nameEn: "Trap-bar deadlift",
    familyId: "hip-hinge",
    equipment: "gym",
    recording: bar,
    variant:
      "Гексагональный трэп-гриф, нейтральный хват внутри рамы, подъём с пола до полного выпрямления; общий вес грифа и блинов.",
    jointActions: ["Разгибание бедра", "Разгибание колена"],
    primary: ["gluteus-maximus", "quadriceps-vasti", ...hamstrings],
    assistant: ["adductor-magnus", "trapezius-upper"],
    stabilizer: ["erector-spinae", "rectus-abdominis", "obliques"],
    moderate: ["adductor-magnus"],
    evidence: ["deadlift-review"],
    tip: "Центр тяжести внутри рамы: грудь вверх, спина нейтральна, полная остановка на полу в каждом повторении.",
    limitations:
      "Высота рукоятей (высокие vs низкие) меняет наклон корпуса и вклад квадрицепсов — держи одинаковый вариант рукоятей в цикле. Вес не переносится напрямую на классическую становую со штангой.",
  }),
  entry({
    id: "hack-squat",
    name: "Гакк-присед в тренажёре",
    nameEn: "Machine hack squat",
    familyId: "squat",
    equipment: "gym",
    recording: machine,
    variant:
      "Спина прижата к платформе тренажёра, глубокое сгибание коленей без отрыва таза; вес блинов или стека конкретной машины.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti", "rectus-femoris"],
    assistant: ["gluteus-maximus", "adductor-magnus"],
    stabilizer: ["rectus-abdominis"],
    moderate: ["adductor-magnus"],
    tip: "Прижми поясницу к спинке, опускайся плавно 2–3 с в максимальное сгибание колена с паузой 0,5 с внизу.",
    limitations:
      "Угол наклона салазок и вес каретки различаются в разных тренажёрах, поэтому оценка 1ПМ отключена, а вес сравнивай только на одном тренажёре.",
  }),
  entry({
    id: "row-chest-supported",
    name: "Тяга с упором грудью (Т-гриф / тренажёр)",
    nameEn: "Chest-supported row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: machine,
    variant:
      "Грудная клетка фиксирована на подушке, тяга рукоятей к корпусу с полной протракцией и ретракцией лопаток; вес блинов или стека.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["trapezius-lower"],
    moderate: ["deltoid-posterior"],
    tip: "Не отрывай грудь от подушки; веди локти под углом 45–60° и делай короткую паузу в пике сокращения.",
    limitations:
      "Рычаг и угол наклона тренажёра зависят от модели — записывай рабочий вес конкретной станции; оценка 1ПМ отключена.",
  }),
  entry({
    id: "cable-crunch",
    name: "Скручивания на верхнем блоке на коленях",
    nameEn: "Kneeling cable crunch",
    familyId: "trunk-flexion",
    equipment: "gym",
    recording: machine,
    variant:
      "На коленях перед верхним блоком с канатом у головы, сгибание позвоночника («рёбра к тазу») при неподвижном тазе; вес стека.",
    jointActions: ["Сгибание позвоночника"],
    primary: ["rectus-abdominis"],
    assistant: ["obliques"],
    stabilizer: ["latissimus-dorsi"],
    moderate: ["obliques"],
    tip: "Скручивай именно позвоночник, подтягивая рёбра к тазу; не садись тазом на пятки и не тяни руками.",
    limitations:
      "Профиль блока и угол корпуса меняют реальную нагрузку — вес сравнивай на одном тренажёре.",
  }),
  entry({
    id: "calf-legpress",
    name: "Жим носками в тренажёре для жима ногами 45°",
    nameEn: "Leg-press calf raise",
    familyId: "plantarflexion",
    equipment: "gym",
    recording: machine,
    variant:
      "Носки на нижнем крае платформы жима ногами, колени почти прямые, полная амплитуда голеностопа; вес блинов платформы.",
    jointActions: ["Подошвенное сгибание голеностопа"],
    primary: ["gastrocnemius", "soleus"],
    evidence: ["calf-position"],
    tip: "Опускай пятки в глубокое растяжение с паузой 1 с, без пружинящего отбива; колени держи слегка мягкими, но прямыми.",
    limitations:
      "Масса каретки и угол наклона зависят от тренажёра — вес сравнивай только в пределах одной машины.",
  }),
  entry({
    id: "t-bar-row",
    name: "Тяга Т-грифа в тренажёре",
    nameEn: "T-bar row machine",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: machine,
    variant:
      "Рычажная тяга Т-грифа в тренажёре с опорой стоп на платформу и свободным наклоном корпуса; вес навешенных блинов.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", ...retractors],
    assistant: [...flexors, "teres-major", "deltoid-posterior"],
    stabilizer: ["erector-spinae", ...hamstrings],
    moderate: ["deltoid-posterior"],
    tip: "Удерживай нейтральную поясницу, тяни рукояти к нижней части груди или к животу и своди лопатки без рывка корпусом.",
    limitations:
      "Длина рычага и вес пустого грифа различаются в зависимости от конструкции тренажёра — оценка 1ПМ отключена; от варианта с подушкой («row-chest-supported») отличается нагрузкой на разгибатели спины.",
  }),
  // У закреплённого грифа вес блинов — настройка рычага, а не общий вес свободной штанги.
  entry({
    id: "landmine-row",
    name: "Тяга Т-грифа с закреплённой штангой (лендмайн)",
    nameEn: "Landmine row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: machine,
    variant:
      "Один конец штанги закреплён в шарнире. Стоя над свободным концом, тяни узкую V-рукоять двумя руками к животу, без упора грудью.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", "teres-major"],
    assistant: [...retractors, ...flexors],
    stabilizer: ["erector-spinae", "trapezius-lower", ...hamstrings],
    moderate: ["teres-major"],
    tip: "Держи корпус в наклоне и веди локти близко к бокам. В журнале указывай суммарный вес блинов на свободном конце в кг, без веса грифа и рукояти.",
    limitations:
      "Положение шарнира и длина рычага меняют сопротивление. Сравнивай значения только при той же настройке; расчёт 1ПМ отключён.",
  }),
  entry({
    id: "meadows-row",
    name: "Тяга Мидоуза (лендмайн одной рукой)",
    nameEn: "Meadows row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: oneSideStack,
    variant:
      "Встань сбоку от закреплённой штанги и возьмись одной рукой хватом сверху за её свободный конец. Тяни локоть в сторону от корпуса, без упора грудью.",
    jointActions: ["Горизонтальное отведение плеча", "Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: retractors,
    assistant: ["deltoid-posterior", "infraspinatus", "teres-minor", "trapezius-lower", ...flexors],
    stabilizer: ["latissimus-dorsi", "teres-major", "erector-spinae", "obliques"],
    moderate: ["infraspinatus", "teres-minor", "latissimus-dorsi", "teres-major"],
    tip: "Не разворачивай корпус за грифом. Записывай суммарный вес блинов в кг без веса грифа и повторы на каждую сторону.",
    limitations:
      "Диаметр втулки, угол корпуса и длина рычага меняют нагрузку. Сравнивай одинаковые настройки и стороны; расчёт 1ПМ отключён.",
  }),
  entry({
    id: "hammer-row-machine",
    name: "Рычажная тяга в тренажёре сидя",
    nameEn: "Seated plate-loaded row",
    familyId: "horizontal-row",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя с упором грудью, независимые или связанные рычаги, нейтральный или узкий хват; вес блинов или стека.",
    jointActions: ["Разгибание плеча", "Ретракция лопатки", "Сгибание локтя"],
    primary: ["latissimus-dorsi", "teres-major"],
    assistant: [...retractors, ...flexors, "deltoid-posterior"],
    stabilizer: ["trapezius-lower"],
    moderate: ["deltoid-posterior"],
    tip: "Плечи держи опущенными, не зажимай трапецию; тяни локти назад вдоль корпуса с паузой у нижней точки амплитуды.",
    limitations:
      "Траектория рычагов зависит от конкретной машины и высоты сиденья; оценка 1ПМ отключена.",
  }),
  entry({
    id: "pulldown-neutral",
    name: "Тяга верхнего блока параллельным хватом",
    nameEn: "Neutral-grip lat pulldown",
    familyId: "vertical-pull",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя с фиксацией бёдер, узкая или средняя параллельная рукоять, тяга к верху груди; вес стека.",
    jointActions: ["Приведение плеча", "Разгибание плеча", "Сгибание локтя"],
    primary: ["latissimus-dorsi", "teres-major"],
    assistant: [...retractors, ...flexors],
    stabilizer: ["trapezius-lower"],
    moderate: ["trapezius-lower"],
    tip: "Опускай лопатки до сгибания рук и направляй локти вниз перед собой, без сильного отклонения корпуса назад.",
    limitations:
      "Ширина параллельной рукояти и профиль блока меняют нагрузку на стек; сравнивай вес только на одном тренажёре.",
  }),
  entry({
    id: "chest-press-machine",
    name: "Жим от груди в тренажёре",
    nameEn: "Machine chest press",
    familyId: "bench-press",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя с фиксированной спиной, жим рукоятей вперёд на уровне середины груди; вес стека или навешенных блинов.",
    jointActions: ["Горизонтальное приведение плеча", "Разгибание локтя"],
    primary: ["pectoralis-sternal", "pectoralis-abdominal"],
    assistant: ["pectoralis-clavicular", "deltoid-anterior", "triceps-brachii"],
    stabilizer: ["serratus-anterior"],
    moderate: ["serratus-anterior"],
    tip: "Отрегулируй сиденье так, чтобы рукояти были на уровне середины груди, сведи лопатки и прижми их к спинке.",
    limitations:
      "Передаточное число рычагов или тросов различается между тренажёрами — оценка 1ПМ отключена.",
  }),
  entry({
    id: "incline-chest-press-machine",
    name: "Жим на верх груди в тренажёре",
    nameEn: "Incline machine chest press",
    familyId: "bench-press",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя наклонно в рычажном или блочном тренажёре, траектория вверх и вперёд под углом около 30°; вес блинов или стека.",
    jointActions: ["Горизонтальное приведение плеча", "Сгибание плеча", "Разгибание локтя"],
    primary: ["pectoralis-clavicular"],
    assistant: ["pectoralis-sternal", "deltoid-anterior", "triceps-brachii"],
    stabilizer: ["serratus-anterior"],
    moderate: ["serratus-anterior"],
    tip: "Прижми плечи к спинке и выжимай по дуге вверх, не округляя верх спины в финальной точке.",
    limitations:
      "Угол движения фиксирован конструкцией тренажёра; не сравнивай напрямую вес с жимом штанги или гантелей.",
  }),
  entry({
    id: "close-grip-bench",
    name: "Жим штанги лёжа узким хватом",
    nameEn: "Close-grip barbell bench press",
    familyId: "bench-press",
    equipment: "gym",
    recording: bar,
    variant:
      "Горизонтальная скамья, хват на ширине плеч или чуть уже, локти идут ближе к корпусу; общий вес грифа и блинов.",
    jointActions: ["Разгибание локтя", "Горизонтальное приведение плеча"],
    primary: ["triceps-brachii"],
    assistant: ["pectoralis-sternal", "pectoralis-clavicular", "deltoid-anterior"],
    stabilizer: ["serratus-anterior"],
    moderate: ["serratus-anterior"],
    tip: "Держи хват на ширине плеч без залома кистей и веди локти примерно под 25–30° к корпусу.",
    limitations:
      "Слишком узкий хват перегружает лучезапястные суставы; доля работы трицепса и груди зависит от ширины хвата.",
  }),
  entry({
    id: "seated-dip-machine",
    name: "Отжимания в тренажёре на трицепс сидя",
    nameEn: "Seated triceps dip machine",
    familyId: "dip",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя с фиксацией корпуса, жим рукоятей вниз вдоль боков при узком нейтральном положении локтей; вес стека.",
    jointActions: ["Разгибание локтя", "Горизонтальное приведение плеча"],
    primary: ["triceps-brachii"],
    assistant: ["pectoralis-sternal", "pectoralis-abdominal", "deltoid-anterior"],
    stabilizer: ["rectus-abdominis"],
    tip: "Опускай плечи вниз от ушей и полностью разгибай локти, не поднимая корпус вслед за рукоятями.",
    limitations:
      "Рычаг тренажёра и высота сиденья смещают нагрузку между трицепсом и низом груди; оценка 1ПМ отключена.",
  }),
  entry({
    id: "curl-cable",
    name: "Сгибание рук на нижнем блоке стоя",
    nameEn: "Cable biceps curl",
    familyId: "elbow-flexion",
    equipment: "gym",
    recording: machine,
    variant:
      "Стоя лицом к нижнему блоку с прямой или EZ-рукоятью, локти у боков, супинированный хват; вес стека.",
    jointActions: ["Сгибание локтя"],
    primary: ["biceps-brachii"],
    assistant: ["brachialis", "brachioradialis"],
    stabilizer: ["rectus-abdominis"],
    tip: "Держи локти прижатыми к корпусу и контролируй разгибание вниз, сохраняя натяжение троса в нижней точке.",
    limitations:
      "Трение троса и кратность полиспаста отличаются между блоками — вес сравнивай на одной станции.",
  }),
  entry({
    id: "lateral-machine",
    name: "Отведения рук в тренажёре на среднюю дельту",
    nameEn: "Machine lateral raise",
    familyId: "shoulder-abduction",
    equipment: "gym",
    recording: machine,
    variant:
      "Сидя, упор предплечьями или локтями в валики, отведение плеч в стороны; вес стека.",
    jointActions: ["Отведение плеча"],
    primary: ["deltoid-middle"],
    assistant: ["supraspinatus", "trapezius-upper"],
    stabilizer: ["serratus-anterior"],
    moderate: ["supraspinatus", "trapezius-upper"],
    tip: "Веди движение через локти в плоскости лопаток и не поднимай плечи вверх за счёт трапеции.",
    limitations:
      "Кривая сопротивления и длина плеча рычага зависят от модели тренажёра; оценка 1ПМ отключена.",
  }),
  entry({
    id: "front-squat",
    name: "Фронтальные приседания со штангой",
    nameEn: "Barbell front squat",
    familyId: "squat",
    equipment: "gym",
    recording: bar,
    variant:
      "Штанга на передних пучках дельт, более вертикальный корпус и выраженное выведение коленей вперёд; общий вес грифа и блинов.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti"],
    assistant: ["gluteus-maximus", "adductor-magnus"],
    stabilizer: ["rectus-femoris", ...trunk, "trapezius-middle", "rhomboids"],
    moderate: ["adductor-magnus", "erector-spinae"],
    evidence: ["squat-depth"],
    tip: "Держи локти высоко, грудь раскрытой и опускайся в полную глубину с ровной верхней спиной.",
    limitations:
      "Ограничителем часто выступает удержание грифа и грудного отдела, а не сила ног; 1ПМ ниже, чем в классических приседаниях.",
  }),
  entry({
    id: "smith-squat",
    name: "Приседания в тренажёре Смита",
    nameEn: "Smith machine squat",
    familyId: "squat",
    equipment: "gym",
    recording: machine,
    variant:
      "Гриф движется по направляющим машины Смита, стопы чуть впереди корпуса для устойчивого сгибания коленей; вес блинов и каретки.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti", "gluteus-maximus"],
    assistant: ["adductor-magnus"],
    stabilizer: ["rectus-femoris", ...trunk],
    moderate: ["adductor-magnus"],
    evidence: ["squat-depth"],
    tip: "Поставь стопы чуть вперёд относительно линии грифа, чтобы не заваливаться назад, и контролируй опускание до параллели или ниже.",
    limitations:
      "Масса пустого грифа с кареткой и наличие противовеса различаются в разных тренажёрах Смита — оценка 1ПМ отключена.",
  }),
  entry({
    id: "pendulum-squat",
    name: "Маятниковый присед в тренажёре",
    nameEn: "Pendulum squat machine",
    familyId: "squat",
    equipment: "gym",
    recording: machine,
    variant:
      "Спина прижата к подвижной каретке маятникового тренажёра, глубокое сгибание коленей без осевого сдвига поясницы; вес навешенных блинов.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti"],
    assistant: ["gluteus-maximus", "adductor-magnus"],
    stabilizer: ["rectus-femoris", "rectus-abdominis"],
    moderate: ["adductor-magnus"],
    tip: "Прижми таз и поясницу к спинке, поставь стопы устойчиво на платформу и работай в полную глубину сгибания колена.",
    limitations:
      "Геометрия маятника и стартовое сопротивление зависят от производителя — сравнивай вес только на одном тренажёре; оценка 1ПМ отключена.",
  }),
  entry({
    id: "dip-bodyweight",
    name: "Отжимания на брусьях без веса",
    nameEn: "Bodyweight parallel-bar dips",
    familyId: "dip",
    equipment: "bodyweight",
    recording: body,
    variant: "Параллельные брусья, лёгкий наклон корпуса вперёд. Записываются повторы без дополнительного веса и помощи.",
    jointActions: ["Сгибание плеча", "Горизонтальное приведение плеча", "Разгибание локтя"],
    primary: ["pectoralis-major", "pectoralis-abdominal", "triceps-brachii"],
    assistant: ["pectoralis-sternal", "deltoid-anterior"],
    stabilizer: ["serratus-anterior", "rectus-abdominis"],
    moderate: ["pectoralis-abdominal", "pectoralis-sternal", "serratus-anterior"],
    tip: "Опускайся под контролем до комфортной глубины и выжимай себя вверх без раскачки.",
    limitations: "Наклон корпуса и ширина брусьев меняют участие груди и трицепса. Брусья с грузом и с помощью — отдельные варианты.",
  }),
  entry({
    id: "step-up-db",
    name: "Зашагивания на тумбу с гантелями",
    nameEn: "Dumbbell step-up",
    familyId: "step-up",
    equipment: "dumbbells",
    recording: { ...oneSide, implementCount: 2, e1rmEligible: false },
    variant: "Одна стопа на устойчивой тумбе, две гантели вдоль корпуса. Вес одной гантели, повторы на каждую сторону.",
    jointActions: ["Разгибание колена", "Разгибание бедра"],
    primary: ["quadriceps-vasti", "gluteus-maximus"],
    assistant: ["adductor-magnus"],
    stabilizer: ["gluteus-medius", ...trunk],
    moderate: ["adductor-magnus"],
    tip: "Поставь всю стопу на тумбу, поднимись за счёт опорной ноги без толчка снизу и опустись под контролем.",
    limitations: "Высота тумбы и помощь нижней ноги меняют нагрузку. Сравнивай подходы на одинаковой высоте; расчёт 1ПМ отключён.",
  }),
  entry({
    id: "curl-preacher-machine",
    name: "Сгибания рук в тренажёре Скотта",
    nameEn: "Machine preacher curl",
    familyId: "elbow-flexion",
    equipment: "gym",
    recording: machine,
    variant: "Сидя, плечи лежат на наклонной подушке, обе руки сгибают рычаг тренажёра хватом снизу. Записывается вес стека.",
    jointActions: ["Сгибание локтя"],
    primary: ["biceps-brachii"],
    assistant: ["brachialis", "brachioradialis"],
    tip: "Отрегулируй высоту сиденья, не отрывай плечи от подушки и опускай рычаг без рывка.",
    limitations: "Профиль сопротивления зависит от тренажёра. Не сравнивай вес стека с весом EZ-штанги на скамье Скотта; расчёт 1ПМ отключён.",
  }),
  entry({
    id: "crunch-machine",
    name: "Скручивания в тренажёре",
    nameEn: "Machine abdominal crunch",
    familyId: "trunk-flexion",
    equipment: "gym",
    recording: machine,
    variant: "Сидя в тренажёре с фиксированным тазом, рёбра приближаются к тазу. Записывается вес стека.",
    jointActions: ["Сгибание позвоночника"],
    primary: ["rectus-abdominis"],
    assistant: ["obliques"],
    tip: "Скручивай корпус, не тяни рычаг руками и не раскачивайся тазом.",
    limitations: "Траектория рычага и передаточное отношение различаются. Сравнивай вес на одном тренажёре; расчёт 1ПМ отключён.",
  }),
];
