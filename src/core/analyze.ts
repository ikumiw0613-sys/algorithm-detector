import type { Node, Parser } from "web-tree-sitter";
import { createPythonParser, inspectPython } from "../parsers/python.ts";
import { AnalysisError } from "./errors.ts";
import { registry, type Registry, type RegisteredDetection } from "./registry.ts";
import type {
  AnalysisDiagnostic, AnalysisResult, Analyzer, DetectionResult, Detector,
} from "./types.ts";

export interface AnalyzerOptions {
  pythonGrammar: Uint8Array;
  runtimeWasmUrl?: string;
}

export async function createAnalyzer(options: AnalyzerOptions): Promise<Analyzer<RegisteredDetection>> {
  const parser = await createPythonParser(options.pythonGrammar, options.runtimeWasmUrl);
  return createPythonAnalyzer(parser, registry);
}

function validEvidence(raw: Record<string, number>) {
  const evidence = Object.fromEntries(Object.entries(raw));
  if (Object.values(evidence).some(line => !Number.isSafeInteger(line) || line < 1)) {
    throw new AnalysisError("DETECTOR_FAILED");
  }
  return evidence;
}

function runDetectors<R extends DetectionResult>(root: Node, detectors: Detector<R>[]) {
  const detections: AnalysisResult<R>["detections"] = [];
  const diagnostics: AnalysisDiagnostic[] = [];
  try {
    for (const detector of detectors) {
      const output = detector.analyze
        ? detector.analyze(root)
        : { detections: detector.detect(root) };
      for (const result of output.detections) {
        const { confidence } = result;
        const evidence = validEvidence(result.evidence);
        if (result.algorithm !== detector.displayName ||
            (confidence !== "high" && confidence !== "medium")) {
          throw new AnalysisError("DETECTOR_FAILED");
        }
        // 検出器の余分なプロパティを転送しない。固有の根拠のキーはコピー前と同じ。
        detections.push({
          algorithmId: detector.id,
          algorithm: detector.displayName,
          confidence,
          evidence,
        } as R & { algorithmId: string });
      }
      for (const diagnostic of output.diagnostics ?? []) {
        const evidence = validEvidence(diagnostic.evidence);
        if (diagnostic.algorithm !== detector.displayName ||
            diagnostic.kind !== "incomplete" ||
            !/^[a-z][a-z0-9_]*$/.test(diagnostic.reason)) {
          throw new AnalysisError("DETECTOR_FAILED");
        }
        diagnostics.push({
          algorithmId: detector.id,
          algorithm: detector.displayName,
          kind: diagnostic.kind,
          reason: diagnostic.reason,
          evidence,
        });
      }
    }
    return { detections, diagnostics };
  } catch {
    // 一部の検出器だけ成功した場合も、部分的な結果を正常値として返さない。
    throw new AnalysisError("DETECTOR_FAILED");
  }
}

// Parser の所有権を受け取る。テストでも本番と同じ処理に独立した Registry を渡せる。
export function createPythonAnalyzer<R extends DetectionResult>(
  parser: Parser,
  detectors: Registry<R>,
): Analyzer<R> {
  let disposed = false;
  let busy = false;
  return {
    analyze({ language, source, detectors: ids }) {
      if (disposed) throw new AnalysisError("DISPOSED");
      if (busy) throw new AnalysisError("BUSY");
      if (language !== "python") throw new AnalysisError("UNSUPPORTED_LANGUAGE");
      const selected = detectors.select(language, ids);
      if (!source.trim()) throw new AnalysisError("EMPTY_INPUT");

      busy = true;
      try {
        const { detections, diagnostics } = inspectPython(parser, source, root => runDetectors(root, selected));
        return diagnostics.length
          ? { language, detections, diagnostics }
          : { language, detections };
      } finally {
        busy = false;
      }
    },
    dispose() {
      if (busy) throw new AnalysisError("BUSY");
      if (disposed) return;
      disposed = true;
      parser.delete();
    },
  };
}
