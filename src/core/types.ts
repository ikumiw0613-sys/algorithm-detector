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

export interface DiagnosticResult<
  Name extends string = string,
  Reason extends string = string,
  Evidence extends Record<string, number> = Record<string, number>,
> {
  algorithm: Name;
  kind: "incomplete";
  reason: Reason;
  /** キーごとに操作の開始行を記録する。先頭行は 1。 */
  evidence: Evidence;
}

export interface DetectorInfo {
  readonly language: string;
  readonly id: string;
  readonly displayName: string;
}

export interface DetectorOutput<Result extends DetectionResult = DetectionResult> {
  detections: Result[];
  diagnostics?: DiagnosticResult<Result["algorithm"]>[];
}

export interface Detector<Result extends DetectionResult = DetectionResult> extends DetectorInfo {
  readonly displayName: Result["algorithm"];
  /** root は借用。同期処理中だけ参照し、変更、破棄、保持しない。 */
  detect(root: Node): Result[];
  /** 1回の走査で検出結果と診断情報を同時に返す任意フック。 */
  analyze?(root: Node): DetectorOutput<Result>;
}

export interface AnalysisRequest {
  language: string;
  source: string;
  detectors?: readonly string[];
}

export type AnalysisDiagnostic<Result extends DiagnosticResult = DiagnosticResult> =
  Result & { algorithmId: string };

export interface AnalysisResult<Result extends DetectionResult = DetectionResult> {
  language: string;
  detections: Array<Result & { algorithmId: string }>;
  diagnostics?: AnalysisDiagnostic[];
}

export interface Analyzer<Result extends DetectionResult = DetectionResult> {
  analyze(request: AnalysisRequest): AnalysisResult<Result>;
  dispose(): void;
}
