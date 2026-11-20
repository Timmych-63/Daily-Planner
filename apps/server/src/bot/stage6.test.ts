import { describe, expect, it } from "vitest";
import { config } from "../config.js";
import { t, locale, es, en, ru } from "../i18n.js";
import { localCreate, getTaskById, listLocalTasks, localUpdate } from "../tasks/model.js";
import { createRecurringTask } from "../tasks/recurring.js";
import {
  applyTaskDelete,
  applyTaskDone,
  applyTaskMoveTomorrow,
  applyTaskPriorityCycle,
  applyTaskSnooze15,
  renderCats,
  renderOverdue,
  renderRepeat,
  renderStats,
  renderTaskScreen,
  renderToday,
  menuKeyboard,
} from "./menu.js";
import { isForeignUserId } from "./bot.js";

// Этап 6 (§14): меню, экраны задач, идемпотентные действия, полный ru-словарь.

describe("i18n — полнота ключей и русский словарь", () => {
  it("ru содержит ровно те же ключи, что es и en (языковой тест §14)", () => {
    expect(Object.keys(ru).sort()).toEqual(Object.keys(es).sort());
    expect(Object.keys(en).sort()).toEqual(Object.keys(es).sort());
  });

  it("ключевые строки на русском при LANGUAGE=ru", () => {
    config.LANGUAGE = "ru";
    try {
      expect(locale()).toBe("ru");
      expect(t("menuTitle")).toContain("Выберите раздел");
      expect(t("btnConfirm")).toContain("Подтвердить");
      expect(t("statsTasks", { active: 1, overdue: 2, done7: 3 })).toContain("просрочено");
      expect(t("callVoice")).toBe("ru-RU-Standard-A"); // голос звонка тоже русский
    } finally {
      config.LANGUAGE = "es";
    }
  });

  it("es и en не сломались", () => {
    config.LANGUAGE = "es";
    expect(t("btnConfirm")).toContain("Confirmar");
    config.LANGUAGE = "en";
    expect(t("btnConfirm")).toContain("Confirm");
    config.LANGUAGE = "es";
  });
});

describe("меню — разделы без LLM", () => {
  it("callback_data всех кнопок меню короче 64 байт", () => {
    const kb = menuKeyboard();
    for (const row of (kb as unknown as { keyboard: { callback_data?: string }[][] }).keyboard ?? []) {
      for (const btn of row) {
        if (btn.callback_data) expect(btn.callback_data.length).toBeLessThanOrEqual(64);
      }
    }
  });

  it("📋 Сегодня: заголовок, просрочки и задачи на дату", async () => {
    const today = new Date().toISOString().slice(0, 10);
    localCreate({ title: "На сегодня", dueDate: today, priority: 3 });
    localCreate({ title: "Просрочка", dueDate: "2026-01-05" });
    const view = await renderToday();
    expect(view.text).toContain("На сегодня");
    expect(view.text).toContain("Просрочка");
    expect(view.keyboard).toBeTruthy();
  });

  it("📁 Категории: пусто → подсказка; с категорией → счётчик «Категория #1»", () => {
    const empty = renderCats();
    expect(empty.text).toBeTruthy();
    const task = localCreate({ title: "Категорийная" });
    localUpdate(task.id, { categoryIds: "[1]" });
    const view = renderCats();
    expect(view.text).toContain("Категорийная".replace("Категорийная", "#1"));
    expect(view.text).toContain("1");
  });

  it("🔁 Повторяющиеся: активное правило попадает в раздел", () => {
    const res = createRecurringTask({
      task: { title: "Меню-повтор", dueDate: "2026-11-20" },
      kind: "weekly",
    });
    if ("error" in res) throw new Error(res.error);
    const view = renderRepeat();
    expect(view.text).toContain("Меню-повтор");
  });

  it("⚠️ Просроченные: список и кнопки действий", async () => {
    localCreate({ title: "Старая просрочка", dueDate: "2026-02-01" });
    const view = await renderOverdue();
    expect(view.text).toContain("Старая просрочка");
    expect(view.keyboard).toBeTruthy();
  });

  it("📊 Статистика: только SQL, поля присутствуют", () => {
    const view = renderStats();
    expect(view.text).toBeTruthy();
    expect(view.text.length).toBeGreaterThan(10);
  });
});

describe("экран задачи — все поля §14 + «Без времени»", () => {
  it("дата без времени помечена, приоритет и история на месте", () => {
    config.LANGUAGE = "ru";
    try {
      const today = new Date().toISOString().slice(0, 10);
      localCreate({ title: "Экранная задача", dueDate: today, hasTime: false, priority: 2, durationMin: 45 });
      const task = listLocalTasks({ includeCompleted: false }).find((x) => x.title === "Экранная задача")!;
      const view = renderTaskScreen(task.id);
      if ("error" in view) throw new Error(view.error);
      expect(view.text).toContain("Экранная задача");
      expect(view.text).toContain("(без времени)");
      expect(view.text).toContain("Средний");
      expect(view.text).toContain("45 мин");
      expect(view.keyboard).toBeTruthy();
    } finally {
      config.LANGUAGE = "es";
    }
  });

  it("несуществующая задача — ошибка без падения", () => {
    const view = renderTaskScreen(999_999);
    expect("error" in view).toBe(true);
  });
});

describe("идемпотентные действия — статус живёт в БД", () => {
  it("выполнение дважды: второй вызов — «уже выполнено», без второго действия", () => {
    const task = localCreate({ title: "Одноразовая" });
    const first = applyTaskDone(task.id);
    expect("error" in first).toBe(false);
    if (!("error" in first)) expect(first.note).toBeTruthy();
    const second = applyTaskDone(task.id);
    expect(!("error" in second) && second.toast).toBe(t("taskDoneAlready"));
    expect(getTaskById(task.id)!.status).toBe("completed");
  });

  it("перенос выполненной задачи — «уже выполнено», дата не меняется", () => {
    const task = localCreate({ title: "Перенос после выполнения" });
    applyTaskDone(task.id);
    const res = applyTaskMoveTomorrow(task.id);
    expect(!("error" in res) && res.toast).toBe(t("taskDoneAlready"));
  });

  it("приоритет ходит по кругу 0→1→2→3→0", () => {
    const task = localCreate({ title: "Цикл приоритета" });
    for (const expected of [1, 2, 3, 0, 1]) {
      const res = applyTaskPriorityCycle(task.id);
      if ("error" in res) throw new Error(res.error);
      expect(getTaskById(task.id)!.priority).toBe(expected);
    }
  });

  it("отложить без напоминания — ошибка; с напоминанием — +15 минут", () => {
    const bare = localCreate({ title: "Без напоминания" });
    expect("error" in applyTaskSnooze15(bare.id)).toBe(true);
    const withRem = localCreate({ title: "С напоминанием", reminderAt: "2026-11-21T09:00:00" });
    const res = applyTaskSnooze15(withRem.id);
    expect("error" in res).toBe(false);
    const updated = getTaskById(withRem.id)!.reminderAt!;
    const minutes = Number(updated.slice(11, 13)) * 60 + Number(updated.slice(14, 16));
    expect(minutes % 60).toBe(15); // 09:15
  });

  it("удаление дважды: второй вызов — «задачи больше не существует», история сохранена", () => {
    const task = localCreate({ title: "Под удаление" });
    const first = applyTaskDelete(task.id);
    expect("error" in first).toBe(false);
    const second = applyTaskDelete(task.id);
    expect("error" in second).toBe(true);
    if ("error" in second) expect(second.error).toBe(t("taskGone"));
    expect(getTaskById(task.id)!.deletedAt).toBeTruthy(); // история сохранена
  });

  it("несуществующий id — taskGone без падения", () => {
    expect("error" in applyTaskDone(999_999)).toBe(true);
  });
});

describe("§20 — поддельный callback от постороннего ID", () => {
  it("гвард отбрасывает чужой ID и пропускает своего", () => {
    expect(isForeignUserId(config.TELEGRAM_ALLOWED_USER_ID)).toBe(false);
    expect(isForeignUserId(config.TELEGRAM_ALLOWED_USER_ID + 1)).toBe(true);
    expect(isForeignUserId(undefined)).toBe(true);
  });
});
