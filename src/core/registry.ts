import { bfsDetector } from "../detectors/python/bfs/index.ts";
import { dfsDetector } from "../detectors/python/dfs/index.ts";
import { binarySearchDetector } from "../detectors/python/binary-search/index.ts";
import { prefixSumDetector } from "../detectors/python/prefix-sum/index.ts";
import { unionFindDetector } from "../detectors/python/union-find/index.ts";
import { dijkstraDetector } from "../detectors/python/dijkstra/index.ts";
import { AnalysisError } from "./errors.ts";
import type { DetectionResult, Detector, DetectorInfo } from "./types.ts";

export class Registry<Result extends DetectionResult = DetectionResult> {
  private readonly languages = new Map<string, Map<string, Detector<Result>>>();

  constructor(detectors: readonly Detector<Result>[]) {
    for (const detector of detectors) {
      const { language, id } = detector;
      if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)) {
        throw new AnalysisError("INVALID_DETECTOR_ID");
      }
      const group = this.languages.get(language) ?? new Map<string, Detector<Result>>();
      if (group.has(id)) throw new AnalysisError("DUPLICATE_DETECTOR");
      group.set(id, detector);
      this.languages.set(language, group);
    }
  }

  select(language: string, ids?: readonly string[]): Detector<Result>[] {
    const group = this.languages.get(language);
    if (!group) throw new AnalysisError("UNSUPPORTED_LANGUAGE");
    if (!ids) return [...group.values()];

    const requested = new Set(ids);
    for (const id of requested) {
      if (!group.has(id)) throw new AnalysisError("UNKNOWN_DETECTOR");
    }
    // 指定順や重複によらず、登録順に各検出器を一度だけ実行する。
    return [...group.values()].filter(detector => requested.has(detector.id));
  }

  list(language: string): DetectorInfo[] {
    return this.select(language).map(({ language, id, displayName }) => ({
      language, id, displayName,
    }));
  }
}

// ここに追加すると、公開 API の戻り値にも固有の evidence 型が反映される。
const detectors = [
  bfsDetector,
  dfsDetector,
  binarySearchDetector,
  prefixSumDetector,
  unionFindDetector,
  dijkstraDetector,
] as const;
export type RegisteredDetection = ReturnType<typeof detectors[number]["detect"]>[number];
export const registry = new Registry<RegisteredDetection>(detectors);

export function listDetectors(language: string): DetectorInfo[] {
  return registry.list(language);
}
