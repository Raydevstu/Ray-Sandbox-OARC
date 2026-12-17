// index.js — Ray Second-Brain OpenCode plugin (auto-discovered from
// ~/.config/opencode/plugins/ray-memory/). Runs on BOTH loaders:
//   - V2 (directory package): default export { id, setup }  (1.18.13 path)
//   - V1 (single .js file):   named export RayMemory(ctx) returning hooks
// The adapter picks the path at runtime (design v2 §8, M0-6).
//
// Rulings: legacy recall injection uses `experimental.chat.system.transform`
// (ephemeral, per model request, never persisted); capture happens on
// session.idle (+ experimental.session.compacting) and tool.execute.after.
// Bodies use the M0-verified hub contracts (docs/contracts/import.json,
// codex-event.json).
//
// New: Hierarchical scopes (session_id, agent_id, user_id) + OTel spans
import * as core from "./core.mjs";

const AGENT = "opencode";

// Simple OTel-like span emitter (logs structured spans for observability)
function emitSpan(agent, name, attributes = {}) {
  const span = {
    timestamp: new Date().toISOString(),
    agent,
    name,
    attributes: { ...attributes, service: "ray-memory-plugin" },
  };
  // In production, this would send to an OTel collector
  // For now, log structured JSON for log aggregation
  console.log(JSON.stringify({ type: "span", ...span }));
}

function makePlugin(ctx) {
  const profile = core.loadProfile();
  const client = ctx?.client;
  const directory =
    typeof ctx?.location?.directory === 'string' ? ctx.location.directory :
    typeof ctx?.directory === 'string' ? ctx.directory :
    typeof ctx?.worktree === 'string' ? ctx.worktree :
    process.cwd();
  const send = core.makeSend(profile, profile.agentId);

  // Extract hierarchical identity from context
  const agentId = profile.agentId ?? "opencode";
  const userId = profile.userId ?? (typeof process !== "undefined" ? process.env.USER ?? process.env.USERNAME : "unknown");
  const sessionId = profile.sessionId ?? `ses_${Date.now().toString(36)}`;

  const sessions = new Map();
  const ensure = (sessionId) => {
    if (!sessions.has(sessionId)) {
      sessions.set(sessionId, { scope: core.projectScope(directory), injected: false, capturedUpTo: 0 });
    }
    return sessions.get(sessionId);
  };
  const scopeIds = (s) => ({
    bank: s.scope.bank ?? profile.bankId,
    project: s.scope.project ?? profile.projectId,
  });
  const active = (s) => !profile.killSwitch && profile.captureEnabled !== false && !s.scope.skip;

  const flush = async () => {
    const spanStart = Date.now();
    try { 
      const result = await core.flushSpool(AGENT, profile, { deadlineMs: 8000, send });
      emitSpan(AGENT, "plugin.flush", { duration_ms: Date.now() - spanStart, flushed: result?.flushed ?? 0 });
      return result;
    }
    catch (e) { 
      emitSpan(AGENT, "plugin.flush", { duration_ms: Date.now() - spanStart, error: e?.message });
      core.log(AGENT, `flush failed: ${e?.message}`); 
      return { flushed: 0, failed: 0, deferred: 0 }; 
    }
  };
  // Crash recovery + periodic flush (60 s, unref'd).
  void flush();
  const flushTimer = setInterval(() => { void flush(); }, 60_000);
  flushTimer.unref?.();

  // Stable session id used for heartbeat status writes.
  const SESSION_ID_HEARTBEAT = "__hindsight_heartbeat__";

  // Heartbeat: write status every 30 s so external dashboards (e.g. Cortex
  // /api/memory/status) can show whether memory is active, even when no
  // capture/recall event fired in the interval.
  const heartbeatTimer = setInterval(() => {
    try {
      const s = ensure(SESSION_ID_HEARTBEAT);
      const active = !profile.killSwitch && profile.captureEnabled !== false && !s.scope.skip;
      core.writeStatus(AGENT, active ? "captured" : "uncaptured", {
        source: "heartbeat",
        scope: s.scope?.skip ? "skipped_" + s.scope.skip : "active",
        cwd: s.scope?.display ?? directory,
        bank: s.scope?.bank ?? profile.bankId,
        project: s.scope?.project ?? profile.projectId,
      });
      emitSpan(AGENT, "plugin.heartbeat", { 
        status: active ? "active" : "inactive",
        bank: s.scope?.bank ?? profile.bankId,
        project: s.scope?.project ?? profile.projectId,
      });
    } catch (e) { core.log(AGENT, `heartbeat failed: ${e?.message}`); }
  }, 30_000);
  heartbeatTimer.unref?.();

  async function injectOnce(s) {
    const spanStart = Date.now();
    if (s.injected || profile.recallEnabled === false || profile.killSwitch || s.scope.skip) {
      emitSpan(AGENT, "plugin.injectOnce", { skipped: true, reason: s.injected ? "already_injected" : (profile.killSwitch ? "killswitch" : "no_scope") });
      return null;
    }
    const { bank, project } = scopeIds(s);
    if (!bank || !project) { 
      core.writeStatus(AGENT, "skipped_no_scope", { cwd: s.scope.display ?? directory }); 
      emitSpan(AGENT, "plugin.injectOnce", { skipped: true, reason: "no_scope" });
      return null; 
    }
    const pack = await core.recallPack(profile, profile.agentId, { bank, project }, `session start ${s.scope.root ?? directory}`, {
      semantic: profile.recall?.semantic ?? false,
      maxTokens: profile.recall?.maxTokens ?? profile.recallMaxTokens,
    });
    core.log(AGENT, `injectOnce: session=${s?.scope?.display ?? directory} pack=${pack ? pack.count : 0} chars=${pack ? pack.text.length : 0} injected=${s.injected}`);
    if (!pack) { 
      core.writeStatus(AGENT, "recall_skipped_hub_down"); 
      emitSpan(AGENT, "plugin.injectOnce", { skipped: true, reason: "hub_down" });
      return null; 
    }
    s.injected = true;
    core.echoAdd(AGENT, pack.hash);
    emitSpan(AGENT, "plugin.injectOnce", { 
      pack_count: pack.count, 
      pack_chars: pack.text.length,
      bank,
      project,
      duration_ms: Date.now() - spanStart,
    });
    return core.memoryBlock(pack);
  }

  function spoolTool(sessionId, tool, input, output) {
    const spanStart = Date.now();
    const s = ensure(sessionId);
    if (!active(s) || !tool) {
      emitSpan(AGENT, "plugin.spoolTool", { skipped: true, reason: !active(s) ? "inactive" : "no_tool" });
      return;
    }
    const { bank, project } = scopeIds(s);
    if (!bank || !project) { 
      core.writeStatus(AGENT, "skipped_no_scope", { cwd: s.scope.display ?? directory }); 
      emitSpan(AGENT, "plugin.spoolTool", { skipped: true, reason: "no_scope" });
      return; 
    }
    const inputText = JSON.stringify(input ?? {});
    if (core.isSecretPath(inputText)) { 
      core.writeStatus(AGENT, "skipped_redaction", { tool: String(tool) }); 
      emitSpan(AGENT, "plugin.spoolTool", { skipped: true, reason: "secret_path", tool: String(tool) });
      return; 
    }
    const payload = core.redactValue({ tool, input, output });
    const content = JSON.stringify(payload);
    const contentHash = core.sha256(content);
    if (core.echoHas(AGENT, contentHash)) {
      emitSpan(AGENT, "plugin.spoolTool", { skipped: true, reason: "echo_duplicate", tool: String(tool) });
      return;
    }
    const kind = String(tool).startsWith("mcp__") ? "mcp-call" : "tool-result";
    const body = {
      tenantId: profile.tenantId, bankId: bank, projectId: project,
      conversationId: sessionId,
      messageId: core.idempotencyKey(profile, bank, sessionId, `${tool}:${contentHash.slice(0, 12)}`, content),
      timestamp: new Date().toISOString(), kind, name: String(tool), role: "tool", content,
    };
    core.spoolAppend(AGENT, sessionId, { route: "/api/project-memory/codex-event", body, scope: s.scope }, profile);
    core.writeStatus(AGENT, "captured", { tool: String(tool) });
    emitSpan(AGENT, "plugin.spoolTool", { 
      tool: String(tool),
      kind,
      bank,
      project,
      duration_ms: Date.now() - spanStart,
    });
  }

  const textOf = (m) => {
    const fromParts = (m?.parts ?? []).map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("\n");
    if (fromParts) return fromParts;
    if (typeof m?.content === "string") return m.content;
    if (Array.isArray(m?.content)) {
      return m.content.map((c) => (typeof c === "string" ? c : c?.text ?? "")).filter(Boolean).join("\n");
    }
    return "";
  };

  async function capture(sessionId, msgs) {
    const spanStart = Date.now();
    const s = ensure(sessionId);
    if (!active(s)) {
      emitSpan(AGENT, "plugin.capture", { skipped: true, reason: "inactive" });
      return;
    }
    const { bank, project } = scopeIds(s);
    if (!bank || !project) { 
      core.writeStatus(AGENT, "skipped_no_scope", { cwd: s.scope.display ?? directory }); 
      emitSpan(AGENT, "plugin.capture", { skipped: true, reason: "no_scope" });
      return; 
    }
    if (!msgs) {
      try { const r = await client?.session?.messages?.({ path: { id: sessionId } }); msgs = r?.data ?? r ?? []; }
      catch (e) { core.log(AGENT, `messages fetch failed: ${e?.message}`); return; }
    }
    if (!Array.isArray(msgs)) return;
    const fresh = msgs.slice(s.capturedUpTo);
    if (!fresh.length) return;
    const clean = [];
    let skipped = 0;
    let seenEcho = 0;
    let emptyText = 0;
    for (const m of fresh) {
      const text = textOf(m);
      if (!text.trim()) { emptyText += 1; continue; }
      if (core.echoHas(AGENT, core.sha256(text))) { seenEcho += 1; continue; }
      const r = core.redactText(text);
      skipped += r.skipped;
      if (r.text.trim()) clean.push({ role: m?.info?.role ?? m?.role ?? "user", content: r.text, timestamp: m?.info?.time?.created ?? Date.now() });
    }
    core.log(AGENT, `capture: session=${sessionId} fresh=${fresh.length} clean=${clean.length} redacted=${skipped} empty=${emptyText} echo=${seenEcho}`);
    s.capturedUpTo = msgs.length;
    if (!clean.length) return;
    
    // Enhanced import body with hierarchical scopes
    const importBody = { 
      tenantId: profile.tenantId, 
      bankId: bank, 
      projectId: project, 
      platform: "opencode",
      conversationId: sessionId, 
      exportedAt: new Date().toISOString(),
      sourceReference: `opencode://session/${sessionId}`, 
      messages: clean,
      // Hierarchical scopes for cross-session memory
      sessionId: sessionId,
      agentId: agentId,
      userId: userId,
    };
    
    core.spoolAppend(AGENT, sessionId, {
      route: "/api/project-memory/import",
      body: importBody,
      scope: s.scope,
    }, profile);
    const result = await flush();
    const drained = (result?.flushed ?? 0) > 0;
    core.writeStatus(AGENT, drained ? (skipped ? "captured_with_redaction" : "captured") : "captured_offline",
      { messages: clean.length, skipped });
    emitSpan(AGENT, "plugin.capture", { 
      session_id: sessionId,
      agent_id: agentId,
      user_id: userId,
      bank,
      project,
      fresh_count: fresh.length,
      clean_count: clean.length,
      redacted: skipped,
      drained,
      duration_ms: Date.now() - spanStart,
    });
  }

  // ---------- V2 registration (directory package path) ----------
  async function registerV2() {
    core.log(AGENT, `v2 setup: location=${directory} hooks=session:${typeof ctx?.session?.hook === 'function'} tool:${typeof ctx?.tool?.hook === 'function'}`);
    if (typeof ctx?.session?.hook === "function") {
      await ctx.session.hook("context", async (event) => {
        const spanStart = Date.now();
        try {
          const sessionId = event?.sessionID ?? event?.id;
          const s = ensure(sessionId);
          const block = await injectOnce(s);
          if (block && Array.isArray(event.system)) event.system.push({ type: "text", text: block });
          // Best-effort capture of fresh messages on each model request.
          try { if (Array.isArray(event.messages) && event.messages.length) await capture(sessionId, event.messages); } catch (e) { core.log(AGENT, e?.message); }
        } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.context", { duration_ms: Date.now() - spanStart });
      });
      for (const name of ["compaction", "idle"]) {
        try {
          await ctx.session.hook(name, async (event) => {
            const spanStart = Date.now();
            const sessionId = event?.sessionID ?? event?.id;
            if (sessionId) await capture(sessionId, event?.messages);
            emitSpan(AGENT, `plugin.hook.${name}`, { duration_ms: Date.now() - spanStart });
          });
        } catch (e) { core.log(AGENT, `hook '${name}' unsupported: ${e?.message}`); }
      }
    }
    if (typeof ctx?.tool?.hook === "function") {
      await ctx.tool.hook("execute.after", async (event) => {
        const spanStart = Date.now();
        try { spoolTool(event?.sessionID, event?.tool, event?.input, event?.result); } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.tool_execute_after", { duration_ms: Date.now() - spanStart });
      });
    }
  }

  // ---------- V1 legacy (single .js file path) ----------
  function legacyHooks() {
    return {
      "experimental.chat.system.transform": async (input, output) => {
        const spanStart = Date.now();
        try {
          const sessionId = input?.sessionID ?? input?.id;
          const s = ensure(sessionId);
          const block = await injectOnce(s);
          if (block) output.system.push({ type: "text", text: block });
        } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.system_transform", { duration_ms: Date.now() - spanStart });
      },
      "tool.execute.after": async (input, output) => {
        const spanStart = Date.now();
        try { spoolTool(input?.sessionID, input?.tool, input?.args, output?.output ?? output); } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.tool_execute_after", { duration_ms: Date.now() - spanStart });
      },
      "experimental.session.compacting": async (input, output) => {
        const spanStart = Date.now();
        try {
          const sessionId = input?.sessionID ?? input?.id;
          if (sessionId) await capture(sessionId, input?.messages ?? output?.messages);
        } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.session_compacting", { duration_ms: Date.now() - spanStart });
      },
      event: async ({ event }) => {
        const spanStart = Date.now();
        try {
          if (event.type === "session.idle") {
            const sessionId = event.properties?.sessionID ?? event.properties?.info?.id;
            if (sessionId) await capture(sessionId);
          }
        } catch (e) { core.log(AGENT, e?.message); }
        emitSpan(AGENT, "plugin.hook.event", { duration_ms: Date.now() - spanStart });
      },
    };
  }

  return { profile, registerV2, legacyHooks, flush };
}

// V2 entry (directory package).
export default {
  id: "ray-memory",
  async setup(ctx) {
    const p = makePlugin(ctx);
    await p.registerV2();
  },
};

// V1 entry (single .js file).
export const RayMemory = async (ctx) => {
  const p = makePlugin(ctx);
  return p.legacyHooks();
};
