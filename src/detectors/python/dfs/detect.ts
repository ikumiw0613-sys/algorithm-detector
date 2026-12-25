import type { Node } from "web-tree-sitter";
import type { DetectionResult } from "../../../core/types.ts";
import { args, children, field, keyNames, names, parts, unwrap } from "../../../utils/python/ast.ts";
import { isDequeCall, queueMethod } from "../../../utils/python/queue.ts";
import {
  addConditions, adjacencySource, coordinateSource, flag, fourNeighbors, identifier, parameters,
  stackCondition, symbol, unitStep, type Conditions, type Visit,
} from "./expressions.ts";

export type DfsDetection = DetectionResult<"DFS", {
  neighbors: number;
  function?: number;
  recurse?: number;
  stack?: number;
  while?: number;
  pop?: number;
  append?: number;
  extend?: number;
  unvisited?: number;
  mark?: number;
  parent?: number;
}>;

interface Search {
  name: string;
  start: number;
  stack?: number;
  invalid?: boolean;
  result?: DfsDetection;
}

interface Expansion {
  line: number;
  source: string;
  variables: string[];
  coordinates: Map<string, string>;
  conditional: boolean;
}

interface State extends Conditions {
  stacks: Map<string, number>;
  search?: Search;
  current: string[];
  pop?: number;
  expansion?: Expansion;
  marks: Visit[];
  steps: Map<string, number>;
  pending?: { values: Node[]; line: number };
}

function start(search?: Search, current: string[] = []): State {
  return {
    stacks: new Map(), search, current, marks: [], unvisited: [], excluded: [], steps: new Map(),
  };
}

// 探索の結果だけを分岐間で共有する。別の経路の訪問記録と遷移は組み合わせない。
function branch(state: State): State {
  const { expansion } = state;
  return {
    ...state, stacks: new Map(state.stacks), steps: new Map(state.steps),
    marks: [...state.marks], unvisited: [...state.unvisited], excluded: [...state.excluded],
    expansion: expansion && { ...expansion, coordinates: new Map(expansion.coordinates) },
  };
}

function same(a: string[], b: string[]) {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

function visitation(state: State, current: string[], next: string[]) {
  for (const guard of state.unvisited) {
    // 関数入口や pop 直後で現在地を調べる方式と、隣接先を先に調べる方式がある。
    if (!same(guard.key, current) && !same(guard.key, next)) continue;
    const mark = state.marks.find(item => {
      if (item.store !== guard.store || item.shape !== guard.shape) return false;
      // 塗り替え後は、元の「通行可能」条件が偽にならなければ訪問管理にならない。
      if (guard.symbol) {
        if (!item.symbol || (item.symbol === guard.symbol) === guard.equal) return false;
      } else if (item.symbol) return false;
      if (same(item.key, guard.key)) return item.position > guard.position;
      return same(guard.key, next) && same(item.key, current);
    });
    if (mark) return { unvisited: guard.line, mark: mark.line };
  }
}

function parentCheck(state: State, source: string, child: string, values: string[]) {
  for (const { left, right, line } of state.excluded) {
    const parent = left === child ? right : right === child ? left : "";
    const index = state.current.indexOf(parent);
    // 親を除外し、次の呼び出しの同じ引数位置に現在地を渡していることを確認する。
    if (parent && parent !== source && index >= 0 && values[index] === source) {
      return { parent: line };
    }
  }
}

function transition(state: State, values: Node[], line: number) {
  const { search, current, expansion, pop } = state;
  if (!search || !current.length || search.invalid || search.result?.confidence === "high") return;
  if (search.stack && (!pop || values.length !== current.length)) return;
  const passed = values.map(identifier);
  let neighbors: number;
  let proof: { parent: number } | { unvisited: number; mark: number } | undefined;

  if (expansion?.source) {
    const source = expansion.source;
    const child = passed[current.indexOf(source)];
    if (!child || !expansion.variables.includes(child)) return;
    neighbors = expansion.line;
    proof = parentCheck(state, source, child, passed) ?? visitation(state, [source], [child]);
    // 訪問管理が不要な根付き木では、無条件に子へ進む形だけを medium とする。
    if (!proof && (expansion.conditional || state.unvisited.length || state.marks.length)) return;
  } else if (expansion) {
    const next = passed.slice(0, 2);
    if (next.length !== 2 || current.length < 2 ||
        !next.every((id, i) => id && expansion.coordinates.get(id) === current[i])) return;
    neighbors = expansion.line;
    proof = visitation(state, current.slice(0, 2), next);
    if (!proof) return;
  } else {
    // 方向ループなしの四近傍。単純な数値再帰と区別するため全方向と入口の記録が必要。
    const step = unitStep(values, current);
    if (!step) return;
    state.steps.set(step, line);
    if (state.steps.size !== 4) return;
    proof = visitation(state, current, current);
    if (!proof) return;
    neighbors = Math.min(...state.steps.values());
  }

  const mode = search.stack
    ? { stack: search.stack, while: search.start, pop, append: line }
    : { function: search.start, recurse: line };
  search.result = {
    algorithm: "DFS", confidence: proof ? "high" : "medium",
    evidence: { ...mode, neighbors, ...proof },
  };
}

function mark(state: State, visit: Visit) {
  state.marks.push(visit);
  // append の直後に記録する書き方でも、次の pop より前なら同じ遷移として扱う。
  if (state.pending) transition(state, state.pending.values, state.pending.line);
}

function call(state: State, node: Node) {
  const { search } = state;
  if (!search || node.type !== "call") return;
  const line = node.startPosition.row + 1;
  const { receiver, method } = queueMethod(node);
  const values = args(node);
  if (search.stack && receiver === search.name) {
    if (method === "popleft" || method === "appendleft") search.invalid = true;
    if (method === "append" && values.length === 1) {
      const items = parts(values[0]);
      transition(state, items, line);
      state.pending = { values: items, line };
    }
    if (method === "extend" && values.length === 1 && state.pop && !state.expansion) {
      const source = adjacencySource(values[0]);
      if (source && same(state.current, [source])) {
        const proof = visitation(state, state.current, state.current);
        if (proof) search.result = {
          algorithm: "DFS", confidence: "high",
          evidence: {
            stack: search.stack, while: search.start, pop: state.pop,
            neighbors: line, extend: line, ...proof,
          },
        };
      }
    }
  } else if (method === "add" && receiver && values.length === 1) {
    mark(state, {
      store: receiver, shape: "set", key: keyNames(values[0]), line, position: node.startIndex,
    });
  } else if (!search.stack && identifier(field(node, "function")) === search.name) {
    transition(state, values, line);
  }
}

function assign(state: State, node: Node, line: number) {
  const left = field(node, "left");
  const value = node.childForFieldName("right");
  if (!value) return;
  const right = unwrap(value);
  const ids = names(left);
  const { search, expansion } = state;
  for (const id of ids) {
    state.stacks.delete(id);
    state.marks = state.marks.filter(item => item.store !== id && !item.key.includes(id));
    state.unvisited = state.unvisited.filter(item => item.store !== id && !item.key.includes(id));
    if (id === search?.name) search.invalid = true;
    if (state.current.includes(id)) state.current = state.current.map(name => name === id ? "" : name);
    if (expansion) {
      expansion.variables = expansion.variables.filter(name => name !== id);
      expansion.coordinates.delete(id);
    }
  }
  if (ids.length === 1 && (right.type === "list" || isDequeCall(right) ||
      (right.type === "call" && field(right, "function").text === "list"))) {
    state.stacks.set(ids[0], line);
  }
  if (!search) return;

  if (right.type === "call" && search.stack) {
    const { receiver, method } = queueMethod(right);
    if (receiver === search.name && method === "pop") {
      const indices = args(right);
      if (indices.length && (indices.length !== 1 || indices[0].text !== "-1")) {
        search.invalid = true;
        return;
      }
      state.pop = line;
      state.current = ids;
      state.expansion = undefined;
      state.pending = undefined;
      state.marks = [];
      state.unvisited = [];
      state.excluded = [];
      state.steps.clear();
      return;
    }
  }
  if (left.type === "subscript") {
    const visit = flag(left);
    if (visit) {
      state.marks = state.marks.filter(item =>
        item.store !== visit.store || item.shape !== visit.shape || !same(item.key, visit.key));
      const tile = symbol(right);
      if (tile || ["True", "1"].includes(right.text)) mark(state, { ...visit, symbol: tile });
    }
  }
  if (expansion && !expansion.source) {
    const expressions = parts(right);
    ids.forEach((id, i) => {
      if (!expressions[i]) return;
      const source = coordinateSource(expressions[i], state.current, expansion.variables);
      if (source) expansion.coordinates.set(id, source);
    });
  }
  call(state, right);
}

function analyzeIf(node: Node, state: State, results: DfsDetection[]) {
  const test = field(node, "condition");
  const body = field(node, "consequence");
  const positive = branch(state);
  if (positive.expansion) positive.expansion.conditional = true;
  addConditions(positive, test, true);
  scan(body, positive, results);

  const alternative = node.childForFieldName("alternative");
  const paths = [positive];
  if (alternative?.type === "else_clause") {
    const negative = branch(state);
    paths.push(negative);
    if (negative.expansion) negative.expansion.conditional = true;
    addConditions(negative, test, false);
    scan(field(alternative, "body"), negative, results);
  }
  const last = children(body).at(-1)?.type;
  if (!alternative && (last === "continue_statement" || last === "return_statement")) {
    if (state.expansion) state.expansion.conditional = true;
    addConditions(state, test, false);
    return;
  }
  // 合流点では、片方の分岐で上書きされた変数を同じ探索対象として扱わない。
  for (const path of paths) {
    for (const [name, creation] of state.stacks) {
      if (path.stacks.get(name) !== creation) state.stacks.delete(name);
    }
    state.current = state.current.map((id, i) => path.current[i] === id ? id : "");
    state.marks = state.marks.filter(item => path.marks.includes(item));
    if (state.expansion && path.expansion) {
      const variables = path.expansion.variables;
      state.expansion.variables = state.expansion.variables.filter(id => variables.includes(id));
    }
  }
}

function scan(block: Node, state: State, results: DfsDetection[]) {
  for (const node of children(block)) {
    const line = node.startPosition.row + 1;
    switch (node.type) {
      case "function_definition": {
        const search: Search = { name: field(node, "name").text, start: line };
        scan(field(node, "body"), start(search, parameters(node)), results);
        if (search.result && !search.invalid) results.push(search.result);
        break;
      }
      case "decorated_definition":
        scan(node, start(), results);
        break;
      case "class_definition":
        scan(field(node, "body"), start(), results);
        break;
      case "while_statement": {
        const name = stackCondition(field(node, "condition"));
        const stack = state.stacks.get(name);
        const search: Search | undefined = stack ? { name, start: line, stack } : undefined;
        const nested = start(search);
        nested.stacks = new Map(state.stacks);
        scan(field(node, "body"), nested, results);
        if (search?.result && !search.invalid) results.push(search.result);
        break;
      }
      case "for_statement": {
        const nested = branch(state);
        const variables = names(field(node, "left"));
        const iterable = field(node, "right");
        const source = adjacencySource(iterable);
        for (const id of variables) {
          nested.stacks.delete(id);
          state.stacks.delete(id);
        }
        nested.pending = undefined;
        nested.expansion = undefined;
        if (state.current.length && !variables.some(id => state.current.includes(id) || id === state.search?.name)) {
          nested.expansion = {
            source: state.current.includes(source) ? source : "",
            line, variables, coordinates: new Map(), conditional: false,
          };
          if (variables.length === 2 && fourNeighbors(iterable, state.current)) {
            variables.forEach((id, i) => nested.expansion?.coordinates.set(id, state.current[i]));
          }
        }
        scan(field(node, "body"), nested, results);
        break;
      }
      case "if_statement":
        analyzeIf(node, state, results);
        break;
      case "expression_statement": {
        const expr = children(node)[0];
        if (expr.type === "assignment") assign(state, expr, line);
        else if (expr.type === "augmented_assignment") call(state, field(expr, "right"));
        else call(state, expr);
        break;
      }
      case "return_statement": {
        const value = node.firstNamedChild;
        if (value) call(state, value);
        return;
      }
      case "continue_statement":
      case "break_statement":
      case "raise_statement":
        return;
    }
  }
}

export function detectDfs(root: Node): DfsDetection[] {
  const results: DfsDetection[] = [];
  scan(root, start(), results);
  return results.sort((a, b) => a.evidence.neighbors - b.evidence.neighbors);
}
