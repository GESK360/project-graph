// CLI 只使用 Project 的数据与服务，不能挂载桌面组件或弹出交互对话框。
export default function unavailableDesktopUI(): never {
  throw new Error("Desktop UI is unavailable in a closed Project.");
}

export const Dialog = { buttons: unavailableDesktopUI };
export {
  unavailableDesktopUI as DialogClose,
  unavailableDesktopUI as DialogContent,
  unavailableDesktopUI as DialogDescription,
  unavailableDesktopUI as DialogFooter,
  unavailableDesktopUI as DialogHeader,
  unavailableDesktopUI as DialogTitle,
  unavailableDesktopUI as DialogTrigger,
  unavailableDesktopUI as DialogPortal,
  unavailableDesktopUI as DialogOverlay,
};
export const Telemetry = { event: unavailableDesktopUI };
