import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectDijkstra } from "../../../src/detectors/python/dijkstra/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectDijkstra);
}

const graph = `import heapq
while pq:
    cost, u = heapq.heappop(pq)
    if cost > d[u]: continue
    for v, w in g[u]:
        alt = cost + w
        if alt < d[v]:
            d[v] = alt
            heapq.heappush(pq, (alt, v))`;
const grid = `from heapq import heappop as take, heappush as put
while q:
    z, y, x = take(q)
    if z != ds[y][x]: continue
    for dy, dx in dirs:
        ny,nx = y+dy,x+dx
        if not (0<=ny<h and 0<=nx<w): continue
        nd = z + grid[ny][nx]
        if ds[ny][nx] > nd:
            ds[ny][nx] = nd
            put(q,(nd,ny,nx))`;

it("取り出し・古い距離の除外・緩和・再投入", () => {
  expect(detect(graph)).toEqual([{
    algorithm: "Dijkstra", confidence: "high", evidence: {
      while: 2, pop: 3, stale: 4, neighbors: 5, candidate: 6, relax: 7, update: 8, push: 9,
    },
  }]);
});

it.each([
  ["スキップ省略", graph.replace("if cost > d[u]: continue", "pass"), "medium"],
  ["格納済みの距離を使う", graph.replace("cost + w", "d[u] + w").replace("if cost > d[u]: continue", "pass"), "high"],
  ["距離を式で記述", graph.replaceAll("alt", "cost+w").replace("cost+w = cost + w", "pass"), "high"],
  ["逆向き比較", graph.replace("cost > d[u]", "d[u] < cost").replace("alt < d[v]", "d[v] > alt"), "high"],
  ["更新後の距離を投入", graph.replace("(alt, v)", "(d[v], v)"), "high"],
  ["モジュール別名", graph.replace("import heapq", "import heapq as hp").replaceAll("heapq.", "hp."), "high"],
  ["重みが先", graph.replace("v, w in", "w, v in").replace("cost + w", "w+cost"), "high"],
  ["非改善なら continue", graph.replace("if alt < d[v]:", "if alt >= d[v]: continue").replaceAll("\n            ", "\n        "), "high"],
  ["グリッドと関数別名", grid, "high"],
  ["座標タプル", grid.replace("z, y, x", "z, (y, x)").replace("nd,ny,nx", "nd,(ny,nx)"), "high"],
  ["重みを表から取得", graph.replace("v, w in", "v in").replace("cost + w", "cost + matrix[u][v]"), "high"],
  ["関数内", "def solve():\n"+graph.split("\n").map(s => "    "+s).join("\n"), "high"],
])("%s", (_, source, confidence) => {
  expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
});

it.each([
  ["空", ""], ["importのみ", "from heapq import heappop, heappush"],
  ["単純な優先度付きキュー", "import heapq\nwhile q:\n p,x=heapq.heappop(q)\n heapq.heappush(q,(p+1,x))"],
  ["未import", graph.replace("import heapq", "")],
  ["ヒープ関数を隠蔽", graph.replace("cost, u =", "heapq=other\n    cost, u =")],
  ["隣接ループで現在地を上書き", graph.replace("v, w in", "v, cost in").replace("cost + w", "cost + cost")],
  ["取り出し後に離脱", graph.replace("for v", "break\n    for v")],
  ["別のヒープから取得", graph.replace("heappop(pq)", "heappop(other)")],
  ["別のヒープに追加", graph.replace("heappush(pq", "heappush(other")],
  ["異なる while", graph.replace("while pq", "while jobs")],
  ["隣接元の不一致", graph.replace("g[u]", "g[start]")],
  ["別の始点からの距離", graph.replace("cost + w", "d[start]+w")],
  ["関係ない重み", graph.replace("cost + w", "cost+other")],
  ["緩和の向きが逆", graph.replace("alt < d[v]", "alt > d[v]")],
  ["改善判定なし", graph.replace("if alt < d[v]:", "if ok:")],
  ["別の距離配列", graph.replace("d[v] =", "other[v] =")],
  ["別の頂点を更新", graph.replace("d[v] =", "d[u] =")],
  ["更新がない", graph.replace("d[v] = alt", "pass")],
  ["更新前に投入", graph.replace("d[v] = alt\n            heapq.heappush(pq, (alt, v))",
    "heapq.heappush(pq, (alt, v))\n            d[v] = alt")],
  ["投入する優先度が違う", graph.replace("(alt, v)", "(cost, v)")],
  ["投入する頂点が違う", graph.replace("(alt, v)", "(alt, u)")],
  ["更新を別の分岐で使用", graph.replace("            heapq.heappush", "        else: heapq.heappush")],
  ["候補を上書き", graph.replace("if alt", "alt=0\n        if alt")],
  ["座標順が異なる", grid.replace("nd,ny,nx", "nd,nx,ny")],
  ["方向とは無関係な座標", grid.replace("x+dx", "x+1")],
  ["文字列", "'''"+graph+"'''"],
])("%s を除外", (_, source) => { expect(detect(source)).toEqual([]); });

it.each([
  ["cost, u", "(alt, v)"], ["cost, u", "[alt, v]"], ["[cost, u]", "[alt, v]"], ["(cost, u)", "(alt, v)"],
])("ヒープの要素 %s / %s のリストとタプルを同じ意味として扱う", (popped, pushed) => {
  expect(detect(graph.replace("cost, u =", popped + " =").replace("(alt, v)", pushed))).toHaveLength(1);
});

it("タプルの添字は扱い、リストの添字は同じ座標とみなさない", () => {
  const keyed = (from: string, to: string) => `import heapq
while pq:
    c, y, x = heapq.heappop(pq)
    if c > d[${from}]: continue
    for dy, dx in directions:
        ny, nx = y + dy, x + dx
        alt = c + cost[ny][nx]
        if alt < d[${to}]:
            d[${to}] = alt
            heapq.heappush(pq, (alt, ny, nx))`;
  expect(detect(keyed("y, x", "ny, nx"))).toHaveLength(1);
  expect(detect(keyed("(y, x)", "(ny, nx)"))).toHaveLength(1);
  expect(detect(keyed("[y, x]", "[ny, nx]"))).toEqual([]);
});
