import { describe, expect, it } from "vitest";
import { clusterPenStrokes } from "./penStrokeClustering";

describe("clusterPenStrokes", () => {
  it("groups nearby strokes of the same color and separates distant or differently colored strokes", () => {
    const clusters = clusterPenStrokes(
      [
        { ref: "n10", x: 100, y: 200, width: 20, height: 10, color: [255, 0, 0, 1] },
        { ref: "n11", x: 135, y: 205, width: 15, height: 12, color: [255, 0, 0, 1] },
        { ref: "n12", x: 120, y: 202, width: 10, height: 10, color: [0, 0, 255, 1] },
        { ref: "n13", x: 10, y: 20, width: 30, height: 20, color: [0, 255, 0, 1] },
      ],
      { padding: 30, splitByColor: true },
    );

    expect(clusters).toHaveLength(3);
    expect(clusters[0]).toEqual({
      count: 1,
      color: [0, 255, 0, 1],
      bounds: { x: 10, y: 20, width: 30, height: 20 },
      refs: ["n13"],
    });
    expect(clusters[1]).toEqual({
      count: 2,
      color: [255, 0, 0, 1],
      bounds: { x: 100, y: 200, width: 50, height: 17 },
      refs: ["n10", "n11"],
    });
    expect(clusters[2]).toEqual({
      count: 1,
      color: [0, 0, 255, 1],
      bounds: { x: 120, y: 202, width: 10, height: 10 },
      refs: ["n12"],
    });
  });

  it("merges overlapping strokes across colors when splitByColor is false", () => {
    const clusters = clusterPenStrokes(
      [
        { ref: "n1", x: 0, y: 0, width: 20, height: 10, color: [255, 0, 0, 1] },
        { ref: "n2", x: 15, y: 5, width: 20, height: 10, color: [0, 0, 255, 1] },
      ],
      { padding: 10, splitByColor: false },
    );

    expect(clusters).toHaveLength(1);
    expect(clusters[0].refs).toEqual(["n1", "n2"]);
    expect(clusters[0].bounds).toEqual({ x: 0, y: 0, width: 35, height: 15 });
  });
});
