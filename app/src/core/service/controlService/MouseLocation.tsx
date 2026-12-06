import { Vector } from "@graphif/data-structures";

export const MouseLocation = {
  x: 0,
  y: 0,
  clientX: 0,
  clientY: 0,
  hasPointerMoved: false,
  init() {
    const updateFromPointerEvent = (event: PointerEvent) => {
      MouseLocation.hasPointerMoved = true;
      MouseLocation.clientX = event.clientX;
      MouseLocation.clientY = event.clientY;
      if (event.target instanceof HTMLCanvasElement) {
        const rect = event.target.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          MouseLocation.x = ((event.clientX - rect.left) * event.target.clientWidth) / rect.width;
          MouseLocation.y = ((event.clientY - rect.top) * event.target.clientHeight) / rect.height;
        }
      }
    };
    window.addEventListener("pointermove", updateFromPointerEvent);
    window.addEventListener("pointerdown", updateFromPointerEvent);
  },
  /**
   * 返回视野坐标系中的鼠标位置
   * 注意：此处返回的是 view 坐标系中的位置
   * @returns
   */
  vector(): Vector {
    return new Vector(this.x, this.y);
  },
  clientVector(): Vector {
    return new Vector(this.clientX, this.clientY);
  },
};
