(() => {
  const text = __FLUX_DRAFT__;
  const key = "__FLUX_REQUEST__";
  if (location.hostname !== "127.0.0.1" || sessionStorage.getItem(key)) return;
  clearInterval(window.fluxComposerTimer);
  let remaining = 100;
  window.fluxComposerTimer = setInterval(() => {
    const editor = Array.from(document.querySelectorAll('[data-composer-input][contenteditable="true"]')).find(
      (element) => element.getClientRects().length,
    );
    if (editor) {
      clearInterval(window.fluxComposerTimer);
      editor.focus();
      const selection = window.getSelection();
      selection.selectAllChildren(editor);
      selection.collapseToEnd();
      if (document.execCommand("insertText", false, (editor.textContent.trim() ? "\n" : "") + text)) {
        sessionStorage.setItem(key, "1");
      }
    } else if (--remaining === 0) {
      clearInterval(window.fluxComposerTimer);
    }
  }, 150);
})();
