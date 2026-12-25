import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectBfs, diagnoseBfs } from "../../../src/detectors/python/bfs/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectBfs);
}

function diagnose(source: string) {
  return inspectPython(parser, source, diagnoseBfs);
}

function indent(source: string) {
  return source.split("\n").map(line => "    " + line).join("\n");
}

const visit = `if not used[w]:
    used[w] = True
    q.append(w)`;

function graph(body = visit) {
  return `q = deque([s])
while q:
    v = q.popleft()
    for w in adj[v]:
${indent(indent(body))}`;
}

const distance = graph(`if d[w] == -1:
    d[w] = d[v] + 1
    q.append(w)`);

const grid = `q = collections.deque([(sy, sx)])
while q:
    y, x = q.popleft()
    for dy, dx in directions:
        ny, nx = y + dy, x + dx
        if not (0 <= ny < h and 0 <= nx < width):
            continue
        if wall[ny][nx] or dist[ny][nx] != -1:
            continue
        dist[ny][nx] = dist[y][x] + 1
        q.append((ny, nx))`;

describe("BFS の根拠", () => {
  it("距離配列の行を1始まりで返し、提出本文や識別子を含めない", () => {
    expect(detect(distance)).toEqual([{
      algorithm: "BFS",
      confidence: "high",
      evidence: {
        deque: 1, while: 2, popleft: 3, neighbors: 4,
        unvisited: 5, mark: 6, append: 7, distance: 6,
      },
    }]);
  });

  it.each([
    ["bool 配列", graph(), "medium"],
    ["二次元グリッドと複合 continue", grid, "high"],
    ["set の座標", grid.replace("dist[ny][nx] != -1", "(ny, nx) in seen")
      .replace("dist[ny][nx] = dist[y][x] + 1", "seen.add((ny, nx))"), "medium"],
    ["多始点を順に投入", graph().replace("q = deque([s])",
      "q = collections.deque()\nfor s in starts:\n    q.append(s)"), "medium"],
    ["関数と変数名変更", `def walk(edges, initial):
    pending = deque(initial)
    while len(pending) > 0:
        item = pending.popleft()
        for child in edges[item]:
            if child not in history:
                history.add(child)
                pending.append(child)`, "medium"],
    ["タプルに深さを同梱", graph().replace("[s]", "[(s, 0)]")
      .replace("v =", "v, depth =").replace("append(w)", "append((w, depth+1))"), "medium"],
    ["訪問済みなら continue", graph("if used[w]: continue\nused[w] = 1\nq.append(w)"), "medium"],
    ["逆順の加算、空白、コメント", distance.replace("d[v] + 1", "1+d[ v ] # step"), "high"],
    ["番兵 INF と無関係な出力", distance.replace("-1", "INF")
      .replace("q.append", "print(w)\n            q.append"), "high"],
    ["追加直後に訪問を記録", graph("if not used[w]:\n    q.append(w)\n    used[w] = True"), "medium"],
    ["別のキューで appendleft", graph().replace("v =", "other.appendleft(1)\n    v ="), "medium"],
    ["別関数に DFS が混在", "def dfs(u):\n    for a in g[u]: dfs(a)\n" + graph(), "medium"],
    ["隣接状態を関数で生成", graph().replace("adj[v]", "neighbors(v)"), "medium"],
    ["方向ごとに座標を別々に計算", grid.replace("ny, nx = y + dy, x + dx",
      "ny = y + dy\n        nx = x + dx"), "high"],
    ["bool と距離を別々に管理", graph(visit.replace("q.append", "d[w] = d[v]+1\n    q.append")), "high"],
    ["負の距離を未訪問とする", distance.replace("== -1", "< 0"), "high"],
    ["独自の未訪問定数", distance.replace("-1", "UNREACHED"), "high"],
    ["タプルを辞書のキーにする", grid.replaceAll("][", ","), "high"],
    ["先に訪問済みを判定し else で更新", graph("if used[w]: pass\nelse:\n    used[w] = 1\n    q.append(w)"), "medium"],
    ["括弧付きの取り出しと条件", graph().replace("v =", "(v) =").replace("while q", "while (q)"), "medium"],
    ["1つの while に追加箇所が複数", graph(visit.replace("q.append(w)",
      "if ok: q.append(w)\n    else: q.append(w)")), "medium"],
  ])("%s", (_, source, confidence) => {
    expect(detect(source).map(result => result.confidence)).toEqual([confidence]);
  });

  it("同名の変数を使う2関数の探索を別々に返す", () => {
    const results = detect(`def first():\n${indent(graph())}\ndef second():\n${indent(distance)}`);
    expect(results.map(r => [r.confidence, r.evidence.while])).toEqual([["medium", 3], ["high", 11]]);
  });
});

describe("除外する処理", () => {
  it.each([
    ["空", ""],
    ["コメントと文字列", '# q = deque()\ns = """' + distance + '"""'],
    ["FIFO", "q = deque(jobs)\nwhile q:\n    handle(q.popleft())"],
    ["シミュレーション", "q = deque(players)\nwhile q:\n    p = q.popleft()\n    if p.alive: q.append(p)"],
    ["スライディングウィンドウ", "q = deque()\nfor v in a:\n    q.append(v)\n    if len(q)>k: q.popleft()"],
    ["単調キュー", "q = deque()\nfor v in a:\n    while q and q[-1] < v: q.pop()\n    q.append(v)"],
    ["スタック DFS", graph().replace("popleft", "pop")],
    ["再帰 DFS", "def dfs(v):\n    for w in adj[v]:\n        if not used[w]: dfs(w)"],
    ["ダイクストラ", "while heap:\n    cost,v = heappop(heap)\n    for w,c in adj[v]:\n        if cost+c<d[w]:\n            d[w]=cost+c\n            heappush(heap,(d[w],w))"],
    ["トポロジカルソート", graph("deg[w] -= 1\nif deg[w] == 0: q.append(w)")],
    ["01-BFS の分岐", distance.replace("q.append(w)", "if cost: q.append(w)\n            else: q.appendleft(w)")],
    ["後続の appendleft", graph() + "\n    q.appendleft(s)"],
    ["別のキューから取得", graph().replace("q.popleft", "other.popleft")],
    ["別のキューへ追加", graph().replace("q.append", "other.append")],
    ["別の while 条件", graph().replace("while q", "while jobs")],
    ["別の関数で生成", "def setup():\n    q = deque()\ndef run():\n" +
      indent(graph().split("\n").slice(1).join("\n"))],
    ["入れ子の関数で追加", graph().replace("q.append(w)", "def send(): q.append(w)")],
    ["キュー再代入", graph().replace("while", "q = []\nwhile")],
    ["取得後の変数上書き", graph().replace("for w", "v = other\n    for w")],
    ["無関係な列挙", graph().replace("adj[v]", "adj[s]")],
    ["判定と更新の配列が異なる", graph().replace("used[w] =", "other[w] =")],
    ["更新先の添字が異なる", graph().replace("used[w] =", "used[v] =")],
    ["追加対象が異なる", graph().replace("append(w)", "append(v)")],
    ["訪問判定なし", graph("used[w] = True\nq.append(w)")],
    ["更新なし", graph("if not used[w]: q.append(w)")],
    ["分岐をまたぐ更新と追加", graph("if not used[w]: used[w] = True\nelse: q.append(w)")],
    ["無条件の追加", graph("if not used[w]: used[w] = True\nq.append(w)")],
    ["取得より前の列挙", graph().replace("    v = q.popleft()\n", "") + "\n    v = q.popleft()"],
    ["別ループの追加", graph().replace("q.append(w)", "pass") + "\n    for w in adj[v]: q.append(w)"],
    ["緩和条件", distance.replace("d[w] == -1", "d[w] > d[v]+1")],
    ["異なる座標を投入", grid.replace("append((ny, nx))", "append((nx, ny))")],
    ["二次元と一次元の距離が混在", grid.replace("dist[y][x]", "dist[y]")],
    ["異なる構造の添字", grid.replace("dist[ny][nx] =", "dist[ny,nx] =")],
    ["キューを for 変数で上書き", graph().replace("for w", "for q, w")],
    ["取り出しと投入のタプル長が異なる", graph().replace("v =", "v, depth =")],
    ["条件の片側しか訪問を確認しない", graph().replace("not used[w]", "not used[w] or debug")],
    ["分岐内でキューを上書き", graph().replace("while", "if reset: q = []\nwhile")],
    ["別の変数を距離の起点とする", distance.replace("d[v]", "d[s]")],
    ["記録の取り消し", graph(visit.replace("q.append", "used[w] = False\n    q.append"))],
    ["方向と無関係な座標", grid.replace("x + dx", "x + 1")],
    ["列挙変数の再代入", graph("w = other\n" + visit)],
    ["現在地との比較は未訪問判定ではない", distance.replace("-1", "v")],
    ["外側の for でキューを再代入", graph().replace("while", "for q in stacks: pass\nwhile")],
  ])("%s", (_, source) => {
    expect(detect(source)).toEqual([]);
  });

  it("構文エラーは既存の固定メッセージで返す", () => {
    expect(() => detect(distance + "\nprivate_marker = (")).toThrow(/^Invalid Python syntax$/);
  });
});

describe("リストとタプル", () => {
  const neighbors = (iterable: string) => `q = deque([(0, 0)])
while q:
    y, x = q.popleft()
    for ny, nx in ${iterable}:
        if 0 <= ny < h and 0 <= nx < w and not seen[ny][nx]:
            seen[ny][nx] = True
            q.append((ny, nx))`;
  const keyed = (test: string, mark: string) => `q = deque([(0, 0)])
while q:
    y, x = q.popleft()
    for dy, dx in directions:
        ny, nx = y + dy, x + dx
        if ${test}:
            ${mark}
            q.append((ny, nx))`;

  it.each([
    "((y, x+1), (y, x-1), (y+1, x), (y-1, x))",
    "[(y, x+1), (y, x-1), (y+1, x), (y-1, x)]",
    "([y, x+1], [y, x-1], [y+1, x], [y-1, x])",
    "[[y, x+1], [y, x-1], [y+1, x], [y-1, x]]",
  ])("隣接座標の列挙 %s を同じ意味として扱う", iterable => {
    expect(detect(neighbors(iterable))).toHaveLength(1);
  });

  it.each(["(v + 1, v - 1)", "[v + 1, v - 1]"])("一次元の移動先 %s を扱う", iterable => {
    expect(detect(`q = deque([s])
while q:
    v = q.popleft()
    for w in ${iterable}:
        if d[w] == -1:
            d[w] = d[v] + 1
            q.append(w)`)[0]?.confidence).toBe("high");
  });

  it("偶奇と高さで進む向きが変わるグリッドを検出する", () => {
    expect(detect(`def bfs(r,c):
  q = deque()
  q.append([r,c,0])
  visited = [[False]*N for _ in range(N)]
  while q:
    nr,nc,check = q.popleft()
    tmp = A[nr][nc]
    for rr,cc in [[nr,nc+1],[nr,nc-1],[nr+1,nc],[nr-1,nc]]:
      if 0 <= rr < N and  0<= cc < N:
        if A[rr][cc] > tmp and not(visited[rr][cc]) and check % 2 == 1:
          q.append([rr,cc,check+1])
          visited[rr][cc] = True
        elif A[rr][cc] < tmp and not(visited[rr][cc]) and check % 2 == 0:
          q.append([rr,cc,check+1])
          visited[rr][cc] = True`)).toHaveLength(1);
  });

  it.each([
    "[[0, 1], [1, 0]]", "[[r, c+1], [r+1, c]]", "[]", "[['y', 'x']]", "[[p.y, p.x]]",
  ])("現在地を使わない列挙 %s は隣接とみなさない", iterable => {
    expect(detect(neighbors(iterable))).toEqual([]);
  });

  it.each([
    ["not seen[ny, nx]", "seen[ny, nx] = True"],
    ["not seen[(ny, nx)]", "seen[(ny, nx)] = True"],
    ["(ny, nx) not in seen", "seen.add((ny, nx))"],
  ])("タプルのキー %s を扱う", (test, mark) => {
    expect(detect(keyed(test, mark))).toHaveLength(1);
  });

  it.each([
    ["not seen[[ny, nx]]", "seen[[ny, nx]] = True"],
    ["[ny, nx] not in seen", "seen.add([ny, nx])"],
    ["[ny, nx] not in seen", "seen.add((ny, nx))"],
    ["(ny, nx) not in seen", "seen.add([ny, nx])"],
  ])("リストをキーにした %s / %s は訪問管理とみなさない", (test, mark) => {
    expect(detect(keyed(test, mark))).toEqual([]);
  });
});

describe("状態を含むキュー・8方向グリッド・不完全 BFS 診断", () => {
  it.each([
    ["末尾に距離 (nr, nc, d + 1)", `q = deque([(0, 0, 0)])
while q:
    r, c, d = q.popleft()
    for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nr, nc = r + dr, c + dc
        if 0 <= nr < h and 0 <= nc < w and not visited[nr][nc]:
            visited[nr][nc] = True
            q.append((nr, nc, d + 1))`, "medium"],
    ["先頭に距離 (d + 1, nr, nc)", `q = deque([(0, 0, 0)])
while q:
    d, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if 0 <= nr < h and 0 <= nc < w and not visited[nr][nc]:
            visited[nr][nc] = True
            q.append((d + 1, nr, nc))`, "medium"],
    ["先頭に距離かつ距離配列も更新 (high)", `q = deque([(0, 0, 0)])
while q:
    d, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if 0 <= nr < h and 0 <= nc < w and dist[nr][nc] == -1:
            dist[nr][nc] = dist[r][c] + 1
            q.append((d + 1, nr, nc))`, "high"],
    ["リストで状態同梱 [nr, nc, d + 1]", `q = deque([[0, 0, 0]])
while q:
    r, c, d = q.popleft()
    for nr, nc in [[r+1, c], [r-1, c], [r, c+1], [r, c-1]]:
        if 0 <= nr < h and 0 <= nc < w and not visited[nr][nc]:
            visited[nr][nc] = True
            q.append([nr, nc, d + 1])`, "medium"],
    ["末尾に状態 (nr, nc, state) と3次元訪問配列", `q = deque([(0, 0, 0)])
while q:
    r, c, state = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if 0 <= nr < h and 0 <= nc < w and not visited[nr][nc][state]:
            visited[nr][nc][state] = True
            q.append((nr, nc, state))`, "medium"],
    ["先頭に状態 (state, nr, nc) と3次元訪問配列", `q = deque([(0, 0, 0)])
while q:
    state, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if 0 <= nr < h and 0 <= nc < w and not visited[state][nr][nc]:
            visited[state][nr][nc] = True
            q.append((state, nr, nc))`, "medium"],
    ["8方向グリッド（list・tuple 混在）", `q = deque([(0, 0, 0)])
while q:
    d, r, c = q.popleft()
    for nr, nc in [(r+1, c), [r-1, c], (r, c+1), [r, c-1], (r+1, c+1), [r+1, c-1], (r-1, c+1), [r-1, c-1]]:
        if 0 <= nr < n and 0 <= nc < n and not seen[nr][nc]:
            seen[nr][nc] = True
            q.append((d + 1, nr, nc))`, "medium"],
    ["グラフ BFS で距離が先頭 (d + 1, w)", `q = deque([(0, start)])
while q:
    d, v = q.popleft()
    for w in adj[v]:
        if not seen[w]:
            seen[w] = True
            q.append((d + 1, w))`, "medium"],
  ])("%s を検出する", (_, source, confidence) => {
    expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
    expect(diagnose(source)).toEqual([]);
  });

  it.each([
    ["状態付きで座標順が逆転 (d + 1, nc, nr)", `q = deque([(0, 0, 0)])
while q:
    d, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if not visited[nr][nc]:
            visited[nr][nc] = True
            q.append((d + 1, nc, nr))`],
    ["状態付きで座標スロットに距離を入れる", `q = deque([(0, 0, 0)])
while q:
    d, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if not visited[nr][nc]:
            visited[nr][nc] = True
            q.append((nr, nc, d + 1))`],
    ["現在地のみを訪問配列と投入に使う", `q = deque([(0, 0, 0)])
while q:
    state, r, c = q.popleft()
    for dr, dc in dirs:
        nr, nc = r + dr, c + dc
        if not visited[state][r][c]:
            visited[state][r][c] = True
            q.append((state, r, c))`],
  ])("スロット不一致は除外: %s", (_, source) => {
    expect(detect(source)).toEqual([]);
    expect(diagnose(source)).toEqual([]);
  });

  it("訪問済み更新が欠落したグリッド BFS は通常検出せず診断情報のみ返す", () => {
    const incompleteGrid = `q = deque()
q.append([sr, sc, 2, 0])
visited = [[False] * n for _ in range(n)]
while q:
    r, c, rem, steps = q.popleft()
    for nr, nc in [[r+1, c], [r-1, c], [r, c+1], [r, c-1], [r+1, c+1], [r+1, c-1], [r-1, c+1], [r-1, c-1]]:
        if 0 <= nr < n and 0 <= nc < n:
            if not visited[nr][nc]:
                if board[nr][nc] == "#":
                    q.append([nr, nc, rem, steps + 1])
                elif rem > 0:
                    q.append([nr, nc, rem - 1, steps + 1])`;
    expect(detect(incompleteGrid)).toEqual([]);
    expect(diagnose(incompleteGrid)).toEqual([{
      algorithm: "BFS",
      kind: "incomplete",
      reason: "missing_visit_mark",
      evidence: { deque: 1, while: 4, popleft: 5, neighbors: 6, unvisited: 8, append: 10 },
    }]);
  });

  it("非 BFS や 01-BFS は診断情報にも出さない", () => {
    expect(diagnose("q = deque(jobs)\nwhile q:\n    handle(q.popleft())")).toEqual([]);
    expect(diagnose(graph("if not used[w]:\n    q.append(w)\n    q.appendleft(w)"))).toEqual([]);
    expect(diagnose("from collections import deque\ndef bfs(r, c):\n    return r + c")).toEqual([]);
  });
});
