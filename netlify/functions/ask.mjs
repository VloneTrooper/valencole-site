// Netlify Function: POST /api/ask  (GET /api/ask returns {online})
// Proxies the Claude API for the Choose France panel assistant.
// The API key comes ONLY from the Netlify environment variable ANTHROPIC_API_KEY.

import Anthropic from "@anthropic-ai/sdk";
import { getStore } from "@netlify/blobs";
import panel from "../../projects/choose-france/data/panel.json" with { type: "json" };
import { makeTools } from "./lib/tools.mjs";
import { handle } from "./lib/handler.mjs";

const tools = makeTools(panel);

export default async (req, context) => {
  const apiKey = process.env.ANTHROPIC_API_KEY || "";
  let store;
  try {
    store = getStore({ name: "cf-assistant", consistency: "strong" });
  } catch {
    store = null;
  }
  if (!store && apiKey && req.method === "POST") {
    return new Response(JSON.stringify({ error: "The assistant couldn't answer just now. Please try again in a minute." }), {
      status: 503, headers: { "content-type": "application/json" },
    });
  }
  return handle(req, {
    apiKey,
    ip: context?.ip,
    store,
    tools,
    salt: process.env.ASSISTANT_SALT || "cf-panel",
    makeClient: (key) => new Anthropic({ apiKey: key, maxRetries: 1, timeout: 25_000 }),
  });
};

export const config = { path: "/api/ask" };
