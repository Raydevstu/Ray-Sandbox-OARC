"use client";

/* Cortex Memory — Observation Browser.
   Reads consolidated observations from the MCP server via the
   single-origin /api/mcp proxy, backed by the active bank. */

import { useEffect, useState } from "react";
import { Layers } from "lucide-react";
import { Badge, Card, CardHeader } from "@/components/ui";
import { useSandbox } from "@/lib/store";
import ObservationBrowser from "@/components/observation/ObservationBrowser";

export default function ObservationsPage() {
  const s = useSandbox();
  const hydrated = useSandbox((st) => st.hydrated);
  const bankId = s.activeBankId;
  const bank = s.banks.find((b) => b.id === bankId);

  if (!hydrated) return <div className="text-center py-20">Restoring sandbox state…</div>;
  if (!bankId || !bank) return (
    <Card>
      <CardHeader title="No active bank" subtitle="Select or create a memory bank first." icon={<Layers size={15} />} />
    </Card>
  );

  return (
    <div className="max-w-[1400px] mx-auto space-y-4">
      <Card className="flex flex-wrap items-center gap-4 py-3">
        <div className="w-10 h-10 rounded-xl bg-[linear-gradient(120deg,var(--accent),var(--accent-2))] grid place-items-center text-white shrink-0">
          <Layers size={19} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-ink">{bank.name}</h2>
            <Badge color="var(--ok)">● active bank</Badge>
          </div>
          <p className="text-xs text-muted mt-0.5 truncate max-w-2xl">{bank.background}</p>
        </div>
        <div className="flex items-center gap-4 text-center">
          <div>
            <p className="text-lg font-bold tabular-nums" style={{ color: "var(--observation)" }}>{s.observations.filter((o) => o.bankId === bankId).length}</p>
            <p className="text-[10px] uppercase tracking-wider text-faint">observations</p>
          </div>
          <div>
            <p className="text-lg font-bold tabular-nums" style={{ color: "var(--world)" }}>{s.facts.filter((f) => f.bankId === bankId).length}</p>
            <p className="text-[10px] uppercase tracking-wider text-faint">facts</p>
          </div>
        </div>
      </Card>

      <ObservationBrowser bankId={bankId} />
    </div>
  );
}
