import { Color, Vector } from "@graphif/data-structures";
// import { ControllerKeyboardOnly } from "@/core/service/controlService/controller/concrete/ControllerKeyboardOnly";
// ...
import { Project, service } from "@/core/Project";
import { ControllerAssociationReshapeClass } from "@/core/service/controlService/controller/concrete/ControllerAssociationReshape";
import { ControllerCameraClass } from "@/core/service/controlService/controller/concrete/ControllerCamera";
import { ControllerCuttingClass } from "@/core/service/controlService/controller/concrete/ControllerCutting";
import { ControllerEdgeEditClass } from "@/core/service/controlService/controller/concrete/ControllerEdgeEdit";
import { ControllerEntityClickSelectAndMoveClass } from "@/core/service/controlService/controller/concrete/ControllerEntityClickSelectAndMove";
import { ControllerEntityCreateClass } from "@/core/service/controlService/controller/concrete/ControllerEntityCreate";
import { ControllerLayerMovingClass } from "@/core/service/controlService/controller/concrete/ControllerEntityLayerMoving";
import { ControllerEntityResizeClass } from "@/core/service/controlService/controller/concrete/ControllerEntityResize";
import { ControllerExtensionEntityClickClass } from "@/core/service/controlService/controller/concrete/ControllerExtensionEntityClick";
import { ControllerImageScaleClass } from "@/core/service/controlService/controller/concrete/ControllerImageScale";
import { ControllerNodeConnectionClass } from "@/core/service/controlService/controller/concrete/ControllerNodeConnection";
import { ControllerNodeEditClass } from "@/core/service/controlService/controller/concrete/ControllerNodeEdit";
import { ControllerPenStrokeControlClass } from "@/core/service/controlService/controller/concrete/ControllerPenStrokeControl";
import { ControllerPenStrokeDrawingClass } from "@/core/service/controlService/controller/concrete/ControllerPenStrokeDrawing";
import { ControllerRectangleSelectClass } from "@/core/service/controlService/controller/concrete/ControllerRectangleSelect";
import { ControllerSectionEditClass } from "@/core/service/controlService/controller/concrete/ControllerSectionEdit";
import type { BranchFoldSide, SectionFoldBadge } from "@/core/stage/stageManager/StageManager";
import { extendHeaderGrid, findGridControl } from "@/core/stage/stageManager/concreteMethods/HeaderGrid";
import { buildPenCursorCssValue, CursorNameEnum } from "@/types/cursors";
import { isMac } from "@/utils/platform";
import { Settings } from "../../Settings";
import { ControllerClass } from "./ControllerClass";
import { ControllerInput } from "./ControllerInput";
import { InkTransform } from "./InkTransform";
import { TableInteraction } from "./TableInteraction";
import { clearTextSelection } from "@/core/stage/stageObject/entity/TextFormatting";
import { linkAt } from "@/core/stage/stageObject/entity/TextLinks";

const CONCRETE_CONTROLLER_ENTRIES: ReadonlyArray<{ id: string; Ctor: new (project: Project) => ControllerClass }> =
  Object.values(import.meta.glob("./concrete/*.tsx", { eager: true }))
    .map((module) => Object.entries(module as Record<string, unknown>).find(([k]) => k.includes("Class")))
    .filter((entry): entry is [string, unknown] => Boolean(entry))
    .map(([k, v]) => {
      const rawId = k.replace("Controller", "").replace("Class", "");
      const id = rawId[0].toLowerCase() + rawId.slice(1);
      return { id, Ctor: v as new (project: Project) => ControllerClass };
    });

/**
 * 控制器，控制鼠标、键盘事件
 *
 * 所有具体的控制功能逻辑都封装在控制器对象中
 */
@service("controller")
export class Controller {
  readonly ink: InkTransform;
  readonly tables: TableInteraction;
  private inkCursor?: string;
  private linkPress?: { view: Vector; hit: NonNullable<ReturnType<typeof linkAt>>; direct: boolean };
  private currentCursorName: CursorNameEnum = CursorNameEnum.Default;
  private appliedCanvasCursor = "";
  public isPointerInsideCanvas = false;

  private resolveDefaultCanvasCursor(): string {
    if (!Settings.viewerMode && Settings.mouseLeftMode === "draw" && Settings.handwritingActiveTool !== "eraser") {
      let color = this.penStrokeDrawing?.getCurrentStrokeColor() ?? Color.Transparent;
      if (color.a === 0) {
        color = this.project.stageStyleManager?.currentStyle?.StageObjectBorder ?? Color.White;
      }
      return buildPenCursorCssValue(color);
    }
    return CursorNameEnum.Default;
  }

  public syncCanvasCursor() {
    const nextCursor = this.ink?.shape
      ? "crosshair"
      : (this.inkCursor ??
        (this.currentCursorName === CursorNameEnum.Default
          ? this.resolveDefaultCanvasCursor()
          : this.currentCursorName));
    if (nextCursor === this.appliedCanvasCursor) return;
    this.appliedCanvasCursor = nextCursor;
    this.project.canvas.element.style.cursor = nextCursor;
  }

  setCursorName(name: CursorNameEnum) {
    this.currentCursorName = name;
    this.syncCanvasCursor();
  }

  // 检测正在按下的键
  readonly pressingKeySet: Set<string> = new Set();
  pressingKeysString(): string {
    let res = "";
    for (const key of this.pressingKeySet) {
      res += `[${key}]` + " ";
    }
    return res;
  }

  /**
   * 是否正在进行移动(拖拽旋转)连线的操作
   */

  isMovingEdge = false;
  /**
   * 为移动节点做准备，移动时，记录每上一帧移动的位置
   */

  lastMoveLocation = Vector.getZero();
  /**
   * 当前的鼠标的位置
   */

  mouseLocation = Vector.getZero();

  /**
   * 有时需要锁定相机，比如 编辑节点时
   */

  isCameraLocked = false;

  /**
   * 上次选中的节点
   * 仅为 Ctrl交叉选择使用
   */
  readonly lastSelectedEntityUUID: Set<string> = new Set();
  readonly lastSelectedEdgeUUID: Set<string> = new Set();

  private readonly input: ControllerInput;
  private autoStylusDrawMode = false;
  private settingModeFromPointer = false;
  private readonly settingsUnwatchers: Array<() => void> = [];
  private readonly controllers: ControllerClass[] = [];
  private isCameraPointerGesture = false;
  private pressedBranchBadge: { branch: BranchFoldSide; view: Vector; dragged: boolean } | null = null;
  private pressedSectionFoldBadge: { badge: SectionFoldBadge; view: Vector; dragged: boolean } | null = null;
  private pressedGridControl: ReturnType<typeof findGridControl>;
  public branchFoldPointer: Vector | undefined;
  public sectionFoldPointer: Vector | undefined;

  lastClickTime = 0;
  lastClickLocation = Vector.getZero();

  readonly isMouseDown: boolean[] = [false, false, false];

  private lastManipulateTime = performance.now();

  /**
   * 重置渲染倒计时器
   * 触发了一次操作，记录时间
   */
  public resetCountdownTimer() {
    this.lastManipulateTime = performance.now();
  }

  /**
   * 检测是否已经有挺长一段时间没有操作了
   * 进而决定不刷新屏幕
   */
  isManipulateOverTime() {
    return performance.now() - this.lastManipulateTime > Settings.renderOverTimeWhenNoManipulateTime * 1000;
  }

  /**
   * 悬浮提示的边缘距离
   */
  readonly edgeHoverTolerance = 10;

  private cancelInput(location: Vector) {
    this.inkCursor = undefined;
    this.linkPress = undefined;
    this.tables.cancel();
    this.ink.cancel();
    this.pressingKeySet.clear();
    this.project.camera.stopImmediately();
    this.camera.cancelGesture();
    this.isMouseDown.fill(false);
    this.isMovingEdge = false;
    this.isCameraPointerGesture = false;
    this.isPointerInsideCanvas = false;
    this.pressedBranchBadge = null;
    this.pressedGridControl = undefined;
    this.pressedSectionFoldBadge = null;
    this.branchFoldPointer = undefined;
    for (const controller of this.controllers) controller.mouseMoveOutWindowForcedShutdown(location);
    this.setCursorName(CursorNameEnum.Default);
  }

  private dispatch(callback: (controller: ControllerClass) => void) {
    for (const controller of this.controllers) {
      if (controller.shouldHandleInteraction) callback(controller);
    }
  }

  /**
   * 初始化函数在页面挂在的时候调用，将事件绑定到Canvas上
   * @param this.project.canvas.element
   */
  private updateModeForPointer(event: PointerEvent) {
    if (Settings.viewerMode) return;
    if (event.pointerType === "pen") {
      this.autoStylusDrawMode = true;
      if (Settings.mouseLeftMode !== "draw") {
        this.settingModeFromPointer = true;
        Settings.mouseLeftMode = "draw";
        this.settingModeFromPointer = false;
      }
    } else if (event.pointerType === "mouse" && this.autoStylusDrawMode) {
      this.autoStylusDrawMode = false;
      this.settingModeFromPointer = true;
      Settings.mouseLeftMode = "selectAndMove";
      this.settingModeFromPointer = false;
      this.setCursorName(CursorNameEnum.Default);
    }
  }

  public setHandwritingMode(enabled: boolean) {
    this.ink.cancel();
    this.autoStylusDrawMode = false;
    this.settingModeFromPointer = true;
    Settings.mouseLeftMode = enabled ? "draw" : "selectAndMove";
    this.settingModeFromPointer = false;
  }

  constructor(private readonly project: Project) {
    this.ink = new InkTransform(project);
    this.tables = new TableInteraction(project);
    // 所有的具体的功能逻辑封装成控制器对象（模块级预扫描一次，避免每次打开页面重复扫描 glob）
    for (const { id, Ctor } of CONCRETE_CONTROLLER_ENTRIES) {
      const inst = new Ctor(this.project);
      (this as Record<string, unknown>)[id] = inst;
      this.controllers.push(inst);
    }
    let initializing = true;
    const syncCursorIfReady = () => {
      if (!initializing) this.syncCanvasCursor();
    };
    this.settingsUnwatchers.push(
      Settings.watch("mouseLeftMode", () => {
        if (Settings.mouseLeftMode !== "selectAndMove") this.ink.cancel();
        if (!this.settingModeFromPointer) this.autoStylusDrawMode = false;
        syncCursorIfReady();
      }),
      Settings.watch("handwritingActiveTool", syncCursorIfReady),
      Settings.watch("handwritingPens", syncCursorIfReady),
      Settings.watch("autoFillPenStrokeColor", syncCursorIfReady),
      Settings.watch("autoFillPenStrokeColorEnable", syncCursorIfReady),
      Settings.watch("viewerMode", () => {
        if (Settings.viewerMode) this.ink.cancel();
        syncCursorIfReady();
      }),
      Settings.watch("theme", syncCursorIfReady),
    );
    initializing = false;
    this.syncCanvasCursor();
    this.input = new ControllerInput(project.canvas.element, (x, y) => project.canvas.clientToView(x, y), {
      down: (event) => {
        this.isPointerInsideCanvas = true;
        if (!this.ink.shape) this.updateModeForPointer(event);
        this.mousedown(event);
        if (
          event.button === 0 &&
          !this.camera.isPreGrabbingWhenSpace &&
          !event.altKey &&
          this.ink.down(new Vector(event.clientX, event.clientY))
        )
          return;
        this.camera.mousedown(event);
        this.isCameraPointerGesture = this.camera.isUsingMouseGrabMove;
        this.linkPress = undefined;
        if (
          event.button === 0 &&
          !this.isCameraPointerGesture &&
          !event.altKey &&
          !event.shiftKey &&
          Settings.mouseLeftMode === "selectAndMove"
        ) {
          const view = new Vector(event.clientX, event.clientY);
          const hit = linkAt(project, view);
          if (hit) {
            this.linkPress = { view, hit, direct: event.ctrlKey || (isMac && event.metaKey) };
            if (this.linkPress.direct) return;
          }
        }
        if (
          !this.isCameraPointerGesture &&
          event.button === 0 &&
          !Settings.viewerMode &&
          Settings.mouseLeftMode === "selectAndMove"
        ) {
          const view = new Vector(event.clientX, event.clientY);
          if (!event.altKey && this.tables.down(view, event)) return;
          this.pressedGridControl = findGridControl(project, view);
          if (this.pressedGridControl) return;
          const sectionBadge = project.stageManager.findSectionFoldBadge(view, this.sectionFoldPointer);
          if (sectionBadge) {
            this.pressedSectionFoldBadge = { badge: sectionBadge, view, dragged: false };
            return;
          }
          const branch = project.stageManager.findBranchFoldBadge(view, this.branchFoldPointer);
          if (branch) {
            this.pressedBranchBadge = { branch, view, dragged: false };
            return;
          }
        }
        this.branchFoldPointer = undefined;
        this.sectionFoldPointer = undefined;
        if (!this.isCameraPointerGesture)
          this.dispatch((c) => {
            if (c !== this.camera) c.mousedown(event);
          });
      },
      move: (event) => {
        this.isPointerInsideCanvas = true;
        if (!this.ink.shape) this.updateModeForPointer(event);
        this.resetCountdownTimer();
        const view = new Vector(event.clientX, event.clientY);
        if (this.ink.move(view) || this.tables.move(view)) return;
        if (this.linkPress && this.linkPress.view.distance(view) > 5) this.linkPress = undefined;
        this.inkCursor = this.ink.shape
          ? undefined
          : (this.ink.cursor(view) ??
            this.tables.cursor(view) ??
            (event.buttons === 0 && Settings.mouseLeftMode === "selectAndMove" && linkAt(project, view)
              ? "pointer"
              : undefined));
        this.syncCanvasCursor();
        if (this.pressedGridControl) return;
        if (this.pressedBranchBadge) {
          if (view.distance(this.pressedBranchBadge.view) > 5) this.pressedBranchBadge.dragged = true;
          return;
        }
        if (this.pressedSectionFoldBadge) {
          if (view.distance(this.pressedSectionFoldBadge.view) > 5) this.pressedSectionFoldBadge.dragged = true;
          return;
        }
        this.branchFoldPointer =
          event.buttons === 0 && Settings.mouseLeftMode === "selectAndMove" && !Settings.viewerMode ? view : undefined;
        this.sectionFoldPointer =
          event.buttons === 0 && Settings.mouseLeftMode === "selectAndMove" && !Settings.viewerMode ? view : undefined;
        if (this.isCameraPointerGesture) this.camera.mousemove(event);
        else this.dispatch((c) => c.mousemove(event));
      },
      leave: () => {
        this.isPointerInsideCanvas = false;
        this.branchFoldPointer = undefined;
        this.sectionFoldPointer = undefined;
        this.resetCountdownTimer();
      },
      up: (event) => {
        this.mouseup(event);
        const link = this.linkPress;
        this.linkPress = undefined;
        if (link && event.button === 0) {
          const view = new Vector(event.clientX, event.clientY);
          const hit = view.distance(link.view) <= 5 ? linkAt(project, view) : undefined;
          if (hit && hit.node === link.hit.node && hit.range.from === link.hit.range.from) {
            if (!link.direct) this.dispatch((c) => c.mouseup(event));
            void import("@/components/link-editor").then(({ openLinkEditor, openWebLink }) => {
              if (link.direct) openWebLink(hit.url);
              else openLinkEditor(project, hit);
            });
            return true;
          }
        }
        if (event.button === 0 && this.ink.up(new Vector(event.clientX, event.clientY))) return true;
        if (event.button === 0) {
          const tableAction = this.tables.up(new Vector(event.clientX, event.clientY));
          if (tableAction) return tableAction !== "title";
        }
        if (this.pressedGridControl) {
          const { root, axis } = this.pressedGridControl;
          this.pressedGridControl = undefined;
          const hit = findGridControl(project, new Vector(event.clientX, event.clientY));
          if (!Settings.viewerMode && hit?.root === root && hit.axis === axis) extendHeaderGrid(project, root, axis);
          return true;
        }
        const badge = this.pressedBranchBadge;
        if (badge) {
          this.pressedBranchBadge = null;
          const view = new Vector(event.clientX, event.clientY);
          if (
            !Settings.viewerMode &&
            Settings.mouseLeftMode === "selectAndMove" &&
            !badge.dragged &&
            view.distance(badge.view) <= 5
          ) {
            const branch = project.stageManager.findBranchFoldBadge(view, this.branchFoldPointer);
            if (branch?.source === badge.branch.source && branch.side === badge.branch.side) {
              project.stageManager.toggleBranchCollapse(branch);
            }
          }
          this.branchFoldPointer = undefined;
          return true;
        }
        const sectionBadge = this.pressedSectionFoldBadge;
        if (sectionBadge) {
          this.pressedSectionFoldBadge = null;
          const view = new Vector(event.clientX, event.clientY);
          if (
            !Settings.viewerMode &&
            Settings.mouseLeftMode === "selectAndMove" &&
            !sectionBadge.dragged &&
            view.distance(sectionBadge.view) <= 5
          ) {
            const badge = project.stageManager.findSectionFoldBadge(view, this.sectionFoldPointer);
            if (badge?.section === sectionBadge.badge.section) {
              project.stageManager.toggleSectionCollapse(badge.section);
            }
          }
          this.sectionFoldPointer = undefined;
          return true;
        }
        if (this.isCameraPointerGesture) this.camera.mouseup(event);
        else this.dispatch((c) => c.mouseup(event));
      },
      doubleClick: (event) => {
        if (
          event.button === 0 &&
          !this.isCameraPointerGesture &&
          this.tables.doubleClick(new Vector(event.clientX, event.clientY))
        )
          return;
        if (this.isCameraPointerGesture) this.camera.mouseDoubleClick(event);
        else this.dispatch((c) => c.mouseDoubleClick(event));
      },
      wheel: (event) => {
        this.mousewheel(event);
        this.dispatch((c) => c.mousewheel(event));
      },
      keydown: (event) => {
        if (event.key === "Escape" && (this.ink.cancel() || this.tables.cancel())) return;
        this.keydown(event);
        this.dispatch((c) => c.keydown(event));
      },
      keyup: (event) => {
        this.keyup(event);
        this.dispatch((c) => c.keyup(event));
      },
      touchstart: (event) => {
        this.resetCountdownTimer();
        this.dispatch((c) => c.touchstart(event));
      },
      touchmove: (event) => {
        this.resetCountdownTimer();
        this.dispatch((c) => c.touchmove(event));
      },
      touchend: (event) => {
        this.resetCountdownTimer();
        for (const c of this.controllers) c.touchend(event);
      },
      cancel: (location) => this.cancelInput(location),
      mouseChord: () => {
        this.resetCountdownTimer();
        if (!Settings.viewerMode) Settings.mouseLeftMode = Settings.mouseLeftMode === "draw" ? "selectAndMove" : "draw";
      },
    });
  }
  dispose() {
    for (const unwatch of this.settingsUnwatchers) unwatch();
    this.settingsUnwatchers.length = 0;
    this.input.dispose();
    clearTextSelection(this.project);
    for (const controller of this.controllers) controller.dispose();
    this.controllers.length = 0;
  }

  // 以下事件处理函数仅为Controller总控制器修改重要属性使用。不涉及具体的功能逻辑。

  private mousedown(event: PointerEvent) {
    // event.preventDefault();
    this.handleMousedown(event.button, event.clientX, event.clientY);
    this.resetCountdownTimer();
  }

  private mouseup(event: PointerEvent) {
    // event.preventDefault();
    this.handleMouseup(event.button, event.clientX, event.clientY);
    this.resetCountdownTimer();
  }

  private mousewheel(event: WheelEvent) {
    event.preventDefault();
    // 禁用鼠标滚轮缩放
    this.resetCountdownTimer();
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private handleMousedown(button: number, _x: number, _y: number) {
    this.isMouseDown[button] = true;

    // 左右键按下时移除所有input焦点
    if (button === 0 || button === 2) {
      const activeElement = document.activeElement as HTMLElement;
      if (activeElement && activeElement.blur) {
        activeElement.blur();
      }
    }
  }

  private handleMouseup(button: number, x: number, y: number) {
    this.isMouseDown[button] = false;
    if (Date.now() - this.lastClickTime < 200 && this.lastClickLocation.distance(new Vector(x, y)) < 10) {
      //
    }
    this.lastClickTime = Date.now();
    this.lastClickLocation = new Vector(x, y);
  }

  private keydown(event: KeyboardEvent) {
    this.resetCountdownTimer();
    // 2025年2月1日
    // 必须要禁止ctrl f 和ctrl+g的浏览器默认行为，否则会弹出一个框
    // ctrl r 会刷新页面
    if (event.ctrlKey && (event.key === "f" || event.key === "g")) {
      event.preventDefault();
    }
    if (event.key === "F3" || event.key === "F7" || event.key === "F5") {
      // 禁用F3查找功能，防止浏览器默认行为
      // F7 插入光标浏览功能
      event.preventDefault();
    }
    if (event.key === "r" || event.key === "R") {
      // 禁用r刷新页面功能，防止浏览器默认行为
      // 如果要在开发中测试刷新，应该在DevTools界面按这个快捷键
      event.preventDefault();
    }
    // 禁止ctrl+shift+g 浏览器默认行为：查找上一个匹配项, ctrl+shift+c 打开控制台
    if (event.key === "G" || event.key === "C") {
      event.preventDefault();
    }
    if (event.key === "p") {
      // 禁用p打印功能，防止浏览器默认行为
      event.preventDefault();
    }
    if (event.key === "j") {
      // 禁用弹出下载界面功能
      event.preventDefault();
    }
    const key = event.key.toLowerCase();
    this.pressingKeySet.add(key);
  }

  private keyup(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    if (this.pressingKeySet.has(key)) {
      this.pressingKeySet.delete(key);
    }
    if (event.key === " " && isMac) {
      // 停止框选
      this.project.rectangleSelect.shutDown();
    }
    this.resetCountdownTimer();
  }
}

declare module "./Controller" {
  interface Controller {
    associationReshape: ControllerAssociationReshapeClass;
    camera: ControllerCameraClass;
    cutting: ControllerCuttingClass;
    edgeEdit: ControllerEdgeEditClass;
    entityClickSelectAndMove: ControllerEntityClickSelectAndMoveClass;
    entityCreate: ControllerEntityCreateClass;
    extensionEntityClick: ControllerExtensionEntityClickClass;
    layerMoving: ControllerLayerMovingClass;
    entityResize: ControllerEntityResizeClass;
    nodeConnection: ControllerNodeConnectionClass;
    nodeEdit: ControllerNodeEditClass;
    penStrokeControl: ControllerPenStrokeControlClass;
    penStrokeDrawing: ControllerPenStrokeDrawingClass;
    rectangleSelect: ControllerRectangleSelectClass;
    sectionEdit: ControllerSectionEditClass;
    imageScale: ControllerImageScaleClass;
  }
}
