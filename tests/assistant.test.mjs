// Run: npm test   (node --test tests/)
// Unit tests for the deterministic tools and the request handler. No real API calls.

import { test } from "node:test";
import assert from "node:assert/strict";
import panel from "../projects/choose-france/data/panel.json" with { type: "json" };
import { makeTools, TOOL_DEFS } from "../netlify/functions/lib/tools.mjs";
import { handle, LIMITS } from "../netlify/functions/lib/handler.mjs";

const T = makeTools(panel);

// Independent expectations computed straight from the raw JSON (not via the tools).
const byYear = (y) => panel.filter((r) => r.edition === String(y));
const sum = (a) => a.reduce((s, x) => s + x, 0);

test("dataset has 49 rows", () => {
  assert.equal(T.rows.length, 49);
  assert.equal(T.list_fields().row_count, 49);
});

test("count with filters matches a hand filter", () => {
  for (const y of [2018, 2019, 2020, 2021]) {
    const r = T.aggregate({ op: "count", filters: [{ field: "year", op: "eq", value: y }] });
    assert.equal(r.value, byYear(y).length, `year ${y}`);
  }
  const inScope = T.aggregate({ op: "count", filters: [{ field: "in_scope", op: "eq", value: "Y" }] });
  assert.equal(inScope.value, panel.filter((r) => r.in_scope === "Y").length);
});

test("sum skips nulls and reports them", () => {
  const r = T.aggregate({ op: "sum", field: "jobs", filters: [{ field: "year", op: "eq", value: 2019 }] });
  const vals = byYear(2019).map((x) => x.jobs).filter((v) => v != null);
  assert.equal(r.value, sum(vals));
  assert.equal(r.rows_with_value, vals.length);
  assert.equal(r.rows_without_value, byYear(2019).length - vals.length);
  assert.ok(r.qualifier_breakdown);
});

test("max returns the row(s) at the extreme", () => {
  const r = T.aggregate({ op: "max", field: "amount_eur_m" });
  const m = Math.max(...panel.map((x) => x.amount_eur_m).filter((v) => v != null));
  assert.equal(r.value, m);
  assert.ok(r.rows_at_value.every((x) => x.amount_eur_m === m));
});

test("share uses base_filters as the denominator", () => {
  const r = T.aggregate({
    op: "share",
    filters: [{ field: "project_type", op: "eq", value: "New site" }],
    base_filters: [{ field: "in_scope", op: "eq", value: "Y" }],
  });
  const base = panel.filter((x) => x.in_scope === "Y");
  assert.equal(r.denominator, base.length);
  assert.equal(r.numerator, base.filter((x) => x.project_type === "New site").length);
});

test("group_by lists groups and vocabulary values with no rows", () => {
  const r = T.aggregate({ op: "count", group_by: "region" });
  const total = sum(r.groups.map((g) => g.value));
  assert.equal(total, 49);
  assert.ok(Array.isArray(r.groups_with_no_rows));
  assert.ok(r.groups_with_no_rows.includes("Corse"));
});

test("zero results is an empty answer, not an error", () => {
  const q = T.query_rows({ filters: [{ field: "year", op: "eq", value: 2023 }] });
  assert.equal(q.match_count, 0);
  const c = T.aggregate({ op: "count", filters: [{ field: "company", op: "eq", value: "No Such Co" }] });
  assert.equal(c.value, 0);
});

test("tag filter reads the tags array, not the notes text", () => {
  const r = T.query_rows({ filters: [{ field: "tags", op: "contains", value: "RE-ANNOUNCED" }] });
  const expected = panel.filter((x) => x.tags.includes("RE-ANNOUNCED")).map((x) => x.id).sort();
  assert.deepEqual(r.rows.map((x) => x.id).sort(), expected);
  // Toyota 2020 mentions RE-ANNOUNCED only in a negated note; it must not match.
  assert.ok(!r.rows.some((x) => x.id === "2020-04"));
});

test("derived timeline fields", () => {
  const r = T.query_rows({ filters: [{ field: "stated_timeline", op: "not_null" }], fields: ["stated_timeline", "timeline_end_year", "timeline_years_from_summit"] });
  for (const row of r.rows) {
    assert.ok(Number.isFinite(row.timeline_end_year), row.id);
    assert.equal(row.timeline_end_year - row.year, row.timeline_years_from_summit, row.id);
  }
  const none = T.aggregate({ op: "count", filters: [{ field: "stated_timeline", op: "is_null" }] });
  assert.equal(none.value, panel.filter((x) => !x.stated_timeline).length);
});

test("distinct count", () => {
  const r = T.aggregate({ op: "count", field: "company", distinct: true });
  assert.equal(r.value, new Set(panel.map((x) => x.company.toLowerCase())).size);
});

test("bad inputs are rejected as tool errors", () => {
  assert.equal(T.run("aggregate", { op: "average", field: "jobs" }).is_error, true);
  assert.equal(T.run("aggregate", { op: "sum", field: "company" }).is_error, true);
  assert.equal(T.run("query_rows", { filters: [{ field: "nope", op: "eq", value: 1 }] }).is_error, true);
  assert.equal(T.run("query_rows", { filters: [{ field: "jobs", op: "gt", value: "abc" }] }).is_error, true);
  assert.equal(T.run("rm_rf", {}).is_error, true);
  assert.equal(T.run("list_fields", {}).is_error, false);
});

test("tool definitions are well formed", () => {
  assert.deepEqual(TOOL_DEFS.map((t) => t.name), ["list_fields", "query_rows", "aggregate"]);
  for (const t of TOOL_DEFS) assert.equal(t.input_schema.type, "object");
});

// ---------------------------------------------------------------- handler
function memStore() {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); } };
}
const post = (body) => new Request("https://x/api/ask", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

function fakeClient(script) {
  const calls = [];
  return {
    calls,
    messages: { create: async (params) => { calls.push(structuredClone(params)); return script(calls.length, params); } },
  };
}

test("offline path: no key -> {offline:true}, no client created", async () => {
  let made = false;
  const res = await handle(post({ question: "hi" }), { apiKey: "", store: memStore(), tools: T, makeClient: () => { made = true; } });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).offline, true);
  assert.equal(made, false);
  const g = await handle(new Request("https://x/api/ask"), { apiKey: "", store: memStore(), tools: T, makeClient: () => {} });
  assert.deepEqual(await g.json(), { online: false });
});

test("input caps", async () => {
  const deps = { apiKey: "k", store: memStore(), tools: T, makeClient: () => { throw new Error("should not be called"); } };
  assert.equal((await handle(post({ question: "x".repeat(LIMITS.maxQuestionChars + 1) }), deps)).status, 400);
  assert.equal((await handle(post({ question: "   " }), deps)).status, 400);
  assert.equal((await handle(post("not json"), deps)).status, 400);
  assert.equal((await handle(post("x".repeat(LIMITS.maxBodyBytes + 1)), deps)).status, 413);
});

test("tool loop: tool_use then answer; tools run server-side; logged without IP", async () => {
  const store = memStore();
  const client = fakeClient((n) => n === 1
    ? { stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "t1", name: "aggregate", input: { op: "count" } }] }
    : { stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "There are 49 rows (aggregate count over all rows)." }] });
  const res = await handle(post({ question: "How many rows?", history: [{ role: "assistant", content: "orphan" }, { role: "user", content: "q1" }, { role: "assistant", content: "a1" }] }),
    { apiKey: "k", ip: "203.0.113.9", store, tools: T, makeClient: () => client });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.match(body.answer, /49/);
  assert.equal(body.tools[0].name, "aggregate");
  // second call carries the tool result
  const last = client.calls[1].messages.at(-1);
  assert.equal(last.content[0].type, "tool_result");
  assert.equal(JSON.parse(last.content[0].content).value, 49);
  // history cleaned: starts with user, alternates, ends before the new question
  assert.equal(client.calls[0].messages[0].role, "user");
  assert.equal(client.calls[0].messages.at(-1).content, "How many rows?");
  assert.equal(client.calls[0].model, LIMITS.model);
  assert.equal(client.calls[0].max_tokens, LIMITS.maxTokens);
  const logs = [...store.m.entries()].filter(([k]) => k.startsWith("log/"));
  assert.equal(logs.length, 1);
  assert.ok(!logs[0][1].includes("203.0.113.9"));
  assert.ok(![...store.m.keys()].some((k) => k.includes("203.0.113.9")));
});

test("tool round cap stops runaway loops", async () => {
  const client = fakeClient(() => ({ stop_reason: "tool_use", usage: {}, content: [{ type: "tool_use", id: "t", name: "list_fields", input: {} }] }));
  const res = await handle(post({ question: "loop" }), { apiKey: "k", store: memStore(), tools: T, makeClient: () => client });
  const body = await res.json();
  assert.equal(client.calls.length, LIMITS.maxToolRounds + 1);
  assert.match(body.answer, /more lookups/);
});

test("rate limits: per-visitor per minute, then global per day", async () => {
  const store = memStore();
  const client = fakeClient(() => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "ok" }] }));
  const deps = { apiKey: "k", ip: "198.51.100.1", store, tools: T, makeClient: () => client, now: new Date("2026-12-04T12:00:00Z") };
  for (let i = 0; i < LIMITS.perVisitorPerMinute; i++) assert.equal((await handle(post({ question: "q" }), deps)).status, 200);
  const r = await handle(post({ question: "q" }), deps);
  assert.equal(r.status, 429);
  assert.equal((await r.json()).limit, "visitor_minute");
  store.m.set("rl/global/2026-12-04", String(LIMITS.globalPerDay));
  const g = await handle(post({ question: "q" }), { ...deps, ip: "198.51.100.2" });
  assert.equal((await g.json()).limit, "global_day");
});

test("API failure returns a friendly 503", async () => {
  const client = { messages: { create: async () => { const e = new Error("boom"); e.status = 529; throw e; } } };
  const res = await handle(post({ question: "q" }), { apiKey: "k", store: memStore(), tools: T, makeClient: () => client });
  assert.equal(res.status, 503);
});
