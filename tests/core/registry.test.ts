import { expect, it } from "vitest";
import { listDetectors, type Detector } from "../../src/index.ts";
import { Registry } from "../../src/core/registry.ts";

function dummy(id: string, language = "python"): Detector {
  return { id, language, displayName: id.toUpperCase(), detect: () => [] };
}

it("公開一覧は検出関数を含まず、呼び出し元の変更が残らない", () => {
  const items = listDetectors("python");
  expect(items).toEqual([
    { id: "bfs", language: "python", displayName: "BFS" },
    { id: "dfs", language: "python", displayName: "DFS" },
    { id: "binary-search", language: "python", displayName: "Binary Search" },
    { id: "prefix-sum", language: "python", displayName: "Prefix Sum" },
    { id: "union-find", language: "python", displayName: "Union-Find" },
    { id: "dijkstra", language: "python", displayName: "Dijkstra" },
  ]);
  items.pop();
  expect(listDetectors("python")).toHaveLength(6);
});

it("同一言語での重複登録を拒否する", () => {
  expect(() => new Registry([dummy("a"), dummy("a")]))
    .toThrowError(expect.objectContaining({ code: "DUPLICATE_DETECTOR" }));
});

it("同じIDを別の言語ごとに管理する", () => {
  const registry = new Registry([dummy("a"), dummy("a", "other"), dummy("b")]);
  expect(registry.list("other")).toEqual([{ id: "a", language: "other", displayName: "A" }]);
  expect(registry.select("python").map(d => d.id)).toEqual(["a", "b"]);
  expect(() => registry.select("other", ["b"])).toThrow("Unknown detector");
});

it("登録順で絞り込み、指定の重複を除く", () => {
  const registry = new Registry([dummy("z"), dummy("b"), dummy("a")]);
  expect(registry.select("python", ["a", "z", "a"]).map(d => d.id)).toEqual(["z", "a"]);
  expect(registry.select("python", [])).toEqual([]);
});

it("表示名と区別するため小文字のIDに統一する", () => {
  expect(() => new Registry([dummy("My Detector")])).toThrow("Invalid detector ID");
});

it("未対応言語の一覧取得は失敗する", () => {
  expect(() => listDetectors("other")).toThrow("Unsupported language");
});
