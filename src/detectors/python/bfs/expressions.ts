import type { Node } from "web-tree-sitter";
import { args, children, field, isSequence, keyNames, parts, unwrap } from "../../../utils/python/ast.ts";

export function queueCondition(condition: Node): string | undefined {
  let test = unwrap(condition);
  if (test.type === "comparison_operator") {
    const operands = children(test);
    const [left, right] = operands;
    if (operands.length !== 2 || right.text !== "0" ||
        ![">", "!="].includes(field(test, "operators").type)) return;
    test = left;
    if (test.type !== "call") return;
  }
  if (test.type === "call" && field(test, "function").text === "len" && args(test).length === 1) {
    test = args(test)[0];
  }
  if (test.type === "identifier") return test.text;
}

// 文字列中の変数名や属性名を、現在地への参照として数えない。
export function references(expr: Node, vars: string[]): boolean {
  expr = unwrap(expr);
  if (expr.type === "identifier") return vars.includes(expr.text);
  if (expr.type === "subscript") return references(field(expr, "subscript"), vars);
  if (expr.type === "call") return args(expr).some(arg => references(arg, vars));
  if (expr.type === "binary_operator" || isSequence(expr)) {
    return children(expr).some(child => references(child, vars));
  }
  return false;
}

export function referencedVars(expr: Node, vars: string[]): string[] {
  return vars.filter(name => references(expr, [name]));
}

// 4方向・8方向・list/tuple 混在などの座標列挙から、各ループ変数と元の現在座標の対応を抽出する。
export function sequenceCoordinates(iterable: Node, variables: string[], popped: string[]): Map<string, string> {
  const result = new Map<string, string>();
  const seq = unwrap(iterable);
  if (!isSequence(seq) || !variables.length) return result;
  const entries = children(seq);
  if (!entries.length) return result;
  const rows = entries.map(entry => parts(entry));
  if (rows.some(row => row.length !== variables.length)) return result;

  const usedOrigins = new Set<string>();
  for (let i = 0; i < variables.length; i++) {
    const origins = new Set<string>();
    for (const row of rows) {
      const matched = referencedVars(row[i], popped);
      if (matched.length !== 1) return new Map();
      origins.add(matched[0]);
    }
    if (origins.size !== 1) return new Map();
    const [origin] = origins;
    if (usedOrigins.has(origin)) return new Map();
    usedOrigins.add(origin);
    result.set(variables[i], origin);
  }
  return result;
}

export interface Cell {
  store: string;
  indices: string[];
  shape: string;
}

// a[y][x] と a[y,x] は同じ座標でも別のアクセスなので、括弧ごとの次元も残す。
export function cell(expr: Node): Cell | undefined {
  expr = unwrap(expr);
  const indices: string[] = [];
  const dimensions: number[] = [];
  while (expr.type === "subscript") {
    const [, ...keys] = children(expr);
    const before = indices.length;
    for (const key of keys.reverse()) {
      const ids = keyNames(key);
      if (!ids.length) return;
      indices.push(...ids.reverse());
    }
    dimensions.push(indices.length - before);
    expr = field(expr, "value");
  }
  if (indices.length && expr.type === "identifier") {
    return { store: expr.text, indices: indices.reverse(), shape: dimensions.join(",") };
  }
}

export function same(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

export interface Guard extends Cell {
  kind: "set" | "flag" | "sentinel";
  line: number;
  comparedWith?: string;
}

// if A and B の内側では両方が真。if A or B: continue の後では両方が偽。
// 逆の組合せでは訪問条件が成立したと断定できない。
export function guards(test: Node, truth: boolean): Guard[] {
  test = unwrap(test);
  const line = test.startPosition.row + 1;
  if (test.type === "boolean_operator") {
    if (field(test, "operator").type !== (truth ? "and" : "or")) return [];
    return children(test).flatMap(child => guards(child, truth));
  }
  if (test.type === "not_operator") return guards(field(test, "argument"), !truth);
  const flag = cell(test);
  if (flag && !truth) return [{ ...flag, kind: "flag", line }];
  if (test.type !== "comparison_operator") return [];
  const operands = children(test);
  if (operands.length !== 2) return [];
  const [left, right] = operands;
  const op = field(test, "operators").type;
  if (op === (truth ? "not in" : "in") && right.type === "identifier") {
    return [{ store: right.text, indices: keyNames(left), shape: "set", kind: "set", line }];
  }
  const target = cell(left);
  if (!target) return [];
  if (op === (truth ? "==" : "!=") || op === (truth ? "is" : "is not")) {
    if (["False", "0"].includes(right.text)) return [{ ...target, kind: "flag", line }];
    if (["-1", "None"].includes(right.text) || right.type === "identifier") {
      return [{ ...target, kind: "sentinel", line, comparedWith: right.text }];
    }
  }
  if (op === (truth ? "<" : ">=") && right.text === "0") {
    return [{ ...target, kind: "sentinel", line }];
  }
  return [];
}

// 任意の加算や重み付き緩和を「距離 + 1」の根拠にしない。
export function incrementsDistance(target: Cell, value: Node, current: string[]): boolean {
  value = unwrap(value);
  if (value.type !== "binary_operator" || field(value, "operator").type !== "+") return false;
  const [a, b] = children(value);
  const previous = a.text === "1" ? cell(b) : b.text === "1" ? cell(a) : undefined;
  return previous?.store === target.store && previous.shape === target.shape &&
    previous.indices.every((id, i) => current[i] === id);
}
