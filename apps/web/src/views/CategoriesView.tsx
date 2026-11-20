import { useQuery } from "@tanstack/react-query";
import { fetchJson, type ApiTask } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { EmptyState, ErrorState, SectionTitle, SkeletonCard } from "./parts";

interface Analytics {
  categoryLoad: { categoryId: number; active: number; overdue: number }[];
}

/** 📁 Категории (этап 7): активные задачи, сгруппированные по категориям, read-only. */
export default function CategoriesView() {
  const { t } = useI18n();
  const tasks = useQuery({
    queryKey: ["tasks", "open"],
    queryFn: () => fetchJson<ApiTask[]>("/api/tasks?completed=false"),
  });
  const analytics = useQuery({
    queryKey: ["analytics", 14],
    queryFn: () => fetchJson<Analytics>("/api/analytics?days=14"),
  });

  if (tasks.isLoading || analytics.isLoading) return <SkeletonCard />;
  if (tasks.isError || analytics.isError)
    return (
      <ErrorState
        message={t("an.loadError")}
        retryLabel={t("state.retry")}
        onRetry={() => {
          tasks.refetch();
          analytics.refetch();
        }}
      />
    );

  const openTasks = tasks.data ?? [];
  const load = analytics.data?.categoryLoad ?? [];
  if (load.length === 0) return <EmptyState message={t("cats.empty")} />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px", maxWidth: "720px" }}>
      {load.map((group) => {
        const inCat = openTasks.filter((task) => task.categoryIds?.includes(group.categoryId));
        return (
          <div key={group.categoryId}>
            <SectionTitle>
              <span style={{ color: "var(--muted)" }}>#</span>
              {group.categoryId} · {t("cats.taskCount", { n: group.active })}
              {group.overdue > 0 ? ` · ${t("cats.overdue", { n: group.overdue })}` : ""}
            </SectionTitle>
            <div className="rg-panel" style={{ padding: "14px 24px", marginTop: "10px" }}>
              {inCat.map((task) => (
                <div key={task.id} className="rg-an-row">
                  <span>{task.title}</span>
                  <span style={{ color: "var(--muted)" }}>{task.due ?? t("todos.noDue")}</span>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
