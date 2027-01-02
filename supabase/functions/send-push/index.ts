// Mudizo send-push — Supabase Edge Function (Deno).
//
// Sends free Web Push (VAPID) notifications. No paid push service and
// no third-party account: the browser vendor push services (FCM/APNs/
// Mozilla) deliver for free once the VAPID keys exist.
//
// Setup: see supabase/PUSH-SETUP.md. In short, Hari must set these
// Edge Function secrets (never commit any of them to the repo):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT,
//   PUSH_SEND_SECRET
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are injected by Supabase
// automatically. The service-role key is used only inside this
// function to read/delete push_subscriptions rows past RLS.
//
// Caller contract (server-to-server only, e.g. a Database Webhook):
//   POST /functions/v1/send-push
//   Header: x-push-secret: <PUSH_SEND_SECRET>
//   Body:   { "user_ids": ["<profile uuid>", ...],
//             "title": "...", "body": "...",
//             "url": "/partner/", "tag": "booking-<id>" }
// It also accepts a raw Supabase Database Webhook payload for an
// INSERT on public.bookings ({ type, table, record }) and resolves
// the recipient itself: record.studio_id -> studios.owner_id.
// Demo studios have owner_id = null, so those bookings notify nobody.
//
// Deploy with --no-verify-jwt (the caller is a webhook, not a logged
// in user); the x-push-secret header check below is the gate, so the
// secret must be long and random. Fails closed if it is not set.

// @ts-ignore: web-push ships no Deno types; runtime API is stable.
import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY") ?? "";
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "";
const PUSH_SEND_SECRET = Deno.env.get("PUSH_SEND_SECRET") ?? "";
const SUPABASE_URL = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/+$/, "");
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Constant-time string compare so the secret cannot be probed. */
function secretMatches(given: string): boolean {
  if (!PUSH_SEND_SECRET || given.length !== PUSH_SEND_SECRET.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < given.length; i++) {
    diff |= given.charCodeAt(i) ^ PUSH_SEND_SECRET.charCodeAt(i);
  }
  return diff === 0;
}

function cleanText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

/** PostgREST call with the service-role key (bypasses RLS). */
async function rest(path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

type PushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

/**
 * Accept both row shapes so the client save format stays flexible:
 *   { endpoint, p256dh, auth }              (flat columns, preferred)
 *   { subscription: { endpoint, keys } }    (raw PushSubscription JSON)
 */
function toSubscription(row: Record<string, unknown>): PushSubscription | null {
  const sub = (row.subscription ?? {}) as Record<string, unknown>;
  const keys = ((row.keys ?? sub.keys) ?? {}) as Record<string, unknown>;
  const endpoint = cleanText(row.endpoint ?? sub.endpoint, 2000);
  const p256dh = cleanText(row.p256dh ?? keys.p256dh, 500);
  const auth = cleanText(row.auth ?? keys.auth, 500);
  if (!endpoint.startsWith("https://") || !p256dh || !auth) return null;
  return { endpoint, keys: { p256dh, auth } };
}

async function deleteSubscription(row: Record<string, unknown>): Promise<void> {
  const id = cleanText(row.id, 64);
  const endpoint = cleanText(row.endpoint, 2000) ||
    cleanText(
      ((row.subscription ?? {}) as Record<string, unknown>).endpoint,
      2000,
    );
  const filter = id
    ? `id=eq.${encodeURIComponent(id)}`
    : endpoint
    ? `endpoint=eq.${encodeURIComponent(endpoint)}`
    : "";
  if (!filter) return;
  try {
    await rest(`push_subscriptions?${filter}`, { method: "DELETE" });
  } catch (_e) {
    // Best effort: a dead row that survives just fails again next time.
  }
}

/** bookings webhook record -> studio owner's profile id, or null. */
async function ownerOfStudio(studioId: string): Promise<string | null> {
  const res = await rest(
    `studios?id=eq.${encodeURIComponent(studioId)}&select=owner_id`,
  );
  if (!res.ok) return null;
  const rows = await res.json().catch(() => []);
  const ownerId = Array.isArray(rows) ? rows[0]?.owner_id : null;
  return typeof ownerId === "string" && UUID_RE.test(ownerId)
    ? ownerId
    : null;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { error: "POST only" });

  if (!secretMatches(req.headers.get("x-push-secret") ?? "")) {
    return json(401, { error: "unauthorized" });
  }
  if (
    !VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT ||
    !SUPABASE_URL || !SERVICE_ROLE_KEY
  ) {
    // Names only, never values. See supabase/PUSH-SETUP.md.
    return json(500, { error: "push not configured on server" });
  }

  let input: Record<string, unknown>;
  try {
    input = await req.json();
  } catch (_e) {
    return json(400, { error: "invalid JSON body" });
  }
  if (!input || typeof input !== "object") {
    return json(400, { error: "invalid JSON body" });
  }

  let userIds: string[] = [];
  if (Array.isArray(input.user_ids)) {
    userIds = input.user_ids.filter(
      (v): v is string => typeof v === "string" && UUID_RE.test(v),
    );
  } else if (typeof input.user_id === "string" && UUID_RE.test(input.user_id)) {
    userIds = [input.user_id];
  }

  let title = cleanText(input.title, 120);
  let body = cleanText(input.body, 300);
  let url = cleanText(input.url, 500) || "./";
  let tag = cleanText(input.tag, 64);

  // Raw Database Webhook payload for a new booking: work out the
  // partner (studio owner) and compose the message here. Customer
  // mobile is never included — lock screens are not private.
  const record = (input.record ?? null) as Record<string, unknown> | null;
  if (userIds.length === 0 && record && typeof record.studio_id === "string") {
    if (record.status && record.status !== "confirmed") {
      return json(200, { sent: 0, skipped: "booking not confirmed" });
    }
    if (record.is_walk_in === true) {
      // The partner created this walk-in themselves; do not buzz them.
      return json(200, { sent: 0, skipped: "walk-in" });
    }
    const ownerId = await ownerOfStudio(record.studio_id);
    if (!ownerId) {
      // Seeded demo studios have no owner yet: nothing to notify.
      return json(200, { sent: 0, skipped: "studio has no owner" });
    }
    userIds = [ownerId];
    const when = [cleanText(record.booking_date, 20),
      cleanText(record.slot_time, 10).slice(0, 5)]
      .filter(Boolean).join(" ");
    title = title || "New booking — Mudizo Partner";
    body = body ||
      [cleanText(record.customer_name, 60), when].filter(Boolean).join(" · ") ||
      "A new booking just came in.";
    url = cleanText(input.url, 500) || "/partner/";
    tag = tag || `booking-${cleanText(record.id, 64) || "new"}`;
  }

  userIds = [...new Set(userIds)].slice(0, 50);
  if (userIds.length === 0) return json(400, { error: "no valid user_ids" });
  if (!title) return json(400, { error: "title required" });

  const res = await rest(
    `push_subscriptions?user_id=in.(${userIds.join(",")})&select=*`,
  );
  if (!res.ok) {
    console.error("push_subscriptions read failed", res.status);
    return json(502, { error: "could not read subscriptions" });
  }
  const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
  if (!Array.isArray(rows) || rows.length === 0) {
    return json(200, { sent: 0, subscriptions: 0 });
  }

  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  const payload = JSON.stringify({ title, body, url, tag: tag || undefined });

  let sent = 0;
  let failed = 0;
  let removed = 0;
  const seenEndpoints = new Set<string>();

  await Promise.all(rows.map(async (row) => {
    const subscription = toSubscription(row);
    if (!subscription || seenEndpoints.has(subscription.endpoint)) return;
    seenEndpoints.add(subscription.endpoint);
    try {
      await webpush.sendNotification(subscription, payload, {
        TTL: 12 * 60 * 60, // a booking alert is stale after half a day
        urgency: "high",
      });
      sent++;
    } catch (err) {
      failed++;
      const status = (err as { statusCode?: number })?.statusCode;
      // 404/410: the browser subscription is gone for good. Delete
      // the row so it is not retried on every future booking.
      if (status === 404 || status === 410) {
        removed++;
        await deleteSubscription(row);
      } else {
        // Status only: endpoints are capability URLs, never log them.
        console.error("push send failed", status ?? "unknown");
      }
    }
  }));

  return json(200, { sent, failed, removed, subscriptions: rows.length });
});
