import { inspectPython } from "../src/parsers/python.ts";
import { loadLocalParser } from "./setup.ts";
import { extractQueueVariables } from "../src/utils/python/queue.ts";
const sample = `
q = deque()
q.append(0)

while q:
    v = q.popleft()
    for nv in graph[v]:
        q.append(nv)
`;


const parser = await loadLocalParser();

try {
  const result = inspectPython(
    parser,
    sample,
    extractQueueVariables
  );

  console.log(result);
} finally {
  parser.delete();
}
