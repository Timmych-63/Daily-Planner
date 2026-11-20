import { and, eq } from "drizzle-orm";
import { DateTime } from "luxon";
import { db, schema } from "../db/index.js";
import { config } from "../config.js";
import {
  describeRepeat,
  firstDue,
  isValidRepeatKind,
  isValidRepeatParams,
  nextDue,
  type RepeatKind,
  type RepeatParams,
} from "../logic/repeat.js";
import {
  archiveLocal,
  getTaskById,
  localComplete,
  localCreate,
  localUpdate,
  type TaskInput,
  type TaskRow,
} from "./model.js";
import { enqueueTaskOp } from "./queue.js";

// Хранилище повторяющихся задач (этап 4).
//
// Стратегия Google (ТЗ §8 — задокументирована также в README): серия живёт в
// локальных метаданных; в Google существует РОВНО ОДНА задача — текущий
// экземпляр. По завершении экземпляра локально создаётся следующий, а та же
// Google-задача обновляется (patch), а не создаётся заново → нет бесконечных
// дубликатов; нативные Google-повторы не создаются вовсе. История экземпляров
// (выполнения, пропуски, переносы) хранится в repeat_instances — ничего не
// теряется.

export type RepeatRuleRow = typeof schema.repeatRules.$inferSelect;
export type RepeatInstanceRow = typeof schema.repeatInstances.$inferSelect;

export interface RecurringInput {
  task: TaskInput;
  kind: RepeatKind;
  params?: RepeatParams;
}

const now = () => new Date().toISOString();

export function getRuleByTask(taskId: number): RepeatRuleRow | undefined {
  const task = getTaskById(taskId);
  if (!task?.repeatRuleId) return undefined;
  return db.select().from(schema.repeatRules).where(eq(schema.repeatRules.id, task.repeatRuleId)).get();
}

export function instancesOfRule(ruleId: number): RepeatInstanceRow[] {
  return db.select().from(schema.repeatInstances).where(eq(schema.repeatInstances.ruleId, ruleId)).all();
}

function parseParams(rule: RepeatRuleRow): RepeatParams {
  try {
    return JSON.parse(rule.params) as RepeatParams;
  } catch {
    return {};
  }
}

function pendingInstance(ruleId: number, taskId: number): RepeatInstanceRow | undefined {
  return db
    .select()
    .from(schema.repeatInstances)
    .where(
      and(
        eq(schema.repeatInstances.ruleId, ruleId),
        eq(schema.repeatInstances.taskId, taskId),
        eq(schema.repeatInstances.status, "pending"),
      ),
    )
    .get();
}

/** Создаёт задачу-серию: правило + первый экземпляр + обычный push в Google. */
export function createRecurringTask(
  input: RecurringInput,
): { task: TaskRow; rule: RepeatRuleRow } | { error: string } {
  const { kind } = input;
  if (!isValidRepeatKind(kind)) return { error: `Неизвестный вид повторения: ${kind}` };
  let params: RepeatParams = { ...(input.params ?? {}) };
  if (!isValidRepeatParams(kind, params)) return { error: "Некорректные параметры правила" };

  const today = DateTime.now().setZone(config.TIMEZONE).toISODate()!;
  const first = firstDue(kind, params, input.task.dueDate ?? today);
  if (!first) return { error: "Границы серии не позволяют создать первый экземпляр" };

  // День-якорь для monthly/yearly: чтобы «31-е» не застревало на 28-м после
  // короткого месяца, день (и месяц для yearly) первого экземпляра
  // сохраняется в параметрах правила.
  const firstDT = DateTime.fromISO(first, { zone: "utc" });
  if (kind === "monthly" && params.anchorDay === undefined) {
    params = { ...params, anchorDay: firstDT.day };
  }
  if (kind === "yearly") {
    params = {
      ...params,
      anchorDay: params.anchorDay ?? firstDT.day,
      anchorMonth: params.anchorMonth ?? firstDT.month,
    };
  }

  const t = now();
  const rule = db
    .insert(schema.repeatRules)
    .values({ kind, params: JSON.stringify(params), active: 1, createdAt: t, updatedAt: t })
    .returning()
    .get();
  const task = localCreate({ ...input.task, dueDate: first, repeatRuleId: rule.id });
  db.insert(schema.repeatInstances)
    .values({
      ruleId: rule.id,
      taskId: task.id,
      dueDate: first,
      status: "pending",
      googleTaskId: task.googleTaskId,
      createdAt: t,
    })
    .run();
  return { task, rule };
}

interface RecycleOptions {
  status: "done" | "skipped";
  /** Дата фактического закрытия экземпляра (выполнения или пропуска). */
  resolvedOn: string; // YYYY-MM-DD
}

interface RecycleResult {
  nextTask?: TaskRow;
  nextDue: string | null;
}

/**
 * Закрывает текущий экземпляр и генерирует следующий. Серия всегда на один
 * экземпляр впереди: отдельного «генератора по расписанию» нет.
 */
function recycleInstance(task: TaskRow, rule: RepeatRuleRow, opts: RecycleOptions): RecycleResult {
  const params = parseParams(rule);
  const instance = pendingInstance(rule.id, task.id);
  const kind = rule.kind as RepeatKind;
  const anchorDate =
    kind === "after_completion"
      ? opts.resolvedOn
      : (instance?.movedTo ?? instance?.dueDate ?? task.dueDate ?? opts.resolvedOn);
  const generated = instancesOfRule(rule.id).length; // текущий включительно
  const next = nextDue(kind, params, anchorDate, generated);
  const t = now();

  if (instance) {
    db.update(schema.repeatInstances)
      .set({
        status: opts.status,
        completedAt: opts.status === "done" ? t : null,
        movedTo: instance.movedTo,
        googleTaskId: task.googleTaskId,
      })
      .where(eq(schema.repeatInstances.id, instance.id))
      .run();
  }

  // Серия закончилась (границы/лимит): правило гаснет, Google-задача честно
  // завершается (выполнено) или удаляется (пропущено).
  if (!next) {
    if (opts.status === "done") localComplete(task.id);
    else archiveLocal(task.id);
    db.update(schema.repeatRules)
      .set({ active: 0, updatedAt: t })
      .where(eq(schema.repeatRules.id, rule.id))
      .run();
    return { nextDue: null };
  }

  // Серия продолжается: локально — архив с историей, Google-задача
  // перезагружается тем же id под следующий экземпляр (patch, не create).
  archiveLocal(task.id, { skipQueue: true });
  if (task.googleTaskId) {
    // Освобождаем уникальный google_task_id для новой строки.
    db.update(schema.tasks).set({ googleTaskId: null }).where(eq(schema.tasks.id, task.id)).run();
  }
  const nextTask = db
    .insert(schema.tasks)
    .values({
      googleTaskId: task.googleTaskId ?? null,
      listId: task.listId,
      title: task.title,
      notes: task.notes,
      status: "needsAction",
      dueDate: next,
      hasTime: task.hasTime,
      reminderAt: task.reminderAt,
      timezone: task.timezone,
      durationMin: task.durationMin,
      priority: task.priority,
      categoryIds: task.categoryIds,
      labels: task.labels,
      repeatRuleId: rule.id,
      source: task.source,
      dirty: 1,
      updatedAt: t,
    })
    .returning()
    .get();
  if (nextTask.googleTaskId) {
    enqueueTaskOp({
      op: "update",
      localId: nextTask.id,
      googleTaskId: nextTask.googleTaskId,
      idempotencyKey: `task:${nextTask.id}:recycle:${t}`,
    });
  } else {
    enqueueTaskOp({ op: "create", localId: nextTask.id, idempotencyKey: `task:${nextTask.id}:create` });
  }
  db.insert(schema.repeatInstances)
    .values({
      ruleId: rule.id,
      taskId: nextTask.id,
      dueDate: next,
      status: "pending",
      googleTaskId: nextTask.googleTaskId,
      createdAt: t,
    })
    .run();
  return { nextTask, nextDue: next };
}

function localToday(): string {
  return DateTime.now().setZone(config.TIMEZONE).toISODate()!;
}

export interface CompletionOutcome {
  done: boolean;
  nextDue: string | null;
  nextTaskId?: number;
  message: string;
}

/** «✅ Выполнено»: обычная задача или текущий экземпляр серии. */
export function completeTaskById(taskId: number, completionDate = localToday()): CompletionOutcome | { error: string } {
  const task = getTaskById(taskId);
  if (!task || task.deletedAt) return { error: "Нет такой задачи" };
  const rule = task.repeatRuleId ? getRuleByTask(taskId) : undefined;
  if (!rule || !rule.active) {
    const res = localComplete(taskId);
    if ("error" in res) return { error: res.error };
    return { done: true, nextDue: null, message: "" };
  }
  const r = recycleInstance(task, rule, { status: "done", resolvedOn: completionDate });
  return {
    done: true,
    nextDue: r.nextDue,
    nextTaskId: r.nextTask?.id,
    message: r.nextDue ? `следующий экземпляр: ${r.nextDue}` : "серия завершена",
  };
}

/** «Пропуск»: экземпляр не выполнен, следующий создаётся от прежней даты. */
export function skipTaskById(taskId: number, skipDate = localToday()): CompletionOutcome | { error: string } {
  const task = getTaskById(taskId);
  if (!task || task.deletedAt) return { error: "Нет такой задачи" };
  const rule = task.repeatRuleId ? getRuleByTask(taskId) : undefined;
  if (!rule || !rule.active) {
    archiveLocal(taskId);
    return { done: true, nextDue: null, message: "" };
  }
  const r = recycleInstance(task, rule, { status: "skipped", resolvedOn: skipDate });
  return {
    done: true,
    nextDue: r.nextDue,
    nextTaskId: r.nextTask?.id,
    message: r.nextDue ? `следующий экземпляр: ${r.nextDue}` : "серия завершена",
  };
}

/** «📅 Перенести»: сдвигает текущий экземпляр (обычный или серийный) на дату. */
export function moveTaskById(taskId: number, newDate: string): TaskRow | { error: string } {
  const task = getTaskById(taskId);
  if (!task || task.deletedAt) return { error: "Нет такой задачи" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newDate)) return { error: "Дата должна быть YYYY-MM-DD" };
  const rule = task.repeatRuleId ? getRuleByTask(taskId) : undefined;

  const res = localUpdate(taskId, { dueDate: newDate });
  if ("error" in res) return res;

  if (rule && rule.active) {
    const instance = pendingInstance(rule.id, taskId);
    if (instance) {
      // История переносов: старая строка помечается moved, создаётся новая
      // pending с той же задачей — счётчик экземпляров честный.
      db.update(schema.repeatInstances)
        .set({ status: "moved", movedTo: newDate, googleTaskId: task.googleTaskId })
        .where(eq(schema.repeatInstances.id, instance.id))
        .run();
      db.insert(schema.repeatInstances)
        .values({
          ruleId: rule.id,
          taskId,
          dueDate: newDate,
          status: "pending",
          googleTaskId: task.googleTaskId,
          createdAt: now(),
        })
        .run();
    }
  }
  return res;
}

/** Изменение правила серии: действует на все БУДУЩИЕ экземпляры. */
export function changeRecurringRule(
  taskId: number,
  patch: { kind?: RepeatKind; params?: RepeatParams },
): RepeatRuleRow | { error: string } {
  const rule = getRuleByTask(taskId);
  if (!rule) return { error: "Задача не является повторяющейся" };
  const kind = patch.kind ?? (rule.kind as RepeatKind);
  if (!isValidRepeatKind(kind)) return { error: `Неизвестный вид повторения: ${kind}` };
  const params: RepeatParams = { ...parseParams(rule), ...(patch.params ?? {}) };
  if (!isValidRepeatParams(kind, params)) return { error: "Некорректные параметры правила" };
  db.update(schema.repeatRules)
    .set({ kind, params: JSON.stringify(params), updatedAt: now() })
    .where(eq(schema.repeatRules.id, rule.id))
    .run();
  return getRuleByTask(taskId)!;
}

/** Данные для кнопки «ℹ️ Подробнее»: задача + правило + история серии. */
export function describeTaskInfo(taskId: number, locale = "es"):
  | {
      task: TaskRow;
      rule?: { kind: RepeatKind; description: string; active: boolean };
      instanceCount: number;
      history: { dueDate: string | null; status: string; completedAt: string | null }[];
    }
  | { error: string } {
  const task = getTaskById(taskId);
  if (!task) return { error: "Нет такой задачи" };
  const rule = getRuleByTask(taskId);
  let ruleInfo: { kind: RepeatKind; description: string; active: boolean } | undefined;
  let instanceCount = 0;
  let history: { dueDate: string | null; status: string; completedAt: string | null }[] = [];
  if (rule) {
    ruleInfo = {
      kind: rule.kind as RepeatKind,
      description: describeRepeat(rule.kind as RepeatKind, parseParams(rule), locale),
      active: rule.active === 1,
    };
    const rows = instancesOfRule(rule.id);
    instanceCount = rows.length;
    history = rows
      .sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? ""))
      .slice(-5)
      .map((r) => ({ dueDate: r.dueDate, status: r.status, completedAt: r.completedAt }));
  }
  return { task, rule: ruleInfo, instanceCount, history };
}
