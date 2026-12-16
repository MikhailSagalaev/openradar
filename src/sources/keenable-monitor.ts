/**
 * Parser and mapper for Keenable Live Monitors webhook deliveries (`monitor.delivered`).
 * See https://docs.keenable.ai/api-reference/monitors-webhook-payload.md
 */
import type { LeadType, RawLead } from '../core/types.ts';

export interface KeenableDeliveryHit {
  id?: string;
  url?: string;
  title?: string;
  snippet?: string;
  published_at?: string;
  acquired_at?: string;
  matched_at?: string;
  importance?: string;
  duplicates?: number;
}

export interface KeenableMonitorWebhookEvent {
  id?: string;
  type?: string;
  created_at?: string;
  metadata?: Record<string, unknown> | null;
  data?: {
    monitor_id?: string;
    paused_reason?: string;
    delivery?: {
      id?: string;
      delivered_at?: string;
      results?: KeenableDeliveryHit[];
      reason?: string | null;
      truncated?: boolean;
    };
  };
}

export interface ParsedMonitorDelivery {
  eventId?: string;
  eventType: string;
  monitorId?: string;
  deliveryId?: string;
  leads: RawLead[];
  pausedReason?: string;
}

/**
 * Parses a verified Keenable webhook JSON payload into RawLeads for `monitor.delivered` events.
 * Returns `null` if the payload is not a valid object with a string `type`.
 */
export function parseKeenableWebhookEvent(
  payload: unknown,
  sourceId: string,
  options: { defaultType?: LeadType } = {},
): ParsedMonitorDelivery | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const event = payload as KeenableMonitorWebhookEvent;
  if (typeof event.type !== 'string' || !event.type.trim()) return null;

  const eventType = event.type.trim();
  const eventId = typeof event.id === 'string' && event.id.trim() ? event.id.trim() : undefined;
  const monitorId = typeof event.data?.monitor_id === 'string' ? event.data.monitor_id : undefined;
  const delivery = event.data?.delivery;
  const deliveryId = typeof delivery?.id === 'string' ? delivery.id : undefined;
  const pausedReason = typeof event.data?.paused_reason === 'string' ? event.data.paused_reason : undefined;

  if (eventType !== 'monitor.delivered') {
    return { eventId, eventType, monitorId, deliveryId, leads: [], pausedReason };
  }

  const hits = Array.isArray(delivery?.results) ? delivery.results : [];
  const leads: RawLead[] = [];

  for (const hit of hits) {
    if (!hit || typeof hit !== 'object') continue;
    const url = typeof hit.url === 'string' ? hit.url.trim() : '';
    const title = typeof hit.title === 'string' ? hit.title.trim() : '';
    const snippet = typeof hit.snippet === 'string' ? hit.snippet.trim() : '';
    if (!url || (!title && !snippet)) continue;

    let hostname: string | undefined;
    try {
      hostname = new URL(url).hostname.replace(/^www\./i, '');
    } catch {
      continue;
    }

    const externalId = typeof hit.id === 'string' && hit.id.trim() ? hit.id.trim() : url;
    const text = [title, snippet].filter(Boolean).join('\n\n');
    const publishedAt =
      (typeof hit.published_at === 'string' && hit.published_at) ||
      (typeof hit.matched_at === 'string' && hit.matched_at) ||
      (typeof delivery?.delivered_at === 'string' && delivery.delivered_at) ||
      (typeof event.created_at === 'string' && event.created_at) ||
      undefined;

    leads.push({
      sourceId,
      externalId,
      url,
      title: title || hostname,
      text,
      author: hostname,
      publishedAt,
      type: options.defaultType,
      metadata: {
        via: 'keenable-monitor',
        ...(monitorId ? { keenableMonitorId: monitorId } : {}),
        ...(deliveryId ? { keenableDeliveryId: deliveryId } : {}),
        ...(eventId ? { keenableEventId: eventId } : {}),
        ...(typeof hit.importance === 'string' ? { keenableImportance: hit.importance } : {}),
      },
    });
  }

  return { eventId, eventType, monitorId, deliveryId, leads };
}

/** Bounded in-memory deduplication set for retried Standard Webhooks `webhook-id` deliveries. */
export class WebhookDedupeCache {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs: number = 15 * 60 * 1000,
    private readonly maxSize: number = 2000,
  ) {}

  /** Returns true if this webhook ID was already processed inside the TTL window; otherwise records it. */
  hasOrRecord(id: string, nowMs: number = Date.now()): boolean {
    if (!id) return false;
    const existing = this.seen.get(id);
    if (existing !== undefined && nowMs < existing) return true;

    if (this.seen.size >= this.maxSize) {
      for (const [key, exp] of this.seen) {
        if (nowMs >= exp) this.seen.delete(key);
      }
      if (this.seen.size >= this.maxSize) {
        const oldest = this.seen.keys().next().value;
        if (oldest !== undefined) this.seen.delete(oldest);
      }
    }
    this.seen.set(id, nowMs + this.ttlMs);
    return false;
  }
}
