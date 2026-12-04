// Deterministic query tools over the 49-row Choose France panel.
// The model never does arithmetic: every count, sum, share, min and max comes from here.
// Pure functions, no I/O, so they can be unit-tested and reused by the page if needed.

const VOCAB = {
  project_type: [
    "New site", "Extension of existing site", "Takeover of existing site",
    "Spending plan, no specific asset", "Acquisition",
    "Programme (training, hiring, marketing)", "Order or purchase",
  ],
  in_scope: ["Y", "N"],
  amount_qualifier: ["exact", "about", "at least", "up to", "range"],
  jobs_qualifier: ["exact", "about", "at least", "up to", "range"],
  commitment: ["study", "conditional", "firm", "unqualified"],
  // The 16-value region list used when coding (13 metropolitan regions + 3 catch-alls).
  region: [
    "Auvergne-Rhône-Alpes", "Bourgogne-Franche-Comté", "Bretagne", "Centre-Val de Loire",
    "Corse", "Grand Est", "Hauts-de-France", "Île-de-France", "Normandie",
    "Nouvelle-Aquitaine", "Occitanie", "Pays de la Loire", "Provence-Alpes-Côte d'Azur",
    "Overseas (DROM)", "Multiple regions", "National / unspecified",
  ],
};

export const FIELDS = {
  id:            { type: "string", desc: "Row ID, YYYY-NN (summit year + sequence)." },
  year:          { type: "number", desc: "Summit year (2018, 2019, 2020 or 2021)." },
  summit_date:   { type: "string", desc: "Date of the Choose France summit (YYYY-MM-DD)." },
  company:       { type: "string", desc: "Company as named in the source." },
  origin_country:{ type: "string", desc: "Looked up, not extracted: country of the group's operational control unit at announcement (e.g. East Balt = Mexico, owned by Bimbo)." },
  project_type:  { type: "string", desc: "What the coded part of the announcement is.", vocab: VOCAB.project_type },
  in_scope:      { type: "string", desc: "Y = physical investment by a foreign group creating or maintaining jobs (new site, extension, takeover), a spending plan, or R&D done in France at a site. N = orders/purchases, acquisitions, hiring or training programmes with no site.", vocab: VOCAB.in_scope },
  amount_eur_m:  { type: "number", desc: "Announced amount in EUR millions for the CODED PART only (not necessarily the headline total; see notes/tags). Null = not stated." },
  amount_qualifier: { type: "string", desc: "Hedge words attached to the amount.", vocab: VOCAB.amount_qualifier },
  jobs:          { type: "number", desc: "Announced permanent jobs for the coded part. Includes jobs kept (tag MAINTAINED) as well as created. Null = not stated." },
  jobs_qualifier:{ type: "string", desc: "Hedge words attached to the jobs figure.", vocab: VOCAB.jobs_qualifier },
  site:          { type: "string", desc: "Commune(s) named for the coded part, '; '-separated. Null = no place named." },
  region:        { type: "string", desc: "Looked up, not extracted: French region of the site. Null = not filled in the data.", vocab: VOCAB.region },
  stated_timeline:{ type: "string", desc: "Timeline as coded: 'N years' (duration) or 'By YYYY' (end point). Null = no timeline stated." },
  timeline_end_year: { type: "number", derived: true, desc: "Derived by code: 'By YYYY' -> YYYY; 'N years' -> summit year + N. Null if no timeline." },
  timeline_years_from_summit: { type: "number", derived: true, desc: "Derived by code: 'N years' -> N; 'By YYYY' -> YYYY minus summit year. Null if no timeline." },
  commitment:    { type: "string", desc: "Commitment wording level, checked in order study > conditional > firm > unqualified.", vocab: VOCAB.commitment },
  tags:          { type: "list",   desc: "Coding tags from the notes (e.g. MULTI, BUNDLED, RE-ANNOUNCED, COMPLETED_AT_ANNOUNCEMENT, MAINTAINED, HEDGED, DERIVED, TOTAL_ONLY, PHASE, IN_PROGRESS, UNSURE)." },
  linked_to:     { type: "string", desc: "ID of a linked announcement by the same company/site at another summit, if any. Links to IDs starting 'C-' point to candidate projects that are NOT in this dataset." },
  provenance:    { type: "string", desc: "Who coded the row: hand key, or AI (Prompt 3/4) reviewed by a human." },
  source_name:   { type: "string", desc: "Public source of the announcement text." },
  quote_status:  { type: "string", desc: "Whether the quote was checked verbatim against the source." },
  coder_notes:   { type: "string", desc: "Free-text coding notes: other parts of the announcement, headline totals, tags and reasons." },
};

const NUMERIC = Object.keys(FIELDS).filter((f) => FIELDS[f].type === "number");
const OPS = ["eq", "ne", "in", "not_in", "gt", "gte", "lt", "lte", "contains", "is_null", "not_null"];
const AGG_OPS = ["count", "sum", "min", "max", "share"];

// ---------------------------------------------------------------- normalisation
function parseTimeline(t, year) {
  if (!t) return { end: null, span: null };
  let m = /^(\d+)\s+years?$/i.exec(t.trim());
  if (m) return { end: year + Number(m[1]), span: Number(m[1]) };
  m = /^By\s+(\d{4})$/i.exec(t.trim());
  if (m) return { end: Number(m[1]), span: Number(m[1]) - year };
  return { end: null, span: null };
}

function firstQuote(q) {
  if (!q) return null;
  const parts = [q.amount, q.jobs, q.commitment, ...(q.other || [])].filter(Boolean);
  const uniq = [...new Set(parts)];
  if (!uniq.length) return null;
  const s = uniq.join(" … ");
  return s.length > 400 ? s.slice(0, 397) + "…" : s;
}

export function normaliseRows(panel) {
  return panel.map((r) => {
    const year = Number(r.edition);
    const tl = parseTimeline(r.stated_timeline, year);
    return {
      id: r.id, year, summit_date: r.summit_date, company: r.company,
      origin_country: r.origin_country ?? null, project_type: r.project_type ?? null,
      in_scope: r.in_scope ?? null, amount_eur_m: r.amount_eur_m ?? null,
      amount_qualifier: r.amount_qualifier ?? null, jobs: r.jobs ?? null,
      jobs_qualifier: r.jobs_qualifier ?? null, site: r.site ?? null, region: r.region ?? null,
      stated_timeline: r.stated_timeline ?? null,
      timeline_end_year: tl.end, timeline_years_from_summit: tl.span,
      commitment: r.commitment ?? null, tags: Array.isArray(r.tags) ? r.tags : [],
      linked_to: r.linked_to ?? null, provenance: r.provenance ?? null,
      source_name: r.source_name ?? null, source_url: r.source_url ?? null,
      quote_status: r.quote_status ?? null, coder_notes: r.coder_notes ?? null,
      quote: firstQuote(r.quotes),
    };
  });
}

// ---------------------------------------------------------------- validation
class ToolInputError extends Error {}

function fold(s) { return String(s).toLowerCase().trim(); }

function checkFilters(filters, name = "filters") {
  if (filters == null) return [];
  if (!Array.isArray(filters)) throw new ToolInputError(`${name} must be an array of {field, op, value}`);
  if (filters.length > 12) throw new ToolInputError(`${name}: at most 12 conditions`);
  return filters.map((f, i) => {
    if (!f || typeof f !== "object") throw new ToolInputError(`${name}[${i}] must be an object`);
    const { field, op } = f;
    if (!FIELDS[field]) throw new ToolInputError(`${name}[${i}]: unknown field '${field}'. Call list_fields.`);
    if (!OPS.includes(op)) throw new ToolInputError(`${name}[${i}]: op must be one of ${OPS.join(", ")}`);
    if (op === "is_null" || op === "not_null") return { field, op };
    if (!("value" in f)) throw new ToolInputError(`${name}[${i}]: value is required for op '${op}'`);
    let { value } = f;
    if (op === "in" || op === "not_in") {
      if (!Array.isArray(value) || !value.length) throw new ToolInputError(`${name}[${i}]: '${op}' needs a non-empty array value`);
    }
    if (["gt", "gte", "lt", "lte"].includes(op)) {
      if (FIELDS[field].type !== "number") throw new ToolInputError(`${name}[${i}]: '${op}' only works on numeric fields (${NUMERIC.join(", ")})`);
      value = Number(value);
      if (!Number.isFinite(value)) throw new ToolInputError(`${name}[${i}]: value must be a number`);
    }
    return { field, op, value };
  });
}

function test(row, { field, op, value }) {
  const v = row[field];
  const isList = FIELDS[field].type === "list";
  const isNull = v == null || (isList && v.length === 0);
  switch (op) {
    case "is_null": return isNull;
    case "not_null": return !isNull;
    case "contains":
      if (isNull) return false;
      return isList ? v.some((t) => fold(t) === fold(value)) : fold(v).includes(fold(value));
    case "eq": case "ne": case "in": case "not_in": {
      const wanted = (op === "in" || op === "not_in") ? value : [value];
      let hit;
      if (isNull) hit = wanted.some((w) => w === null);
      else if (isList) hit = wanted.some((w) => w !== null && v.some((t) => fold(t) === fold(w)));
      else if (FIELDS[field].type === "number") hit = wanted.some((w) => w !== null && Number(w) === v);
      else hit = wanted.some((w) => w !== null && fold(w) === fold(v));
      return (op === "eq" || op === "in") ? hit : !hit;
    }
    default: {
      if (v == null) return false;
      if (op === "gt") return v > value;
      if (op === "gte") return v >= value;
      if (op === "lt") return v < value;
      return v <= value;
    }
  }
}

function applyFilters(rows, filters) { return rows.filter((r) => filters.every((f) => test(r, f))); }

function describe(filters) {
  if (!filters.length) return "all rows";
  return filters.map((f) => (f.op === "is_null" || f.op === "not_null")
    ? `${f.field} ${f.op}` : `${f.field} ${f.op} ${JSON.stringify(f.value)}`).join(" AND ");
}

function groupKeys(row, field) {
  const v = row[field];
  if (FIELDS[field].type === "list") return v.length ? v : ["(none)"];
  return [v == null ? "(none)" : v];
}

// ---------------------------------------------------------------- the three tools
export function makeTools(panel) {
  const rows = normaliseRows(panel);

  function list_fields() {
    const out = {};
    for (const [name, spec] of Object.entries(FIELDS)) {
      const entry = { type: spec.type, description: spec.desc };
      if (spec.derived) entry.derived = true;
      if (spec.vocab) entry.allowed_values = spec.vocab;
      const nulls = rows.filter((r) => r[name] == null || (spec.type === "list" && r[name].length === 0)).length;
      entry.null_count = nulls;
      if (spec.type === "string" && !["id", "company", "site", "coder_notes", "source_name", "summit_date"].includes(name)) {
        const counts = {};
        for (const r of rows) if (r[name] != null) counts[r[name]] = (counts[r[name]] || 0) + 1;
        entry.values_present = counts;
      }
      if (spec.type === "list") {
        const counts = {};
        for (const r of rows) for (const t of r[name]) counts[t] = (counts[t] || 0) + 1;
        entry.values_present = counts;
      }
      out[name] = entry;
    }
    return {
      coverage: `${rows.length} confirmed Choose France announcements, summits 2018–2021. Announcement fields only; outcomes not measured. Candidate projects (IDs C-01..C-09) are not in the dataset.`,
      row_count: rows.length,
      filter_ops: OPS,
      fields: out,
    };
  }

  function query_rows(input = {}) {
    const filters = checkFilters(input.filters);
    const fields = input.fields == null ? [] : input.fields;
    if (!Array.isArray(fields)) throw new ToolInputError("fields must be an array of field names");
    for (const f of fields) if (!FIELDS[f]) throw new ToolInputError(`unknown field '${f}' in fields`);
    let matched = applyFilters(rows, filters);
    if (input.sort_by != null) {
      if (!FIELDS[input.sort_by]) throw new ToolInputError(`unknown sort_by field '${input.sort_by}'`);
      const dir = input.sort_dir === "asc" ? 1 : -1;
      const k = input.sort_by;
      matched = [...matched].sort((a, b) => {
        if (a[k] == null && b[k] == null) return 0;
        if (a[k] == null) return 1; if (b[k] == null) return -1;
        return a[k] > b[k] ? dir : a[k] < b[k] ? -dir : 0;
      });
    }
    const limit = Math.min(Math.max(Number(input.limit) || 49, 1), 49);
    const keep = ["id", "company", "year", ...fields.filter((f) => !["id", "company", "year"].includes(f))];
    return {
      query: describe(filters) + (input.sort_by ? ` (sorted by ${input.sort_by} ${input.sort_dir === "asc" ? "asc" : "desc"})` : ""),
      match_count: matched.length,
      returned: Math.min(matched.length, limit),
      rows: matched.slice(0, limit).map((r) => {
        const o = {};
        for (const k of keep) o[k] = r[k];
        o.quote = r.quote;
        o.quote_status = r.quote_status;
        o.source = r.source_name;
        return o;
      }),
    };
  }

  function aggregate(input = {}) {
    const { op, field, group_by } = input;
    if (!AGG_OPS.includes(op)) throw new ToolInputError(`op must be one of ${AGG_OPS.join(", ")}`);
    const filters = checkFilters(input.filters);
    const base = checkFilters(input.base_filters, "base_filters");
    if (field != null && !FIELDS[field]) throw new ToolInputError(`unknown field '${field}'`);
    if (group_by != null && !FIELDS[group_by]) throw new ToolInputError(`unknown group_by field '${group_by}'`);
    if (["sum", "min", "max"].includes(op)) {
      if (!field) throw new ToolInputError(`'${op}' needs a numeric field (${NUMERIC.join(", ")})`);
      if (FIELDS[field].type !== "number") throw new ToolInputError(`'${op}' only works on numeric fields (${NUMERIC.join(", ")})`);
    }
    if (op === "share" && !filters.length) throw new ToolInputError("'share' needs filters (the numerator condition); base_filters sets the denominator (default: all rows)");
    if (input.distinct && (op !== "count" || !field)) throw new ToolInputError("distinct only applies to op 'count' with a field");

    const baseRows = applyFilters(rows, base);
    const scopeRows = op === "share" ? baseRows : applyFilters(baseRows, filters);

    function compute(set, all) {
      if (op === "count") {
        if (field && input.distinct) {
          const vals = new Set(set.flatMap((r) => FIELDS[field].type === "list" ? r[field] : (r[field] == null ? [] : [fold(r[field])])));
          return { value: vals.size, rows_considered: set.length };
        }
        if (field) {
          const nn = set.filter((r) => r[field] != null && !(FIELDS[field].type === "list" && r[field].length === 0));
          return { value: nn.length, rows_considered: set.length, null_count: set.length - nn.length };
        }
        return { value: set.length };
      }
      if (op === "share") {
        const num = applyFilters(set, filters).length;
        const den = set.length;
        return { numerator: num, denominator: den, share: den ? Math.round((num / den) * 10000) / 10000 : null,
                 percent: den ? `${Math.round((num / den) * 1000) / 10}%` : null };
      }
      const used = set.filter((r) => r[field] != null);
      const nulls = set.filter((r) => r[field] == null).map((r) => r.id);
      const res = { rows_considered: set.length, rows_with_value: used.length, rows_without_value: nulls.length };
      if (nulls.length && nulls.length <= 25) res.ids_without_value = nulls;
      const qField = field === "amount_eur_m" ? "amount_qualifier" : field === "jobs" ? "jobs_qualifier" : null;
      if (!used.length) return { ...res, value: null };
      if (op === "sum") {
        res.value = used.reduce((s, r) => s + r[field], 0);
        res.contributing_ids = used.map((r) => r.id);
      } else {
        const ext = op === "min" ? Math.min(...used.map((r) => r[field])) : Math.max(...used.map((r) => r[field]));
        res.value = ext;
        res.rows_at_value = used.filter((r) => r[field] === ext).map((r) => ({ id: r.id, company: r.company, in_scope: r.in_scope, [field]: r[field], ...(qField ? { [qField]: r[qField] } : {}), quote: r.quote }));
      }
      if (qField) {
        const q = {};
        for (const r of used) { const k = r[qField] ?? "(none)"; q[k] = (q[k] || 0) + 1; }
        res.qualifier_breakdown = q;
      }
      if (field === "jobs") res.maintained_jobs_ids = used.filter((r) => r.tags.includes("MAINTAINED")).map((r) => r.id);
      return res;
    }

    const out = {
      op, field: field ?? null, distinct: !!input.distinct,
      filters: describe(filters),
      ...(base.length ? { base_filters: describe(base) } : {}),
    };
    if (group_by) {
      const groups = new Map();
      for (const r of scopeRows) for (const k of groupKeys(r, group_by)) {
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(r);
      }
      const list = [...groups.entries()].map(([k, set]) => ({ group: k, ...compute(set) }));
      const sortKey = (g) => (op === "share" ? g.share : g.value) ?? -Infinity;
      list.sort((a, b) => sortKey(b) - sortKey(a));
      out.group_by = group_by;
      if (FIELDS[group_by].type === "list") out.note = "A row with several tags counts once in each of its tag groups.";
      if (FIELDS[group_by].vocab) out.groups_with_no_rows = FIELDS[group_by].vocab.filter((v) => !groups.has(v));
      out.groups = list;
    } else {
      Object.assign(out, compute(scopeRows));
    }
    return out;
  }

  const handlers = { list_fields, query_rows, aggregate };

  function run(name, input) {
    if (!handlers[name]) return { is_error: true, content: `Unknown tool '${name}'.` };
    try {
      return { is_error: false, content: JSON.stringify(handlers[name](input || {})) };
    } catch (e) {
      if (e instanceof ToolInputError) return { is_error: true, content: `Invalid input: ${e.message}` };
      return { is_error: true, content: "Tool failed unexpectedly." };
    }
  }

  return { rows, list_fields, query_rows, aggregate, run };
}

// ---------------------------------------------------------------- tool definitions for the API
const FILTER_SCHEMA = {
  type: "array",
  description: "Conditions joined with AND. Each: {field, op, value}. ops: eq, ne, in, not_in (value = array), gt, gte, lt, lte (numeric fields), contains (substring for text, membership for tags), is_null, not_null (no value). Text matching is case-insensitive.",
  items: {
    type: "object",
    properties: {
      field: { type: "string" },
      op: { type: "string", enum: OPS },
      value: {},
    },
    required: ["field", "op"],
  },
};

export const TOOL_DEFS = [
  {
    name: "list_fields",
    description: "List every field in the dataset with its type, meaning, allowed values, values present and null counts. Call this first when unsure which field answers a question.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "query_rows",
    description: "Return the rows matching the filters, with ID, company, year, the requested fields, and the source quote. Use it to cite specific announcements.",
    input_schema: {
      type: "object",
      properties: {
        filters: FILTER_SCHEMA,
        fields: { type: "array", items: { type: "string" }, description: "Extra fields to return (id, company and year are always returned)." },
        sort_by: { type: "string" },
        sort_dir: { type: "string", enum: ["asc", "desc"] },
        limit: { type: "integer", minimum: 1, maximum: 49 },
      },
    },
  },
  {
    name: "aggregate",
    description: "Compute count, sum, min, max or share over the rows matching the filters, optionally grouped by a field. All arithmetic must come from this tool. share = rows matching `filters` divided by rows matching `base_filters` (default all rows). count with a field counts non-null values; add distinct=true to count distinct values. sum/min/max report rows without a value and a qualifier breakdown for amounts and jobs.",
    input_schema: {
      type: "object",
      properties: {
        op: { type: "string", enum: AGG_OPS },
        field: { type: "string" },
        filters: FILTER_SCHEMA,
        base_filters: FILTER_SCHEMA,
        group_by: { type: "string" },
        distinct: { type: "boolean" },
      },
      required: ["op"],
    },
  },
];
