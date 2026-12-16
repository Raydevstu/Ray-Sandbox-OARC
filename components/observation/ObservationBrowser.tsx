"use client";

/* ObservationBrowser — reads consolidated observations from the MCP
   server via the single-origin /api/mcp proxy, and can trigger
   consolidation on demand. */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Layers, Play, Plus, RefreshCw, Search, Sparkles } from "lucide-react";
import { Badge, Button, Card, CardHeader, Empty, Input, Segmented } from "@/components/ui";
import { cn, formatDate, timeAgo } from "@/lib/utils";

interface ObservationEvidence {
  fact_id: string;
  quote: string;
  timestamp: string;
}

interface ObservationHistoryEntry {
  timestamp: string;
  change_type: "created" | "refined" | "contradicted" | "strengthened";
  reason: string;
}

interface Observation {
  id: string;
  topic: string;
  summary: string;
  evidence: ObservationEvidence[];
  proof_count: number;
  created_at: string;
  updated_at: string;
  history: ObservationHistoryEntry[];
}

interface ObservationBrowserProps {
  bankId: string;
}

const DEV_HEADERS: Record<string, string> = {
  "x-dev-subject": "opencode",
  "x-dev-tenant-id": "sandbox-tenant",
  "x-dev-bank-id": "",
  "x-dev-project-id": "SECOND-BRAIN",
  "x-dev-scopes": "memory:read memory:write events:write",
};

/** Thin JSON-RPC client over the single-origin /api/mcp proxy. */
async function callMcp(tool: string, args: Record<string, unknown>): Promise<any> {
  const res = await fetch("/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...DEV_HEADERS,
      "x-dev-bank-id": String(args.bankId ?? args.bank_id ?? ""),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name: tool, arguments: args },
    }),
  });
  if (!res.ok) throw new Error(`MCP proxy returned ${res.status}`);
  const data = await res.json();
  if (data.error) throw new Error(data.error.message ?? "MCP error");
  const text = data.result?.content?.[0]?.text ?? "{}";
  return JSON.parse(text);
}

export default function ObservationBrowser({ bankId }: ObservationBrowserProps) {
  const [observations, setObservations] = useState<Observation[]>([]);
  const [loading, setLoading] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [topicFilter, setTopicFilter] = useState("");
  const [minProofCount, setMinProofCount] = useState(1);

  const fetchObservations = useCallback(async () => {
    setLoading(true);
    try {
      const data = await callMcp("list_observations", { bank_id: bankId });
      const obs: Observation[] = Array.isArray(data.observations) ? data.observations : [];
      setObservations(obs);
    } catch (err) {
      console.error("Failed to fetch observations:", err);
    } finally {
      setLoading(false);
    }
  }, [bankId]);

  useEffect(() => {
    void fetchObservations();
  }, [fetchObservations]);

  const handleConsolidate = useCallback(async () => {
    setConsolidating(true);
    try {
      await callMcp("consolidate", { bank_id: bankId });
      void fetchObservations();
    } catch (err) {
      console.error("Consolidation failed:", err);
    } finally {
      setConsolidating(false);
    }
  }, [bankId, fetchObservations]);

  const filtered = useMemo(() => {
    return observations
      .filter((o) => !topicFilter || o.topic.toLowerCase().includes(topicFilter.toLowerCase()))
      .filter((o) => o.proof_count >= minProofCount)
      .sort((a, b) => b.proof_count - a.proof_count);
  }, [observations, topicFilter, minProofCount]);

  const trendMeta: Record<string, { color: string; label: string }> = {
    new: { color: "var(--accent-2)", label: "New" },
    strengthening: { color: "var(--ok)", label: "Strengthening" },
    stable: { color: "var(--muted)", label: "Stable" },
    weakening: { color: "var(--warn)", label: "Weakening" },
    stale: { color: "var(--danger)", label: "Stale" },
  };

  return (
    <div className="space-y-4">
      {/* Header & Actions */}
      <Card className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-ink flex items-center gap-2">
            <Layers size={15} className="text-observation" /> Cortex Memory: Observations
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Evidence-grounded beliefs for bank <span className="font-mono text-blue-400">{bankId}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={handleConsolidate}
            disabled={consolidating}
            size="sm"
          >
            {consolidating ? <RefreshCw size={13} className="animate-spin" /> : <Play size={13} />}
            {consolidating ? "Merging…" : "Run Consolidation"}
          </Button>
          <Button
            variant="outline"
            onClick={() => void fetchObservations()}
            disabled={loading}
            size="sm"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            Refresh
          </Button>
        </div>
      </Card>

      {/* Filters */}
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-40">
            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
            <Input
              value={topicFilter}
              onChange={(e) => setTopicFilter(e.target.value)}
              placeholder="Filter by topic…"
              className="pl-8 h-8 text-xs"
            />
          </div>
          <Segmented
            size="sm"
            value={String(minProofCount)}
            onChange={(v) => setMinProofCount(Number(v))}
            options={[
              { value: "1", label: "1+ proof" },
              { value: "2", label: "2+ proofs" },
              { value: "3", label: "3+ proofs" },
              { value: "5", label: "5+ proofs" },
            ]}
          />
          <span className="text-[10px] text-faint font-mono">{filtered.length} observation(s)</span>
        </div>
      </Card>

      {/* Loading State */}
      {loading && <div className="text-center text-gray-400 py-10">Loading observations…</div>}

      {/* Empty State */}
      {!loading && filtered.length === 0 && (
        <Card className="text-center py-10">
          <Empty
            icon={<Layers size={28} />}
            title="No consolidated observations yet"
            hint="Retain facts about the same entity, then run consolidation to synthesize beliefs here."
          />
        </Card>
      )}

      {/* Observation List */}
      <div className="grid md:grid-cols-2 gap-3">
        {filtered.map((obs) => {
          const open = expandedId === obs.id;
          const meta = trendMeta[obs.topic === "general" ? "stable" : "new"];
          return (
            <Card
              key={obs.id}
              className={cn(
                "transition-all cursor-pointer hover:border-accent-border",
                open && "glow-ring md:col-span-2"
              )}
              onClick={() => setExpandedId(open ? null : obs.id)}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-[13.5px] font-semibold text-ink leading-snug">{obs.summary.slice(0, 80)}{obs.summary.length > 80 ? "…" : ""}</h4>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                    <span className="text-xs font-mono uppercase tracking-wider text-gray-500">{obs.topic}</span>
                    <Badge color="var(--ok)">proofs ×{obs.proof_count}</Badge>
                    <span className="text-[10px] text-faint font-mono ml-auto">updated {timeAgo(obs.updated_at)}</span>
                  </div>
                </div>
                <span className="text-gray-500 text-xl ml-4">{open ? "−" : "+"}</span>
              </div>

              {open && (
                <div className="mt-4 pt-4 border-t border-border-soft space-y-4 anim-fade-up">
                  <p className="text-[12.5px] text-muted leading-relaxed">{obs.summary}</p>

                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-faint mb-1.5">Evidence Quotes ({obs.evidence.length})</p>
                    <div className="space-y-1.5">
                      {obs.evidence.map((ev, i) => (
                        <div key={i} className="rounded-lg border border-border-soft bg-surface-2 px-2.5 py-2 text-[11.5px]">
                          <span className="text-observation shrink-0 mt-0.5">“</span>
                          <span className="text-muted italic leading-snug">{ev.quote}</span>
                          <span className="text-faint font-mono text-[10px] ml-auto shrink-0 block mt-1">{formatDate(ev.timestamp)}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {obs.history.length > 0 && (
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-faint mb-1.5">Refinement History</p>
                      <div className="space-y-1">
                        {obs.history.map((h, i) => (
                          <div key={i} className="text-[11px] flex gap-2">
                            <span className="font-mono text-xs shrink-0 whitespace-nowrap text-faint">{formatDate(h.timestamp)}</span>
                            <span
                              className={`font-bold uppercase text-xs ${
                                h.change_type === "created"
                                  ? "text-blue-400"
                                  : h.change_type === "strengthened"
                                    ? "text-green-400"
                                    : h.change_type === "contradicted"
                                      ? "text-red-400"
                                      : "text-yellow-400"
                              }`}
                            >
                              {h.change_type}
                            </span>
                            <span className="text-faint">{h.reason}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
