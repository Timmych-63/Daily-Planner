import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { EmptyState, ErrorState, SectionTitle, SkeletonCard } from "./parts";

interface Analytics {
  overdue: {
    count: number;
    oldestDaysOverdue: number;
    items: { id: number; title: string; dueDate: string; daysOverdue: number }[];
  };
}

/** ⚠️ Просроченные (этап 7): read-only список самых старых просрочек. */
export default function OverdueView() {
  const { t, locale } = useI18n();
  const analytics = useQuery({
    queryKey: ["analytics", 14],
    queryFn: () => fetchJson<Analytics>("/api/analytics?days=14"),
  });

  const fmt = (date: string) =>
    new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(new Date(date + "T12:00:00"));

  if (analytics.isLoading) return <SkeletonCard />;
  if (analytics.isError)
    return <ErrorState message={t("an.loadError")} retryLabel={t("state.retry")} onRetry={() => analytics.refetch()} />;

  const overdue = analytics.data?.overdue;
  if (!overdue || overdue.count === 0) return <EmptyState message={t("ov.empty")} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "720px" }}>
      <SectionTitle>{t("ov.count", { n: overdue.count })}</SectionTitle>
      <div className="rg-panel" style={{ padding: "14px 24px" }}>
        {overdue.items.map((item) => (
          <div key={item.id} className="rg-an-row">
            <span>{item.title}</span>
            <span style={{ color: "var(--muted)" }}>
              {t("ov.wasDue", { date: fmt(item.dueDate), days: item.daysOverdue })}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
