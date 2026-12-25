export { createAnalyzer, type AnalyzerOptions } from "./core/analyze.ts";
export { listDetectors, type RegisteredDetection } from "./core/registry.ts";
export { AnalysisError, type AnalysisErrorCode } from "./core/errors.ts";
export type {
  AnalysisRequest, AnalysisResult, Analyzer, Confidence, DetectionResult, Detector, DetectorInfo,
} from "./core/types.ts";
