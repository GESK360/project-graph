import { Project } from "@/core/Project";
import { ConnectableAssociation } from "@/core/stage/stageObject/abstract/Association";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { SyncAssociation } from "@/core/stage/stageObject/association/SyncAssociation";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { MediaNode } from "@/core/stage/stageObject/entity/MediaNode";
import { ReferenceBlockNode } from "@/core/stage/stageObject/entity/ReferenceBlockNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { SvgNode } from "@/core/stage/stageObject/entity/SvgNode";

function getEdgeEndpointUuids(edge: Edge): { sourceUuid?: string; targetUuid?: string } {
  const raw = edge as unknown as {
    source?: { uuid?: string };
    target?: { uuid?: string };
    _source?: { uuid?: string };
    _target?: { uuid?: string };
  };
  return {
    sourceUuid: raw.source?.uuid ?? raw._source?.uuid,
    targetUuid: raw.target?.uuid ?? raw._target?.uuid,
  };
}

export namespace CopyEngineUtils {
  /**
   * 根据一部分实体获取所有应一并复制/导出的舞台对象：
   * - 包含选中 Section 递归后代实体；
   * - 可选包含选中节点下处于分支折叠隐藏状态的后代实体；
   * - 包含所有端点都在选中实体集合内的 Edge / MultiTargetUndirectedEdge / SyncAssociation。
   */
  export function getAllStageObjectFromEntities(
    project: Project,
    entities: Entity[],
    options: { includeCollapsedBranches?: boolean } = {},
  ): StageObject[] {
    if (entities.length === 0) {
      return [];
    }

    const selectedUUIDs = new Set<string>();
    const result: StageObject[] = [];
    const pushUniqueEntity = (entity: Entity): boolean => {
      if (selectedUUIDs.has(entity.uuid)) {
        return false;
      }
      selectedUUIDs.add(entity.uuid);
      result.push(entity);
      return true;
    };

    for (const entity of entities) {
      pushUniqueEntity(entity);
      if (entity instanceof HeaderTableNode) {
        for (const { uuid } of entity.grid.members) {
          const item = project.stageManager.get(uuid);
          if (item instanceof Entity) pushUniqueEntity(item);
        }
      }
    }

    const containers = result.filter((item): item is Section => item instanceof Section);
    if (containers.length) {
      const innerEntities = project.sectionMethods.getAllEntitiesInSelectedSectionsOrEntities(containers);
      for (const entity of innerEntities) {
        pushUniqueEntity(entity);
      }
    }

    const associations = project.stageManager.getAssociations();

    if (options.includeCollapsedBranches && typeof project.stageManager.isHiddenByBranchCollapse === "function") {
      const outgoingNonDashed = new Map<string, LineEdge[]>();
      for (const association of associations) {
        if (!(association instanceof LineEdge) || association.lineType === "dashed") continue;
        const { sourceUuid, targetUuid } = getEdgeEndpointUuids(association);
        if (!sourceUuid || !targetUuid || sourceUuid === targetUuid) continue;
        let list = outgoingNonDashed.get(sourceUuid);
        if (!list) {
          list = [];
          outgoingNonDashed.set(sourceUuid, list);
        }
        list.push(association);
      }

      const queue: Entity[] = [];
      for (const uuid of [...selectedUUIDs]) {
        const edges = outgoingNonDashed.get(uuid);
        if (!edges) continue;
        for (const edge of edges) {
          if (edge.isBranchCollapsed && edge.target && project.stageManager.isHiddenByBranchCollapse(edge.target)) {
            if (pushUniqueEntity(edge.target)) {
              queue.push(edge.target);
            }
          }
        }
      }

      while (queue.length > 0) {
        const current = queue.shift()!;
        if (current instanceof Section) {
          const descendants = project.sectionMethods.getAllEntitiesInSelectedSectionsOrEntities([current]);
          for (const descendant of descendants) {
            if (pushUniqueEntity(descendant)) {
              queue.push(descendant);
            }
          }
        }
        const edges = outgoingNonDashed.get(current.uuid);
        if (!edges) continue;
        for (const edge of edges) {
          if (edge.target && project.stageManager.isHiddenByBranchCollapse(edge.target)) {
            if (pushUniqueEntity(edge.target)) {
              queue.push(edge.target);
            }
          }
        }
      }
    }

    for (const association of associations) {
      if (!(association instanceof ConnectableAssociation)) continue;
      if (association instanceof Edge) {
        const { sourceUuid, targetUuid } = getEdgeEndpointUuids(association);
        if (sourceUuid && targetUuid && selectedUUIDs.has(sourceUuid) && selectedUUIDs.has(targetUuid)) {
          result.push(association);
        }
      } else if (association instanceof MultiTargetUndirectedEdge) {
        if (
          association.associationList.length >= 2 &&
          association.associationList.every((it) => selectedUUIDs.has(it.uuid))
        ) {
          result.push(association);
        }
      }
    }

    const copiedObjectUUIDs = new Set(result.map((it) => it.uuid));
    for (const association of associations) {
      if (association instanceof SyncAssociation) {
        if (
          association.associationList.length >= 2 &&
          association.associationList.every((it) => copiedObjectUUIDs.has(it.uuid))
        ) {
          result.push(association);
        }
      }
    }

    return result;
  }

  /**
   * 收集所有需要复制的附件（ImageNode、SvgNode、MediaNode、ReferenceBlockNode）
   * 兼容 SQLite v3 按需通过 `flux-media://` 读取的附件。
   */
  export async function collectAttachmentFromStageObjects(
    project: Project,
    stageObjects: StageObject[],
  ): Promise<Map<string, { data: ArrayBuffer; type: string }>> {
    const attachmentMap = new Map<string, { data: ArrayBuffer; type: string }>();
    const attachmentIds = new Set<string>();

    for (const stageObject of stageObjects) {
      if (
        stageObject instanceof ImageNode ||
        stageObject instanceof SvgNode ||
        stageObject instanceof MediaNode ||
        stageObject instanceof ReferenceBlockNode
      ) {
        const attachmentId = stageObject.attachmentId;
        if (attachmentId && !attachmentIds.has(attachmentId)) {
          attachmentIds.add(attachmentId);
          const blob =
            typeof project.readAttachmentBlob === "function"
              ? await project.readAttachmentBlob(attachmentId)
              : project.attachments.get(attachmentId);
          if (blob) {
            const arrayBuffer = await blob.arrayBuffer();
            attachmentMap.set(attachmentId, {
              data: arrayBuffer,
              type: blob.type,
            });
          }
        }
      }
    }
    return attachmentMap;
  }
}
