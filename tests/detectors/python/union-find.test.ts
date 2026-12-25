import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectUnionFind } from "../../../src/detectors/python/union-find/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectUnionFind);
}

const find = `def top(x):
    if p[x] == x: return x
    return top(p[x])`;
const link = `def join(a,b):
    u, v = top(a), top(b)
    if u == v: return
    p[u] = v`;
const simple = find + "\n" + link;
const custom = `class Components:
    def rep(self, x):
        if self.data[x] < 0: return x
        self.data[x] = self.rep(self.data[x])
        return self.data[x]
    def combine(self, a, b):
        a = self.rep(a)
        b = self.rep(b)
        if a == b: return
        if self.data[a] > self.data[b]: a,b=b,a
        self.data[a] += self.data[b]
        self.data[b] = a`;

it("自作クラスの経路圧縮とサイズ併合", () => {
  expect(detect(custom)).toEqual([{ algorithm: "Union-Find", confidence: "high",
    evidence: { find: 4, compression: 4, balance: 11, merge: 12 } }]);
});

it("ランク比較に基づく条件分岐", () => {
  const source = simple.replace("p[u] = v",
    "if ranks[u] < ranks[v]: p[u]=v\n    else: p[v]=u");
  expect(detect(source)[0].evidence).toEqual({ find: 3, balance: 7, merge: 7 });
});

it("ライブラリの別名と操作", () => {
  expect(detect("from atcoder.dsu import DSU as U\nz=U(10)\nz.merge(a,b)")).toEqual([{
    algorithm: "Union-Find", confidence: "high", evidence: { construct: 2, operation: 3 },
  }]);
});

it.each([
  ["関数", simple, "medium"],
  ["逆の定義順", link+"\n"+find, "medium"],
  ["直接の併合", find+"\ndef connect(a,b): p[top(a)]=top(b)", "medium"],
  ["反復", "def top(x):\n while p[x]!=x: x=p[x]\n return x\n"+link, "medium"],
  ["経路半減", "def top(x):\n while p[x]>=0:\n  p[x]=p[p[x]]\n  x=p[x]\n return x\n"+link, "high"],
  ["負のサイズ", simple.replace("== x","< 0").replace("p[u] =", "p[v]+=p[u]\n    p[u] ="), "high"],
  ["ライブラリの構築", "import atcoder.dsu\nuf=atcoder.dsu.DSU(n)", "medium"],
  ["モジュールの別名", "import atcoder.dsu as lib\ns=lib.DSU(n)\nprint(s.same(x,y))", "high"],
  ["from import", "from atcoder import dsu\na=dsu.DSU(n)\na.groups()", "high"],
  ["別インスタンス", "from atcoder.dsu import DSU\nx=DSU(n)\ny.merge(i,j)", "medium"],
  ["上書き", "from atcoder.dsu import DSU\nx=DSU(n)\nx=other\nx.size(0)", "medium"],
])("%s", (_, source, confidence) => {
  expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
});

it.each([
  ["空", ""], ["import のみ", "from atcoder.dsu import DSU"],
  ["別のクラス", "from other import DSU\nu=DSU(10)\nu.merge(a,b)"],
  ["親を辿るだけ", find], ["併合だけ", link],
  ["根探索のない木", "def parent(x): return p[x]\ndef join(x,y): p[x]=y"],
  ["親配列が異なる", simple.replace("p[u] = v", "tree[u] = v")],
  ["別の関数で取得", simple.replace("top(a)", "other(a)")],
  ["他オブジェクトを経由した呼び出し", custom.replaceAll("self.rep(", "other.rep(")],
  ["併合する前に親配列を置換", simple.replace("p[u] = v", "p=[]\n    p[u] = v")],
  ["一方が元の頂点", simple.replace("p[u] = v", "p[u] = b")],
  ["同じ根への代入", simple.replace("p[u] = v", "p[u] = u")],
  ["取得後に上書き", simple.replace("p[u] = v", "v=b\n    p[u]=v")],
  ["違うクラスの同名メソッド", custom.replace("    def combine", "class Other:\n    def combine")],
  ["根の判定が異なる", simple.replace("p[x] == x","other[x] == x")],
  ["別々の分岐", find+"\ndef join(a,b):\n if ok: x=top(a)\n else: y=top(b)\n p[x]=y"],
  ["コメントと文字列", "# import atcoder.dsu\n'from atcoder.dsu import DSU'"],
])("%s を除外", (_, source) => { expect(detect(source)).toEqual([]); });

it.each([
  "a, b = find(a), find(b)", "(a, b) = (find(a), find(b))", "[a, b] = [find(a), find(b)]",
])("代表元の同時代入 %s を同じ意味として扱う", assignment => {
  expect(detect(`def find(x):
    if p[x] == x: return x
    p[x] = find(p[x])
    return p[x]
def unite(a, b):
    ${assignment}
    if a != b: p[a] = b`)).toHaveLength(1);
});
