import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { MONTHS, dayOf, monthOf, type DayKey, type Exercise, type MonthNum } from "./plan";

const FIELDS = actionFields<typeof Actions>();

type Session = ApiResponse<typeof api, "getState">["sessions"][number];
type Entry = Session["entries"][number];
type Scope = "single" | "total";
type View = "log" | "history" | "trend";

interface Draft {
  /** 替代动作名（器械被占时临时换的）；空字符串 = 用原计划动作名。只影响本次记录，不改内置计划。 */
  customName: string;
  weight: string;
  scope: Scope | null;
  sets: string;
  reps: string;
  note: string;
}
const emptyDraft = (): Draft => ({
  customName: "",
  weight: "",
  scope: null,
  sets: "",
  reps: "",
  note: "",
});

/** 本次实际做的动作名：改过名用新名，没改用原计划名 */
const effectiveName = (ex: Exercise, draft: Draft): string => draft.customName.trim() || ex.name;
const isRenamed = (ex: Exercise, draft: Draft): boolean => effectiveName(ex, draft) !== ex.name;
/** 替代动作按新名判断是不是哑铃动作（决定要不要标单只/总重、容量要不要 ×2） */
const effectiveDumbbell = (ex: Exercise, draft: Draft): boolean =>
  isRenamed(ex, draft) ? effectiveName(ex, draft).includes("哑铃") : ex.dumbbell;

const WEEKDAY = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function isoOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const todayISO = () => isoOf(new Date());

function parseDate(s: string): Date {
  const [y = 1970, m = 1, d = 1] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function fmtDate(s: string): string {
  const d = parseDate(s);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAY[d.getDay()] ?? ""}`;
}
const fmtKg = (n: number) => `${parseFloat(n.toFixed(2))}`;
const scopeLabel = (s: Scope | null) => (s === "single" ? "单只" : s === "total" ? "总重" : "");
const fmtVolume = (n: number) => Math.round(n).toLocaleString("zh-CN");

/** 解析次数文本：12→12，10/腿、12/侧→双侧合计 20/24，12+12→24；30s 等计时动作返回 null（不计容量） */
function parseReps(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  if (/\d\s*(s|秒)/i.test(t)) return null;
  const nums = t.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const first = nums[0];
  if (first == null || first <= 0) return null;
  if (t.includes("+")) return nums.reduce((a, b) => a + b, 0);
  if (/\/\s*(腿|侧)/.test(t)) return first * 2;
  return first;
}

interface VolumeInfo {
  volume: number; // kg
  effWeight: number; // 实际总重量（单只哑铃已 ×2）
  sets: number;
  reps: number;
}

/** 训练容量 = 重量 × 组数 × 次数；哑铃标「单只」时按双只总重（×2）计算 */
function calcVolume(opts: {
  weight: number | null;
  scope: Scope | null;
  dumbbell: boolean;
  sets: number | null;
  reps: number | null;
}): VolumeInfo | null {
  const { weight, scope, dumbbell, sets, reps } = opts;
  if (weight == null || !(weight > 0) || sets == null || !(sets > 0) || reps == null || !(reps > 0))
    return null;
  const effWeight = dumbbell && scope === "single" ? weight * 2 : weight;
  return { volume: effWeight * sets * reps, effWeight, sets, reps };
}

/** 填写中的动作容量：组数/次数没填时先按计划组次估算，填了以实际为准 */
function draftVolume(ex: Exercise, draft: Draft): VolumeInfo | null {
  const weight = draft.weight.trim() ? Number(draft.weight) : null;
  const sets = draft.sets.trim() ? Number(draft.sets) : ex.sets;
  const reps = parseReps(draft.reps.trim() ? draft.reps : ex.reps);
  return calcVolume({
    weight: weight != null && Number.isFinite(weight) ? weight : null,
    scope: draft.scope,
    dumbbell: effectiveDumbbell(ex, draft),
    sets: Number.isFinite(sets) ? sets : null,
    reps,
  });
}

/** 已保存记录里单个动作的容量：组数/次数没记时按该月计划组次估算 */
function entryVolume(e: Entry, planEx: Exercise | undefined): VolumeInfo | null {
  return calcVolume({
    weight: e.weightKg,
    scope: e.weightScope,
    // 替代动作按新名判断；标了单只/总重的本身就是哑铃动作
    dumbbell:
      e.weightScope != null ||
      e.exerciseName.includes("哑铃") ||
      (planEx != null && e.exerciseName === planEx.name && planEx.dumbbell),
    sets: e.setsDone ?? planEx?.sets ?? null,
    reps: parseReps(e.repsDone.trim() ? e.repsDone : (planEx?.reps ?? "")),
  });
}

/**
 * 把已保存的动作条目对回计划里的位置：先按原名精确对，剩下的（替代动作，名字不在计划里）
 * 按顺序对到剩下的计划位置，这样替代动作也能借原位置的计划组次估算容量。
 * 返回与 entries 等长的数组，元素是对应的计划动作（对不上为 undefined）。
 */
function matchToPlan<T extends { exerciseName: string }>(
  entries: T[],
  planExercises: Exercise[],
): (Exercise | undefined)[] {
  const result: (Exercise | undefined)[] = entries.map(() => undefined);
  const usedSlots = new Set<number>();
  entries.forEach((e, i) => {
    const slot = planExercises.findIndex((x, j) => x.name === e.exerciseName && !usedSlots.has(j));
    if (slot >= 0) {
      result[i] = planExercises[slot];
      usedSlots.add(slot);
    }
  });
  const freeSlots = planExercises.filter((_, j) => !usedSlots.has(j));
  let k = 0;
  entries.forEach((e, i) => {
    if (result[i] == null && k < freeSlots.length) {
      result[i] = freeSlots[k];
      k += 1;
    }
  });
  return result;
}

/** 一次训练的总容量（所有动作容量之和） */
function sessionVolume(s: Session): number {
  const planDay = dayOf(s.month, s.dayKey);
  const matched = matchToPlan(s.entries, planDay.exercises);
  return s.entries.reduce((sum, e, i) => {
    const v = entryVolume(e, matched[i]);
    return sum + (v?.volume ?? 0);
  }, 0);
}

const videoUrl = (name: string) =>
  `https://www.douyin.com/search/${encodeURIComponent(`${name} 教学`)}`;

function defaultDay(): DayKey {
  const map: Record<number, DayKey> = { 1: "mon", 2: "tue", 3: "wed", 4: "thu", 5: "fri" };
  return map[new Date().getDay()] ?? "mon";
}

/** 某动作最近一次带重量的记录（sessions 已按日期倒序） */
function lastWeighted(
  sessions: Session[],
  name: string,
  excludeId: number | null,
): { entry: Entry; date: string } | null {
  for (const s of sessions) {
    if (s.id === excludeId) continue;
    const e = s.entries.find((x) => x.exerciseName === name && x.weightKg != null);
    if (e) return { entry: e, date: s.date };
  }
  return null;
}

export function App() {
  const queryClient = useQueryClient();
  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const sessions = useMemo(() => state.data?.sessions ?? [], [state.data]);

  const [view, setView] = useState<View>("log");
  const [month, setMonth] = useState<MonthNum>(1);
  const [week, setWeek] = useState<1 | 2 | 3 | 4>(1);
  const [dayKey, setDayKey] = useState<DayKey>(defaultDay);
  const [date, setDate] = useState(todayISO());
  const [sessionNote, setSessionNote] = useState("");
  const [duration, setDuration] = useState("35");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, Draft>>>({});
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  // 从历史点某个动作时，趋势页滚到那张卡；平时为空，趋势页从顶部看起
  const [trendName, setTrendName] = useState<string>("");

  const planMonth = monthOf(month);
  const day = dayOf(month, dayKey);
  const draftKey = `${month}-${week}-${dayKey}`;
  const dayDrafts = drafts[draftKey] ?? {};
  const draftOf = (name: string): Draft => dayDrafts[name] ?? emptyDraft();
  const setDraft = (name: string, patch: Partial<Draft>) =>
    setDrafts((prev) => ({
      ...prev,
      [draftKey]: { ...(prev[draftKey] ?? {}), [name]: { ...draftOf(name), ...patch } },
    }));

  const filledCount = day.exercises.filter((e) => {
    const d = draftOf(e.name);
    return d.weight.trim() || d.sets.trim() || d.reps.trim() || d.note.trim();
  }).length;

  // 当天训练总容量：所有动作容量之和，随输入实时更新
  const dayVolumes = day.exercises.map((e) => draftVolume(e, draftOf(e.name)));
  const dayTotalVolume = dayVolumes.reduce((sum, v) => sum + (v?.volume ?? 0), 0);
  const dayVolumeCount = dayVolumes.filter((v) => v != null).length;

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  const resetForm = (keepKey: string) => {
    setEditingId(null);
    setDate(todayISO());
    setSessionNote("");
    setDuration("35");
    setDrafts((prev) => ({ ...prev, [keepKey]: {} }));
    setFormError("");
  };

  const save = useMutation({
    mutationFn: (payload: Parameters<typeof api.saveSession>[0]) => api.saveSession(payload),
    onSuccess: (_res, payload) => {
      invalidate();
      const planDay = dayOf(payload.month, payload.dayKey);
      const matched = matchToPlan(payload.entries, planDay.exercises);
      const totalVolume = payload.entries.reduce((sum, e, i) => {
        const planEx = matched[i];
        const v = calcVolume({
          weight: e.weightKg,
          scope: e.weightScope,
          dumbbell:
            e.weightScope != null ||
            e.exerciseName.includes("哑铃") ||
            (planEx != null && e.exerciseName === planEx.name && planEx.dumbbell),
          sets: e.setsDone ?? planEx?.sets ?? null,
          reps: parseReps(e.repsDone.trim() ? e.repsDone : (planEx?.reps ?? "")),
        });
        return sum + (v?.volume ?? 0);
      }, 0);
      setNotice(
        payload.dayKey === "wed"
          ? `已打卡：${fmtDate(payload.date)} 全身燃脂 ${payload.durationMin ?? ""} 分钟`
          : `已保存 ${fmtDate(payload.date)} 第${payload.month}月第${payload.week}周${planDay.label}训练，共 ${payload.entries.length} 个动作${totalVolume > 0 ? `，训练总容量 ${fmtVolume(totalVolume)} kg` : ""}`,
      );
      resetForm(`${payload.month}-${payload.week}-${payload.dayKey}`);
    },
    onError: (err) => setFormError(`保存失败：${err.message}`),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.deleteSession({ id }),
    onSuccess: () => {
      invalidate();
      setConfirmDeleteId(null);
      setNotice("已删除这条记录");
    },
    onError: (err) => setNotice(`删除失败：${err.message}`),
  });

  const switchDay = (key: DayKey) => {
    if (key === dayKey) return;
    if (editingId != null) resetForm(draftKey);
    setDayKey(key);
    setFormError("");
  };

  const switchWeek = (w: 1 | 2 | 3 | 4) => {
    if (w === week) return;
    if (editingId != null) resetForm(draftKey);
    setWeek(w);
    setFormError("");
  };

  const switchMonth = (m: MonthNum) => {
    if (m === month) return;
    if (editingId != null) resetForm(draftKey);
    setMonth(m);
    setFormError("");
  };

  const startEdit = (s: Session) => {
    const map: Record<string, Draft> = {};
    // 条目对回计划位置：替代动作（名字不在计划里）落回它顶替的那个位置，名字保留为 customName
    const matched = matchToPlan(s.entries, dayOf(s.month, s.dayKey).exercises);
    s.entries.forEach((e, i) => {
      const slot = matched[i];
      if (!slot) return;
      map[slot.name] = {
        customName: e.exerciseName === slot.name ? "" : e.exerciseName,
        weight: e.weightKg != null ? fmtKg(e.weightKg) : "",
        scope: e.weightScope,
        sets: e.setsDone != null ? String(e.setsDone) : "",
        reps: e.repsDone,
        note: e.note,
      };
    });
    setDrafts((prev) => ({ ...prev, [`${s.month}-${s.week}-${s.dayKey}`]: map }));
    setMonth(s.month === 2 || s.month === 3 ? s.month : 1);
    setWeek(s.week === 2 || s.week === 3 || s.week === 4 ? s.week : 1);
    setDayKey(s.dayKey);
    setDate(s.date);
    setSessionNote(s.note);
    setDuration(s.durationMin != null ? String(s.durationMin) : "35");
    setEditingId(s.id);
    setFormError("");
    setNotice("");
    setView("log");
    window.scrollTo({ top: 0 });
  };

  const submit = () => {
    setFormError("");
    setNotice("");
    if (!date) {
      setFormError("先选一下训练日期");
      return;
    }
    if (dayKey === "wed") {
      const mins = duration.trim() ? Number(duration) : null;
      if (mins != null && (!Number.isFinite(mins) || mins < 0)) {
        setFormError("时长填个数字就行，比如 35");
        return;
      }
      save.mutate({
        id: editingId,
        dayKey,
        month,
        week,
        date,
        note: sessionNote.trim(),
        durationMin: mins != null ? Math.round(mins) : null,
        entries: [],
      });
      return;
    }
    const entries: Parameters<typeof api.saveSession>[0]["entries"] = [];
    for (const ex of day.exercises) {
      const d = draftOf(ex.name);
      if (!d.weight.trim() && !d.sets.trim() && !d.reps.trim() && !d.note.trim()) continue;
      const name = effectiveName(ex, d);
      const weight = d.weight.trim() ? Number(d.weight) : null;
      if (weight != null && (!Number.isFinite(weight) || weight < 0)) {
        setFormError(`「${name}」的重量填个数字，比如 12.5`);
        return;
      }
      const sets = d.sets.trim() ? Number(d.sets) : null;
      if (sets != null && (!Number.isFinite(sets) || sets < 0)) {
        setFormError(`「${name}」的组数填个数字`);
        return;
      }
      entries.push({
        exerciseName: name,
        weightKg: weight,
        weightScope: effectiveDumbbell(ex, d) ? d.scope : null,
        setsDone: sets != null ? Math.round(sets) : null,
        repsDone: d.reps.trim(),
        note: d.note.trim(),
      });
    }
    if (entries.length === 0) {
      setFormError("至少填一个动作的重量或组次再保存");
      return;
    }
    save.mutate({
      id: editingId,
      dayKey,
      month,
      week,
      date,
      note: sessionNote.trim(),
      durationMin: null,
      entries,
    });
  };

  // 当前所选 月份+周 的五天完成情况
  const weekDays = useMemo(
    () =>
      monthOf(month).days.map((p) => ({
        ...p,
        done: sessions.some((s) => s.month === month && s.week === week && s.dayKey === p.key),
        isToday: p.key === defaultDay() && [1, 2, 3, 4, 5].includes(new Date().getDay()),
      })),
    [sessions, month, week],
  );
  const weekDone = weekDays.filter((w) => w.done).length;

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--bg)]/95 pt-safe backdrop-blur">
        <div className="mx-auto max-w-2xl px-4 pb-3 pt-3">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-lg font-extrabold tracking-wide">
                {planMonth.label} · {planMonth.name}
              </p>
              <p className="text-sm text-[var(--dim)]">
                第{month}月第{week}周已练 <span className="num font-bold text-[var(--accent)]">{weekDone}</span>/5 天
              </p>
            </div>
            <div className="flex gap-1.5" aria-label="本月本周训练进度">
              {weekDays.map((w) => (
                <div key={w.key} className="flex flex-col items-center gap-1">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-bold ${
                      w.done
                        ? "bg-[var(--good)] text-white"
                        : "bg-[var(--surface2)] text-[var(--dim)]"
                    } ${w.isToday ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg)]" : ""}`}
                  >
                    {w.done ? "✓" : w.label.slice(1)}
                  </span>
                  <span className="text-[10px] text-[var(--dim)]">{w.isToday ? "今天" : w.label}</span>
                </div>
              ))}
            </div>
          </div>

          <nav className="mt-3 grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface2)] p-1" aria-label="视图切换">
            {(
              [
                ["log", "记训练"],
                ["history", `历史${sessions.length ? ` (${sessions.length})` : ""}`],
                ["trend", "重量趋势"],
              ] as [View, string][]
            ).map(([v, label]) => (
              <button
                key={v}
                type="button"
                onClick={() => {
                  if (v === "trend") setTrendName("");
                  setView(v);
                }}
                aria-pressed={view === v}
                className={`min-h-11 rounded-xl text-base font-bold ${
                  view === v ? "bg-[var(--surface)] text-[var(--text)] shadow" : "text-[var(--dim)]"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-2xl px-4 pb-40 pt-4">
        {notice && (
          <p role="status" className="mb-4 rounded-xl bg-[var(--good)]/15 px-4 py-3 font-medium text-[var(--good)]">
            {notice}
          </p>
        )}
        {state.isPending && <p className="py-10 text-center text-[var(--dim)]">加载记录中…</p>}
        {state.error && (
          <p className="py-10 text-center text-[var(--danger)]">记录加载失败，刷新页面再试试</p>
        )}

        {!state.isPending && view === "log" && (
          <>
            <div className="mb-2 grid grid-cols-3 gap-1.5" role="tablist" aria-label="训练月份">
              {MONTHS.map((m) => (
                <button
                  key={m.month}
                  type="button"
                  role="tab"
                  aria-selected={month === m.month}
                  onClick={() => switchMonth(m.month)}
                  className={`min-h-12 rounded-2xl px-1 py-1.5 text-center ${
                    month === m.month
                      ? "bg-[var(--text)] font-extrabold text-[var(--bg)]"
                      : "bg-[var(--surface)] font-bold text-[var(--dim)]"
                  }`}
                >
                  <span className="block text-base leading-tight">{m.label}</span>
                  <span className="block text-[11px] font-medium leading-tight opacity-80">{m.name}</span>
                </button>
              ))}
            </div>
            <div className="mb-2 grid grid-cols-4 gap-1.5" role="tablist" aria-label="第几周">
              {([1, 2, 3, 4] as const).map((w) => {
                const doneCount = sessions.filter(
                  (x) => x.month === month && x.week === w,
                ).length;
                return (
                  <button
                    key={w}
                    type="button"
                    role="tab"
                    aria-selected={week === w}
                    onClick={() => switchWeek(w)}
                    className={`min-h-11 rounded-2xl px-1 py-1.5 text-center ${
                      week === w
                        ? "bg-[var(--accent)] font-extrabold text-[var(--on-accent)]"
                        : "bg-[var(--surface)] font-bold text-[var(--dim)]"
                    }`}
                  >
                    <span className="block text-base leading-tight">第{w}周</span>
                    <span className="block text-[11px] font-medium leading-tight opacity-80">
                      {doneCount ? `已记 ${doneCount}/5 天` : "未开始"}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-5 gap-1.5" role="tablist" aria-label="训练日">
              {planMonth.days.map((p) => {
                const w = weekDays.find((x) => x.key === p.key);
                return (
                  <button
                    key={p.key}
                    type="button"
                    role="tab"
                    aria-selected={dayKey === p.key}
                    onClick={() => switchDay(p.key)}
                    className={`relative min-h-14 rounded-2xl px-1 py-2 text-center ${
                      dayKey === p.key
                        ? "bg-[var(--accent)] font-extrabold text-[var(--on-accent)]"
                        : "bg-[var(--surface)] font-bold text-[var(--dim)]"
                    }`}
                  >
                    <span className="block text-base leading-tight">{p.label}</span>
                    <span className="block text-[11px] font-medium leading-tight opacity-80">
                      {p.key === "wed" ? "燃脂" : p.title.split(" ")[0]}
                    </span>
                    {w?.isToday && (
                      <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-current opacity-70" aria-label="今天" />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <h2 className="text-xl font-extrabold">
                第{week}周 {day.label} · {day.title}
              </h2>
              {editingId != null && (
                <span className="rounded-full bg-[var(--accent)]/15 px-2.5 py-1 text-sm font-bold text-[var(--accent)]">
                  正在编辑旧记录
                </span>
              )}
            </div>

            <div className="mt-3 flex items-center gap-3">
              <label htmlFor="train-date" className="shrink-0 font-bold text-[var(--dim)]">
                日期
              </label>
              <input
                id="train-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="num min-h-12 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-lg"
              />
              {date !== todayISO() && editingId == null && (
                <button
                  type="button"
                  onClick={() => setDate(todayISO())}
                  className="min-h-12 shrink-0 rounded-xl bg-[var(--surface2)] px-3 font-bold"
                >
                  回到今天
                </button>
              )}
            </div>

            {dayKey === "wed" ? (
              <section className="mt-5 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[0_2px_14px_rgba(18,64,50,0.05)]">
                <p className="text-lg font-bold">全身燃脂，不记重量，练完打个卡就行。</p>
                <div className="mt-4 flex items-center gap-3">
                  <label htmlFor="duration" className="shrink-0 font-bold text-[var(--dim)]">
                    时长
                  </label>
                  <input
                    {...FIELDS.saveSession.durationMin}
                    id="duration"
                    inputMode="numeric"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    className="num min-h-16 w-32 rounded-2xl bg-[var(--surface2)] text-center text-3xl font-bold outline-none focus:ring-2 focus:ring-[var(--accent)]"
                  />
                  <span className="text-lg text-[var(--dim)]">分钟</span>
                </div>
                <input
                  {...FIELDS.saveSession.note}
                  aria-label="燃脂感受备注"
                  placeholder="感受备注（可选）：比如出汗很多、心率拉满"
                  value={sessionNote}
                  onChange={(e) => setSessionNote(e.target.value)}
                  className="mt-4 min-h-14 w-full rounded-2xl bg-[var(--surface2)] px-4 text-base outline-none focus:ring-2 focus:ring-[var(--accent)]"
                />
              </section>
            ) : (
              <div className="mt-5 space-y-3">
                <section
                  className="flex items-center justify-between gap-3 rounded-3xl bg-[var(--accent)] px-5 py-4 text-[var(--on-accent)] shadow-[0_6px_20px_rgba(7,138,114,0.25)]"
                  aria-label="本次训练总容量"
                >
                  <div>
                    <p className="text-sm font-bold opacity-70">训练总容量</p>
                    <p className="text-xs opacity-60">重量×组数×次数 · 单只哑铃按双只计</p>
                  </div>
                  <p className="num shrink-0 text-right text-3xl font-extrabold">
                    {dayTotalVolume > 0 ? fmtVolume(dayTotalVolume) : "—"}
                    <span className="ml-1 text-base font-bold opacity-70">kg</span>
                    <span className="block text-xs font-medium opacity-60">
                      {dayVolumeCount > 0
                        ? `已计入 ${dayVolumeCount}/${day.exercises.length} 个动作`
                        : "填重量后自动计算"}
                    </span>
                  </p>
                </section>
                <p className="-mt-1 text-sm text-[var(--dim)]">
                  器械被占排不上？点动作名旁的 ✎，换个替代动作记这一次就行，不影响计划本身。
                </p>
                {day.exercises.map((ex, i) => (
                  <ExerciseCard
                    key={ex.name}
                    index={i}
                    ex={ex}
                    draft={draftOf(ex.name)}
                    last={lastWeighted(sessions, effectiveName(ex, draftOf(ex.name)), editingId)}
                    onChange={(patch) => setDraft(ex.name, patch)}
                  />
                ))}
                <input
                  {...FIELDS.saveSession.note}
                  aria-label="整场训练备注"
                  placeholder="整场备注（可选）：状态、睡眠、哪里酸…"
                  value={sessionNote}
                  onChange={(e) => setSessionNote(e.target.value)}
                  className="min-h-14 w-full rounded-2xl bg-[var(--surface)] px-4 text-base outline-none focus:ring-2 focus:ring-[var(--accent)]"
                />
              </div>
            )}

            {formError && (
              <p role="alert" className="mt-4 rounded-xl bg-[var(--danger)]/12 px-4 py-3 font-bold text-[var(--danger)]">
                {formError}
              </p>
            )}
          </>
        )}

        {!state.isPending && view === "history" && (
          <History
            sessions={sessions}
            expandedId={expandedId}
            setExpandedId={setExpandedId}
            confirmDeleteId={confirmDeleteId}
            setConfirmDeleteId={setConfirmDeleteId}
            onEdit={startEdit}
            onDelete={(id) => del.mutate(id)}
            deleting={del.isPending}
            onGoLog={() => setView("log")}
            onTrend={(name) => {
              setTrendName(name);
              setView("trend");
            }}
          />
        )}

        {!state.isPending && view === "trend" && (
          <Trend sessions={sessions} focusName={trendName} />
        )}
      </main>

      {view === "log" && !state.isPending && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-[var(--border)] bg-[var(--bg)]/95 pb-safe backdrop-blur">
          {dayKey !== "wed" && (
            <div className="mx-auto flex max-w-2xl items-baseline justify-between px-4 pt-2.5 text-sm">
              <span className="font-bold text-[var(--dim)]">训练总容量</span>
              <span className="num text-lg font-extrabold text-[var(--accent)]">
                {dayTotalVolume > 0 ? `${fmtVolume(dayTotalVolume)} kg` : "— kg"}
              </span>
            </div>
          )}
          <div className="mx-auto flex max-w-2xl items-center gap-3 px-4 py-3">
            {editingId != null && (
              <button
                type="button"
                onClick={() => resetForm(draftKey)}
                className="min-h-14 shrink-0 rounded-2xl bg-[var(--surface2)] px-4 font-bold"
              >
                取消编辑
              </button>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={save.isPending}
              className="min-h-14 flex-1 rounded-2xl bg-[var(--accent)] text-lg font-extrabold text-[var(--on-accent)] disabled:opacity-50"
            >
              {save.isPending
                ? "保存中…"
                : editingId != null
                  ? "保存修改"
                  : dayKey === "wed"
                    ? "打卡完成"
                    : `保存本次训练${filledCount ? `（已填 ${filledCount}/${day.exercises.length}）` : ""}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ExerciseCard({
  index,
  ex,
  draft,
  last,
  onChange,
}: {
  index: number;
  ex: Exercise;
  draft: Draft;
  last: { entry: Entry; date: string } | null;
  onChange: (patch: Partial<Draft>) => void;
}) {
  const filled = draft.weight.trim() || draft.sets.trim() || draft.reps.trim();
  const vol = draftVolume(ex, draft);
  const timed = parseReps(draft.reps.trim() ? draft.reps : ex.reps) == null;
  const name = effectiveName(ex, draft);
  const renamed = isRenamed(ex, draft);
  const dumbbell = effectiveDumbbell(ex, draft);
  const bodyweight = renamed ? false : ex.bodyweight;
  // 改名编辑态：null = 没在编辑；字符串 = 输入框里的草稿名
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const cancelNameRef = useRef(false);
  const commitName = () => {
    if (nameDraft == null) return;
    if (!cancelNameRef.current) {
      const next = nameDraft.trim();
      // 清空或改回原名 = 恢复原计划动作
      onChange({ customName: next && next !== ex.name ? next : "" });
    }
    cancelNameRef.current = false;
    setNameDraft(null);
  };
  return (
    <section
      className={`rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_2px_14px_rgba(18,64,50,0.05)] ${filled ? "ring-2 ring-[var(--good)]/60" : ""}`}
      aria-label={name}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {nameDraft != null ? (
            <div className="flex items-center gap-1.5">
              <span className="num shrink-0 text-lg font-extrabold text-[var(--dim)]">{index + 1}</span>
              <input
                {...FIELDS.saveSession.entries.exerciseName}
                aria-label={`修改动作名称（原计划 ${ex.name}）`}
                autoFocus
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    cancelNameRef.current = true;
                    e.currentTarget.blur();
                  }
                }}
                placeholder={ex.name}
                className="min-h-11 min-w-0 flex-1 rounded-xl bg-[var(--surface2)] px-3 text-lg font-extrabold outline-none focus:ring-2 focus:ring-[var(--accent)]"
              />
              <button
                type="button"
                // mousedown 先于 blur， preventDefault 避免点按钮时输入框先失焦提交两次
                onMouseDown={(e) => e.preventDefault()}
                onClick={commitName}
                aria-label="确认新动作名"
                className="min-h-11 shrink-0 rounded-xl bg-[var(--accent)] px-3 font-extrabold text-[var(--on-accent)]"
              >
                确定
              </button>
            </div>
          ) : (
            <h3 className="text-lg font-extrabold leading-snug">
              <span className="num mr-1.5 text-[var(--dim)]">{index + 1}</span>
              <button
                type="button"
                onClick={() => setNameDraft(name)}
                aria-label={`修改动作名称：${name}（器械被占时换替代动作）`}
                className="text-left font-extrabold active:text-[var(--accent)]"
              >
                {name}
                <span aria-hidden="true" className="ml-1.5 text-base font-bold text-[var(--accent)]">
                  ✎
                </span>
              </button>
              {renamed && (
                <span className="ml-2 inline-block whitespace-nowrap rounded-full bg-[var(--accent)]/12 px-2 py-0.5 align-middle text-xs font-extrabold text-[var(--accent)]">
                  替代动作
                </span>
              )}
            </h3>
          )}
          {renamed && nameDraft == null && (
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-[var(--dim)]">
              <span>
                原计划「{ex.name}」，本次换成这个
              </span>
              <button
                type="button"
                onClick={() => onChange({ customName: "" })}
                aria-label={`恢复原计划动作 ${ex.name}`}
                className="min-h-9 rounded-full bg-[var(--surface2)] px-2.5 font-bold text-[var(--accent)]"
              >
                恢复原动作
              </button>
            </p>
          )}
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            计划 <span className="num font-bold text-[var(--text)]">{ex.target}</span>
            {bodyweight && " · 自重，重量可空"}
          </p>
          {last && last.entry.weightKg != null ? (
            <button
              type="button"
              onClick={() =>
                onChange({
                  weight: fmtKg(last.entry.weightKg as number),
                  scope: last.entry.weightScope ?? draft.scope,
                })
              }
              aria-label={`沿用上次重量 ${fmtKg(last.entry.weightKg)} 公斤`}
              className="mt-1.5 min-h-9 rounded-full bg-[var(--surface2)] px-3 text-sm font-bold text-[var(--dim)] active:text-[var(--accent)]"
            >
              上次 <span className="num text-[var(--accent)]">{fmtKg(last.entry.weightKg)}kg</span>
              {scopeLabel(last.entry.weightScope) && ` ${scopeLabel(last.entry.weightScope)}`}
              {` · ${fmtDate(last.date)}`}，点我沿用
            </button>
          ) : (
            <p className="mt-1.5 text-sm text-[var(--dim)]">还没记过这个动作</p>
          )}
        </div>

        <div className="shrink-0 text-right">
          <div className="flex items-baseline justify-end gap-1">
            <input
              {...FIELDS.saveSession.entries.weightKg}
              aria-label={`${name} 重量 kg`}
              inputMode="decimal"
              placeholder={bodyweight ? "自重" : "0"}
              value={draft.weight}
              onChange={(e) => onChange({ weight: e.target.value })}
              className="num min-h-16 w-24 rounded-2xl bg-[var(--surface2)] text-center text-3xl font-extrabold text-[var(--accent)] outline-none placeholder:text-lg placeholder:text-[var(--dim)] focus:ring-2 focus:ring-[var(--accent)]"
            />
            <span className="font-bold text-[var(--dim)]">kg</span>
          </div>
          {dumbbell && (
            <div className="mt-2 grid grid-cols-2 gap-1 rounded-xl bg-[var(--surface2)] p-1" aria-label={`${name} 重量口径`}>
              {(["single", "total"] as Scope[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={draft.scope === s}
                  onClick={() => onChange({ scope: draft.scope === s ? null : s })}
                  className={`min-h-9 rounded-lg px-2 text-sm font-bold ${
                    draft.scope === s ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
                  }`}
                >
                  {s === "single" ? "单只" : "总重"}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-[1fr_1.4fr] gap-2">
        <label className="flex items-center gap-2 rounded-2xl bg-[var(--surface2)] px-3">
          <span className="shrink-0 text-sm font-bold text-[var(--dim)]">组数</span>
          <input
            {...FIELDS.saveSession.entries.setsDone}
            aria-label={`${name} 实际组数`}
            inputMode="numeric"
            placeholder={String(ex.sets)}
            value={draft.sets}
            onChange={(e) => onChange({ sets: e.target.value })}
            className="num min-h-12 w-full bg-transparent text-center text-xl font-bold outline-none"
          />
        </label>
        <label className="flex items-center gap-2 rounded-2xl bg-[var(--surface2)] px-3">
          <span className="shrink-0 text-sm font-bold text-[var(--dim)]">次数</span>
          <input
            {...FIELDS.saveSession.entries.repsDone}
            aria-label={`${name} 实际次数`}
            placeholder={ex.reps}
            value={draft.reps}
            onChange={(e) => onChange({ reps: e.target.value })}
            className="num min-h-12 w-full bg-transparent text-center text-xl font-bold outline-none"
          />
        </label>
      </div>
      <p className="mt-2.5 flex flex-wrap items-baseline justify-between gap-x-3" aria-label={`${name}训练容量`}>
        <span className="text-sm font-bold text-[var(--dim)]">训练容量</span>
        {vol ? (
          <span className="num text-base">
            <span className="text-sm text-[var(--dim)]">
              {fmtKg(vol.effWeight)}kg{dumbbell && draft.scope === "single" ? "（单只×2）" : ""} × {vol.sets}组 ×{" "}
              {vol.reps}次 ={" "}
            </span>
            <span className="text-xl font-extrabold text-[var(--accent)]">{fmtVolume(vol.volume)} kg</span>
          </span>
        ) : (
          <span className="text-sm text-[var(--dim)]">
            {timed
              ? `计时动作 ${draft.sets.trim() || ex.sets}组 × ${draft.reps.trim() || ex.reps}，不计容量`
              : bodyweight && !draft.weight.trim()
                ? `自重 ${draft.sets.trim() || ex.sets}组 × ${draft.reps.trim() || ex.reps}，不计容量`
                : "填重量后自动计算"}
          </span>
        )}
      </p>
      <div className="mt-2 flex gap-2">
        <input
          {...FIELDS.saveSession.entries.note}
          aria-label={`${name} 感受备注`}
          placeholder="感受备注（可选）"
          value={draft.note}
          onChange={(e) => onChange({ note: e.target.value })}
          className="min-h-12 min-w-0 flex-1 rounded-2xl bg-[var(--surface2)] px-3 text-base outline-none focus:ring-2 focus:ring-[var(--accent)]"
        />
        <a
          href={videoUrl(name)}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${name}教学视频（抖音搜索）`}
          className="flex min-h-12 shrink-0 items-center gap-1 rounded-2xl bg-[var(--accent)]/12 px-3.5 font-extrabold text-[var(--accent)] active:bg-[var(--accent)] active:text-[var(--on-accent)]"
        >
          <span aria-hidden="true">▶</span> 教学视频
        </a>
      </div>
    </section>
  );
}

function History({
  sessions,
  expandedId,
  setExpandedId,
  confirmDeleteId,
  setConfirmDeleteId,
  onEdit,
  onDelete,
  deleting,
  onGoLog,
  onTrend,
}: {
  sessions: Session[];
  expandedId: number | null;
  setExpandedId: (id: number | null) => void;
  confirmDeleteId: number | null;
  setConfirmDeleteId: (id: number | null) => void;
  onEdit: (s: Session) => void;
  onDelete: (id: number) => void;
  deleting: boolean;
  onGoLog: () => void;
  onTrend: (name: string) => void;
}) {
  if (sessions.length === 0) {
    return (
      <div className="py-14 text-center">
        <p className="text-lg font-bold">还没有训练记录</p>
        <p className="mt-1 text-[var(--dim)]">练完第一场，把重量记下来，下次就知道该拿多重了。</p>
        <button
          type="button"
          onClick={onGoLog}
          className="mt-5 min-h-14 rounded-2xl bg-[var(--accent)] px-6 text-lg font-extrabold text-[var(--on-accent)]"
        >
          去记第一次训练
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {sessions.map((s) => {
        const d = dayOf(s.month, s.dayKey);
        const matched = matchToPlan(s.entries, d.exercises);
        const open = expandedId === s.id;
        const weighted = s.entries.filter((e) => e.weightKg != null);
        const totalVolume = sessionVolume(s);
        return (
          <section key={s.id} className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_2px_14px_rgba(18,64,50,0.05)]">
            <button
              type="button"
              onClick={() => setExpandedId(open ? null : s.id)}
              aria-expanded={open}
              className="w-full text-left"
            >
              <div className="flex items-center justify-between gap-3">
                <p className="text-lg font-extrabold">
                  {fmtDate(s.date)}
                  <span className="ml-2 text-base font-bold text-[var(--accent)]">
                    第{s.month}月第{s.week}周 {d.label} · {d.title}
                  </span>
                </p>
                <span className="text-[var(--dim)]">{open ? "收起" : "展开"}</span>
              </div>
              <p className="mt-1 text-sm text-[var(--dim)]">
                {s.dayKey === "wed"
                  ? `全身燃脂${s.durationMin != null ? ` ${s.durationMin} 分钟` : ""}`
                  : `${s.entries.length} 个动作${
                      weighted.length
                        ? ` · ${weighted
                            .slice(0, 3)
                            .map((e) => `${e.exerciseName} ${fmtKg(e.weightKg as number)}kg`)
                            .join("、")}${weighted.length > 3 ? "…" : ""}`
                        : ""
                    }${totalVolume > 0 ? ` · 总容量 ${fmtVolume(totalVolume)} kg` : ""}`}
              </p>
            </button>

            {open && (
              <div className="mt-3 border-t border-[var(--border)] pt-3">
                {s.entries.length > 0 && (
                  <ul className="space-y-2">
                    {s.entries.map((e, entryIdx) => (
                      <li key={e.id} className="flex items-baseline justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => onTrend(e.exerciseName)}
                          aria-label={`看${e.exerciseName}的重量趋势`}
                          className="min-h-9 text-left font-bold underline decoration-dotted underline-offset-4"
                        >
                          {e.exerciseName}
                        </button>
                        <span className="num shrink-0 whitespace-nowrap text-right">
                          {e.weightKg != null && (
                            <span className="text-lg font-extrabold text-[var(--accent)]">
                              {fmtKg(e.weightKg)}kg
                              {scopeLabel(e.weightScope) && (
                                <span className="ml-1 text-sm font-bold text-[var(--dim)]">
                                  {scopeLabel(e.weightScope)}
                                </span>
                              )}
                            </span>
                          )}
                          {(e.setsDone != null || e.repsDone) && (
                            <span className="ml-2 font-bold">
                              {e.setsDone != null ? `${e.setsDone}组` : ""}
                              {e.repsDone ? ` × ${e.repsDone}` : ""}
                            </span>
                          )}
                          {e.note && <span className="block text-sm font-normal text-[var(--dim)]">{e.note}</span>}
                          {(() => {
                            const v = entryVolume(e, matched[entryIdx]);
                            return v ? (
                              <span className="block text-sm font-bold text-[var(--accent)]">
                                容量 {fmtVolume(v.volume)} kg
                              </span>
                            ) : null;
                          })()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {totalVolume > 0 && (
                  <p className="mt-3 flex items-baseline justify-between rounded-2xl bg-[var(--surface2)] px-4 py-3">
                    <span className="font-bold text-[var(--dim)]">训练总容量</span>
                    <span className="num text-xl font-extrabold text-[var(--accent)]">
                      {fmtVolume(totalVolume)} kg
                    </span>
                  </p>
                )}
                {s.note && <p className="mt-2 text-[var(--dim)]">备注：{s.note}</p>}
                <div className="mt-4 flex gap-2">
                  <button
                    type="button"
                    onClick={() => onEdit(s)}
                    className="min-h-12 flex-1 rounded-xl bg-[var(--surface2)] font-extrabold"
                  >
                    编辑这条
                  </button>
                  {confirmDeleteId === s.id ? (
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => onDelete(s.id)}
                      className="min-h-12 flex-1 rounded-xl bg-[var(--danger)] font-extrabold text-white disabled:opacity-50"
                    >
                      确认删除？
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(s.id)}
                      className="min-h-12 flex-1 rounded-xl bg-[var(--surface2)] font-bold text-[var(--dim)]"
                    >
                      删除
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

type TrendCategoryKey = "chest" | "shoulder" | "back" | "legs" | "arms" | "core" | "other";

const TREND_CATEGORIES: { key: TrendCategoryKey; label: string; color: string; hint: string }[] = [
  { key: "chest", label: "胸", color: "#d9532b", hint: "卧推 · 推胸" },
  { key: "shoulder", label: "肩", color: "#c07f02", hint: "肩推 · 侧平举 · 面拉" },
  { key: "back", label: "背", color: "#078a72", hint: "划船 · 高位下拉 · 引体" },
  { key: "legs", label: "腿", color: "#2f6fd0", hint: "深蹲 · 硬拉 · 腿举" },
  { key: "arms", label: "手臂", color: "#7c4dff", hint: "弯举 · 下压 · 臂屈伸" },
  { key: "core", label: "核心", color: "#5c9a06", hint: "支撑 · 举腿 · 卷腹" },
  { key: "other", label: "其他", color: "#6b7f76", hint: "替代动作等" },
];

/** 按动作名归到部位大类；替代动作（改名记的）也按名字里的关键词归类，认不出的进「其他」 */
function categoryOf(name: string): TrendCategoryKey {
  // 顺序要紧：先认具体的（平板支撑≠平板卧推、腿弯举≠弯举），再认通用关键词
  if (/平板支撑|侧平板|鸟狗|死虫|举腿|抬腿|龙旗|卷腹|健腹轮|核心/.test(name)) return "core";
  if (/肩推|推肩|侧平举|前平举|面拉|俯身.*飞鸟|反向飞鸟|耸肩/.test(name)) return "shoulder";
  if (/卧推|推胸|夹胸|胸推|俯卧撑|飞鸟/.test(name)) return "chest";
  if (/划船|高位下拉|引体|下拉|T杠/.test(name)) return "back";
  if (/深蹲|腿|硬拉|臀|弓箭步|提踵|倒蹬|分腿|髋/.test(name)) return "legs";
  if (/弯举|绳索下压|臂屈伸|三头|二头/.test(name)) return "arms";
  return "other";
}

interface TrendPoint {
  date: string;
  month: number;
  week: number;
  label: string;
  weight: number;
  scope: Scope | null;
  setsDone: number | null;
  repsDone: string;
  note: string;
  volume: number | null;
}

function Trend({ sessions, focusName }: { sessions: Session[]; focusName: string }) {
  const { categories, totalWithData, totalPoints } = useMemo(() => {
    // 每个动作的全部重量记录（按日期升序）；跨月同名动作合并成一条线
    const byName = new Map<string, TrendPoint[]>();
    for (const s of [...sessions].reverse()) {
      const matched = matchToPlan(s.entries, dayOf(s.month, s.dayKey).exercises);
      s.entries.forEach((e, i) => {
        if (e.weightKg == null) return;
        const d = parseDate(s.date);
        const point: TrendPoint = {
          date: s.date,
          month: s.month,
          week: s.week,
          label: `${d.getMonth() + 1}/${d.getDate()}`,
          weight: e.weightKg,
          scope: e.weightScope,
          setsDone: e.setsDone,
          repsDone: e.repsDone,
          note: e.note,
          volume: entryVolume(e, matched[i])?.volume ?? null,
        };
        const list = byName.get(e.exerciseName);
        if (list) list.push(point);
        else byName.set(e.exerciseName, [point]);
      });
    }
    // 全部动作：计划里出现过的（去重、按计划顺序）+ 替代动作等计划外的名字
    const planNames: string[] = [];
    const bodyweightNames = new Set<string>();
    for (const m of MONTHS) {
      for (const p of m.days) {
        for (const e of p.exercises) {
          if (!planNames.includes(e.name)) planNames.push(e.name);
          if (e.bodyweight) bodyweightNames.add(e.name);
        }
      }
    }
    const customNames = [...byName.keys()].filter((n) => !planNames.includes(n));
    // 没记过重量的替代动作也要露面
    for (const s of sessions) {
      for (const e of s.entries) {
        if (!planNames.includes(e.exerciseName) && !customNames.includes(e.exerciseName)) {
          customNames.push(e.exerciseName);
        }
      }
    }
    const allNames = [...planNames, ...customNames];
    const cats = TREND_CATEGORIES.map((cat) => {
      const names = allNames.filter((n) => categoryOf(n) === cat.key);
      const withData = names
        .filter((n) => (byName.get(n)?.length ?? 0) > 0)
        .map((n) => ({ name: n, points: byName.get(n) ?? [] }))
        .sort((a, b) => {
          const la = a.points[a.points.length - 1]?.date ?? "";
          const lb = b.points[b.points.length - 1]?.date ?? "";
          return lb.localeCompare(la);
        });
      const without = names
        .filter((n) => (byName.get(n)?.length ?? 0) === 0)
        .map((n) => ({ name: n, bodyweight: bodyweightNames.has(n) }));
      return { ...cat, withData, without };
    }).filter((c) => c.withData.length > 0 || c.without.length > 0);
    return {
      categories: cats,
      totalWithData: cats.reduce((sum, c) => sum + c.withData.length, 0),
      totalPoints: [...byName.values()].reduce((sum, list) => sum + list.length, 0),
    };
  }, [sessions]);

  // 从历史里点某个动作跳过来时，滚到它那张卡并高亮
  useEffect(() => {
    if (!focusName) return;
    const t = window.setTimeout(() => {
      document
        .getElementById(`trend-ex-${focusName}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    return () => window.clearTimeout(t);
  }, [focusName]);

  const jumpTo = (key: TrendCategoryKey) => {
    document
      .getElementById(`trend-cat-${key}`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div>
      <p className="text-base font-bold">
        不用选动作：按部位分好类，每个动作一条折线，往下滑一次看完。
      </p>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {totalWithData > 0
          ? `已记录 ${totalWithData} 个动作 · 共 ${totalPoints} 次重量记录。跨月同名动作合并成一条线。`
          : "还没记过重量。先去记一次训练，这里就会按胸、肩、背、腿长出折线。"}
      </p>

      <div className="mt-3 flex flex-wrap gap-1.5" aria-label="跳到部位">
        {categories.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => jumpTo(c.key)}
            aria-label={`跳到${c.label}类（${c.withData.length} 个动作有记录）`}
            className="min-h-11 rounded-full bg-[var(--surface)] px-3.5 font-extrabold shadow-[0_2px_10px_rgba(18,64,50,0.06)]"
          >
            <span
              aria-hidden="true"
              className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full align-middle"
              style={{ background: c.color }}
            />
            {c.label}
            <span className="num ml-1 text-sm font-bold text-[var(--dim)]">
              {c.withData.length}/{c.withData.length + c.without.length}
            </span>
          </button>
        ))}
      </div>

      {categories.map((cat) => (
        <section
          key={cat.key}
          id={`trend-cat-${cat.key}`}
          className="mt-7 scroll-mt-40"
          aria-label={`${cat.label}类动作趋势`}
        >
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <h2 className="text-2xl font-extrabold" style={{ color: cat.color }}>
              {cat.label}
            </h2>
            <span className="text-sm font-bold text-[var(--dim)]">{cat.hint}</span>
            <span className="num ml-auto text-sm font-bold text-[var(--dim)]">
              {cat.withData.length} 个动作有记录
            </span>
          </div>

          {cat.withData.length === 0 ? (
            <p className="mt-2.5 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[var(--dim)]">
              这个部位还没记过重量，记上一次，下面这些动作就会出现折线。
            </p>
          ) : (
            <div className="mt-3 space-y-3">
              {cat.withData.map(({ name, points }) => (
                <TrendCard
                  key={name}
                  name={name}
                  points={points}
                  color={cat.color}
                  focused={name === focusName}
                />
              ))}
            </div>
          )}

          {cat.without.length > 0 && (
            <div className="mt-3">
              <p className="text-sm font-bold text-[var(--dim)]">
                {cat.label}类还没记重量的动作
              </p>
              <ul className="mt-1.5 grid grid-cols-2 gap-1.5">
                {cat.without.map(({ name, bodyweight }) => (
                  <li
                    key={name}
                    id={`trend-ex-${name}`}
                    className={`rounded-xl bg-[var(--surface2)] px-3 py-2 text-sm font-bold text-[var(--dim)] ${
                      name === focusName ? "ring-2 ring-[var(--accent)]" : ""
                    }`}
                  >
                    {name}
                    <span className="block text-xs font-medium opacity-80">
                      {bodyweight ? "自重动作，负重了再记" : "还没记录"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

function TrendCard({
  name,
  points,
  color,
  focused,
}: {
  name: string;
  points: TrendPoint[];
  color: string;
  focused: boolean;
}) {
  const first = points[0];
  const latest = points[points.length - 1];
  const max = Math.max(...points.map((p) => p.weight));
  const diff = first && latest ? latest.weight - first.weight : 0;
  const mixedScope = new Set(points.map((p) => p.scope).filter(Boolean)).size > 1;
  const showLabels = points.length <= 10;

  return (
    <section
      id={`trend-ex-${name}`}
      aria-label={`${name}重量趋势`}
      className={`rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_2px_14px_rgba(18,64,50,0.05)] ${
        focused ? "ring-2 ring-[var(--accent)]" : ""
      }`}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-lg font-extrabold">{name}</h3>
        {latest && (
          <span className="num text-2xl font-extrabold" style={{ color }}>
            {fmtKg(latest.weight)}
            <span className="ml-0.5 text-sm font-bold">kg</span>
            {scopeLabel(latest.scope) && (
              <span className="ml-1 text-sm font-bold text-[var(--dim)]">
                {scopeLabel(latest.scope)}
              </span>
            )}
          </span>
        )}
        <span className="ml-auto text-right text-sm font-bold text-[var(--dim)]">
          {points.length >= 2 && first && latest ? (
            <>
              首次 {fmtKg(first.weight)}kg → 最近 {fmtKg(latest.weight)}kg
              <span
                className="num ml-1.5 font-extrabold"
                style={{ color: diff > 0 ? "var(--good)" : undefined }}
              >
                {diff > 0 ? `↑ +${fmtKg(diff)}` : diff < 0 ? `↓ ${fmtKg(diff)}` : "持平"}
              </span>
              <span className="block text-xs font-medium">
                历史最重 {fmtKg(max)}kg · 共 {points.length} 次
              </span>
            </>
          ) : (
            <>只记了 1 次，再记一次就能连成线</>
          )}
        </span>
      </div>

      {points.length >= 2 ? (
        <div className="mt-1">
          <ResponsiveContainer width="100%" height={150}>
            <LineChart data={points} margin={{ top: 18, right: 14, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: "var(--dim)", fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                interval="preserveStartEnd"
                minTickGap={28}
              />
              <YAxis
                width={42}
                domain={[
                  (dataMin: number) => Math.max(0, Math.floor(dataMin - 2)),
                  (dataMax: number) => Math.ceil(dataMax + 2),
                ]}
                tick={{ fill: "var(--dim)", fontSize: 12 }}
                axisLine={false}
                tickLine={false}
                unit="kg"
              />
              <Tooltip
                formatter={(value) => [`${fmtKg(Number(value))} kg`, "重量"]}
                labelFormatter={(_label, payload) => {
                  const row = payload?.[0]?.payload as { date?: string } | undefined;
                  return row?.date ? fmtDate(row.date) : "";
                }}
                contentStyle={{
                  background: "var(--surface2)",
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  color: "var(--text)",
                }}
              />
              <Line
                type="monotone"
                dataKey="weight"
                stroke={color}
                strokeWidth={3}
                dot={{ r: 4.5, fill: color }}
                activeDot={{ r: 6.5 }}
                isAnimationActive={false}
              >
                {showLabels && (
                  <LabelList
                    dataKey="weight"
                    position="top"
                    formatter={(v: unknown) => fmtKg(Number(v))}
                    style={{ fill: "var(--text)", fontWeight: 800, fontSize: 12 }}
                  />
                )}
              </Line>
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        latest && (
          <p className="num mt-2 rounded-2xl bg-[var(--surface2)] px-4 py-3 font-bold">
            {fmtDate(latest.date)} · {fmtKg(latest.weight)}kg
            {scopeLabel(latest.scope) && ` ${scopeLabel(latest.scope)}`}
            {(latest.setsDone != null || latest.repsDone) &&
              ` · ${latest.setsDone != null ? `${latest.setsDone}组` : ""}${
                latest.repsDone ? ` × ${latest.repsDone}` : ""
              }`}
          </p>
        )
      )}

      {mixedScope && (
        <p className="mt-1 text-sm text-[var(--dim)]">
          注意：历史里混有「单只」和「总重」两种记法，这条线仅供参考。
        </p>
      )}

      <details className="mt-2">
        <summary
          className="min-h-9 cursor-pointer py-1 text-sm font-bold text-[var(--dim)]"
          aria-label={`${name}每次记录明细`}
        >
          每次记录明细（{points.length} 次）
        </summary>
        <ul className="mt-1 space-y-1.5">
          {[...points].reverse().map((p, i) => (
            <li
              key={`${p.date}-${i}`}
              className="flex flex-wrap items-baseline justify-between gap-x-3 rounded-xl bg-[var(--surface2)] px-3 py-2"
            >
              <span className="font-bold">
                第{p.month}月第{p.week}周
                <span className="ml-2 text-sm font-medium text-[var(--dim)]">
                  {fmtDate(p.date)}
                </span>
              </span>
              <span className="num whitespace-nowrap text-right">
                <span className="text-lg font-extrabold" style={{ color }}>
                  {fmtKg(p.weight)}kg
                </span>
                {scopeLabel(p.scope) && (
                  <span className="ml-1 text-sm font-bold text-[var(--dim)]">
                    {scopeLabel(p.scope)}
                  </span>
                )}
                {(p.setsDone != null || p.repsDone) && (
                  <span className="ml-2 font-bold">
                    {p.setsDone != null ? `${p.setsDone}组` : ""}
                    {p.repsDone ? ` × ${p.repsDone}` : ""}
                  </span>
                )}
                {p.volume != null && (
                  <span className="ml-2 text-sm font-bold text-[var(--dim)]">
                    容量 {fmtVolume(p.volume)}kg
                  </span>
                )}
                {p.note && (
                  <span className="block text-sm font-normal text-[var(--dim)]">{p.note}</span>
                )}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
