// Compares two versions of the chart's final YAML, field by field.
import { isDeepStrictEqual } from "node:util";
import { parseAllDocuments } from "yaml";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// Turns YAML into a flat map such as "Deployment/sample-app.spec.replicas" -> 3.
// List items with a name use it as their key, so removing one does not shift the others.
function flatten(value, prefix, result) {
  const children = Array.isArray(value)
    ? value.map((item, i) => [`[${item?.name ?? i}]`, item])
    : value !== null && typeof value === "object"
      ? Object.entries(value).map(([key, item]) => [`.${key}`, item])
      : [];
  if (children.length === 0) {
    assert(!result.has(prefix), `duplicate field ${prefix}`);
    result.set(prefix, value);
  }
  for (const [key, item] of children) flatten(item, prefix + key, result);
  return result;
}

/** @returns {Map<string, unknown>} */
export function flattenYaml(yaml) {
  const fields = new Map();
  for (const document of parseAllDocuments(yaml)) {
    assert(document.errors.length === 0, `invalid YAML: ${document.errors[0]?.message}`);
    const object = document.toJS();
    if (object) flatten(object, `${object.kind}/${object.metadata.name}`, fields);
  }
  return fields;
}

/** Lists every field that was removed, added or changed. */
export function differences(before, after) {
  const removed = [...before.keys()].filter((field) => !after.has(field));
  const added = [...after.keys()].filter((field) => !before.has(field));
  const changed = [...after.keys()].filter((f) => before.has(f) && !isDeepStrictEqual(before.get(f), after.get(f)));
  return { removed, added, changed };
}

/** Throws unless `target` disappeared and nothing else is different. */
export function assertOnlyRemoved(name, target, before, after) {
  const belongs = (field) => field === target || field.startsWith(`${target}.`) || field.startsWith(`${target}[`);
  assert([...before.keys()].some(belongs), `${name}: ${target} is not in the normal YAML, so removing it proves nothing`);
  const left = [...after.keys()].filter(belongs);
  assert(left.length === 0, `${name}: still present: ${left.join(", ")}`);
  const { removed, added, changed } = differences(before, after);
  const unrelated = [...removed.filter((field) => !belongs(field)), ...added, ...changed];
  assert(unrelated.length === 0, `${name}: unrelated fields changed: ${unrelated.join(", ")}`);
}
