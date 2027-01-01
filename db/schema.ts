import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const workouts = sqliteTable(
  "workouts",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    date: text("date").notNull(),
    payload: text("payload").notNull(),
    updatedAt: text("updated_at").notNull(),
    revision: integer("revision").notNull().default(0),
  },
  (table) => [index("idx_workouts_owner_date").on(table.ownerId, table.date)],
);

export const settings = sqliteTable("settings", {
  ownerId: text("owner_id").primaryKey(),
  payload: text("payload").notNull(),
  revision: integer("revision").notNull().default(0),
});

export const exerciseCatalog = sqliteTable(
  "exercise_catalog",
  {
    id: text("id").primaryKey(),
    sourceId: integer("source_id").notNull(),
    release: text("release").notNull(),
    name: text("name").notNull(),
    searchText: text("search_text").notNull(),
    zones: text("zones").notNull(),
    equipment: text("equipment").notNull(),
    language: text("language").notNull(),
    loggable: integer("loggable").notNull(),
    payload: text("payload").notNull(),
  },
  (table) => [
    index("idx_exercise_catalog_release_name").on(table.release, table.name),
  ],
);

export const catalogReleases = sqliteTable("catalog_releases", {
  id: text("id").primaryKey(),
  recordCount: integer("record_count").notNull(),
  importedAt: text("imported_at").notNull(),
});

export const catalogMemberships = sqliteTable(
  "catalog_memberships",
  {
    release: text("release").notNull(),
    exerciseId: text("exercise_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.release, table.exerciseId] })],
);

export const routines = sqliteTable(
  "routines",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    payload: text("payload").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_routines_owner").on(table.ownerId)],
);

export const customExercises = sqliteTable(
  "custom_exercises",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    familyId: text("family_id").notNull(),
    payload: text("payload").notNull(),
    active: integer("active").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("idx_custom_owner_active").on(table.ownerId, table.active)],
);

export const favoriteExercises = sqliteTable(
  "favorite_exercises",
  {
    ownerId: text("owner_id").notNull(),
    exerciseId: text("exercise_id").notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerId, table.exerciseId] })],
);

// The hosted ingress identity owns existing journal rows. An application account
// adds password/session authentication without reassigning or rewriting history.
export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    platformId: text("platform_id").notNull(),
    email: text("email").notNull(),
    displayName: text("display_name").notNull(),
    passwordHash: text("password_hash").notNull(),
    salt: text("salt").notNull(),
    recoveryHash: text("recovery_hash").notNull(),
    timeZone: text("time_zone").notNull(),
    bodyMassKg: integer("body_mass_kg"),
    revision: integer("revision").notNull().default(1),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_accounts_platform").on(t.platformId),
    uniqueIndex("idx_accounts_email").on(t.email),
  ],
);

export const sessions = sqliteTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    id: text("id"),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    userAgent: text("user_agent").notNull().default(""),
    lastSeenAt: integer("last_seen_at").notNull().default(0),
    expiresAt: integer("expires_at").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_sessions_account_expiry").on(t.accountId, t.expiresAt),
    index("idx_sessions_id").on(t.id),
  ],
);

export const authLimits = sqliteTable("auth_limits", {
  platformId: text("platform_id").primaryKey(),
  attempts: integer("attempts").notNull(),
  windowStart: integer("window_start").notNull(),
});

// Social data is server-owned, separate from journal replication and backups.
export const socialProfiles = sqliteTable(
  "social_profiles",
  {
    accountId: text("account_id")
      .primaryKey()
      .references(() => accounts.id),
    inviteCode: text("invite_code").notNull(),
    gym: text("gym").notNull().default(""),
    focus: text("focus").notNull().default(""),
    activeUntil: integer("active_until").notNull().default(0),
    publicLink: integer("public_link").notNull().default(1),
    acceptRequests: integer("accept_requests").notNull().default(1),
    shareHistory: integer("share_history").notNull().default(1),
    sharePresence: integer("share_presence").notNull().default(1),
    shareFocus: integer("share_focus").notNull().default(1),
    weeklyTarget: integer("weekly_target").notNull().default(3),
  },
  (t) => [uniqueIndex("idx_social_invite").on(t.inviteCode)],
);

export const friendships = sqliteTable(
  "friendships",
  {
    lowId: text("low_id")
      .notNull()
      .references(() => accounts.id),
    highId: text("high_id")
      .notNull()
      .references(() => accounts.id),
    senderId: text("sender_id")
      .notNull()
      .references(() => accounts.id),
    status: text("status", { enum: ["pending", "accepted"] }).notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.lowId, t.highId] }),
    index("idx_friendships_high").on(t.highId),
  ],
);

export const workoutKudos = sqliteTable(
  "workout_kudos",
  {
    workoutId: text("workout_id")
      .notNull()
      .references(() => workouts.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
  },
  (t) => [primaryKey({ columns: [t.workoutId, t.accountId] })],
);

export const bodyweightDocuments = sqliteTable(
  "bodyweight_documents",
  {
    ownerId: text("owner_id").notNull(),
    docKey: text("doc_key").notNull(),
    payload: text("payload").notNull(),
    revision: integer("revision").notNull(),
    mutationId: text("mutation_id").notNull(),
    updatedAt: text("updated_at").notNull(),
    deleted: integer("deleted").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.docKey] })],
);

export const trainingMeetups = sqliteTable(
  "training_meetups",
  {
    id: text("id").primaryKey(),
    hostId: text("host_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    startsAt: text("starts_at").notNull(),
    gym: text("gym").notNull(),
    cancelled: integer("cancelled").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_meetups_host_start").on(t.hostId, t.startsAt)],
);
export const meetupParticipants = sqliteTable(
  "meetup_participants",
  {
    meetupId: text("meetup_id")
      .notNull()
      .references(() => trainingMeetups.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    response: text("response").notNull(),
    gym: text("gym").notNull().default(""),
    workoutId: text("workout_id"),
  },
  (t) => [
    primaryKey({ columns: [t.meetupId, t.accountId] }),
    index("idx_meetup_participant").on(t.accountId, t.meetupId),
  ],
);

export const teamChallenges = sqliteTable(
  "team_challenges",
  {
    id: text("id").primaryKey(),
    hostId: text("host_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    startDate: text("start_date").notNull(),
    cancelled: integer("cancelled").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("idx_challenge_host_start").on(t.hostId, t.startDate)],
);
export const challengeParticipants = sqliteTable(
  "challenge_participants",
  {
    challengeId: text("challenge_id")
      .notNull()
      .references(() => teamChallenges.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    response: text("response").notNull(),
    target: integer("target").notNull(),
    joinedAt: text("joined_at"),
  },
  (t) => [
    primaryKey({ columns: [t.challengeId, t.accountId] }),
    index("idx_challenge_participant").on(t.accountId, t.challengeId),
  ],
);

/** Комнаты «Вместе»: один человек — одна строка; комната живёт, пока в ней кто-то отвечает. */
export const liveMembers = sqliteTable(
  "live_members",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    code: text("code").notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    /** Короткий JSON с итогами подходов, без заметок и истории. */
    state: text("state"),
    joinedAt: text("joined_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_live_members_account").on(t.accountId),
    index("idx_live_members_code").on(t.code),
  ],
);

export const machineModels = sqliteTable(
  "machine_models",
  {
    ownerId: text("owner_id").notNull(),
    id: text("id").notNull(),
    payload: text("payload").notNull(),
  },
  (t) => [primaryKey({ columns: [t.ownerId, t.id] })],
);

export const machineInstances = sqliteTable(
  "machine_instances",
  {
    ownerId: text("owner_id").notNull(),
    id: text("id").notNull(),
    modelId: text("model_id").notNull(),
    payload: text("payload").notNull(),
    revision: integer("revision").notNull().default(1),
    active: integer("active").notNull().default(1),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.ownerId, t.id] }),
    index("idx_machines_owner").on(t.ownerId, t.active),
  ],
);

// Migration 0014: Biomechanical Agent v4
export const exerciseCanonicalCache = sqliteTable(
  "exercise_canonical_cache",
  {
    canonicalSlug: text("canonical_slug").primaryKey(),
    displayNameRu: text("display_name_ru").notNull(),
    displayNameEn: text("display_name_en").notNull(),
    inputHash: text("input_hash").notNull().unique(),
    descriptorJson: text("descriptor_json").notNull(),
    solvedJson: text("solved_json").notNull(),
    solverVersion: text("solver_version").notNull().default("4.0.0"),
    source: text("source", { enum: ["seed_v3", "llm_v4", "vlm_v4", "hitl_promoted"] }).notNull(),
    modelUsed: text("model_used"),
    confidence: real("confidence").notNull(),
    verificationState: text("verification_state", { enum: ["valid", "auto_corrected"] }).notNull(),
    status: text("status", { enum: ["pending_review", "active", "canonical", "deprecated"] })
      .notNull()
      .default("active"),
    hitCount: integer("hit_count").notNull().default(1),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("idx_ecc_status_hits").on(t.status, t.hitCount),
    index("idx_ecc_solver_ver").on(t.solverVersion),
  ],
);

export const exerciseAliases = sqliteTable(
  "exercise_aliases",
  {
    aliasNormalized: text("alias_normalized").primaryKey(),
    canonicalSlug: text("canonical_slug")
      .notNull()
      .references(() => exerciseCanonicalCache.canonicalSlug, { onDelete: "cascade" }),
    locale: text("locale", { enum: ["ru", "en", "mixed"] }).notNull(),
    brandHint: text("brand_hint"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_aliases_slug").on(t.canonicalSlug)],
);

export const exerciseUserOverrides = sqliteTable(
  "exercise_user_overrides",
  {
    userId: text("user_id").notNull(),
    canonicalSlug: text("canonical_slug")
      .notNull()
      .references(() => exerciseCanonicalCache.canonicalSlug, { onDelete: "cascade" }),
    executionJson: text("execution_json"),
    descriptorPatch: text("descriptor_patch"),
    manualMuscleJson: text("manual_muscle_json"),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.canonicalSlug] })],
);

export const exerciseHitlQueue = sqliteTable(
  "exercise_hitl_queue",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    canonicalSlug: text("canonical_slug")
      .notNull()
      .references(() => exerciseCanonicalCache.canonicalSlug, { onDelete: "cascade" }),
    reason: text("reason", {
      enum: ["user_consensus", "verifier_auto_correct", "low_confidence", "vlm_new_machine"],
    }).notNull(),
    proposedDescJson: text("proposed_desc_json").notNull(),
    consensusCount: integer("consensus_count").notNull().default(1),
    status: text("status", { enum: ["open", "ready_for_review", "approved", "rejected"] })
      .notNull()
      .default("open"),
    reviewerId: text("reviewer_id"),
    reviewedAt: integer("reviewed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_hitl_status_consensus").on(t.status, t.consensusCount)],
);

export const agentTelemetryLogs = sqliteTable(
  "agent_telemetry_logs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    requestId: text("request_id").notNull().unique(),
    userId: text("user_id").notNull(),
    source: text("source").notNull(),
    modelUsed: text("model_used"),
    inputTokens: integer("input_tokens").default(0),
    cachedTokens: integer("cached_tokens").default(0),
    outputTokens: integer("output_tokens").default(0),
    latencyMs: integer("latency_ms").notNull(),
    verifierStatus: text("verifier_status").notNull(),
    violationsJson: text("violations_json"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_telemetry_created").on(t.createdAt)],
);

// Migration 0015 & 0016: Nutrition v5 (without dropped bodyweight_logs) and UserPreferences
export const nutritionProfiles = sqliteTable("nutrition_profiles", {
  userId: text("user_id").primaryKey(),
  sex: text("sex", { enum: ["male", "female"] }).notNull(),
  ageYears: integer("age_years").notNull(),
  heightCm: real("height_cm").notNull(),
  baselineWeightKg: real("baseline_weight_kg").notNull(),
  bodyFatPct: real("body_fat_pct"),
  ffmFormula: text("ffm_formula", { enum: ["janmahasatian", "boer"] })
    .notNull()
    .default("janmahasatian"),
  neatLevel: text("neat_level", {
    enum: ["sedentary", "light", "moderate", "active", "very_active"],
  })
    .notNull()
    .default("moderate"),
  weeklyTrainingSessions: real("weekly_training_sessions").notNull().default(5.25),
  trainingLevel: text("training_level", { enum: ["novice", "intermediate", "advanced"] })
    .notNull()
    .default("intermediate"),
  longLevers: integer("long_levers").notNull().default(0),
  goalMode: text("goal_mode", { enum: ["lean_bulk", "recomp", "maintenance", "mini_cut", "cut"] })
    .notNull()
    .default("maintenance"),
  phaseStartedDate: text("phase_started_date").notNull(),
  creatineStartDate: text("creatine_start_date"),
  creatineStopDate: text("creatine_stop_date"),
  carbCyclingEnabled: integer("carb_cycling_enabled").notNull().default(1),
  currentTargetKcal: real("current_target_kcal"),
  lastEnergyStatus: text("last_energy_status", {
    enum: ["deficit", "maintenance", "optimal_surplus", "high_surplus", "unknown"],
  })
    .notNull()
    .default("unknown"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const dailyNutritionLogs = sqliteTable(
  "daily_nutrition_logs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => nutritionProfiles.userId, { onDelete: "cascade" }),
    logDate: text("log_date").notNull(),
    caloriesKcal: real("calories_kcal").notNull(),
    proteinG: real("protein_g"),
    fatG: real("fat_g"),
    carbsG: real("carbs_g"),
    dayType: text("day_type", { enum: ["legs", "push", "pull", "rest", "deload"] })
      .notNull()
      .default("push"),
    partialLog: integer("partial_log").notNull().default(0),
    dayClosed: integer("day_closed").notNull().default(0),
    notes: text("notes"),
    // Migration 0021: granular aggregation, correlated Kalman uncertainty & Sync v2 metadata
    entryMode: text("entry_mode").notNull().default("manual_override"),
    entriesCount: integer("entries_count").notNull().default(0),
    fiberG: real("fiber_g").notNull().default(0),
    alcoholG: real("alcohol_g").notNull().default(0),
    varRandDay: real("var_rand_day").notNull().default(0),
    sdCorrDay: real("sd_corr_day").notNull().default(0),
    sigmaKcalDay: real("sigma_kcal_day").notNull().default(210),
    weightedConfidence: real("weighted_confidence").notNull().default(0.75),
    photoKcalShare: real("photo_kcal_share").notNull().default(0),
    weighedKcalShare: real("weighed_kcal_share").notNull().default(0),
    dayStatus: text("day_status").notNull().default("open"),
    hasMergeAmbiguity: integer("has_merge_ambiguity").notNull().default(0),
    revision: integer("revision").notNull().default(1),
    updatedAtMs: integer("updated_at_ms").notNull().default(0),
    deletedAtMs: integer("deleted_at_ms"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_daily_nutrition_logs_user_date_unique").on(t.userId, t.logDate),
    index("idx_daily_nutrition_logs_user_date").on(t.userId, t.logDate),
  ],
);

export const nutritionCheckins = sqliteTable(
  "nutrition_checkins",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => nutritionProfiles.userId, { onDelete: "cascade" }),
    checkinDate: text("checkin_date").notNull(),
    engineMode: text("engine_mode", { enum: ["pro", "lite"] }).notNull(),
    tdeeStatus: text("tdee_status").notNull(),
    goalMode: text("goal_mode", { enum: ["lean_bulk", "recomp", "maintenance", "mini_cut", "cut"] }).notNull(),
    priorTdeeKcal: real("prior_tdee_kcal").notNull(),
    adaptiveTdeeKcal: real("adaptive_tdee_kcal").notNull(),
    uncertaintySdKcal: real("uncertainty_sd_kcal"),
    confidence: real("confidence").notNull(),
    trendWeightKg: real("trend_weight_kg").notNull(),
    ratePctPerWeek: real("rate_pct_per_week").notNull(),
    nextTargetKcal: real("next_target_kcal"),
    kcalDeltaHint: real("kcal_delta_hint"),
    safetyFloorKcal: real("safety_floor_kcal").notNull(),
    safetyFloorHit: integer("safety_floor_hit").notNull().default(0),
    achievedEaKcalKgFfm: real("achieved_ea_kcal_kg_ffm"),
    neatPlateauDetected: integer("neat_plateau_detected").notNull().default(0),
    dietBreakRecommended: integer("diet_break_recommended").notNull().default(0),
    dietBreakReason: text("diet_break_reason"),
    energyStatus: text("energy_status", {
      enum: ["deficit", "maintenance", "optimal_surplus", "high_surplus", "unknown"],
    }).notNull(),
    capacityMultiplier: real("capacity_multiplier").notNull(),
    adjustmentReason: text("adjustment_reason").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("idx_nutrition_checkins_user_date_unique").on(t.userId, t.checkinDate),
    index("idx_nutrition_checkins_user_date").on(t.userId, t.checkinDate),
  ],
);

export const userPreferences = sqliteTable("user_preferences", {
  userId: text("user_id").primaryKey(),
  payload: text("payload").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// Migration 0019: moved from runtime DDL into official migrations
export const sharedPrograms = sqliteTable("shared_programs", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  title: text("title").notNull(),
  kind: text("kind").notNull(),
  payload: text("payload").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const sharedProgramMembers = sqliteTable(
  "shared_program_members",
  {
    programId: text("program_id").notNull(),
    accountId: text("account_id").notNull(),
    role: text("role").notNull(),
    adoptedAt: text("adopted_at"),
  },
  (t) => [
    primaryKey({ columns: [t.programId, t.accountId] }),
    index("idx_shared_program_member").on(t.accountId, t.programId),
  ],
);

export const exerciseHitlVotes = sqliteTable(
  "exercise_hitl_votes",
  {
    userId: text("user_id").notNull(),
    canonicalSlug: text("canonical_slug").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.canonicalSlug] })],
);

// Migration 0021: Granular nutrition diary, Telegram bot linking & Sync v2 changelog
export const nutritionFoodEntries = sqliteTable(
  "nutrition_food_entries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    logDate: text("log_date").notNull(),
    mealSlot: text("meal_slot").notNull().default("other"),
    localTimeHhmm: text("local_time_hhmm"),
    tzOffsetMin: integer("tz_offset_min").notNull().default(180),
    foodRefType: text("food_ref_type").notNull().default("ad_hoc"),
    foodRefId: text("food_ref_id"),
    displayName: text("display_name").notNull(),
    grams: real("grams").notNull(),
    weightState: text("weight_state").notNull().default("as_packaged"),
    yieldFactorApplied: real("yield_factor_applied").notNull().default(1.0),
    kcal: real("kcal").notNull(),
    proteinG: real("protein_g").notNull(),
    fatG: real("fat_g").notNull(),
    carbsG: real("carbs_g").notNull(),
    fiberG: real("fiber_g").notNull().default(0),
    polyolsG: real("polyols_g").notNull().default(0),
    alcoholG: real("alcohol_g").notNull().default(0),
    sourceType: text("source_type").notNull(),
    confidence: real("confidence").notNull(),
    sigmaKcal: real("sigma_kcal").notNull(),
    rhoIntra: real("rho_intra").notNull().default(0.35),
    inputChannel: text("input_channel").notNull(),
    entryKind: text("entry_kind").notNull().default("item"),
    telegramChatId: integer("telegram_chat_id"),
    telegramMessageId: integer("telegram_message_id"),
    botCardMessageId: integer("bot_card_message_id"),
    clientMutationId: text("client_mutation_id"),
    revision: integer("revision").notNull().default(1),
    createdAtMs: integer("created_at_ms").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
    deletedAtMs: integer("deleted_at_ms"),
  },
  (t) => [
    index("idx_nfe_user_date").on(t.userId, t.logDate),
    index("idx_nfe_tg_msg").on(t.telegramChatId, t.telegramMessageId),
    index("idx_nfe_bot_card").on(t.telegramChatId, t.botCardMessageId),
    uniqueIndex("idx_nfe_client_mut").on(t.userId, t.clientMutationId),
  ],
);

export const userFoods = sqliteTable(
  "user_foods",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    brand: text("brand"),
    barcodeEan: text("barcode_ean"),
    defaultState: text("default_state").notNull().default("as_packaged"),
    defaultPackageG: real("default_package_g"),
    kcal100: real("kcal_100").notNull(),
    protein100: real("protein_100").notNull(),
    fat100: real("fat_100").notNull(),
    carbs100: real("carbs_100").notNull(),
    fiber100: real("fiber_100").notNull().default(0),
    polyols100: real("polyols_100").notNull().default(0),
    sourceType: text("source_type").notNull().default("label_ocr"),
    useCount: integer("use_count").notNull().default(1),
    lastUsedAtMs: integer("last_used_at_ms").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedAtMs: integer("updated_at_ms").notNull(),
    deletedAtMs: integer("deleted_at_ms"),
  },
  (t) => [
    index("idx_user_foods_lookup").on(t.userId, t.normalizedName),
    index("idx_user_foods_ean").on(t.userId, t.barcodeEan),
  ],
);

export const userRecipes = sqliteTable(
  "user_recipes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    normalizedName: text("normalized_name").notNull(),
    totalRawGrams: real("total_raw_grams").notNull(),
    cookedWeightGrams: real("cooked_weight_grams"),
    servingsCount: real("servings_count"),
    kcalTotal: real("kcal_total").notNull(),
    proteinTotal: real("protein_total").notNull(),
    fatTotal: real("fat_total").notNull(),
    carbsTotal: real("carbs_total").notNull(),
    fiberTotal: real("fiber_total").notNull().default(0),
    ingredientsJson: text("ingredients_json").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedAtMs: integer("updated_at_ms").notNull(),
    deletedAtMs: integer("deleted_at_ms"),
  },
  (t) => [index("idx_user_recipes_name").on(t.userId, t.normalizedName)],
);

export const telegramLinks = sqliteTable(
  "telegram_links",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    telegramUserId: integer("telegram_user_id").notNull(),
    telegramChatId: integer("telegram_chat_id").notNull(),
    telegramUsername: text("telegram_username"),
    isShadowOrigin: integer("is_shadow_origin").notNull().default(0),
    notificationsOptIn: integer("notifications_opt_in").notNull().default(0),
    reminderLocalHhmm: text("reminder_local_hhmm").default("20:30"),
    isBotBlocked: integer("is_bot_blocked").notNull().default(0),
    defaultGrainMode: text("default_grain_mode"),
    defaultMeatMode: text("default_meat_mode"),
    linkedAtMs: integer("linked_at_ms").notNull(),
    revokedAtMs: integer("revoked_at_ms"),
  },
  (t) => [
    uniqueIndex("idx_tg_links_active_tg").on(t.telegramUserId),
    uniqueIndex("idx_tg_links_active_user").on(t.userId),
  ],
);

export const telegramLinkTokens = sqliteTable(
  "telegram_link_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    createdAtMs: integer("created_at_ms").notNull(),
    expiresAtMs: integer("expires_at_ms").notNull(),
    consumedAtMs: integer("consumed_at_ms"),
  },
  (t) => [index("idx_tg_tokens_exp").on(t.expiresAtMs)],
);

export const telegramProcessedUpdates = sqliteTable(
  "telegram_processed_updates",
  {
    updateId: integer("update_id").primaryKey(),
    receivedAtMs: integer("received_at_ms").notNull(),
  },
  (t) => [index("idx_tg_updates_ts").on(t.receivedAtMs)],
);

export const nutritionAiUsageLogs = sqliteTable(
  "nutrition_ai_usage_logs",
  {
    id: text("id").primaryKey(),
    userHash: text("user_hash").notNull(),
    channel: text("channel").notNull(),
    providerModel: text("provider_model").notNull(),
    cacheTier: text("cache_tier").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    audioSeconds: real("audio_seconds").notNull().default(0),
    latencyMs: integer("latency_ms").notNull(),
    verifierStatus: text("verifier_status").notNull(),
    estimatedCostUsd: real("estimated_cost_usd").notNull().default(0),
    createdAtMs: integer("created_at_ms").notNull(),
  },
  (t) => [
    index("idx_ai_logs_ts").on(t.createdAtMs),
    index("idx_ai_logs_user_ts").on(t.userHash, t.createdAtMs),
  ],
);

export const nutritionSyncChangelog = sqliteTable(
  "nutrition_sync_changelog",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    userId: text("user_id").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    updatedAtMs: integer("updated_at_ms").notNull(),
  },
  (t) => [index("idx_nsc_user_seq").on(t.userId, t.seq)],
);
