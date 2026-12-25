import { afterAll, beforeAll, expect, it } from "vitest";
import type { Parser } from "web-tree-sitter";
import { loadLocalParser } from "../../../examples/setup.ts";
import { inspectPython } from "../../../src/parsers/python.ts";
import { detectBinarySearch } from "../../../src/detectors/python/binary-search/index.ts";

let parser: Parser;
beforeAll(async () => { parser = await loadLocalParser(); });
afterAll(() => parser?.delete());

function detect(source: string) {
  return inspectPython(parser, source, detectBinarySearch);
}

const standard = `while low <= high:
    mid = (low + high) // 2
    if seq[mid] < key:
        low = mid + 1
    else:
        high = mid - 1`;

it("通常の二分探索で両端を確認", () => {
  expect(detect(standard)).toEqual([{ algorithm: "Binary Search", confidence: "high",
    evidence: { while: 1, midpoint: 2, decision: 3, firstBound: 4, secondBound: 6 } }]);
});

it.each([
  ["めぐる式", "while abs(ok-ng)>1:\n m=(ok+ng)//2\n if check(m): ok=m\n else: ng=m", "high"],
  ["実数の答え", "while b-a>1e-8:\n t=(a+b)/2\n if feasible(t): a=t\n else: b=t", "high"],
  ["答えで二分探索", "while a+1<b:\n x=(b+a+1)//2\n if x*x<=n: a=x\n else: b=x", "medium"],
  ["シフト", standard.replace("// 2", ">> 1"), "high"],
  ["差の半分", standard.replace("(low + high) // 2", "low + (high-low)//2"), "high"],
  ["一致で終了", standard.replace("if seq", "if seq[mid]==key: break\n    elif seq"), "high"],
  ["モジュール別名", "import bisect as bs\nprint(bs.bisect_right(a, k))", "high"],
  ["関数別名", "from bisect import bisect_left as pos\ndef f(a,x): return pos(a,x)", "high"],
  ["bisect", "from bisect import bisect\ni=bisect(a,k)", "high"],
])("%s", (_, source, confidence) => {
  expect(detect(source).map(r => r.confidence)).toEqual([confidence]);
});

it("左右の挿入位置を別々に返す", () => {
  const source = "from bisect import bisect_left, bisect_right\na=bisect_left(xs,x)\nb=bisect_right(xs,x)";
  expect(detect(source).map(r => r.evidence.bisect)).toEqual([2, 3]);
});

it("右辺では上書き前の別名を参照し、以降は無効にする", () => {
  expect(detect("from bisect import bisect_left as b\nb=b(xs,x)\nb(xs,y)").map(r => r.evidence.bisect))
    .toEqual([2]);
});

it("一致時の終了条件と実際の分岐行を区別する", () => {
  const source = standard.replace("if seq", "if seq[mid]==key: break\n    elif seq");
  expect(detect(source)[0].evidence.decision).toBe(4);
});

it.each([
  ["空", ""], ["importのみ", "import bisect"], ["別ライブラリ", "from other import bisect_left\nbisect_left(a,k)"],
  ["同名関数", "def bisect_right(a,k): pass\nbisect_right(a,k)"],
  ["再代入", "import bisect as b\nb = obj\nb.bisect_left(a,k)"],
  ["別スコープ", "def f(): import bisect\nbisect.bisect_left(a,k)"],
  ["引数で隠蔽", "import bisect as b\ndef f(b): return b.bisect_right(a,x)"],
  ["コメント・文字列", "import bisect\n# bisect.bisect_left(a,x)\n'while lo<hi:'"],
  ["端を1ずつ縮小", standard.replace("mid + 1", "low + 1").replace("mid - 1", "high - 1")],
  ["中点を使わない条件", standard.replace("seq[mid]", "seq[low]")],
  ["片方だけ更新", standard.replace("high =", "low =")],
  ["無関係な区間", standard.replace("low <= high", "x < y")],
  ["異なる端から計算", standard.replace("low + high", "low + end")],
  ["中点の上書き", standard.replace("if seq", "mid=0\n    if seq")],
  ["三分割", standard.replace("// 2", "// 3")],
  ["両端に同じ定数を代入", standard.replace("mid + 1", "0").replace("mid - 1","0")],
  ["判定だけ中点を参照", standard.replace("seq[mid] < key", "mid % 2 == 0")],
])("%s を除外", (_, source) => { expect(detect(source)).toEqual([]); });

it.each(["l, r = 0, n", "(l, r) = (0, n)", "[l, r] = [0, n]"])(
  "両端の初期化 %s は判定に影響しない", init => {
    expect(detect(`${init}
while r - l > 1:
    m = (l + r) // 2
    if a[m] < x: l = m
    else: r = m`)).toHaveLength(1);
  });
