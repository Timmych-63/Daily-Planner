import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { chipStyle } from "../lib/theme";
import { EmptyState, ErrorState, SectionTitle, Skeleton, SkeletonCard, StatTile } from "./parts";

interface DayCount {
  date: string;
  count: number;
}
interface OverdueStats {
  count: number;
  oldestDaysOverdue: number;
  items: { id: number; title: string; dueDate: string; daysOverdue: number }[];
}
interface Analytics {
  windowDays: number;
  generatedAt: string;
  completionByDay: DayCount[];
  overdue: OverdueStats;
  completionRate: { dueInWindow: number; completedInWindow: number; pct: number };
  moveShare: { resolved: number; moved: number; skipped: number; movePct: number };
  regularity: { daysActive: number; daysWindow: number; pct: number };
  categoryLoad: { categoryId: number; active: number; overdue: number }[];
  repeatHistory: {
    ruleId: number;
    taskTitle: string;
    dueDate: string | null;
    status: string;
    completedAt: string | null;
    movedTo: string | null;
  }[];
}
interface SyncStatus {
  connected: boolean;
  queue: { pending: number; withErrors: number; nextAttemptAt: string | null };
}

const WINDOWS = [14, 30, 90];

/** Панельная аналитика (этап 7, §16): один срез /api/analytics — SQL-факты. */
export default function AnalyticsView() {
  const { t, locale } = useI18n();
  const [days, setDays] = useState(14);

  const analytics = useQuery({
    queryKey: ["analytics", days],
    queryFn: () => fetchJson<Analytics>(`/api/analytics?days=${days}`),
  });
  const sync = useQuery({
    queryKey: ["syncStatus"],
    queryFn: () => fetchJson<SyncStatus>("/api/sync/status"),
  });

  const data = analytics.data;
  const maxCount = Math.max(1, ...(data?.completionByDay.map((d) => d.count) ?? [1]));
  const fmtTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "860px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        {WINDOWS.map((w) => (
          <button key={w} onClick={() => setDays(w)} style={chipStyle(days === w)}>
            {t("an.window", { n: w })}
          </button>
        ))}
        {data && (
          <span style={{ fontSize: "12px", color: "var(--faint)", marginLeft: "auto" }}>
            {t("an.updated", { time: fmtTime(data.generatedAt) })}
          </span>
        )}
      </div>

      {analytics.isLoading ? (
        <>
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
          <SkeletonCard />
        </>
      ) : analytics.isError ? (
        <ErrorState
          message={t("an.loadError")}
          retryLabel={t("state.retry")}
          onRetry={() => analytics.refetch()}
        />
      ) : !data ? null : (
        <>
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <StatTile
              label={t("an.overdueTitle")}
              value={String(data.overdue.count)}
              detail={data.overdue.count > 0 ? `${data.overdue.oldestDaysOverdue} d` : undefined}
            />
            <StatTile
              label={t("an.completionRate")}
              value={`${data.completionRate.pct}%`}
              detail={t("an.completionDetail", {
                done: data.completionRate.completedInWindow,
                total: data.completionRate.dueInWindow,
              })}
            />
            <StatTile
              label={t("an.moveShare")}
              value={`${data.moveShare.movePct}%`}
              detail={t("an.moveDetail", {
                moved: data.moveShare.moved,
                resolved: data.moveShare.resolved,
                skipped: data.moveShare.skipped,
              })}
            />
            <StatTile
              label={t("an.regularity")}
              value={`${data.regularity.pct}%`}
              detail={t("an.regularityDetail", {
                active: data.regularity.daysActive,
                days: data.regularity.daysWindow,
              })}
            />
          </div>

          <SectionTitle>{t("an.doneByDay")}</SectionTitle>
          {data.completionByDay.length === 0 ? (
            <EmptyState message={t("an.noData")} />
          ) : (
            <div className="rg-panel" style={{ padding: "20px 24px" }}>
              <div className="rg-an-bars" role="img" aria-label={t("an.doneByDay")}>
                {data.completionByDay.map((d) => (
                  <div
                    key={d.date}
                    className="rg-an-bar"
                    style={{ height: `${Math.max(6, (d.count / maxCount) * 100)}%` }}
                    title={`${d.date}: ${d.count}`}
                  />
                ))}
              </div>
            </div>
          )}

          <SectionTitle>{t("an.categories")}</SectionTitle>
          {data.categoryLoad.length === 0 ? (
            <EmptyState message={t("an.catsEmpty")} />
          ) : (
            <div className="rg-panel" style={{ padding: "14px 24px" }}>
              {data.categoryLoad.map((c) => (
                <div key={c.categoryId} className="rg-an-row">
                  <span>{t("an.catN", { n: c.categoryId })}</span>
                  <span style={{ color: "var(--muted)" }}>
                    {t("cats.taskCount", { n: c.active })}
                    {c.overdue > 0 ? ` · ${t("cats.overdue", { n: c.overdue })}` : ""}
                  </span>
                </div>
              ))}
            </div>
          )}

          <SectionTitle>{t("an.repeatHistory")}</SectionTitle>
          {data.repeatHistory.length === 0 ? (
            <EmptyState message={t("an.repeatEmpty")} />
          ) : (
            <div className="rg-panel" style={{ padding: "14px 24px" }}>
              {data.repeatHistory.slice(0, 10).map((r, i) => (
                <div key={`${r.ruleId}-${r.dueDate}-${i}`} className="rg-an-row">
                  <span>
                    {r.taskTitle}
                    {r.dueDate ? ` · ${r.dueDate}` : ""}
                  </span>
                  <span style={{ color: "var(--muted)" }}>{r.status}</span>
                </div>
              ))}
            </div>
          )}

          <SectionTitle>{t("an.sync")}</SectionTitle>
          <div className="rg-panel" style={{ padding: "16px 24px", display: "flex", flexDirection: "column", gap: "6px" }}>
            {sync.isLoading ? (
              <Skeleton h={14} w="50%" />
            ) : sync.data ? (
              <>
                <span style={{ color: sync.data.connected ? "var(--fg)" : "var(--muted)" }}>
                  {sync.data.connected ? t("an.sync.connected") : t("an.sync.off")}
                </span>
                <span style={{ fontSize: "13px", color: "var(--muted)" }}>
                  {t("an.sync.queue", { n: sync.data.queue.pending, err: sync.data.queue.withErrors })}
                </span>
                {sync.data.queue.nextAttemptAt && (
                  <span style={{ fontSize: "13px", color: "var(--faint)" }}>
                    {t("an.sync.next", { time: fmtTime(sync.data.queue.nextAttemptAt) })}
                  </span>
                )}
              </>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
