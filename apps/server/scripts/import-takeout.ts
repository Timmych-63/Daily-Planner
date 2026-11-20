#!/usr/bin/env tsx
// CLI-импорт Google Takeout (кнопка в боте появится на этапе 6; модуль
// src/takeout/import.ts общий). Запуск из apps/server:
//
//   pnpm --filter @reorganizo/server exec tsx scripts/import-takeout.ts <файл.zip>          # предпросмотр
//   pnpm --filter @reorganizo/server exec tsx scripts/import-takeout.ts <файл.zip> --apply  # применить
//
// База — DATABASE_PATH или ./data/reorganizo.db. Из архива читается только
// Tasks.json (папка «Задачи»/«Tasks»), остальное игнорируется. Дубликаты
// распознаются по google_task_id и по (список, название, дата).
import { readFileSync } from "node:fs";
import { parseTakeoutZip, buildImportPreview, applyImport } from "../src/takeout/import.js";

const zipPath = process.argv[2];
const apply = process.argv.includes("--apply");

if (!zipPath) {
  console.error("Использование: tsx scripts/import-takeout.ts <takeout.zip> [--apply]");
  process.exit(1);
}

let zip: Uint8Array;
try {
  zip = new Uint8Array(readFileSync(zipPath));
} catch (err) {
  console.error(`Не удалось прочитать архив: ${(err as Error).message}`);
  process.exit(1);
}

const exp = parseTakeoutZip(zip);
const totalTasks = exp.lists.reduce((n, l) => n + l.tasks.length, 0);
if (totalTasks === 0) {
  console.error("В архиве не найдено ни одной задачи (ожидался Takeout/Задачи/Tasks.json).");
  process.exit(1);
}

const preview = buildImportPreview(exp);
console.log("Предпросмотр импорта Google Takeout:");
for (const list of preview.lists) {
  console.log(
    `  • «${list.title}»: задач ${list.total}, дубликатов ${list.duplicates}, будет импортировано ${list.toImport}`,
  );
}
console.log(
  `Итого: задач ${preview.totalTasks}, дубликатов ${preview.totalDuplicates}, новых ${preview.totalNew}`,
);

if (!apply) {
  console.log("\nЭто пробный прогон. Добавьте --apply, чтобы импортировать новые задачи.");
  process.exit(0);
}

const res = applyImport(exp);
console.log(`\nИмпортировано: ${res.inserted}. Пропущено дубликатов: ${res.skippedDuplicates}.`);
console.log("Задачи локальные: в Google ничего не отправлено; синхронизация Google не пострадала.");
