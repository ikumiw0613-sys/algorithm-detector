import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { detectDfs } from "../../../src/detectors/python/dfs/index.ts";
import { inspectPython } from "../../../src/parsers/python.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectDfs);
}

const recursive = `def explore(u):
    seen[u] = True
    for v in edges[u]:
        if not seen[v]:
            explore(v)`;

const parent = `def count(node: int, prev: int = -1):
    total = 1
    for child in tree[node]:
        if child == prev:
            continue
        total += count(child, node)
    return total`;

const stack = `work = [start]
while work:
    u = work.pop()
    for v in edges[u]:
        if v not in done:
            done.add(v)
            work.append(v)`;

const grid = `def fill(y, x):
    visited[y][x] = True
    for dy, dx in directions:
        ny, nx = y + dy, x + dx
        if 0 <= ny < h and 0 <= nx < w and not visited[ny][nx]:
            fill(ny, nx)`;

const stackGrid = `todo = [(sy, sx)]
while todo:
    y, x = todo.pop()
    if (y, x) in seen: continue
    seen.add((y, x))
    for dy, dx in dirs:
        ny = y + dy
        nx = x + dx
        if 0 <= nx < w and 0 <= ny < h:
            todo.append((ny, nx))`;

describe("DFS の根拠と確信度", () => {
  it("再帰呼び出しと bool 配列の行番号", () => {
    expect(detect(recursive)).toEqual([{
      algorithm: "DFS", confidence: "high",
      evidence: { function: 1, mark: 2, neighbors: 3, unvisited: 4, recurse: 5 },
    }]);
  });

  it("スタックと set の行番号", () => {
    expect(detect(stack)).toEqual([{
      algorithm: "DFS", confidence: "high",
      evidence: { stack: 1, while: 2, pop: 3, neighbors: 4, unvisited: 5, mark: 6, append: 7 },
    }]);
  });

  it("木の親を除外し、現在地を次の親として渡す", () => {
    expect(detect(parent)).toEqual([{
      algorithm: "DFS", confidence: "high",
      evidence: { function: 1, neighbors: 3, parent: 4, recurse: 6 },
    }]);
  });

  it.each([
    ["再帰グリッド", grid],
    ["方向配列を添字で参照", grid.replace("dy, dx in directions", "k in range(4)")
      .replace("y + dy, x + dx", "y + dy[k], x + dx[k]")],
    ["グリッドで取り出し時に訪問を記録", stackGrid],
    ["再帰で set に記録", `def go(n):
    if n in found: return
    found.add(n)
    for k in links[n]: go(k)`],
    ["次の頂点を先に記録", `def visit(a):
    for b in adj[a]:
        if used[b]: continue
        used[b] = 1
        visit(b)`],
    ["関数内のスタックと bool", `def solve(root):
    s = list()
    s.append(root)
    while len(s) > 0:
        x = s.pop(-1)
        if used[x]: continue
        used[x] = True
        for z in g[x]: s.append(z)`],
    ["deque の末尾を使用", stack.replace("[start]", "collections.deque([start])")],
    ["追加直後に訪問を記録", stack.replace("done.add(v)\n            work.append(v)",
      "work.append(v)\n            done.add(v)")],
    ["スタックに親も保存", `todo = [(root, -1)]
while todo:
    u, p = todo.pop()
    for v in tree[u]:
        if v != p: todo.append((v, u))`],
    ["デフォルト引数と逆順の親比較", `def travel(a, b=-1):
    for c in g[a]:
        if b != c:
            travel(c, a)`],
    ["引数位置の対応", `def walk(graph, v, seen):
    seen.add(v)
    for w in graph[v]:
        if w not in seen: walk(graph, w, seen)`],
    ["内側の関数", "def solve():\n" + recursive.split("\n").map(s => "    " + s).join("\n")],
    ["重み付き隣接リスト", recursive.replace("for v in", "for v, cost in")],
    ["反転した隣接リスト", stack.replace("edges[u]", "reversed(edges[u])")],
    ["座標を set に登録して再帰", grid.replace("visited[y][x] = True", "seen.add((y, x))")
      .replace("not visited[ny][nx]", "(ny, nx) not in seen")],
    ["盤面を直接塗り替える", grid.replace("visited[y][x] = True", "board[y][x] = '#'")
      .replace("not visited[ny][nx]", "board[ny][nx] == '.'")],
    ["盤面の壁を除外する", grid.replace("visited[y][x] = True", 'board[y][x] = "#"')
      .replace("not visited[ny][nx]", "board[ny][nx] != '#'")],
    ["四近傍の座標リスト", grid.replace(
      "dy, dx in directions:\n        ny, nx = y + dy, x + dx",
      "ny, nx in [(y+1,x), (y-1,x), (y,x+1), (y,x-1)]:")],
    ["辞書から隣接先を取得", recursive.replace("edges[u]", "edges.get(u, [])")],
    ["スタックに隣接リストを一括追加", `s = [root]
while s:
    n = s.pop()
    if n in done: continue
    done.add(n)
    s.extend(graph[n])`],
    ["方向ループを使わない四近傍", `def paint(r, c):
    if not (0 <= r < h and 0 <= c < w): return
    if seen[r][c]: return
    seen[r][c] = True
    paint(r+1, c)
    paint(r-1, c)
    paint(r, c+1)
    paint(r, c-1)`],
  ])("%s", (_, source) => {
    expect(detect(source).map(d => d.confidence)).toEqual(["high"]);
  });

  it.each([
    ["子リストだけを辿る再帰", "def walk(a):\n    for child in children[a]: walk(child)"],
    ["木の子属性を辿る", "def f(node):\n    for item in node.children: f(item)"],
    ["子リストだけを辿るスタック", "s = [root]\nwhile s:\n    n = s.pop()\n    for c in tree[n]: s.append(c)"],
  ])("%s は medium", (_, source) => {
    expect(detect(source).map(d => d.confidence)).toEqual(["medium"]);
  });

  it("別々の探索をソース順に返し、同じ探索内では重複させない", () => {
    const results = detect(stack + "\n" + recursive + "\n" + parent);
    expect(results.map(d => d.evidence.neighbors)).toEqual([4, 10, 15]);
  });
});

describe("DFS から除外する処理", () => {
  it.each([
    ["空入力", ""],
    ["コメント・文字列", "# work.pop()\ntext = '''" + recursive + "'''"],
    ["階乗", "def f(x): return x * f(x - 1) if x else 1"],
    ["フィボナッチ", "def fib(n): return n if n < 2 else fib(n-1) + fib(n-2)"],
    ["二分探索", "def find(l, r):\n    m = (l+r)//2\n    if a[m] < k: return find(m+1,r)\n    return find(l,m)"],
    ["数値の再帰", "def f(n):\n    for i in range(n): f(i)"],
    ["引数と無関係な列挙", "def f(x):\n    for y in items: f(y)"],
    ["直接の再帰だけ", "def f(n): return f(n)"],
    ["単純なスタック", "s = [1]\nwhile s:\n    x = s.pop()\n    if x: s.append(x-1)"],
    ["FIFO", stack.replace("[start]", "deque([start])").replace("pop()", "popleft()")],
    ["先頭を取り出すリスト", stack.replace("pop()", "pop(0)")],
    ["取り出し元が違う", stack.replace("work.pop", "other.pop")],
    ["追加先が違う", stack.replace("work.append", "other.append")],
    ["追加する頂点が違う", stack.replace("append(v)", "append(u)")],
    ["スタック再代入", stack.replace("while", "work = jobs\nwhile")],
    ["取得後の上書き", stack.replace("for v", "u = other\n    for v")],
    ["再帰先が別関数", recursive.replace("explore(v)", "consume(v)")],
    ["再帰の引数が現在地", recursive.replace("explore(v)", "explore(u)")],
    ["隣接元の不一致", recursive.replace("edges[u]", "edges[start]")],
    ["ループ変数の上書き", recursive.replace("explore(v)", "v = start\n            explore(v)")],
    ["別の訪問配列", recursive.replace("seen[u]", "other[u]")],
    ["別の集合", stack.replace("done.add", "other.add")],
    ["別の分岐で更新", stack.replace("work.append(v)", "pass\n        else: work.append(v)")],
    ["親を引き継がない", parent.replace("count(child, node)", "count(child, prev)")],
    ["親だけを辿る", parent.replace("child == prev", "child != prev")],
    ["別の関数でスタックを生成", "def init():\n    " + stack],
    ["ネストした別スコープの呼び出し", recursive.replace("explore(v)", "def inner(): explore(v)")],
    ["座標順の不一致", grid.replace("fill(ny, nx)", "fill(nx, ny)")],
    ["方向に依存しない計算", grid.replace("x + dx", "x + 1")],
    ["方向ループ以外を参照", grid.replace("dy, dx in directions", "k in range(4)")
      .replace("y + dy, x + dx", "y + dy[j], x + dx[j]")],
    ["訪問記録より前の return", recursive.replace("seen[u]", "return\n    seen[u]")],
    ["後から FIFO 操作が混在", stack + "\n    work.popleft()"],
    ["判定より先に同じ子を記録", stack.replace("if v not in done:\n            done.add(v)",
      "done.add(v)\n        if v not in done:")],
    ["真にしてから取り消す", recursive.replace("True", "True\n    seen[u] = False")],
    ["盤面が変化しない", grid.replace("visited[y][x] = True", "board[y][x] = '.'")
      .replace("not visited[ny][nx]", "board[ny][nx] == '.'")],
    ["位置と無関係な extend", "s = [root]\nwhile s:\n    n = s.pop()\n    if n in done: continue\n    done.add(n)\n    s.extend(other)"],
    ["後続のスタックを条件付きで差し替える", stack.replace("while", "if reset: work = jobs\nwhile")],
    ["分岐内で現在地を上書き", recursive.replace("for v", "if override: u = start\n    for v")],
    ["異なる条件の訪問判定", recursive.replace("not seen[v]", "not seen[v] or force")],
    ["現在地を子変数に上書き後に記録", stack.replace("done.add(v)", "v = u\n            done.add(v)")],
  ])("%s", (_, source) => {
    expect(detect(source)).toEqual([]);
  });

  it("構文エラー後に再利用できる", () => {
    expect(() => detect("def broken(")).toThrow("Invalid Python syntax");
    expect(detect(recursive)).toHaveLength(1);
  });
});

describe("リストとタプル", () => {
  const neighbors = (iterable: string) => `def walk(y, x):
    seen[y][x] = True
    for ny, nx in ${iterable}:
        if not seen[ny][nx]:
            walk(ny, nx)`;
  const keyed = (test: string, mark: string, push = "(ny, nx)") => `work = [(0, 0)]
while work:
    y, x = work.pop()
    for dy, dx in directions:
        ny, nx = y + dy, x + dx
        if ${test}:
            ${mark}
            work.append(${push})`;

  it.each([
    "((y, x+1), (y, x-1), (y+1, x), (y-1, x))",
    "[(y, x+1), (y, x-1), (y+1, x), (y-1, x)]",
    "([y, x+1], [y, x-1], [y+1, x], [y-1, x])",
    "[[y, x+1], [y, x-1], [y+1, x], [y-1, x]]",
  ])("隣接座標の列挙 %s を同じ意味として扱う", iterable => {
    expect(detect(neighbors(iterable))).toHaveLength(1);
  });

  it.each(["(ny, nx)", "[ny, nx]"])("スタックの要素 %s を扱う", push => {
    expect(detect(keyed("not seen[ny][nx]", "seen[ny][nx] = True", push))).toHaveLength(1);
  });

  it.each(["[[0, 1], [0, -1], [1, 0], [-1, 0]]", "[[r, c+1], [r, c-1], [r+1, c], [r-1, c]]"])(
    "現在地を使わない列挙 %s は隣接とみなさない", iterable => {
      expect(detect(neighbors(iterable))).toEqual([]);
    });

  it.each([
    ["not seen[[ny, nx]]", "seen[[ny, nx]] = True"],
    ["[ny, nx] not in seen", "seen.add([ny, nx])"],
    ["[ny, nx] not in seen", "seen.add((ny, nx))"],
  ])("リストをキーにした %s / %s は訪問管理とみなさない", (test, mark) => {
    expect(detect(keyed(test, mark))).toEqual([]);
  });
});

describe("条件式・式中の再帰、別名、隣接行列、状態空間探索", () => {
  it.each([
    ["if dfs(v, y):", `def trace(cur, goal):
    seen[cur] = True
    if cur == goal:
        return True
    for nxt in tree[cur]:
        if not seen[nxt]:
            if trace(nxt, goal):
                path.append(nxt)
                return True
    return False`],
    ["if not dfs(v):", `def check(node):
    used[node] = True
    for child in adj[node]:
        if not used[child]:
            if not check(child):
                return False
    return True`],
    ["if condition and dfs(v):", `def search(u, target):
    visited[u] = True
    for w in graph[u]:
        if not visited[w] and search(w, target):
            return True
    return False`],
    ["if dfs(v) or condition:", `def reach(u, goal):
    seen[u] = True
    for w in graph[u]:
        if not seen[w]:
            if reach(w, goal) or found:
                return True
    return False`],
    ["elif 条件内の再帰", `def step(u, goal):
    seen[u] = True
    for w in graph[u]:
        if w == blocked:
            continue
        elif not seen[w] and step(w, goal):
            return True
    return False`],
    ["ans = max(ans, dfs(v))", `def height(u, prev):
    best = 0
    for w in tree[u]:
        if w != prev:
            best = max(best, height(w, u) + 1)
    return best`],
    ["return dfs(v) + 1", `def first_depth(u, prev):
    for w in tree[u]:
        if w != prev:
            return first_depth(w, u) + 1
    return 0`],
    ["total += dfs(v) + weight", `def subtree_weight(u, prev):
    total = 0
    for w, cost in tree[u]:
        if w == prev:
            continue
        total += subtree_weight(w, u) + cost
    return total`],
    ["隣接リストの別名追跡", `def explore(node):
    neighbors = graph[node]
    for nxt in neighbors:
        if nxt not in visited:
            visited.add(nxt)
            explore(nxt)`],
    ["別名の反転と多段エイリアス", `def walk(v):
    xs = adj[v]
    ys = xs
    for u in reversed(ys):
        if u not in done:
            done.add(u)
            walk(u)`],
    ["隣接行列の辺存在と訪問復元", `def longest(node, acc):
    marked[node] = True
    for nxt in range(n):
        if not marked[nxt] and mat[node][nxt]:
            longest(nxt, acc + mat[node][nxt])
    marked[node] = False`],
    ["重み付き隣接行列 (> 0)", `def tour(u, total):
    seen[u] = True
    for v in range(n):
        if mat[u][v] > 0 and not seen[v]:
            tour(v, total + mat[u][v])
    seen[u] = False`],
    ["重み付き隣接行列 (!= INF / continue)", `def scan_matrix(u):
    seen[u] = True
    for v in range(n):
        if cost[u][v] == INF or seen[v]:
            continue
        scan_matrix(v)`],
    ["隣接行列の親頂点除外（引数順入替）", `def tree_mat(prev, u):
    for v in range(n):
        if v != prev and mat[u][v] == 1:
            tree_mat(u, v)`],
    ["暗黙グラフ・set 訪問管理付き状態遷移", `def gen(token):
    if int(token) in seen:
        return
    seen.add(int(token))
    if token[-1] == "0":
        return
    for d in range(int(token[-1]) - 1, -1, -1):
        nxt = token + str(d)
        gen(nxt)`],
  ])("%s を high として検出する", (_, source) => {
    expect(detect(source).map(d => d.confidence)).toEqual(["high"]);
  });

  it.each([
    ["単調条件付き隣接リストでの式内再帰", `def best_path(node, bound):
    best = 0
    for nxt, weight in graph[node]:
        if nxt > bound:
            cand = best_path(nxt, weight) + weight
            if cand > best:
                best = cand
    return best`],
    ["単調重み増加の隣接リスト再帰", `def inc_path(u, prev_w):
    best = 0
    for v, w in edges[u]:
        if w <= prev_w:
            continue
        best = max(best, inc_path(v, w) + w)
    return best`],
    ["状態空間の再帰列挙（ループ内で収集）", `def build(prefix):
    if len(prefix) > 6:
        return
    for idx in range(len(choices)):
        nxt = prefix + str(choices[idx])
        results.append(int(nxt))
        build(nxt)`],
    ["状態空間の再帰列挙（基底条件で収集・直接式渡し）", `def enumerate_words(cur):
    if len(cur) == limit:
        out.append(cur)
        return
    for ch in alphabet:
        enumerate_words(cur + ch)`],
  ])("%s を medium として検出する", (_, source) => {
    expect(detect(source).map(d => d.confidence)).toEqual(["medium"]);
  });

  it.each([
    ["ユークリッドの互除法", `def gcd(a, b):
    if b == 0:
        return a
    return gcd(b, a % b)`],
    ["マージソート（分割統治）", `def mergesort(xs):
    if len(xs) <= 1:
        return xs
    mid = len(xs) // 2
    left = mergesort(xs[:mid])
    right = mergesort(xs[mid:])
    return merge(left, right)`],
    ["クイックソート（分割統治）", `def qsort(xs):
    if len(xs) <= 1:
        return xs
    p = xs[0]
    return qsort([x for x in xs[1:] if x < p]) + [p] + qsort([x for x in xs[1:] if x >= p])`],
    ["探索を伴わない数値漸化式ループ", `def ways(n):
    if n <= 0:
        return 1
    total = 0
    for step in range(1, n + 1):
        total += ways(n - step)
    return total`],
    ["収集も訪問管理もない状態遷移再帰", `def shrink(s):
    if len(s) > 5:
        return
    for ch in chars:
        shrink(s + ch)`],
    ["別名変数の再代入で追跡を解除する", `def explore(node):
    neighbors = graph[node]
    neighbors = other
    for nxt in neighbors:
        if nxt not in visited:
            visited.add(nxt)
            explore(nxt)`],
    ["分岐内での別名上書きは合流後に追跡しない", `def explore(node):
    neighbors = graph[node]
    if reset:
        neighbors = other
    for nxt in neighbors:
        if nxt not in visited:
            visited.add(nxt)
            explore(nxt)`],
    ["別名元グラフの上書きで追跡を解除する", `def explore(node):
    neighbors = graph[node]
    graph = fallback
    for nxt in neighbors:
        if nxt not in visited:
            visited.add(nxt)
            explore(nxt)`],
    ["別スコープの別名を引き継がない", `def outer(v):
    neighbors = graph[v]
    def inner(u):
        for nxt in neighbors:
            if nxt not in seen:
                seen.add(nxt)
                inner(nxt)`],
    ["隣接行列に訪問管理も親除外もない", `def walk(u):
    for v in range(n):
        if mat[u][v]:
            walk(v)`],
    ["隣接行列と同じ配列を訪問管理とみなさない", `def walk(u):
    used[u] = True
    for v in range(n):
        if not used[v] and used[u][v]:
            walk(v)`],
    ["単調条件で引数に遷移値を渡さない", `def walk(u, limit):
    for v in graph[u]:
        if v > limit:
            walk(v, limit)`],
    ["条件付きの根付き木探索で短絡 and に根拠がない", `def walk(u):
    for w in tree[u]:
        if allowed and walk(w):
            return True`],
    ["未完成の引数なし再帰スタブ", `def dfs(val, n):
    if n == N:
        return 0
    dfs()`],
  ])("誤検出しない: %s", (_, source) => {
    expect(detect(source)).toEqual([]);
  });
});
