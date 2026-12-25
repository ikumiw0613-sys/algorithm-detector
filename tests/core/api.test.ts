import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createAnalyzer, AnalysisError, type Analyzer, type AnalysisRequest } from "../../src/index.ts";
import { loadLocalGrammar } from "../../examples/setup.ts";

const sample = `frontier = deque([private_marker])
while frontier:
    v = frontier.popleft()
    for w in edges[v]:
        if d[w] == -1:
            d[w] = d[v] + 1
            frontier.append(w)`;

const request = { language: "python", source: sample };
let analyzer: Analyzer;
beforeAll(async () => {
  analyzer = await createAnalyzer({ pythonGrammar: await loadLocalGrammar() });
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => analyzer?.dispose());

it("公開 API から BFS の ID・表示名・確信度・行番号を取得できる", () => {
  expect(analyzer.analyze(request)).toEqual({
    language: "python",
    detections: [{
      algorithmId: "bfs", algorithm: "BFS", confidence: "high",
      evidence: { deque: 1, while: 2, popleft: 3, neighbors: 4, unvisited: 5,
        mark: 6, distance: 6, append: 7 },
    }],
  });
});

it("成功時に検出が0件なら空配列を返す", () => {
  expect(analyzer.analyze({ ...request, source: "raise Exception()" }))
    .toEqual({ language: "python", detections: [] });
});

it("IDで検出器を指定でき、空の一覧では何も検出しない", () => {
  expect(analyzer.analyze({ ...request, detectors: ["bfs"] })).toEqual(analyzer.analyze(request));
  expect(analyzer.analyze({ ...request, detectors: [] }).detections).toEqual([]);
});

it("2箇所の検出結果をソース順にJSONで往復できる", () => {
  const result = analyzer.analyze({ ...request, source: sample + "\n" + sample });
  expect(result.detections.map(d => d.evidence.while)).toEqual([2, 9]);
  const json = JSON.stringify(result);
  expect(JSON.parse(json)).toEqual(result);
  expect(json).not.toContain("private_marker");
  expect(json).not.toContain("frontier");
});

it("連続した呼び出しでキューの生成情報を引き継がない", () => {
  const [creation, ...loop] = sample.split("\n");
  expect(analyzer.analyze({ ...request, source: creation }).detections).toEqual([]);
  expect(analyzer.analyze({ ...request, source: loop.join("\n") }).detections).toEqual([]);
  expect(analyzer.analyze(request).detections).toHaveLength(1);
});

const failures: [Partial<AnalysisRequest>, string][] = [
  [{ source: "" }, "EMPTY_INPUT"],
  [{ source: "  \n\t" }, "EMPTY_INPUT"],
  [{ language: "other" }, "UNSUPPORTED_LANGUAGE"],
  [{ detectors: ["bfs", "missing"] }, "UNKNOWN_DETECTOR"],
  [{ source: "private_marker = (" }, "SYNTAX_ERROR"],
  [{ source: "x".repeat(128_001) }, "INPUT_TOO_LARGE"],
];

it.each(failures)("失敗を0件と区別する #%#", (input, code) => {
  const analyze = () => analyzer.analyze({ ...request, ...input });
  expect(analyze).toThrowError(expect.objectContaining({ code }));
});

it("正常時も構文エラー時も提出内容をログやエラーに含めない", () => {
  const logs = (["log", "warn", "error", "info", "debug"] as const)
    .map(key => vi.spyOn(console, key).mockImplementation(() => {}));
  analyzer.analyze(request);
  const error = getError(() => analyzer.analyze({ ...request, source: "private_marker = (" }));
  expect(error).toBeInstanceOf(AnalysisError);
  expect(String(error) + JSON.stringify(error)).not.toContain("private_marker");
  expect(error.cause).toBeUndefined();
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

function getError(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
  throw new Error("Expected an error");
}
