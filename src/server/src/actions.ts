import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

const dayKey = z.enum(["mon", "tue", "wed", "thu", "fri"]);

const entryInput = z.object({
  exerciseName: z.string().trim().min(1).max(60),
  weightKg: z.number().min(0).max(1000).nullable(),
  weightScope: z.enum(["single", "total"]).nullable(),
  setsDone: z.number().int().min(0).max(50).nullable(),
  repsDone: z.string().trim().max(40),
  note: z.string().trim().max(200),
});

const entryOut = z.object({
  id: z.number(),
  exerciseName: z.string(),
  weightKg: z.number().nullable(),
  weightScope: z.enum(["single", "total"]).nullable(),
  setsDone: z.number().nullable(),
  repsDone: z.string(),
  note: z.string(),
});

const sessionOut = z.object({
  id: z.number(),
  dayKey,
  month: z.number(),
  week: z.number(),
  date: z.string(),
  note: z.string(),
  durationMin: z.number().nullable(),
  entries: z.array(entryOut),
});

export const Actions = {
  getState: defineAction({
    description: "列出全部训练记录（按日期倒序），含每个动作的重量、组次与备注。",
    request: z.object({}),
    response: z.object({ sessions: z.array(sessionOut) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.sessions)
        .orderBy(desc(schema.sessions.date), desc(schema.sessions.id))
        .limit(500);
      const entries = await db
        .select()
        .from(schema.sessionEntries)
        .orderBy(asc(schema.sessionEntries.id));
      return {
        sessions: rows.map((row) => ({
          id: row.id,
          dayKey: row.dayKey,
          month: row.month,
          week: row.week,
          date: row.date,
          note: row.note,
          durationMin: row.durationMin,
          entries: entries
            .filter((e) => e.sessionId === row.id)
            .map((e) => ({
              id: e.id,
              exerciseName: e.exerciseName,
              weightKg: e.weightKg,
              weightScope: e.weightScope,
              setsDone: e.setsDone,
              repsDone: e.repsDone,
              note: e.note,
            })),
        })),
      };
    },
  }),

  saveSession: defineAction({
    description: "保存一次训练记录；带 id 时更新已有记录，不带则新建。",
    request: z.object({
      id: z.number().int().positive().nullable(),
      dayKey,
      month: z.union([z.literal(1), z.literal(2), z.literal(3)]),
      week: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式不对"),
      note: z.string().trim().max(300),
      durationMin: z.number().int().min(0).max(600).nullable(),
      entries: z.array(entryInput).max(20),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      let sessionId = args.id;
      if (sessionId != null) {
        const existing = await db
          .select({ id: schema.sessions.id })
          .from(schema.sessions)
          .where(eq(schema.sessions.id, sessionId));
        if (existing.length === 0) throw new Error("这条记录已经不存在了");
        await db
          .update(schema.sessions)
          .set({
            dayKey: args.dayKey,
            month: args.month,
            week: args.week,
            date: args.date,
            note: args.note,
            durationMin: args.durationMin,
            updatedAt: now,
          })
          .where(eq(schema.sessions.id, sessionId));
      } else {
        const [inserted] = await db
          .insert(schema.sessions)
          .values({
            dayKey: args.dayKey,
            month: args.month,
            week: args.week,
            date: args.date,
            note: args.note,
            durationMin: args.durationMin,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: schema.sessions.id });
        if (!inserted) throw new Error("保存失败，请再试一次");
        sessionId = inserted.id;
      }
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.sessionEntries).where(eq(schema.sessionEntries.sessionId, sessionId)),
      ];
      if (args.entries.length > 0) {
        statements.push(
          db.insert(schema.sessionEntries).values(
            args.entries.map((e) => ({
              sessionId: sessionId as number,
              exerciseName: e.exerciseName,
              weightKg: e.weightKg,
              weightScope: e.weightScope,
              setsDone: e.setsDone,
              repsDone: e.repsDone,
              note: e.note,
            })),
          ),
        );
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { id: sessionId };
    },
  }),

  deleteSession: defineAction({
    description: "删除一条训练记录及其全部动作数据。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.sessionEntries).where(eq(schema.sessionEntries.sessionId, args.id)),
        db.delete(schema.sessions).where(eq(schema.sessions.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
