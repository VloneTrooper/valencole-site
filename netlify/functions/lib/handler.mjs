// Request handling for /api/ask, with hard guardrails in code.
// Kept separate from ask.mjs so it can be tested with a fake store and a fake client.

import { createHash, randomUUID } from "node:crypto";
import { SYSTEM_PROMPT } from "./prompt.mjs";
import { TOOL_DEFS } from "./tools.mjs";

export const LIMITS = {
  model: "claude-haiku-5-5",
  effort: "low",
  maxTokens: 1200,          // includes any thinking; answers are asked to stay ~150 words
  maxQuestionChars: 500,
  maxHistoryMessages: 8,    // last 4 exchanges (user + assistant)
  maxHistoryMsgChars: 2000,
  maxBodyBytes: 16000,
  maxToolRounds: 6,
  perVisitorPerMinute: 4,
  perVisitorPerDay: 40,
  globalPerDay: 300,
};

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const FRIENDLY = {
  offline: "The assistant is offline right now. The panel and filters above still work.",
  minute: "That's a lot of questions in a minute. Please wait a moment and try again.",
  day_visitor: "You've reached today's question limit for this page. Please come back tomorrow.",
  day_global: "The assistant has reached its daily limit. The panel above still works; please try again tomorrow.",
  error: "The assistant couldn't answer just now. Please try again in a minute.",
  rounds: "That question needed more lookups than this assistant allows. Try asking about one thing at a time.",
  refusal: "The assistant can't help with that. It answers questions about the 49 Choose France announcements in this dataset.",
};

function hashVisitor(ip, day, salt) {
  return createHash("sha256").update(`${salt}|${day}|${ip || "unknown"}`).digest("hex").slice(0, 24);
}

async function bump(store, key) {
  // Read-modify-write; not atomic, which is acceptable for a soft visitor limit.
  const cur = Number((await store.get(key)) || 0);
  await store.set(key, String(cur + 1));
  return cur + 1;
}

async function peek(store, key) { return Number((await store.get(key)) || 0); }

function cleanHistory(history) {
  if (!Array.isArray(history)) return [];
  const msgs = history
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .map((m) => ({ role: m.role, content: m.content.slice(0, LIMITS.maxHistoryMsgChars) }))
    .slice(-LIMITS.maxHistoryMessages);
  // Must start with a user turn and alternate.
  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  const out = [];
  for (const m of msgs) if (!out.length || out[out.length - 1].role !== m.role) out.push(m);
  if (out.length && out[out.length - 1].role === "user") out.pop(); // the new question goes last
  return out;
}

/**
 * @param {Request} req
 * @param {{ apiKey?: string, ip?: string, store: {get, set}, makeClient: (key:string)=>any,
 *           tools: {run:(name:string,input:any)=>{is_error:boolean,content:string}},
 *           now?: Date, salt?: string, APIError?: any }} deps
 */
export async function handle(req, deps) {
  const { apiKey, store, tools } = deps;
  const now = deps.now || new Date();

  if (req.method === "GET") return json(200, { online: Boolean(apiKey) });
  if (req.method !== "POST") return json(405, { error: "Method not allowed." });
  if (!apiKey) return json(200, { offline: true, message: FRIENDLY.offline });

  // ---- input caps
  const raw = await req.text();
  if (raw.length > LIMITS.maxBodyBytes) return json(413, { error: "Request too large." });
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { error: "Send JSON: {question, history}." }); }
  const question = typeof body?.question === "string" ? body.question.trim() : "";
  if (!question) return json(400, { error: "Please type a question." });
  if (question.length > LIMITS.maxQuestionChars) {
    return json(400, { error: `Please keep questions under ${LIMITS.maxQuestionChars} characters.` });
  }
  const history = cleanHistory(body.history);

  // ---- rate limits (hashed visitor ID, never the raw IP)
  const day = now.toISOString().slice(0, 10);
  const minute = now.toISOString().slice(0, 16);
  const visitor = hashVisitor(deps.ip, day, deps.salt || "cf-panel");
  try {
    if ((await peek(store, `rl/global/${day}`)) >= LIMITS.globalPerDay) return json(429, { error: FRIENDLY.day_global, limit: "global_day" });
    if ((await peek(store, `rl/day/${day}/${visitor}`)) >= LIMITS.perVisitorPerDay) return json(429, { error: FRIENDLY.day_visitor, limit: "visitor_day" });
    if ((await peek(store, `rl/min/${minute}/${visitor}`)) >= LIMITS.perVisitorPerMinute) return json(429, { error: FRIENDLY.minute, limit: "visitor_minute" });
    await bump(store, `rl/global/${day}`);
    await bump(store, `rl/day/${day}/${visitor}`);
    await bump(store, `rl/min/${minute}/${visitor}`);
  } catch {
    // If the store is unavailable, fail closed: no limit tracking means no API spend.
    return json(503, { error: FRIENDLY.error });
  }

  // ---- model + tool loop
  const client = deps.makeClient(apiKey);
  const messages = [...history, { role: "user", content: question }];
  const toolLog = [];
  let answer = null;
  let stop = null;
  const usage = { input_tokens: 0, output_tokens: 0 };

  try {
    for (let round = 0; round <= LIMITS.maxToolRounds; round++) {
      const res = await client.messages.create({
        model: LIMITS.model,
        max_tokens: LIMITS.maxTokens,
        output_config: { effort: LIMITS.effort },
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        tools: TOOL_DEFS,
        messages,
      });
      usage.input_tokens += res.usage?.input_tokens || 0;
      usage.output_tokens += res.usage?.output_tokens || 0;
      stop = res.stop_reason;

      if (stop === "refusal") { answer = FRIENDLY.refusal; break; }
      if (stop === "tool_use") {
        if (round === LIMITS.maxToolRounds) { answer = FRIENDLY.rounds; break; }
        messages.push({ role: "assistant", content: res.content }); // thinking blocks passed back unchanged
        const results = [];
        for (const b of res.content) {
          if (b.type !== "tool_use") continue;
          const out = tools.run(b.name, b.input);
          toolLog.push({ name: b.name, input: b.input, is_error: out.is_error, result_preview: out.content.slice(0, 600) });
          results.push({ type: "tool_result", tool_use_id: b.id, content: out.content, ...(out.is_error ? { is_error: true } : {}) });
        }
        messages.push({ role: "user", content: results });
        continue;
      }
      answer = res.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim()
        || (stop === "max_tokens" ? "The answer ran over the length limit. Try a narrower question." : FRIENDLY.error);
      break;
    }
  } catch (e) {
    await log(store, now, { question, answer: null, error: e?.status ? `api_${e.status}` : "exception", tools: toolLog, usage });
    return json(503, { error: FRIENDLY.error });
  }

  await log(store, now, { question, answer, stop_reason: stop, tools: toolLog, usage, history_messages: history.length });
  return json(200, { answer, tools: toolLog.map(({ name, input, is_error }) => ({ name, input, is_error })) });
}

async function log(store, now, entry) {
  try {
    const key = `log/${now.toISOString().slice(0, 10)}/${now.toISOString()}-${randomUUID().slice(0, 8)}`;
    await store.set(key, JSON.stringify({ ts: now.toISOString(), ...entry }));
  } catch { /* logging must never break an answer */ }
}
