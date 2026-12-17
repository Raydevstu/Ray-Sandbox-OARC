#!/usr/bin/env node
/**
 * scripts/mcp-webhook-delivery.mjs
 * 
 * Ray Sandbox Memory — Webhook Delivery System
 * 
 * Delivers memory events (retain, recall, consolidate, decay, feedback) to
 * configured webhook endpoints. Integrates with the MCP server's event log
 * and the store's webhook subsystem.
 *
 * Modes:
 *   send <event-type> <payload-json>   - Send a single webhook event
 *   replay                             - Replay failed webhook deliveries
 *   watch                              - Watch MCP server events and forward to webhooks
 *
 * Environment variables:
 *   RAY_WEBHOOK_URL       Webhook endpoint URL
 *   RAY_WEBHOOK_SECRET    Optional secret for HMAC signature
 *   RAY_WEBHOOK_EVENTS    Comma-separated event types to listen for
 *                         (default: memory.retained,observation.changed,memory.feedback)
 *   RAY_WEBHOOK_RETRY_MAX Max retry attempts (default: 5)
 *   RAY_WEBHOOK_RETRY_DELAY Base delay in ms (default: 1000)
 *
 * Usage:
 *   node scripts/mcp-webhook-delivery.mjs send memory.retained '{"factId":"...","text":"..."}'
 *   node scripts/mcp-webhook-delivery.mjs replay
 *   node scripts/mcp-webhook-delivery.mjs watch
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';

const WEBHOOK_URL = process.env.RAY_WEBHOOK_URL;
const WEBHOOK_SECRET = process.env.RAY_WEBHOOK_SECRET;
const WEBHOOK_EVENTS = (process.env.RAY_WEBHOOK_EVENTS ?? 'memory.retained,observation.changed,memory.feedback,memory.recalled').split(',').map((e) => e.trim());
const RETRY_MAX = parseInt(process.env.RAY_WEBHOOK_RETRY_MAX ?? '5', 10);
const RETRY_DELAY = parseInt(process.env.RAY_WEBHOOK_RETRY_DELAY ?? '1000', 10);

const STATE_DIR = path.join(process.env.RAY_MCP_MEMORY_STATE_DIR ?? path.join(os.homedir(), '.config', 'opencode', 'ray-memory-state'), 'webhooks');
const DELIVERIES_FILE = path.join(STATE_DIR, 'deliveries.json');

fs.mkdirSync(STATE_DIR, { recursive: true });

let deliveries = loadJsonFile(DELIVERIES_FILE, []);

function loadJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function saveJsonFile(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch {}
}

function signPayload(payload) {
  if (!WEBHOOK_SECRET) return undefined;
  return crypto.createHmac('sha256', WEBHOOK_SECRET).update(JSON.stringify(payload)).digest('hex');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function deliverEvent(eventType, payload, attempt = 0) {
  if (!WEBHOOK_URL) {
    process.stderr.write(`[webhook] No RAY_WEBHOOK_URL configured, skipping delivery\n`);
    return { delivered: false, reason: 'no_url' };
  }

  const deliveryId = crypto.randomUUID();
  const at = new Date().toISOString();
  const body = JSON.stringify({
    event: eventType,
    at,
    deliveryId,
    payload,
  });

  const headers = {
    'Content-Type': 'application/json',
    'X-Delivery-Id': deliveryId,
    'X-Delivery-At': at,
    'X-Event-Type': eventType,
  };

  if (WEBHOOK_SECRET) {
    headers['X-Hub-Signature-256'] = `sha256=${signPayload(payload)}`;
  }

  return new Promise((resolve) => {
    const url = new URL(WEBHOOK_URL);
    const req = http.request(url, {
      method: 'POST',
      headers,
      timeout: 10000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        const success = res.statusCode >= 200 && res.statusCode < 300;
        const record = {
          id: deliveryId,
          at,
          event: eventType,
          url: WEBHOOK_URL,
          statusCode: res.statusCode,
          success,
          attempt: attempt + 1,
          response: data.slice(0, 500),
        };
        deliveries.push(record);
        saveJsonFile(DELIVERIES_FILE, deliveries);

        if (success) {
          process.stdout.write(`[webhook] Delivered ${eventType} → ${WEBHOOK_URL} (${res.statusCode})\n`);
          resolve({ delivered: true, statusCode: res.statusCode });
        } else if (attempt < RETRY_MAX - 1) {
          process.stderr.write(`[webhook] Failed ${eventType} (${res.statusCode}), retry ${attempt + 1}/${RETRY_MAX}\n`);
          sleep(RETRY_DELAY * (attempt + 1)).then(() => {
            resolve(deliverEvent(eventType, payload, attempt + 1));
          });
        } else {
          process.stderr.write(`[webhook] Failed ${eventType} after ${RETRY_MAX} attempts\n`);
          resolve({ delivered: false, statusCode: res.statusCode });
        }
      });
    });

    req.on('error', (err) => {
      if (attempt < RETRY_MAX - 1) {
        process.stderr.write(`[webhook] Error ${eventType}: ${err.message}, retry ${attempt + 1}/${RETRY_MAX}\n`);
        sleep(RETRY_DELAY * (attempt + 1)).then(() => {
          resolve(deliverEvent(eventType, payload, attempt + 1));
        });
      } else {
        const record = {
          id: deliveryId,
          at,
          event: eventType,
          url: WEBHOOK_URL,
          statusCode: null,
          success: false,
          attempt: attempt + 1,
          error: err.message,
        };
        deliveries.push(record);
        saveJsonFile(DELIVERIES_FILE, deliveries);
        process.stderr.write(`[webhook] Failed ${eventType} after ${RETRY_MAX} attempts: ${err.message}\n`);
        resolve({ delivered: false, error: err.message });
      }
    });

    req.write(body);
    req.end();
  });
}

async function replayFailed() {
  const failed = deliveries.filter((d) => !d.success);
  if (failed.length === 0) {
    process.stdout.write('[webhook] No failed deliveries to replay\n');
    return { replayed: 0 };
  }

  process.stdout.write(`[webhook] Replaying ${failed.length} failed deliveries\n`);
  let delivered = 0;
  for (const d of failed) {
    const result = await deliverEvent(d.event, d.payload, 0);
    if (result.delivered) delivered++;
  }
  process.stdout.write(`[webhook] Replayed ${delivered}/${failed.length} deliveries\n`);
  return { replayed: failed.length, delivered };
}

async function watchMCPEvents() {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');

  const MCP_URL = process.env.RAY_MCP_URL ?? 'http://localhost:4319/mcp';
  const client = new Client({ name: "ray-memory-webhook-watcher", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL));
  await client.connect(transport);

  process.stdout.write(`[webhook] Watching MCP events at ${MCP_URL}\n`);

  // Poll for new events (MCP server stores events in its internal log)
  // We use recall to find recent retain/consolidate events
  while (true) {
    try {
      const res = await client.callTool({
        name: "recall",
        arguments: {
          bankId: process.env.RAY_MCP_BANK_ID ?? 'secondbrainog',
          projectId: process.env.RAY_MCP_PROJECT_ID ?? 'SECOND-BRAIN',
          query: "memory retained consolidated",
          limit: 20,
        },
      });
      const text = res.content[0].text;
      const data = JSON.parse(text);
      const facts = data.facts || [];

      for (const f of facts) {
        const hash = crypto.createHash('sha256').update(f.id + f.text).digest('hex');
        const alreadyDelivered = deliveries.some((d) => d.payload?.id === f.id);
        if (!alreadyDelivered) {
          await deliverEvent('memory.retained', {
            id: f.id,
            text: f.text,
            bankId: f.bankId,
            projectId: f.projectId,
            confidence: f.confidence,
            entities: f.entities,
            metadata: f.metadata,
            mentionedAt: f.mentionedAt,
          });
        }
      }
    } catch (err) {
      process.stderr.write(`[webhook] Watch error: ${err.message}\n`);
    }

    await sleep(15000); // Poll every 15 seconds
  }
}

const [cmd, ...rest] = process.argv.slice(2);

async function main() {
  try {
    switch (cmd) {
      case 'send': {
        const eventType = rest[0] || 'memory.retained';
        let payload;
        try {
          payload = rest[1] ? JSON.parse(rest[1]) : { text: rest.slice(1).join(' ') };
        } catch {
          payload = { text: rest.slice(1).join(' ') };
        }
        const result = await deliverEvent(eventType, payload);
        process.stdout.write(JSON.stringify(result) + '\n');
        break;
      }
      case 'replay': {
        const result = await replayFailed();
        process.stdout.write(JSON.stringify(result) + '\n');
        break;
      }
      case 'watch': {
        process.stdout.write('[webhook] Starting webhook watch mode...\n');
        await watchMCPEvents();
      }
      default: {
        process.stderr.write(`Usage: node scripts/mcp-webhook-delivery.mjs <send|replay|watch> [event-type] [payload-json]\n`);
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(`❌ Webhook delivery error: ${err.message}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`❌ Fatal: ${err.message}`);
  process.exit(1);
});
