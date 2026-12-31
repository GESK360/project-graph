// Only pack the model-facing projection. Ticket verification and native callers
// still use the original snapshot, including exact positions and rich text.
function compactNodes(value: object) {
  if (
    !("ticket" in value) ||
    typeof value.ticket !== "string" ||
    !("nodes" in value) ||
    !Array.isArray(value.nodes) ||
    value.nodes.length < 5
  )
    return value;
  const rows: Record<string, unknown>[] = value.nodes;
  if (
    !rows.every((row) => row && typeof row === "object" && typeof row.id === "number" && typeof row.text === "string")
  )
    return value;
  const shared: Record<string, unknown> = {};
  const fields = ["id", "text"];
  for (const [key, first] of Object.entries(rows[0])) {
    if (fields.includes(key) || first === undefined || !rows.every((row) => row[key] !== undefined)) continue;
    const encoded = JSON.stringify(first);
    if (rows.every((row) => JSON.stringify(row[key]) === encoded)) shared[key] = first;
    else fields.push(key);
  }
  const keys = new Set([...fields, ...Object.keys(shared)]);
  const nodes = rows.map((row) => {
    const sparse = Object.entries(row).filter(([key, v]) => !keys.has(key) && v !== undefined);
    return [...fields.map((key) => row[key]), ...(sparse.length ? [Object.fromEntries(sparse)] : [])];
  });
  const packed = {
    ...value,
    nodeFields: fields,
    shared,
    nodes,
    format: "nodes 每行按 nodeFields 顺序，末尾可附补充属性。shared 为所有行共有属性。修改用原 id。",
  };
  return JSON.stringify(packed).length < JSON.stringify(value).length ? packed : value;
}

// Settings lists can otherwise repeat hundreds of field names on every model step.
function compactCatalog(value: object) {
  if (!("items" in value) || !Array.isArray(value.items) || value.items.length < 5) return value;
  const items: Record<string, unknown>[] = value.items;
  if (!items.every((row) => row && typeof row === "object" && !Array.isArray(row))) return value;
  const fields = Array.from(new Set(items.flatMap((row) => Object.keys(row).filter((k) => row[k] !== undefined))));
  const limit = 40;
  const rows = items.slice(0, limit).map((row) => {
    const data = fields.map((k) => row[k]);
    while (data.length && data.at(-1) === undefined) data.pop();
    return data;
  });
  const packed = {
    ...value,
    fields,
    items: rows,
    format: "items 按 fields 顺序，末尾空值省略。需要更多时按 nextOffset 续读。",
  };
  if (items.length > limit && "total" in value && typeof value.total === "number" && "nextOffset" in value) {
    const end = typeof value.nextOffset === "number" ? value.nextOffset : value.total;
    return { ...packed, nextOffset: end - items.length + limit };
  }
  if (items.length > limit) return value;
  return JSON.stringify(packed).length < JSON.stringify(value).length ? packed : value;
}

function compactDesign(value: object) {
  if (
    !("ticket" in value && "objects" in value && "edges" in value) ||
    !Array.isArray(value.objects) ||
    !Array.isArray(value.edges) ||
    value.objects.length + value.edges.length < 6
  )
    return value;
  function pack(rows: Record<string, unknown>[]) {
    const fields = Array.from(new Set(rows.flatMap((row) => Object.keys(row).filter((k) => row[k] !== undefined))));
    const shared: Record<string, unknown> = {};
    const columns = fields.filter((k) => {
      if (k === "id" || rows.length < 2 || !rows.every((row) => row[k] === rows[0][k])) return true;
      shared[k] = rows[0][k];
      return false;
    });
    return { columns, shared, rows: rows.map((row) => columns.map((k) => row[k])) };
  }
  const packed = {
    ...value,
    objects: pack(value.objects),
    edges: pack(value.edges),
    format: "objects 和 edges 的 rows 按各自 columns 排列，shared 为共有属性。id 原样使用。",
  };
  return JSON.stringify(packed).length < JSON.stringify(value).length ? packed : value;
}

export function toolResult(value: unknown, name?: string) {
  if (name === "design_canvas" && value && typeof value === "object") value = compactDesign(value);
  if (value && typeof value === "object" && "success" in value && value.success === false)
    return { isError: true, content: [{ type: "text", text: JSON.stringify(value) }] };
  if (value && typeof value === "object" && "screenshot" in value) {
    const shot = value.screenshot;
    if (shot && typeof shot === "object" && "base64" in shot && "mimeType" in shot) {
      const { base64, mimeType, ...metadata } = shot;
      return {
        content: [
          { type: "text", text: JSON.stringify({ ...value, screenshot: metadata }) },
          { type: "image", data: base64, mimeType },
        ],
      };
    }
  }
  if (value && typeof value === "object" && "base64" in value && "mimeType" in value) {
    return { content: [{ type: "image", data: value.base64, mimeType: value.mimeType }] };
  }
  const data =
    value && typeof value === "object"
      ? name === "edit_nodes"
        ? compactNodes(value)
        : name && ["app_settings", "shortcuts", "gui_command"].includes(name)
          ? compactCatalog(value)
          : value
      : value;
  return { content: [{ type: "text", text: JSON.stringify(data ?? null) }] };
}
