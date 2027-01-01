import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  dayKey: text("day_key", { enum: ["mon", "tue", "wed", "thu", "fri"] }).notNull(),
  month: integer("month").notNull().default(1),
  week: integer("week").notNull().default(1),
  date: text("date").notNull(),
  note: text("note").notNull().default(""),
  durationMin: integer("duration_min"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const sessionEntries = sqliteTable("session_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: integer("session_id").notNull(),
  exerciseName: text("exercise_name").notNull(),
  weightKg: real("weight_kg"),
  weightScope: text("weight_scope", { enum: ["single", "total"] }),
  setsDone: integer("sets_done"),
  repsDone: text("reps_done").notNull().default(""),
  note: text("note").notNull().default(""),
});
