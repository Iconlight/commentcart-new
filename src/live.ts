// Real-time Inbox. Open Inbox tabs hold a WebSocket to one Durable Object, and the Worker pings it the moment something
// changes: a webhook landed (their message, our echo, a reaction), the AI started or stopped writing, a draft went out.
// The tab then pulls the fresh panes straight away. The 3s stamp poll in INBOX_JS (src/dashboard.ts) stays as the
// fallback. Hibernating sockets: the object sleeps between pings, and "ping"/"pong" keepalives never wake it.

interface HubState {
  acceptWebSocket(ws: WebSocket): void;
  getWebSockets(): WebSocket[];
  setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
}

// A small, non-sensitive version of the data shown across the admin screens. It
// lets open pages detect updates even when a webhook or cron path cannot push a
// socket event (the values returned are counts/timestamps, never message text or
// credentials).
export async function adminLiveStamp(db: D1Database): Promise<string> {
  const state = await db
    .prepare(`SELECT
      (SELECT COALESCE(MAX(id), 0) FROM messages) messages,
      (SELECT COALESCE(MAX(edited_at), 0) FROM messages) edits,
      (SELECT COALESCE(MAX(unsent_at), 0) FROM messages) unsends,
      (SELECT COALESCE(MAX(id), 0) FROM drafts) drafts,
      (SELECT COALESCE(SUM(status = 'pending'), 0) || ':' || COALESCE(SUM(status = 'sending'), 0) || ':' || COALESCE(SUM(status = 'sent'), 0) || ':' || COALESCE(SUM(status = 'failed'), 0) FROM drafts) draft_states,
      (SELECT COALESCE(MAX(created_at), 0) FROM comments) comments,
      (SELECT COALESCE(SUM(status = 'new'), 0) || ':' || COALESCE(SUM(status = 'queued'), 0) || ':' || COALESCE(SUM(status = 'sent'), 0) || ':' || COALESCE(SUM(status = 'failed'), 0) FROM comments) comment_states,
      (SELECT COALESCE(MAX(id), 0) FROM flow_sends) flow_sends,
      (SELECT COALESCE(MAX(clicked_at), 0) || ':' || COALESCE(MAX(tapped_at), 0) || ':' || COALESCE(MAX(seen_at), 0) FROM flow_sends) flow_activity,
      (SELECT COALESCE(SUM(status = 'sending'), 0) || ':' || COALESCE(SUM(status = 'sent'), 0) || ':' || COALESCE(SUM(status = 'failed'), 0) FROM flow_sends) flow_send_states,
      (SELECT COALESCE(MAX(created_at), 0) FROM flow_hits) flow_hits,
      (SELECT COALESCE(MAX(created_at), 0) FROM flow_taps) flow_taps,
      (SELECT COALESCE(SUM(status = 'scheduled'), 0) || ':' || COALESCE(SUM(status = 'done'), 0) || ':' || COALESCE(SUM(status = 'cancelled'), 0) FROM flow_runs) flow_run_states,
      (SELECT COALESCE(MAX(updated_at), 0) FROM triggers) triggers,
      (SELECT COUNT(*) FROM triggers WHERE enabled = 1 AND deleted_at IS NULL) live_triggers,
      (SELECT COALESCE(MAX(id), 0) FROM mpesa_payments) payments,
      (SELECT COALESCE(MAX(paid_at), 0) FROM mpesa_payments) paid,
      (SELECT COALESCE(SUM(status = 'initiating'), 0) || ':' || COALESCE(SUM(status = 'pending'), 0) || ':' || COALESCE(SUM(status = 'paid'), 0) || ':' || COALESCE(SUM(status = 'failed'), 0) FROM mpesa_payments) payment_states,
      (SELECT COALESCE(MAX(id), 0) FROM errors) errors,
      (SELECT COUNT(*) || ':' || COALESCE(MAX(created_at), 0) || ':' || COALESCE(MAX(move_at), 0) FROM leads) leads,
      (SELECT COALESCE(MAX(created_at), 0) FROM clicks) clicks,
      (SELECT COALESCE(MAX(seen_at), 0) FROM roster) roster,
      (SELECT COALESCE(MAX(joined_at), 0) FROM joins) joins`)
    .first<Record<string, number | string | null>>();
  const { results: settings } = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN (
      'autopilot', 'reply_delay_min_s', 'reply_delay_max_s', 'skool_link', 'track_links', 'pause_on_manual_reply', 'auto_resume_hours',
      'automation_folders', 'mpesa_product_name', 'mpesa_amount', 'mpesa_product_link', 'community_facts', 'community_at',
      'joins_sync_at', 'joins_watermark', 'roster_at', 'roster_cursor', 'learned_knowledge', 'ig_profile', 'friends',
      'ice_breakers', 'main_menu', 'sync_at', 'comments_sync_at', 'comments_watermark'
    ) ORDER BY key`)
    .all<{ key: string; value: string }>();
  let settingsHash = 2166136261;
  for (const row of settings) {
    for (const c of `${row.key}\0${row.value}`) settingsHash = Math.imul(settingsHash ^ c.charCodeAt(0), 16777619);
  }
  return JSON.stringify({ state, settings: settingsHash >>> 0 });
}

export class LiveHub {
  constructor(private state: HubState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get("Upgrade") === "websocket") {
      const [client, server] = Object.values(new WebSocketPair());
      this.state.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    const lead = await req.text();
    for (const ws of this.state.getWebSockets()) {
      try {
        ws.send(lead);
      } catch {
        // a tab that just went away
      }
    }
    return new Response("ok");
  }

  webSocketMessage(): void {} // tabs only listen
  webSocketClose(ws: WebSocket, code: number): void {
    ws.close(code, "bye");
  }
}

// Tell open Inbox tabs that this lead's thread changed. Never throws, and does nothing without the binding (tests).
export async function ping(env: { LIVE?: DurableObjectNamespace }, lead: string): Promise<void> {
  if (!env.LIVE) return;
  await env.LIVE.get(env.LIVE.idFromName("inbox"))
    .fetch("https://live/ping", { method: "POST", body: lead })
    .catch(() => {});
}

// Wake open non-Inbox admin screens so they can compare adminLiveStamp and
// refresh only when their underlying data actually changed.
export async function invalidateAdmin(env: { LIVE?: DurableObjectNamespace }): Promise<void> {
  if (!env.LIVE) return;
  await env.LIVE.get(env.LIVE.idFromName("inbox"))
    .fetch("https://live/ping", { method: "POST", body: "*" })
    .catch(() => {});
}
