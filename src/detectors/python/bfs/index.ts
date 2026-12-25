import type { Detector } from "../../../core/types.ts";
import {
  analyzeBfs, detectBfs, diagnoseBfs, type BfsDetection, type BfsDiagnostic,
} from "./detect.ts";

export { analyzeBfs, detectBfs, diagnoseBfs, type BfsDetection, type BfsDiagnostic };

export const bfsDetector = {
  id: "bfs",
  language: "python",
  displayName: "BFS",
  detect: detectBfs,
  analyze: analyzeBfs,
} as const satisfies Detector<BfsDetection>;
