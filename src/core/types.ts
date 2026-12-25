import type { Node } from "web-tree-sitter";

export type Confidence = "high" | "medium";

export interface DetectionResult<
  Name extends string = string,
  Evidence extends Record<string, number> = Record<string, number>,
> {
  algorithm: Name;
  confidence: Confidence;
  /** キーごとに操作の開始行を記録する。先頭行は 1。 */
  evidence: Evidence;
}

export interface DetectorInfo {
  readonly language: string;
  readonly id: string;
  readonly displayName: string;
}

export interface Detector<Result extends DetectionResult = DetectionResult> extends DetectorInfo {
  readonly displayName: Result["algorithm"];
  /** root は借用。同期処理中だけ参照し、変更、破棄、保持しない。 */
  detect(root: Node): Result[];
}

export interface AnalysisRequest {
  language: string;
  source: string;
  detectors?: readonly string[];
}

export interface AnalysisResult<Result extends DetectionResult = DetectionResult> {
  language: string;
  detections: Array<Result & { algorithmId: string }>;
}

export interface Analyzer<Result extends DetectionResult = DetectionResult> {
  analyze(request: AnalysisRequest): AnalysisResult<Result>;
  dispose(): void;
}
