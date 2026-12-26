import type { Project } from "@/core/Project";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import type { ResizeAble } from "@/core/stage/stageObject/abstract/StageObjectInterface";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import {
  cloneDashboardChartConfig,
  createDefaultChartConfig,
  normalizeDashboardChartConfig,
  type DashboardChartConfig,
} from "@/types/dashboard";
import { Color, Vector } from "@graphif/data-structures";
import { id, passExtraAtArg1, passObject, serializable } from "@graphif/serializer";
import { Rectangle } from "@graphif/shapes";
import i18next from "i18next";
import type { Value } from "platejs";

export const DASHBOARD_NODE_DEFAULT_SIZE = { width: 460, height: 320 };
export const DASHBOARD_NODE_MIN_SIZE = { width: 220, height: 150 };
export const OPEN_DASHBOARD_NODE_EDITOR_EVENT = "pg-open-dashboard-node-editor";

export interface OpenDashboardNodeEditorDetail {
  project: Project;
  node: DashboardNode;
}

export function openDashboardNodeEditor(project: Project, node: DashboardNode): void {
  window.dispatchEvent(
    new CustomEvent<OpenDashboardNodeEditorDetail>(OPEN_DASHBOARD_NODE_EDITOR_EVENT, {
      detail: { project, node },
    }),
  );
}

type DashboardNodeOptions = {
  uuid?: string;
  collisionBox?: CollisionBox;
  title?: string;
  config?: DashboardChartConfig;
  color?: Color;
  details?: Value;
  createdAt?: number;
  updatedAt?: number;
  tableFields?: Record<string, unknown>;
};

@passExtraAtArg1
@passObject
export class DashboardNode extends ConnectableEntity implements ResizeAble {
  isHiddenBySectionCollapse: boolean = false;
  @id
  @serializable
  public uuid: string;
  @serializable
  public collisionBox: CollisionBox;
  @serializable
  public title: string;
  @serializable
  public config: DashboardChartConfig;
  @serializable
  public color: Color;

  public configVersion = 0;

  _isSelected: boolean = false;
  public get isSelected(): boolean {
    return this._isSelected;
  }
  public set isSelected(value: boolean) {
    super.isSelected = value;
  }

  constructor(
    protected readonly project: Project,
    {
      uuid = crypto.randomUUID() as string,
      collisionBox = new CollisionBox([
        new Rectangle(
          Vector.getZero(),
          new Vector(DASHBOARD_NODE_DEFAULT_SIZE.width, DASHBOARD_NODE_DEFAULT_SIZE.height),
        ),
      ]),
      title = i18next.t("ribbon:dashboardNode") || "仪表节点",
      config = undefined as DashboardChartConfig | undefined,
      color = Color.Transparent.clone(),
      details = [] as Value,
      createdAt = undefined as number | undefined,
      updatedAt = undefined as number | undefined,
      tableFields = undefined as Record<string, unknown> | undefined,
    }: DashboardNodeOptions = {},
    public unknown = false,
  ) {
    super();
    this.uuid = uuid;
    this.collisionBox = collisionBox;
    this.title = title;
    this.config = config
      ? normalizeDashboardChartConfig(config)
      : createDefaultChartConfig("bar", project.table?.columns ?? []);
    this.color = color instanceof Color ? color : Color.Transparent.clone();
    this.details = details;
    this.restoreEntityTableMetadata({ createdAt, updatedAt, tableFields });
  }

  public get rectangle(): Rectangle {
    return this.collisionBox.shapes[0] as Rectangle;
  }

  public get geometryCenter(): Vector {
    return this.rectangle.center;
  }

  public move(delta: Vector): void {
    const rect = this.rectangle.clone();
    rect.location = rect.location.add(delta);
    this.collisionBox.shapes[0] = rect;
    this.updateFatherSectionByMove();
  }

  public moveTo(location: Vector): void {
    const rect = this.rectangle.clone();
    rect.location = location.clone();
    this.collisionBox.shapes[0] = rect;
    this.updateFatherSectionByMove();
  }

  public resizeHandle(delta: Vector): void {
    const rect = this.rectangle.clone();
    const nextW = Math.max(DASHBOARD_NODE_MIN_SIZE.width, rect.size.x + delta.x);
    const nextH = Math.max(DASHBOARD_NODE_MIN_SIZE.height, rect.size.y + delta.y);
    rect.size = new Vector(nextW, nextH);
    this.collisionBox.shapes[0] = rect;
    this.project.stageRevision++;
    this.project.docCommandBus?.markGeometryDirty(this);
    this.updateFatherSectionByMove();
  }

  public getResizeHandleRect(): Rectangle {
    const rect = this.collisionBox.getRectangle();
    return new Rectangle(new Vector(rect.right - 24, rect.bottom - 24), new Vector(24, 24));
  }

  public getEditButtonRect(): Rectangle {
    const rect = this.collisionBox.getRectangle();
    return new Rectangle(new Vector(rect.right - 34, rect.top + 8), new Vector(26, 26));
  }

  public isPointInEditButton(worldPoint: Vector): boolean {
    return this.getEditButtonRect().isPointIn(worldPoint);
  }

  public updateConfig(nextTitle: string, nextConfig: DashboardChartConfig): void {
    this.title = nextTitle.trim() || i18next.t("ribbon:dashboardNode") || "仪表节点";
    this.config = cloneDashboardChartConfig(nextConfig);
    this.configVersion++;
    this.project.stageRevision++;
    this.project.docCommandBus?.markSemanticDirty(this);
    this.project.historyManager.recordStep(i18next.t("ribbon:dashboardNode") || "仪表节点");
  }
}

export function insertDashboardNode(
  project: Project,
  options?: {
    title?: string;
    config?: DashboardChartConfig;
    location?: Vector;
  },
): DashboardNode {
  const size = new Vector(DASHBOARD_NODE_DEFAULT_SIZE.width, DASHBOARD_NODE_DEFAULT_SIZE.height);
  const location = options?.location ?? project.camera.location.subtract(size.multiply(0.5));
  const node = new DashboardNode(project, {
    collisionBox: new CollisionBox([new Rectangle(location, size)]),
    title: options?.title ?? (i18next.t("ribbon:dashboardNode") || "仪表节点"),
    config: options?.config ?? createDefaultChartConfig("bar", project.table?.columns ?? []),
  });
  project.stageManager.clearSelectAll();
  project.stageManager.add(node);
  node.isSelected = true;
  project.historyManager.recordStep(i18next.t("ribbon:dashboardNode") || "仪表节点");
  return node;
}
