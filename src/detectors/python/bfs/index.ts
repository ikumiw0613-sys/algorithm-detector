import type { Detector } from "../../../core/types.ts";
import { detectBfs, type BfsDetection } from "./detect.ts";

export { detectBfs, type BfsDetection };

export const bfsDetector = {
  id: "bfs",
  language: "python",
  displayName: "BFS",
  detect: detectBfs,
} as const satisfies Detector<BfsDetection>;
