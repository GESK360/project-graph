(() => {
  if (window !== window.top || location.hostname !== "127.0.0.1" || window.dshDesktop) return;
  let current = Object.freeze({ phase: "idle" });
  const listeners = new Set();
  // Only the presentation contract is exposed. The host confirms and installs releases.
  const updates = Object.freeze({
    async status() {
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async open() {
      location.assign("/__flux_graph__/updates");
    },
  });
  window.dshDesktop = Object.freeze({ protocolVersion: 1, updates });
  window.__fluxUpdate = (state) => {
    current = Object.freeze(state);
    for (const notify of listeners) notify(current);
  };
})();
