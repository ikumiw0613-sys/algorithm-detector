import type { Node } from "web-tree-sitter";
import { args, children, field, names, parts, unwrap } from "../../../utils/python/ast.ts";
import { assignment, id, line, op, statements, within } from "../../../utils/python/scan.ts";
import { cell, path } from "../../../utils/python/subscript.ts";

interface Finder {
  name: string;
  store: string;
  find: number;
  compression?: number;
}

// 同一の親配列を同一の頂点で参照しているかを照合する。
function parent(node: Node, store: string, vertex: string) {
  const ref = cell(node);
  return ref?.store === store && ref.indices.length === 1 && id(ref.indices[0]) === vertex;
}

function callName(node: Node) {
  return node.type === "call" ? path(field(node, "function")) : "";
}

function rootTest(node: Node, store: string, vertex: string) {
  if (node.type !== "comparison_operator") return false;
  const operands = children(node);
  if (operands.length !== 2) return false;
  return operands.some((part, i) => {
    if (!parent(part, store, vertex)) return false;
    const other = operands[1-i];
    if (id(other) === vertex) return ["==", "!="].includes(op(node));
    return ["0", "-1"].includes(other.text);
  });
}

export function finder(fn: Node): Finder | undefined {
  const name = field(fn, "name").text;
  const receiver = field(fn, "parameters").firstNamedChild;
  const body = field(fn, "body");
  const tests: Node[] = [];
  const updates: Node[] = [];
  let returns = false;
  let step: { store: string; vertex: string; target: string; find: number } | undefined;
  for (const n of within(body)) {
    if (n.type === "comparison_operator") tests.push(n);
    if (n.type === "return_statement") returns = true;
    const pair = assignment(n);
    if (pair) {
      if (pair.left.type === "subscript") updates.push(n);
      // 反復版の根探索は while 内で x = parent[x] と進む。
      const ref = cell(pair.right);
      const vertex = id(pair.left);
      if (ref && vertex && parent(pair.right, ref.store, vertex)) {
        for (let p = n.parent; p && p.id !== body.id; p = p.parent) {
          if (p.type === "while_statement" && rootTest(unwrap(field(p, "condition")), ref.store, vertex)) {
            const receiver = ref.store.split(".").slice(0, -1);
            step = { store: ref.store, vertex, target: [...receiver, name].join("."), find: line(n) };
          }
        }
      }
    }
    if (n.type !== "call") continue;
    const target = callName(n);
    if (target !== name && target !== receiver?.text + "." + name) continue;
    const input = args(n);
    if (input.length !== 1) continue;
    const ref = cell(input[0]);
    if (ref?.indices.length !== 1) continue;
    const vertex = id(ref.indices[0]);
    if (vertex) step = { store: ref.store, vertex, target, find: line(n) };
  }
  if (!step || !returns) return;
  const { store, vertex, target, find } = step;
  if (!tests.some(test => rootTest(test, store, vertex))) return;
  const compression = updates.find(n => {
    const { left, right } = assignment(n)!;
    if (!parent(left, store, vertex)) return false;
    if (callName(right) === target) {
      const input = args(right);
      return input.length === 1 && parent(input[0], store, vertex);
    }
    const grandparent = cell(right);
    return grandparent?.store === store && parent(grandparent.indices[0], store, vertex);
  });
  return { name: target, store, find, ...(compression && { compression: line(compression) }) };
}

type Roots = Map<string, string>;

function representative(value: Node, roots: Roots, find: Finder): string | undefined {
  if (id(value)) return roots.get(id(value));
  if (callName(value) !== find.name) return;
  const input = args(value);
  if (input.length === 1) return id(input[0]) || undefined;
}

// サイズの合算、または二つの根のサイズ・ランク比較。任意の配列更新は根拠にしない。
function balances(node: Node, roots: Roots): boolean {
  if (node.type !== "comparison_operator" && op(node) !== "+=") return false;
  const values = children(node);
  if (values.length !== 2) return false;
  const a = cell(values[0]);
  const b = cell(values[1]);
  if (!a || !b || a.store !== b.store) return false;
  const left = roots.get(id(a.indices[0]));
  const right = roots.get(id(b.indices[0]));
  return !!left && !!right && left !== right;
}

export function merge(block: Node, find: Finder, roots: Roots = new Map(), balance?: number):
  { merge: number; balance?: number } | undefined {
  for (const stmt of statements(block)) {
    if (stmt.type === "if_statement") {
      const test = field(stmt, "condition");
      if (balances(test, roots)) balance = line(test);
      // 分岐をまたいで別々に取得した代表元を合成しない。
      const yes = merge(field(stmt, "consequence"), find, new Map(roots), balance);
      if (yes) return yes;
      const other = stmt.childForFieldName("alternative");
      if (other?.type === "else_clause") {
        const no = merge(field(other, "body"), find, new Map(roots), balance);
        if (no) return no;
      }
    }
    if (stmt.type === "augmented_assignment" && balances(stmt, roots)) balance = line(stmt);
    const pair = assignment(stmt);
    if (!pair) continue;
    if (path(pair.left) === find.store) return;
    const dest = cell(pair.left);
    if (dest?.store === find.store && dest.indices.length === 1) {
      const a = representative(dest.indices[0], roots, find);
      const b = representative(pair.right, roots, find);
      if (a && b && a !== b) return { merge: line(stmt), ...(balance && { balance }) };
    }
    // 同時代入は右辺を先に評価し、根の入れ替えにも対応する。
    const left = names(pair.left);
    const right = parts(pair.right).map(expr => representative(expr, roots, find));
    left.forEach((name, i) => {
      const root = right[i];
      if (root) roots.set(name, root);
      else roots.delete(name);
    });
  }
}
