import { inspectPython } from "../src/python.ts";
import { loadLocalParser } from "./setup.ts";

const sample = `from collections import deque
q = deque([0])
while q:
    v = q.popleft()
    for nv in graph[v]:
        if nv not in seen:
            seen.add(nv)
            q.append(nv)
`;

const parser = await loadLocalParser();
try {
  const kinds = inspectPython(parser, sample, root =>
    root.namedChildren.map(child => child?.type)
  );
  console.log(kinds);
} finally {
  parser.delete();
}
