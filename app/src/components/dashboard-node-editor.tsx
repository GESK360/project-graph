import { StageTableDashboardChartDialog } from "@/components/stage-table-dashboard-chart-dialog";
import { createSingleFileTableSource } from "@/core/service/dataManageService/stageTableService/TableDataSource";
import {
  OPEN_DASHBOARD_NODE_EDITOR_EVENT,
  type OpenDashboardNodeEditorDetail,
} from "@/core/stage/stageObject/entity/DashboardNode";
import { cloneDashboardChartConfig } from "@/types/dashboard";
import { ALL_SYSTEM_COLUMN_IDS, type SystemColumnId } from "@/types/table";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

export const GlobalDashboardNodeEditor: React.FC = () => {
  const { t } = useTranslation("stageTable");
  const [target, setTarget] = useState<OpenDashboardNodeEditorDetail | null>(null);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<OpenDashboardNodeEditorDetail>).detail;
      if (detail?.project && detail?.node) {
        setTarget(detail);
      }
    };
    window.addEventListener(OPEN_DASHBOARD_NODE_EDITOR_EVENT, handler);
    return () => window.removeEventListener(OPEN_DASHBOARD_NODE_EDITOR_EVENT, handler);
  }, []);

  const dataSource = useMemo(() => {
    if (!target) return null;
    return createSingleFileTableSource(target.project);
  }, [target]);

  const getColumnLabel = useCallback(
    (colId: string): string => {
      if (!target) return colId;
      if ((ALL_SYSTEM_COLUMN_IDS as readonly string[]).includes(colId)) {
        const customName = target.project.table.systemColumnNames?.[colId as SystemColumnId];
        return customName || t(`systemColumns.${colId}`, { defaultValue: colId });
      }
      const col = target.project.table.columns.find((c) => c.id === colId);
      return col?.name ?? colId;
    },
    [target, t],
  );

  if (!target || !dataSource) return null;

  const { project, node } = target;
  const allRows = project.stageTable.getRows();
  const columns = project.table.columns;
  const customColumnMap = new Map(columns.map((c) => [c.id, c]));
  const allColumnIds = [...ALL_SYSTEM_COLUMN_IDS, ...columns.map((c) => c.id)];
  const activeView = project.stageTable.getActiveView();
  const filterColumnGroups = activeView.columnGroups ?? [];

  return (
    <StageTableDashboardChartDialog
      open
      mode="edit"
      initialTitle={node.title}
      initialConfig={cloneDashboardChartConfig(node.config)}
      allRows={allRows}
      columns={columns}
      customColumnMap={customColumnMap}
      allColumnIds={allColumnIds}
      filterableColumnIds={allColumnIds}
      filterColumnGroups={filterColumnGroups}
      views={project.table.views}
      dataSource={dataSource}
      getColumnLabel={getColumnLabel}
      onCancel={() => setTarget(null)}
      onConfirm={(nextTitle, nextConfig) => {
        node.updateConfig(nextTitle, nextConfig);
        setTarget(null);
      }}
      t={t}
    />
  );
};
