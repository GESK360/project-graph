export type PenStrokeClusterInput = {
  ref: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: number[];
};

export type PenStrokeCluster = {
  count: number;
  color?: number[];
  bounds: { x: number; y: number; width: number; height: number };
  refs: string[];
};

/**
 * Group PenStrokes into spatial proximity clusters (optionally separated by color),
 * sorted top-to-bottom then left-to-right for predictable AI consumption.
 */
export function clusterPenStrokes(
  items: readonly PenStrokeClusterInput[],
  options: { padding?: number; splitByColor?: boolean } = {},
): PenStrokeCluster[] {
  if (items.length === 0) return [];
  const padding = Math.min(500, Math.max(0, Number.isFinite(options.padding) ? Number(options.padding) : 30));
  const splitByColor = options.splitByColor ?? true;

  const boxes = items.map((item) => ({
    x1: item.x,
    y1: item.y,
    x2: item.x + item.width,
    y2: item.y + item.height,
    colorKey: Array.isArray(item.color) ? item.color.join(",") : "",
  }));

  const visited = new Uint8Array(items.length);
  const clusters: PenStrokeCluster[] = [];

  for (let i = 0; i < items.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const queue = [i];
    const memberIndices: number[] = [];
    const seedColorKey = boxes[i].colorKey;

    while (queue.length > 0) {
      const current = queue.shift()!;
      memberIndices.push(current);
      const b1 = boxes[current];
      for (let j = 0; j < items.length; j++) {
        if (visited[j]) continue;
        if (splitByColor && boxes[j].colorKey !== seedColorKey) continue;
        const b2 = boxes[j];
        if (b1.x2 + padding < b2.x1 || b2.x2 + padding < b1.x1 || b1.y2 + padding < b2.y1 || b2.y2 + padding < b1.y1) {
          continue;
        }
        visited[j] = 1;
        queue.push(j);
      }
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const refs: string[] = [];
    for (const idx of memberIndices) {
      const b = boxes[idx];
      minX = Math.min(minX, b.x1);
      minY = Math.min(minY, b.y1);
      maxX = Math.max(maxX, b.x2);
      maxY = Math.max(maxY, b.y2);
      refs.push(items[idx].ref);
    }

    const cluster: PenStrokeCluster = {
      count: refs.length,
      bounds: {
        x: Math.round(minX * 100) / 100,
        y: Math.round(minY * 100) / 100,
        width: Math.round(Math.max(0, maxX - minX) * 100) / 100,
        height: Math.round(Math.max(0, maxY - minY) * 100) / 100,
      },
      refs,
    };
    if (Array.isArray(items[memberIndices[0]].color)) {
      cluster.color = items[memberIndices[0]].color;
    }
    clusters.push(cluster);
  }

  clusters.sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
  return clusters;
}
