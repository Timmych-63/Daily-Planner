import { config } from "./config.js";

/**
 * Every user-facing string of the bot lives here. Developer-facing logs stay in
 * English inline; only what the user reads on Telegram (or the OAuth pages)
 * goes through `t()`.
 *
 * Spanish is the default and is kept word for word identical to the original
 * hard-coded strings.
 */

export const es = {
  startNeedsGoogle:
    "¡Hola! Soy Daily Planner 🗓\n\nPara empezar necesito acceso a tu Google Calendar y Google Tasks. Entra aquí y acepta:\n{url}\n\nCuando termines, mándame tu horario o lo que necesites.",
  startReady:
    "¡Hola! Soy Daily Planner 🗓 Cuéntame qué necesitas: crear tu horario, agendar algo, un recordatorio, una nota o un to-do.",
  webPanel: "Tu panel (solo lectura): {url}",
  historyReset: "Memoria de conversación borrada. Empezamos de cero 🙂",
  needsGoogle: "Primero conecta tu Google aquí: {url} — después seguimos.",
  agentError: "Algo falló procesando eso 😞\n{message}",

  btnConfirm: "✅ Confirmar",
  btnCancel: "❌ Cancelar",
  btnSeen: "✅ Visto",
  toastExecuting: "Ejecutando...",
  toastCancelled: "Cancelado",
  toastAcked: "Confirmado 👍",
  markCancelled: "❌ Cancelado.",
  markSeen: "✅ Visto.",

  agentDone: "Listo.",
  agentTooManySteps:
    "Me quedé sin pasos para completar eso (demasiadas operaciones seguidas). Prueba dividir el pedido.",
  pendingGone: "Esta acción ya no está pendiente.",
  nothingPending:
    "No tengo ninguna propuesta pendiente ahora mismo. Dime qué necesitas y te la preparo 👍",
  cardNotShown:
    "No pude mostrarte la tarjeta de confirmación, así que cancelé la propuesta para no dejarla a medias. Pídemelo otra vez, por favor 🙏",
  noCardPending:
    "⚠️ Aviso automático: en este turno no quedó ninguna propuesta pendiente, así que no hay tarjeta ni botón que confirmar. Si querías que lo agendara, pídemelo de nuevo.",
  batchConflict: "⚠️ {label}: no se creó, hay conflicto de horario.",

  // Confirmation card
  planHeader: "📋 Esto es lo que voy a hacer ({count}). Todavía NO toqué nada.",
  planDateFormat: "cccc d 'de' LLLL",
  planNoDate: "Sin fecha",
  planRepeats: "(se repite)",
  planWholeSeries: "(la serie repetida completa)",
  planUntitled: "(sin título)",
  planVerbCreate: "Crear",
  planVerbUpdate: "Mover/editar",
  planVerbDelete: "Borrar",
  planVerbRemind: "Recordar",
  planVerbTask: "To-do",
  planVerbComplete: "Completar",
  planFooter: "Toca ✅ Confirmar para aplicarlo, o ❌ Cancelar. Hasta que confirmes, tu calendario queda igual.",
  planSuperseded: "♻️ Reemplazado por una propuesta más nueva.",
  planExpired: "⌛ Esta propuesta venció (tiene más de {hours} h). Pídemela de nuevo y la recalculo.",
  planBlocked:
    "❗ No puedo aplicar esto: hay acciones marcadas con ❗ que ya no son válidas. Escríbeme de nuevo y lo recalculo con el calendario actual.",

  // Result block appended to the card after confirming
  resultsHeader: "Resultado:",
  resultsSummary: "{done} aplicadas · {skipped} omitidas · {failed} con error",
  outcome_created: "creado",
  outcome_updated: "actualizado",
  outcome_deleted: "borrado",
  outcome_skipped_duplicate: "ya existía, no lo dupliqué",
  outcome_gone: "ya no existía, no hice nada",
  outcome_conflict: "no se creó, choca con otro evento",
  outcome_failed: "error",

  // Plan validation
  issueNoId: "falta el id del evento",
  issueGone: "ese evento ya no existe en tu calendario",
  issueTitleMismatch: 'en el calendario ese evento se llama "{title}"',
  issueBadTime: "la fecha u hora no es válida",
  issueEndBeforeStart: "termina antes de empezar",
  issueRepeatedInPlan: "repetido: es lo mismo que la acción #{n}",
  issueSelfOverlap: "se pisa con la acción #{n} de este mismo plan",
  issueAlreadyExists: "ya existe idéntico en tu calendario — lo voy a omitir",
  issueOverlap: "se solapa con {title} ({time}){more}",
  issueCheckFailed: "no pude verificarlo contra el calendario ({message})",

  // Duplicate cleanup
  dupNone: "✨ No encontré eventos duplicados en los próximos {days} días.",
  dupFound:
    "🧹 Encontré {groups} evento(s) repetido(s) en los próximos {days} días. Te propongo dejar una sola copia de cada uno.",
  dupScanning: "Revisando tu calendario...",

  // Diagnostics
  diagRunning: "Probando {provider}...",
  diagOk: "✅ {llm} responde\nModelo: {model}\nProveedor: {provider}\nLatencia: {latency} ms{cost}",
  diagCost: "\nCosto de la prueba: ${cost}",
  diagFail: "❌ {llm} falló\nModelo: {model}\n{error}",
  diagRouting: "Ruteo: {routing}",
  diagStrongOff: "Refuerzo: sin configurar (todo lo resuelve el modelo base)",
  diagStrongOk: "Refuerzo: {model} ✅ ({latency} ms) — solo entra cuando el base falla",
  diagStrongFail: "Refuerzo: {model} ❌ {error}",

  reminder: "🔔 Recordatorio: {message}",
  reminderUrgentAttempt:
    '🚨 Recordatorio urgente ({time}): {message}\n\nToca "Visto" o a las {time} te llamo.',
  reminderCalled:
    "📞 Son las {time} y no confirmaste, te estoy llamando por Telegram: {message}",
  reminderNotCalled:
    "🚨 Son las {time} y no confirmaste (no hay llamada configurada): {message}",
  callPrefix: "Recordatorio: {message}",
  callVoice: "es-ES-Standard-A",

  briefingHeader: "☀️ Buen día — {date}",
  briefingDateFormat: "cccc d 'de' LLLL",
  briefingToday: "📅 Hoy:",
  briefingNothing: "  Nada agendado.",
  briefingTasks: "✅ To-dos pendientes:",
  briefingReminders: "🔔 Recordatorios de hoy:",

  oauthMissingCode: "Falta el parámetro code",
  oauthSuccess: "✅ Google Calendar y Tasks conectados. Ya puedes volver a Telegram.",
  oauthError: "Error conectando Google: {message}",
  oauthBadState:
    "Este enlace de Google venció o no lo inició este servidor. Volvé a tocar «Conectar Google».",
  oauthDenied: "Google no dio acceso ({error}). Si cancelaste, podés volver a intentarlo.",
  setupLinked: "✅ Listo, {name}: esta cuenta quedó vinculada a Daily Planner. Volvé a la web para seguir.",
  setupLinkExpired: "Este enlace de vinculación venció. Generá uno nuevo desde la web.",
  setupTelegramInvalid: "Telegram rechazó el token. Copialo de nuevo desde @BotFather.",
  setupTelegramNoToken: "Primero guardá el token del bot.",
  setupTelegramBusy:
    "Otro programa está leyendo los mensajes de este bot (¿otra copia de Daily Planner corriendo?).",
  setupGoogleNotConnected: "Google todavía no está conectado.",

  syncRunning: "Sincronizando tareas con Google...",
  syncDone:
    "✅ Sync listo: {lists} listas, {pulled} tareas leídas, +{created} nuevas, {archived} archivadas. Cola pendiente: {pending}.",
  syncFail:
    "❌ Google no respondió: {error}\nTus cambios locales están guardados y se enviarán cuando vuelva la conexión.",

  // Stage 4: task notification buttons and reliable notifications
  btnTaskDone: "✅ Hecho",
  btnTaskSnooze: "⏰ +15 min",
  btnTaskMove: "📅 Mover",
  btnTaskInfo: "ℹ️ Detalles",
  ntaskDone: "✅ Hecho.",
  ntaskDoneNext: "✅ Hecho. Siguiente: {date}",
  ntaskMoved: "📅 Movido al {date}.",
  ntaskMoveFail: "❌ {message}",
  ntaskSnoozed: "⏰ Te recuerdo a las {time}.",
  ntaskInfo:
    "ℹ️ {title}\n{due}{priority}{reminder}{rule}{history}",
  infoNoDue: "Sin fecha",
  infoDue: "Fecha: {date}\n",
  infoPriority: "Prioridad: {level}\n",
  infoReminder: "Recordatorio: {time}\n",
  infoRule: "Repetición: {rule} ({state})\n",
  infoRuleActive: "activa",
  infoRuleEnded: "terminada",
  infoHistory: "Instancias generadas: {count}",
  noTimeMark: " (sin fecha)",
  overdueLine: "⏰ Vencida: {title} (era el {date})",
  syncErrorNotify:
    "⚠️ No pude enviar {count} cambios a Google ({sample}). Lo reintento automáticamente.",

  eveningHeader: "🌙 Resumen de mañana — {date}",
  eveningTomorrow: "📅 Mañana:",
  eveningNothing: "  Nada agendado.",
  eveningTasks: "✅ Pendientes (mañana y sin fecha):",

  weeklyHeader: "📊 Semana {from} — {to}",
  weeklyDone: "Tareas completadas: {count}",
  weeklyHours: "Horas en eventos: {hours}",

  briefingNoTime: "🫥 Sin fecha (para hacer cuando pueda):",
  prioLow: "Baja",
  prioMedium: "Media",
  prioHigh: "Alta",

  diagUsage: "IA hoy: {calls} pedido(s), {errors} error(es), {tokens} tokens.",
  setupLlmNoKey: "Primero guardá la API key de {provider}.",

  // Stage 6: Telegram menu, task screens and no-LLM actions
  menuTitle: "¿Qué hacemos? Elegí una sección:",
  menuToday: "📋 Hoy",
  menuWeek: "📅 Semana",
  menuCats: "📁 Categorías",
  menuAdd: "➕ Agregar",
  menuRepeat: "🔁 Repetidos",
  menuOverdue: "⚠️ Vencidas",
  menuAi: "🤖 Asistente IA",
  menuStats: "📊 Estadísticas",
  menuSettings: "⚙️ Ajustes",
  menuHint: "Podés escribir libremente en cualquier momento: sigo procesando mensajes como siempre.",
  cmdMenu: "Menú principal",
  cmdPlan: "Plan del día",
  cmdSync: "Sincronizar tareas con Google",
  cmdDiag: "Diagnóstico del asistente IA",
  cmdDup: "Buscar eventos duplicados",
  cmdWeb: "Panel web",
  todayHeader: "📋 Hoy — {date}",
  todayEmpty: "Nada pendiente para hoy 🎉",
  weekHeader: "📅 Semana {from} — {to}",
  weekEmpty: "Semana vacía.",
  catsHeader: "📁 Categorías de las tareas:",
  catsEmpty: "Todavía no hay categorías asignadas.",
  catsUnnamed: "Categoría #{id}",
  catsNote: "Los nombres y la fusión de categorías se proponen por IA y se confirman a mano.",
  repeatHeader: "🔁 Tareas repetidas:",
  repeatEmpty: "No hay tareas repetidas.",
  overdueHeader: "⚠️ Vencidas:",
  overdueEmpty: "Nada vencido 👍",
  addHint:
    "Escribime qué querés agregar, por ejemplo: «comprar pan mañana», «clase de matemática el martes 10:00», «recordame llamar a mamá el viernes a las 19». Yo armo la propuesta y me confirmás con el botón.",
  aiHintOn: "🤖 Asistente activo: {provider}, modelo {model}.\n{usage}\nEscribí lo que necesitás en palabras libres.",
  aiHintOff: "🤖 El asistente IA está apagado en los ajustes. Los botones y recordatorios siguen funcionando.",
  statsHeader: "📊 Estadísticas:",
  statsTasks: "✅ Tareas: {active} activas, {overdue} vencidas, {done7} completadas en 7 días.",
  statsReminders: "🔔 Recordatorios activos: {count}.",
  settingsHeader: "⚙️ Ajustes actuales:",
  settingsLang: "Idioma: {lang}",
  settingsProvider: "IA: {provider} ({model})",
  settingsWeb: "Panel web: {url}",
  taskBtnDelete: "🗑 Borrar",
  taskBtnPriority: "🏷 Prioridad",
  taskBtnOpen: "ℹ️ Detalles",
  taskDeleteConfirm: "¿Seguro que querés borrar «{title}»? El historial se conserva.",
  taskDeleted: "🗑 Borrada (el historial se conserva).",
  taskDoneAlready: "Ya estaba completada.",
  taskGone: "La tarea ya no existe.",
  taskPrioritySet: "🏷 Prioridad: {level}.",
  taskDue: "Vence: {date} {time}",
  taskNoTime: "(sin hora)",
  taskCategory: "Categoría: {name}",
  taskDuration: "Duración: {min} min",
  taskNotes: "Notas: {notes}",
} as const;

export type MessageKey = keyof typeof es;

export const en: Record<MessageKey, string> = {
  startNeedsGoogle:
    "Hi! I'm Daily Planner 🗓\n\nTo get started I need access to your Google Calendar and Google Tasks. Open this and approve:\n{url}\n\nOnce you're done, send me your schedule or whatever you need.",
  startReady:
    "Hi! I'm Daily Planner 🗓 Tell me what you need: build your schedule, book something, a reminder, a note or a to-do.",
  webPanel: "Your dashboard (read-only): {url}",
  historyReset: "Conversation memory wiped. Starting from scratch 🙂",
  needsGoogle: "First connect your Google here: {url} — then we can continue.",
  agentError: "Something went wrong with that 😞\n{message}",

  btnConfirm: "✅ Confirm",
  btnCancel: "❌ Cancel",
  btnSeen: "✅ Got it",
  toastExecuting: "Running...",
  toastCancelled: "Cancelled",
  toastAcked: "Confirmed 👍",
  markCancelled: "❌ Cancelled.",
  markSeen: "✅ Got it.",

  agentDone: "Done.",
  agentTooManySteps:
    "I ran out of steps to finish that (too many operations in a row). Try splitting the request.",
  pendingGone: "This action is no longer pending.",
  nothingPending: "Nothing is waiting for confirmation right now. Tell me what you need and I'll set it up 👍",
  cardNotShown:
    "I couldn't show you the confirmation card, so I cancelled the proposal rather than leave it half done. Please ask me again 🙏",
  noCardPending:
    "⚠️ Automatic notice: nothing was left pending this turn, so there is no card and no button to confirm. If you wanted it scheduled, ask me again.",
  batchConflict: "⚠️ {label}: not created, there's a scheduling conflict.",

  planHeader: "📋 Here's what I'm about to do ({count}). Nothing has changed yet.",
  planDateFormat: "cccc d LLLL",
  planNoDate: "No date",
  planRepeats: "(repeats)",
  planWholeSeries: "(the whole repeating series)",
  planUntitled: "(untitled)",
  planVerbCreate: "Create",
  planVerbUpdate: "Move/edit",
  planVerbDelete: "Delete",
  planVerbRemind: "Remind",
  planVerbTask: "To-do",
  planVerbComplete: "Complete",
  planFooter: "Tap ✅ Confirm to apply it, or ❌ Cancel. Until you confirm, your calendar stays as it is.",
  planSuperseded: "♻️ Replaced by a newer proposal.",
  planExpired: "⌛ This proposal expired (older than {hours} h). Ask me again and I'll recompute it.",
  planBlocked:
    "❗ I can't apply this: some actions marked ❗ are no longer valid. Message me again and I'll recompute it against your current calendar.",

  resultsHeader: "Result:",
  resultsSummary: "{done} applied · {skipped} skipped · {failed} failed",
  outcome_created: "created",
  outcome_updated: "updated",
  outcome_deleted: "deleted",
  outcome_skipped_duplicate: "already existed, not duplicated",
  outcome_gone: "no longer existed, nothing done",
  outcome_conflict: "not created, it clashes with another event",
  outcome_failed: "error",

  issueNoId: "the event id is missing",
  issueGone: "that event no longer exists in your calendar",
  issueTitleMismatch: 'in your calendar that event is called "{title}"',
  issueBadTime: "the date or time is not valid",
  issueEndBeforeStart: "it ends before it starts",
  issueRepeatedInPlan: "repeated: same as action #{n}",
  issueSelfOverlap: "clashes with action #{n} of this same plan",
  issueAlreadyExists: "an identical one already exists in your calendar — I'll skip it",
  issueOverlap: "overlaps {title} ({time}){more}",
  issueCheckFailed: "I couldn't verify it against the calendar ({message})",

  dupNone: "✨ No duplicated events in the next {days} days.",
  dupFound:
    "🧹 I found {groups} repeated event(s) in the next {days} days. Here's a cleanup that leaves one copy of each.",
  dupScanning: "Scanning your calendar...",

  diagRunning: "Testing {provider}...",
  diagOk: "✅ {llm} is responding\nModel: {model}\nProvider: {provider}\nLatency: {latency} ms{cost}",
  diagCost: "\nCost of this test: ${cost}",
  diagFail: "❌ {llm} failed\nModel: {model}\n{error}",
  diagRouting: "Routing: {routing}",
  diagStrongOff: "Backup model: not configured (the base model handles everything)",
  diagStrongOk: "Backup model: {model} ✅ ({latency} ms) — it only steps in when the base one fails",
  diagStrongFail: "Backup model: {model} ❌ {error}",

  reminder: "🔔 Reminder: {message}",
  reminderUrgentAttempt:
    '🚨 Urgent reminder ({time}): {message}\n\nTap "Got it" or I\'ll call you at {time}.',
  reminderCalled:
    "📞 It's {time} and you haven't confirmed, I'm calling you on Telegram: {message}",
  reminderNotCalled:
    "🚨 It's {time} and you haven't confirmed (no call configured): {message}",
  callPrefix: "Reminder: {message}",
  callVoice: "en-US-Standard-C",

  briefingHeader: "☀️ Good morning — {date}",
  briefingDateFormat: "cccc d LLLL",
  briefingToday: "📅 Today:",
  briefingNothing: "  Nothing scheduled.",
  briefingTasks: "✅ Pending to-dos:",
  briefingReminders: "🔔 Today's reminders:",

  oauthMissingCode: "Missing the code parameter",
  oauthSuccess: "✅ Google Calendar and Tasks connected. You can go back to Telegram.",
  oauthError: "Error connecting Google: {message}",
  oauthBadState:
    "This Google link expired or was not started by this server. Tap “Connect Google” again.",
  oauthDenied: "Google did not grant access ({error}). If you cancelled, you can try again.",
  setupLinked: "✅ Done, {name}: this account is now linked to Daily Planner. Go back to the web page to continue.",
  setupLinkExpired: "This linking link expired. Create a new one from the web page.",
  setupTelegramInvalid: "Telegram rejected the token. Copy it again from @BotFather.",
  setupTelegramNoToken: "Save the bot token first.",
  setupTelegramBusy:
    "Another program is reading this bot's messages (another copy of Daily Planner running?).",
  setupGoogleNotConnected: "Google is not connected yet.",
  setupLlmNoKey: "Save the {provider} API key first.",

  syncRunning: "Syncing tasks with Google...",
  syncDone:
    "✅ Sync done: {lists} lists, {pulled} tasks read, +{created} new, {archived} archived. Queue pending: {pending}.",
  syncFail:
    "❌ Google did not respond: {error}\nYour local changes are saved and will be sent when the connection is back.",

  // Stage 4: task notification buttons and reliable notifications
  btnTaskDone: "✅ Done",
  btnTaskSnooze: "⏰ +15 min",
  btnTaskMove: "📅 Move",
  btnTaskInfo: "ℹ️ Details",
  ntaskDone: "✅ Done.",
  ntaskDoneNext: "✅ Done. Next: {date}",
  ntaskMoved: "📅 Moved to {date}.",
  ntaskMoveFail: "❌ {message}",
  ntaskSnoozed: "⏰ I'll remind you at {time}.",
  ntaskInfo:
    "ℹ️ {title}\n{due}{priority}{reminder}{rule}{history}",
  infoNoDue: "No date",
  infoDue: "Due: {date}\n",
  infoPriority: "Priority: {level}\n",
  infoReminder: "Reminder: {time}\n",
  infoRule: "Repeat: {rule} ({state})\n",
  infoRuleActive: "active",
  infoRuleEnded: "ended",
  infoHistory: "Instances generated: {count}",
  noTimeMark: " (no date)",
  overdueLine: "⏰ Overdue: {title} (was {date})",
  syncErrorNotify:
    "⚠️ Could not push {count} changes to Google ({sample}). I'll retry automatically.",

  eveningHeader: "🌙 Tomorrow's summary — {date}",
  eveningTomorrow: "📅 Tomorrow:",
  eveningNothing: "  Nothing scheduled.",
  eveningTasks: "✅ Open (tomorrow and dateless):",

  weeklyHeader: "📊 Week {from} — {to}",
  weeklyDone: "Tasks completed: {count}",
  weeklyHours: "Event hours: {hours}",

  briefingNoTime: "🫥 Dateless (do whenever):",
  prioLow: "Low",
  prioMedium: "Medium",
  prioHigh: "High",

  diagUsage: "AI today: {calls} request(s), {errors} error(s), {tokens} tokens.",

  // Stage 6: Telegram menu, task screens and no-LLM actions
  menuTitle: "What shall we do? Pick a section:",
  menuToday: "📋 Today",
  menuWeek: "📅 Week",
  menuCats: "📁 Categories",
  menuAdd: "➕ Add",
  menuRepeat: "🔁 Repeating",
  menuOverdue: "⚠️ Overdue",
  menuAi: "🤖 AI assistant",
  menuStats: "📊 Stats",
  menuSettings: "⚙️ Settings",
  menuHint: "You can also just write freely at any time: messages keep working as always.",
  cmdMenu: "Main menu",
  cmdPlan: "Day plan",
  cmdSync: "Sync tasks with Google",
  cmdDiag: "AI assistant diagnostics",
  cmdDup: "Find duplicate events",
  cmdWeb: "Web dashboard",
  todayHeader: "📋 Today — {date}",
  todayEmpty: "Nothing pending for today 🎉",
  weekHeader: "📅 Week {from} — {to}",
  weekEmpty: "Empty week.",
  catsHeader: "📁 Task categories:",
  catsEmpty: "No categories assigned yet.",
  catsUnnamed: "Category #{id}",
  catsNote: "Category names and merges are proposed by the AI and confirmed manually.",
  repeatHeader: "🔁 Repeating tasks:",
  repeatEmpty: "No repeating tasks.",
  overdueHeader: "⚠️ Overdue:",
  overdueEmpty: "Nothing overdue 👍",
  addHint:
    "Tell me what to add, e.g. \"buy bread tomorrow\", \"math class Tuesday 10:00\", \"remind me to call mom Friday at 7pm\". I'll draft it and you confirm with the button.",
  aiHintOn: "🤖 Assistant active: {provider}, model {model}.\n{usage}\nWrite what you need in free words.",
  aiHintOff: "🤖 The AI assistant is off in settings. Buttons and reminders keep working.",
  statsHeader: "📊 Stats:",
  statsTasks: "✅ Tasks: {active} active, {overdue} overdue, {done7} completed in 7 days.",
  statsReminders: "🔔 Active reminders: {count}.",
  settingsHeader: "⚙️ Current settings:",
  settingsLang: "Language: {lang}",
  settingsProvider: "AI: {provider} ({model})",
  settingsWeb: "Web dashboard: {url}",
  taskBtnDelete: "🗑 Delete",
  taskBtnPriority: "🏷 Priority",
  taskBtnOpen: "ℹ️ Details",
  taskDeleteConfirm: "Delete \"{title}\"? The history is kept.",
  taskDeleted: "🗑 Deleted (history is kept).",
  taskDoneAlready: "Already completed.",
  taskGone: "The task no longer exists.",
  taskPrioritySet: "🏷 Priority: {level}.",
  taskDue: "Due: {date} {time}",
  taskNoTime: "(no time)",
  taskCategory: "Category: {name}",
  taskDuration: "Duration: {min} min",
  taskNotes: "Notes: {notes}",
};

/**
 * Русская таблица (этап 6, §14): полный словарь. Record<MessageKey, string>
 * не даёт собраться сборке, если в ru забыли хотя бы один ключ es — полнота
 * проверяется и тестом, и компилятором.
 */
export const ru: Record<MessageKey, string> = {
  startNeedsGoogle:
    "Привет! Я Daily Planner 🗓\n\nЧтобы начать, мне нужен доступ к вашему Google Календарю и Google Tasks. Откройте эту ссылку и разрешите доступ:\n{url}\n\nКогда закончите, напишите мне своё расписание или что нужно сделать.",
  startReady:
    "Привет! Я Daily Planner 🗓 Скажите, что нужно: составить расписание, что-то записать, напоминание, заметку или задачу.",
  webPanel: "Ваша панель (только чтение): {url}",
  historyReset: "Память переписки очищена. Начинаем с чистого листа 🙂",
  needsGoogle: "Сначала подключите Google здесь: {url} — и продолжим.",
  agentError: "Не получилось обработать это 😞\n{message}",

  btnConfirm: "✅ Подтвердить",
  btnCancel: "❌ Отмена",
  btnSeen: "✅ Понял",
  toastExecuting: "Выполняю...",
  toastCancelled: "Отменено",
  toastAcked: "Подтверждено 👍",
  markCancelled: "❌ Отменено.",
  markSeen: "✅ Отмечено.",

  agentDone: "Готово.",
  agentTooManySteps:
    "Мне не хватило шагов, чтобы доделать это (слишком много операций подряд). Попробуйте разбить запрос на части.",
  pendingGone: "Это действие уже не в ожидании.",
  nothingPending:
    "Сейчас нет ни одного предложения на подтверждении. Напишите, что нужно, и я подготовлю 👍",
  cardNotShown:
    "Не смог показать карточку подтверждения, поэтому отменил предложение, чтобы не оставить всё на середине. Напишите запрос ещё раз, пожалуйста 🙏",
  noCardPending:
    "⚠️ Автоматическое уведомление: в этом ходе не осталось ни одного предложения, поэтому карточки и кнопки подтверждения нет. Если нужно было записать в расписание — напишите ещё раз.",
  batchConflict: "⚠️ {label}: не создано, конфликт по времени.",

  // Confirmation card
  planHeader: "📋 Вот что я собираюсь сделать ({count}). Пока НИЧЕГО не изменено.",
  planDateFormat: "cccc d LLLL",
  planNoDate: "Без даты",
  planRepeats: "(повторяется)",
  planWholeSeries: "(вся повторяющаяся серия)",
  planUntitled: "(без названия)",
  planVerbCreate: "Создать",
  planVerbUpdate: "Перенести/изменить",
  planVerbDelete: "Удалить",
  planVerbRemind: "Напомнить",
  planVerbTask: "Задача",
  planVerbComplete: "Выполнить",
  planFooter: "Нажмите ✅ Подтвердить, чтобы применить, или ❌ Отмена. До подтверждения календарь не меняется.",
  planSuperseded: "♻️ Заменено более новым предложением.",
  planExpired: "⌛ Это предложение устарело (старше {hours} ч). Напишите снова, и я пересчитаю.",
  planBlocked:
    "❗ Не могу применить: действия, помеченные ❗, уже неактуальны. Напишите снова, и я пересчитаю план по текущему календарю.",

  // Result block
  resultsHeader: "Результат:",
  resultsSummary: "{done} применено · {skipped} пропущено · {failed} с ошибкой",
  outcome_created: "создано",
  outcome_updated: "обновлено",
  outcome_deleted: "удалено",
  outcome_skipped_duplicate: "уже существовало, не дублировал",
  outcome_gone: "уже не существовало, ничего не делал",
  outcome_conflict: "не создано, пересекается с другим событием",
  outcome_failed: "ошибка",

  // Plan validation
  issueNoId: "нет id события",
  issueGone: "этого события больше нет в вашем календаре",
  issueTitleMismatch: 'в календаре это событие называется "{title}"',
  issueBadTime: "дата или время неверны",
  issueEndBeforeStart: "заканчивается раньше, чем начинается",
  issueRepeatedInPlan: "повтор: это то же самое, что действие #{n}",
  issueSelfOverlap: "пересекается с действием #{n} этого же плана",
  issueAlreadyExists: "такое уже есть в календаре — пропущу",
  issueOverlap: "пересекается с {title} ({time}){more}",
  issueCheckFailed: "не удалось проверить по календарю ({message})",

  // Duplicate cleanup
  dupNone: "✨ В ближайшие {days} дней дубликатов не нашлось.",
  dupFound:
    "🧹 Нашёл {groups} повторяющееся событие(й) в ближайшие {days} дней. Предлагаю оставить по одной копии каждого.",
  dupScanning: "Проверяю календарь...",

  // Diagnostics
  diagRunning: "Проверяю {provider}...",
  diagOk: "✅ {llm} отвечает\nМодель: {model}\nПровайдер: {provider}\nЗадержка: {latency} мс{cost}",
  diagCost: "\nСтоимость проверки: ${cost}",
  diagFail: "❌ {llm} не отвечает\nМодель: {model}\n{error}",
  diagRouting: "Маршрут: {routing}",
  diagStrongOff: "Усиление: не настроено (всё решает базовая модель)",
  diagStrongOk: "Усиление: {model} ✅ ({latency} мс) — включается, только если базовая не справилась",
  diagStrongFail: "Усиление: {model} ❌ {error}",

  reminder: "🔔 Напоминание: {message}",
  reminderUrgentAttempt:
    "🚨 Срочное напоминание ({time}): {message}\n\nНажмите «Понял», иначе в {time} позвоню.",
  reminderCalled:
    "📞 Уже {time}, а подтверждения нет — звоню вам через Telegram: {message}",
  reminderNotCalled:
    "🚨 Уже {time}, а подтверждения нет (звонок не настроен): {message}",
  callPrefix: "Напоминание: {message}",
  callVoice: "ru-RU-Standard-A",

  briefingHeader: "☀️ Добрый день — {date}",
  briefingDateFormat: "cccc d LLLL",
  briefingToday: "📅 Сегодня:",
  briefingNothing: "  Ничего не запланировано.",
  briefingTasks: "✅ Незавершённые задачи:",
  briefingReminders: "🔔 Напоминания на сегодня:",

  oauthMissingCode: "Отсутствует параметр code",
  oauthSuccess: "✅ Google Календарь и Tasks подключены. Можно вернуться в Telegram.",
  oauthError: "Ошибка подключения Google: {message}",
  oauthBadState:
    "Эта ссылка Google устарела или была запущена не этим сервером. Нажмите «Подключить Google» ещё раз.",
  oauthDenied: "Google не дал доступ ({error}). Если отменили — можно попробовать снова.",
  setupLinked: "✅ Готово, {name}: этот аккаунт привязан к Daily Planner. Вернитесь на сайт, чтобы продолжить.",
  setupLinkExpired: "Срок действия ссылки привязки истёк. Сгенерируйте новую на сайте.",
  setupTelegramInvalid: "Telegram отклонил токен. Скопируйте его заново из @BotFather.",
  setupTelegramNoToken: "Сначала сохраните токен бота.",
  setupTelegramBusy:
    "Сообщения этого бота читает другая программа (не запущена ли вторая копия Daily Planner?).",
  setupGoogleNotConnected: "Google пока не подключён.",
  setupLlmNoKey: "Сначала сохраните API-ключ {provider}.",

  syncRunning: "Синхронизирую задачи с Google...",
  syncDone:
    "✅ Синхронизация завершена: списков {lists}, задач прочитано {pulled}, новых +{created}, в архив {archived}. В очереди: {pending}.",
  syncFail:
    "❌ Google не ответил: {error}\nВаши локальные изменения сохранены и уйдут, когда связь восстановится.",

  // Stage 4
  btnTaskDone: "✅ Выполнено",
  btnTaskSnooze: "⏰ +15 мин",
  btnTaskMove: "📅 Перенести",
  btnTaskInfo: "ℹ️ Подробнее",
  ntaskDone: "✅ Выполнено.",
  ntaskDoneNext: "✅ Выполнено. Следующий раз: {date}",
  ntaskMoved: "📅 Перенесено на {date}.",
  ntaskMoveFail: "❌ {message}",
  ntaskSnoozed: "⏰ Напомню в {time}.",
  ntaskInfo:
    "ℹ️ {title}\n{due}{priority}{reminder}{rule}{history}",
  infoNoDue: "Без даты",
  infoDue: "Дата: {date}\n",
  infoPriority: "Приоритет: {level}\n",
  infoReminder: "Напоминание: {time}\n",
  infoRule: "Повторение: {rule} ({state})\n",
  infoRuleActive: "активно",
  infoRuleEnded: "завершено",
  infoHistory: "Создано экземпляров: {count}",
  noTimeMark: " (без времени)",
  overdueLine: "⏰ Просрочено: {title} (было {date})",
  syncErrorNotify:
    "⚠️ Не удалось отправить в Google {count} изменений ({sample}). Повторю автоматически.",

  eveningHeader: "🌙 Итоги на завтра — {date}",
  eveningTomorrow: "📅 Завтра:",
  eveningNothing: "  Ничего не запланировано.",
  eveningTasks: "✅ Открытые (завтра и без даты):",

  weeklyHeader: "📊 Неделя {from} — {to}",
  weeklyDone: "Выполнено задач: {count}",
  weeklyHours: "Часов в событиях: {hours}",

  briefingNoTime: "🫥 Без даты (сделать, когда будет время):",
  prioLow: "Низкий",
  prioMedium: "Средний",
  prioHigh: "Высокий",

  diagUsage: "ИИ за сегодня: {calls} запрос(ов), {errors} ошиб(ок), {tokens} токенов.",

  // Stage 6: меню, экраны задач и действия без ИИ
  menuTitle: "Что делаем? Выберите раздел:",
  menuToday: "📋 Сегодня",
  menuWeek: "📅 Неделя",
  menuCats: "📁 Категории",
  menuAdd: "➕ Добавить",
  menuRepeat: "🔁 Повторяющиеся",
  menuOverdue: "⚠️ Просроченные",
  menuAi: "🤖 ИИ-помощник",
  menuStats: "📊 Статистика",
  menuSettings: "⚙️ Настройки",
  menuHint: "В любой момент можно просто написать текстом — обычные сообщения работают как раньше.",
  cmdMenu: "Главное меню",
  cmdPlan: "План на день",
  cmdSync: "Синхронизировать задачи с Google",
  cmdDiag: "Диагностика ИИ-помощника",
  cmdDup: "Найти дубликаты событий",
  cmdWeb: "Веб-панель",
  todayHeader: "📋 Сегодня — {date}",
  todayEmpty: "На сегодня ничего не запланировано 🎉",
  weekHeader: "📅 Неделя {from} — {to}",
  weekEmpty: "Неделя пуста.",
  catsHeader: "📁 Категории задач:",
  catsEmpty: "Категории пока не назначены.",
  catsUnnamed: "Категория #{id}",
  catsNote: "Названия и слияния категорий предлагает ИИ, применяется вручную с подтверждением.",
  repeatHeader: "🔁 Повторяющиеся задачи:",
  repeatEmpty: "Повторяющихся задач нет.",
  overdueHeader: "⚠️ Просроченные:",
  overdueEmpty: "Просроченных нет 👍",
  addHint:
    "Напишите, что добавить, например: «купить хлеб завтра», «занятие по математике во вторник 10:00», «напомни позвонить маме в пятницу в 19». Я подготовлю предложение, и вы подтвердите кнопкой.",
  aiHintOn: "🤖 Помощник активен: {provider}, модель {model}.\n{usage}\nНапишите, что нужно, своими словами.",
  aiHintOff: "🤖 ИИ-помощник выключен в настройках. Кнопки и напоминания продолжают работать.",
  statsHeader: "📊 Статистика:",
  statsTasks: "✅ Задачи: {active} активных, {overdue} просрочено, {done7} выполнено за 7 дней.",
  statsReminders: "🔔 Активных напоминаний: {count}.",
  settingsHeader: "⚙️ Текущие настройки:",
  settingsLang: "Язык: {lang}",
  settingsProvider: "ИИ: {provider} ({model})",
  settingsWeb: "Веб-панель: {url}",
  taskBtnDelete: "🗑 Удалить",
  taskBtnPriority: "🏷 Приоритет",
  taskBtnOpen: "ℹ️ Подробнее",
  taskDeleteConfirm: "Удалить «{title}»? История сохранится.",
  taskDeleted: "🗑 Удалено (история сохранена).",
  taskDoneAlready: "Уже выполнено.",
  taskGone: "Задачи больше не существует.",
  taskPrioritySet: "🏷 Приоритет: {level}.",
  taskDue: "Срок: {date} {time}",
  taskNoTime: "(без времени)",
  taskCategory: "Категория: {name}",
  taskDuration: "Длительность: {min} мин",
  taskNotes: "Заметки: {notes}",
};

const tables: Record<"es" | "en" | "ru", Record<MessageKey, string>> = { es, en, ru };

/** Current UI language, read fresh so a settings change applies on next call. */
export function locale(): "es" | "en" | "ru" {
  return config.LANGUAGE;
}

/** Translates a key, replacing {placeholders} with the given params. */
export function t(key: MessageKey, params?: Record<string, string | number>): string {
  const template = tables[locale()][key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}
