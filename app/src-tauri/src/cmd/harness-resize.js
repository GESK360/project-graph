(() => {
  if (window !== window.top || location.hostname !== "127.0.0.1") return;
  let rule;
  let saved;
  window.__fluxResize = (width) => {
    const root = document.documentElement;
    if (!root) return;
    if (width === null) {
      if (!rule) return;
      root.style.setProperty("width", saved.width, saved.priority);
      rule.remove();
      rule = undefined;
      return;
    }
    if (!rule) {
      saved = { width: root.style.width, priority: root.style.getPropertyPriority("width") };
      rule = document.createElement("style");
      rule.id = "flux-live-resize";
      rule.textContent = `
        html { overflow: hidden !important; }
        body { width: 100% !important; margin-inline: 0 !important; contain: layout paint; }
        body > :where(div, main) { max-width: 100% !important; }
        html, body, body > :where(div, main) { transition: none !important; }
      `;
      root.appendChild(rule);
    }
    // Changing an inherited custom property invalidates styles across the whole chat.
    root.style.setProperty("width", width + "px", "important");
  };
})();
