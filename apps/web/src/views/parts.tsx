/**
 * Точечный порт элементов lucian-uxui-prompt (этап 7): loading-скелетоны,
 * empty и error states. Маппинг токенов сделан вручную на существующие
 * переменные темы, новых --ux-* переменных не вводится:
 *   --ux-surface   → var(--panel)
 *   --ux-muted     → var(--muted)
 *   --ux-faint     → var(--faint)
 *   --ux-chip      → var(--chip)
 *   --ux-radius    → var(--radius, 20px)
 * Каждый элемент ревьюился: классы переименованы в систему rg-*.
 */
import { panelStyle } from "../lib/theme";

/** Loading-скелетон: пульсирующая полоса вместо контента. */
export function Skeleton({ h = 14, w = "100%" }: { h?: number; w?: string | number }) {
  return <div className="rg-skeleton" style={{ height: h, width: w }} aria-hidden="true" />;
}

/** Карточка-заглушка на время загрузки (3 строки-скелетона). */
export function SkeletonCard() {
  return (
    <div className="rg-panel" style={{ ...panelStyle, padding: "20px 24px", display: "flex", flexDirection: "column", gap: "10px" }}>
      <Skeleton h={12} w="40%" />
      <Skeleton h={22} w="70%" />
      <Skeleton h={12} w="90%" />
    </div>
  );
}

/** Empty state: спокойное объяснение вместо пустого места. */
export function EmptyState({ message }: { message: string }) {
  return (
    <div className="rg-panel" style={{ ...panelStyle, padding: "26px 24px", textAlign: "center", color: "var(--muted)" }}>
      {message}
    </div>
  );
}

/** Error state: причина + повтор. */
export function ErrorState({ message, onRetry, retryLabel }: { message: string; onRetry: () => void; retryLabel: string }) {
  return (
    <div
      className="rg-panel"
      style={{ ...panelStyle, padding: "26px 24px", textAlign: "center", display: "flex", flexDirection: "column", gap: "12px", alignItems: "center" }}
      role="alert"
    >
      <span style={{ color: "var(--muted)" }}>{message}</span>
      <button onClick={onRetry} className="rg-state-retry">
        {retryLabel}
      </button>
    </div>
  );
}

/** Заголовок секции панели. */
export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 style={{ fontSize: "15px", fontWeight: 500, color: "var(--muted)", margin: "4px 0 0" }}>
      {children}
    </h2>
  );
}

/** Счётчик-плитка (значение + подпись + деталь). */
export function StatTile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="rg-panel" style={{ ...panelStyle, flex: "1 1 200px", minWidth: "170px", padding: "22px 24px", display: "flex", flexDirection: "column", gap: "8px" }}>
      <span style={{ fontSize: "13px", color: "var(--muted)" }}>{label}</span>
      <span style={{ fontSize: "34px", fontWeight: 200, letterSpacing: "-0.03em", lineHeight: 1 }}>{value}</span>
      {detail && <span style={{ fontSize: "12.5px", color: "var(--faint)" }}>{detail}</span>}
    </div>
  );
}
