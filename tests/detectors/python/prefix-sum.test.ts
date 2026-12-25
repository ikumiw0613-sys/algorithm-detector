import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectPrefixSum } from "../../../src/detectors/python/prefix-sum/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectPrefixSum);
}

const one = "s=[0]*(n+1)\nfor i in range(n): s[i+1]=s[i]+a[i]";
const two = `for y in range(h):
    for x in range(w):
        t[y+1][x+1] = a[y][x] + t[y][x+1] + t[y+1][x] - t[y][x]`;

it("区間和の取得まで追跡する", () => {
  expect(detect(one + "\nprint(s[r]-s[l-1])")).toEqual([{
    algorithm: "Prefix Sum", confidence: "high", evidence: { loop: 2, update: 2, query: 3 },
  }]);
});

it("二次元の包除と長方形の照会", () => {
  expect(detect(two + "\nans=t[b][d]-t[a][d]-t[b][c]+t[a][c]")[0].evidence)
    .toEqual({ loop: 2, update: 3, query: 4 });
});

it.each([
  ["一次元", one, "medium"],
  ["前の添字から加算", "for k in range(1,n): p[k]=v[k]+p[k-1]", "medium"],
  ["インプレース", "for i in range(1,n): a[i]+=a[i-1]", "medium"],
  ["enumerate", "for i,x in enumerate(data): s[i+1]=s[i]+x", "medium"],
  ["append", "p=[0]\nfor x in a: p.append(p[-1]+x)", "medium"],
  ["合計の履歴", "for x in a:\n total+=x\n out.append(total)", "medium"],
  ["別配列の差は根拠にしない", one+"\nprint(t[r]-t[l])", "medium"],
  ["再代入", one+"\ns=[]\nprint(s[r]-s[l])", "medium"],
  ["別関数の差", one+"\ndef f(): return s[r]-s[l]", "medium"],
  ["縦横の2回の走査", `for i in range(h):
    for j in range(1,w): p[i][j]+=p[i][j-1]
for i in range(1,h):
    for j in range(w): p[i][j]+=p[i-1][j]`, "high"],
  ["モジュールの別名", "import itertools as it\np=list(it.accumulate(a,initial=0))", "high"],
  ["直接の別名", "from itertools import accumulate as acc\nprint(list(acc(xs)))", "high"],
  ["加算演算子", "from itertools import accumulate\nimport operator as op\np=accumulate(data,op.add)", "high"],
])("%s", (_, source, confidence) => {
  expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
});

it("accumulate の保存先を照合", () => {
  const result = detect("from itertools import accumulate\np=list(accumulate(a))\nx=p[r]-p[l]");
  expect(result[0].evidence).toEqual({ accumulate: 2, query: 3 });
});

it("0を先頭に追加した配列からの照会", () => {
  const result = detect("from itertools import accumulate\np=[0]+list(accumulate(a))\nx=p[r]-p[l]");
  expect(result[0].evidence).toEqual({ accumulate: 2, query: 3 });
});

it.each([
  ["空", ""], ["単純合計", "for x in a: total += x"], ["sum", "total=sum(a)"],
  ["別の関数", "p=list(accumulate(a))"], ["importのみ", "from itertools import accumulate"],
  ["最大値", "from itertools import accumulate\np=accumulate(a,max)"],
  ["乗算", "import itertools\np=itertools.accumulate(xs, lambda a,b:a*b)"],
  ["単なる差分", "print(a[r]-a[l])"], ["同一添字", one.replace("s[i+1]", "s[i]")],
  ["合計をリセットしてから保存", "for x in xs:\n t+=x\n t=0\n out.append(t)"],
  ["隣接しない位置", one.replace("s[i+1]", "s[i+2]")],
  ["別の保存先", one.replace("s[i]+", "t[i]+")],
  ["移動平均", "for i in range(n): s[i+1]=s[i]+a[i]-a[i-k]"],
  ["フィボナッチ", "for i in range(2,n): f[i]=f[i-1]+f[i-2]"],
  ["二次元の対角補正なし", two.replace(" - t[y][x]", "")],
  ["二次元の符号違い", two.replace(" - t[y][x]", " + t[y][x]")],
  ["異なる軸の変数", one.replace("s[i]+", "s[j]+")],
  ["定数によるカウント", "for i in range(n): dp[i+1]=dp[i]+1"],
  ["文字列", "'for i in range(n): a[i]+=a[i-1]'"],
])("%s を除外", (_, source) => { expect(detect(source)).toEqual([]); });

it.each([
  ["[0] + list(accumulate(a))", true],
  ["(0,) + tuple(accumulate(a))", true],
  // 連結できない組み合わせと、タプルではない (0) は累積和の配列とみなさない。
  ["[0] + tuple(accumulate(a))", false],
  ["(0,) + list(accumulate(a))", false],
  ["(0) + tuple(accumulate(a))", false],
])("先頭に 0 を付けた %s と区間和を対応付ける: %s", (value, query) => {
  const [found] = detect(`from itertools import accumulate
s = ${value}
print(s[r] - s[l])`);
  expect("query" in found.evidence).toBe(query);
});

it("二次元の添字はタプルを扱い、リストは同じ要素とみなさない", () => {
  const table = (key: (y: string, x: string) => string) => `for i in range(h):
    for j in range(w):
        s[${key("i+1", "j+1")}] = s[${key("i", "j+1")}] + s[${key("i+1", "j")}] - s[${key("i", "j")}] + a[i][j]`;
  expect(detect(table((y, x) => `${y}, ${x}`))).toHaveLength(1);
  expect(detect(table((y, x) => `(${y}, ${x})`))).toHaveLength(1);
  expect(detect(table((y, x) => `[${y}, ${x}]`))).toEqual([]);
});

it.each([
  ["A.append(B[i] + s) の直後に s += B[i]", `out = []
acc = 0
for idx in range(n):
    out.append(vals[idx] + acc)
    acc += vals[idx]`, "medium"],
  ["A.append(s + B[i]) の直後に s += B[i]", `out = []
acc = 0
for idx in range(n):
    out.append(acc + vals[idx])
    acc += vals[idx]`, "medium"],
  ["A.append(s + B[i]) の直後に s = s + B[i]", `out = []
acc = 0
for idx in range(n):
    out.append(acc + vals[ idx ])
    acc = acc + vals[idx]`, "medium"],
  ["複数文の区間和 (if l >= 1: total -= A[l-1])", `pref = []
running = 0
for i in range(n):
    pref.append(arr[i] + running)
    running += arr[i]
for i in range(1, n - m + 1):
    total = pref[i + m - 2]
    if i >= 2:
        total -= pref[i - 2]`, "high"],
  ["複数文の区間和 (total = total - A[l-1])", `pref = [0]
for x in arr:
    pref.append(pref[-1] + x)
seg = pref[r]
if l > 0:
    seg = seg - pref[l - 1]`, "high"],
  ["条件なしの2文区間和", `pref = [0]
for x in arr:
    pref.append(pref[-1] + x)
seg = pref[r]
seg -= pref[l]`, "high"],
])("実コード由来の記法バリエーション: %s", (_, source, confidence) => {
  expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
});

it.each([
  ["無関係な入力項を累積変数へ加算", `out = []
acc = 0
for i in range(n):
    out.append(a[i] + acc)
    acc += b[i]`],
  ["定数を加算する無関係な更新", `out = []
acc = 0
for i in range(n):
    out.append(a[i] + acc)
    acc += 1`],
  ["append と加算の間で累積変数をリセット", `out = []
acc = 0
for i in range(n):
    out.append(a[i] + acc)
    acc = 0
    acc += a[i]`],
])("append と後続加算の誤検出を除外: %s", (_, source) => {
  expect(detect(source)).toEqual([]);
});

it.each([
  ["途中で total を再代入", `${one}
total = s[r]
total = 0
if l >= 1:
    total -= s[l - 1]`],
  ["別配列を減算", `${one}
total = s[r]
if l >= 1:
    total -= other[l - 1]`],
  ["同一添字を減算", `${one}
total = s[r]
if l >= 1:
    total -= s[r]`],
  ["累積和配列を再代入後に減算", `${one}
total = s[r]
s = []
if l >= 1:
    total -= s[l - 1]`],
  ["別スコープの減算", `${one}
total = s[r]
def inner():
    total -= s[l - 1]`],
  ["独立した別 if 分岐での代入と減算", `${one}
if cond1:
    total = s[r]
if cond2:
    total -= s[l - 1]`],
])("複数文区間和として誤って high に昇格しない: %s", (_, source) => {
  expect(detect(source).map(r => r.confidence)).toEqual(["medium"]);
});
