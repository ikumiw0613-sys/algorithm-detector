import type { Detector } from "../../../core/types.ts";
import { detectDfs, type DfsDetection } from "./detect.ts";

export { detectDfs, type DfsDetection };

export const dfsDetector = {
  id: "dfs",
  language: "python",
  displayName: "DFS",
  detect: detectDfs,
} as const satisfies Detector<DfsDetection>;
