import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { EmptyState, ErrorState, SectionTitle, SkeletonCard } from "./parts";

interface RepeatGroup {
  id: number;
  ruleText: string;
  tasks: { id: number; title: string; dueDate: string | null; hasTime: boolean }[];
}

/** 🔁 Повторяющиеся (этап 7): активные правила и их текущие задачи, read-only. */
export default function RepeatsView() {
  const { t } = useI18n();
  const repeats = useQuery({
    queryKey: ["repeats"],
    queryFn: () => fetchJson<RepeatGroup[]>("/api/repeats"),
  });

  if (repeats.isLoading) return <SkeletonCard />;
  if (repeats.isError)
    return <ErrorState message={t("an.loadError")} retryLabel={t("state.retry")} onRetry={() => repeats.refetch()} />;

  const groups = repeats.data ?? [];
  if (groups.length === 0) return <EmptyState message={t("rp.empty")} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "720px" }}>
      {groups.map((group) => (
        <div key={group.id}>
          <SectionTitle>{group.ruleText}</SectionTitle>
          <div className="rg-panel" style={{ padding: "14px 24px", marginTop: "10px" }}>
            {group.tasks.map((task) => (
              <div key={task.id} className="rg-an-row">
                <span>{task.title}</span>
                <span style={{ color: "var(--muted)" }}>
                  {task.dueDate ? t("rp.instance", { date: task.dueDate }) : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
