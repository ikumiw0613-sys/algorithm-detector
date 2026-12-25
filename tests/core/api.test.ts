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

it("6種類の検出器を共有 AST で実行し、ID で選択できる", () => {
  const source = sample + `
from bisect import bisect_right as boundary
from itertools import accumulate
from atcoder.dsu import DSU
from heapq import heappop, heappush
private_sums = list(accumulate(xs))
pos = boundary(private_sums, limit)
groups = DSU(n)
groups.merge(a, b)
def visit(node):
    for child in tree[node]: visit(child)
while tasks:
    elapsed, here = heappop(tasks)
    if elapsed != dist[here]: continue
    for dest, weight in roads[here]:
        new_cost = elapsed + weight
        if new_cost < dist[dest]:
            dist[dest] = new_cost
            heappush(tasks, (new_cost, dest))`;
  const result = analyzer.analyze({ ...request, source });
  const ids = ["bfs", "dfs", "binary-search", "prefix-sum", "union-find", "dijkstra"];
  expect(result.detections.map(d => d.algorithmId)).toEqual(ids);
  for (const [i, detector] of ids.entries()) {
    const selected = analyzer.analyze({ ...request, source, detectors: [detector] });
    expect(selected.detections).toEqual([result.detections[i]]);
  }
  expect(JSON.stringify(result)).not.toContain("private_");
});

it("import だけでは検出せず、別の解析に別名を持ち越さない", () => {
  const source = "from bisect import bisect_left as f\nimport itertools, heapq\nfrom atcoder.dsu import DSU";
  expect(analyzer.analyze({ ...request, source }).detections).toEqual([]);
  expect(analyzer.analyze({ ...request, source: "f(xs,k)\nDSU(100)\nitertools.accumulate(xs)" }).detections)
    .toEqual([]);
});

it("BFS と DFS の混在、選択実行、本文の非開示", () => {
  const source = sample + `\ndef private_walk(v, p):
    for w in adj[v]:
        if w != p: private_walk(w, v)`;
  const both = analyzer.analyze({ ...request, source });
  expect(both.detections.map(d => d.algorithmId)).toEqual(["bfs", "dfs"]);
  const only = analyzer.analyze({ ...request, source, detectors: ["dfs"] });
  expect(only.detections).toEqual([{
    algorithmId: "dfs", algorithm: "DFS", confidence: "high",
    evidence: { function: 8, neighbors: 9, parent: 10, recurse: 10 },
  }]);
  expect(JSON.stringify(both)).not.toContain("private_walk");
  expect(analyzer.analyze({ ...request, detectors: ["dfs"] }).detections).toEqual([]);
});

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

it("不完全な BFS は通常の detections に入れず diagnostics に分離して返す", () => {
  const source = `private_q = deque([start])
while private_q:
    v = private_q.popleft()
    for w in adj[v]:
        if not seen[w]:
            private_q.append(w)
def walk(node, prev):
    for child in tree[node]:
        if child != prev:
            walk(child, node)`;
  const full = analyzer.analyze({ ...request, source });
  expect(full.detections.map(d => d.algorithmId)).toEqual(["dfs"]);
  expect(full.diagnostics).toEqual([{
    algorithmId: "bfs",
    algorithm: "BFS",
    kind: "incomplete",
    reason: "missing_visit_mark",
    evidence: { deque: 1, while: 2, popleft: 3, neighbors: 4, unvisited: 5, append: 6 },
  }]);
  expect(JSON.stringify(full)).not.toContain("private_q");
  expect(analyzer.analyze({ ...request, source, detectors: ["dfs"] }).diagnostics).toBeUndefined();
  expect(analyzer.analyze({ ...request, source, detectors: ["bfs"] })).toEqual({
    language: "python",
    detections: [],
    diagnostics: full.diagnostics,
  });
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
