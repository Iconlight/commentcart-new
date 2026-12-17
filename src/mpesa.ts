// Safaricom Daraja M-Pesa STK Push integration: collects a prospect's phone number in DM, sends an STK Push,
// and delivers the digital product link as soon as Safaricom's callback confirms payment.

import { markOutgoing } from "./autonomy";
import { ORIGIN } from "./brand";
import * as db from "./db";
import { recordBot } from "./flows";
import { logError } from "./health";
import { ping } from "./live";
import { sendText } from "./meta";
import type { Env } from "./setter";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface MpesaSession {
  lead_id: string;
  amount: number;
  product_name: string;
  product_link: string;
  confirm_message: string | null;
  expires_at: number;
}

export interface MpesaPayment {
  id: number;
  lead_id: string;
  phone: string;
  amount: number;
  product_name: string;
  product_link: string;
  confirm_message: string | null;
  account_reference: string | null;
  checkout_request_id: string | null;
  merchant_request_id: string | null;
  status: "initiating" | "pending" | "unknown" | "paid" | "failed";
  receipt: string | null;
  result_desc: string | null;
  created_at: number;
  paid_at: number | null;
}

/** Normalize Kenyan phone numbers (07..., 01..., 254..., +254...) to 12-digit 254XXXXXXXXX format. */
export function normalizeKenyanPhone(input: string): string | null {
  const cleaned = input.replace(/[\s\-().]/g, "");
  const m = cleaned.match(/(?:\+?254|0)?([17]\d{8})\b/);
  return m ? `254${m[1]}` : null;
}

function darajaBase(env: Env): string {
  const mode = (env.MPESA_ENV ?? "sandbox").trim().toLowerCase();
  return mode === "live" || mode === "production" ? "https://api.safaricom.co.ke" : "https://sandbox.safaricom.co.ke";
}

function eatTimestamp(now = Date.now()): string {
  // Daraja expects YYYYMMDDHHmmss in East Africa Time (UTC+3).
  const d = new Date(now + 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

// Cloudflare Worker isolates can be reused between requests. Keep Daraja's
// short-lived token in isolate memory so every payment does not pay for a
// separate OAuth round trip. Key by environment and consumer key so sandbox,
// production, or rotated credentials cannot reuse the wrong token.
let darajaTokenCache: { key: string; token: string; expiresAt: number } | null = null;

async function getDarajaToken(env: Env): Promise<string> {
  const base = darajaBase(env);
  const key = `${base}:${env.MPESA_CONSUMER_KEY}`;
  const now = Date.now();
  if (darajaTokenCache?.key === key && now < darajaTokenCache.expiresAt - 60_000) {
    return darajaTokenCache.token;
  }

  const creds = btoa(`${env.MPESA_CONSUMER_KEY}:${env.MPESA_CONSUMER_SECRET}`);
  const res = await fetch(`${base}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${creds}` },
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: string | number;
    errorMessage?: string;
  };
  if (!res.ok || !body.access_token) {
    throw new Error(`Daraja auth failed (${res.status}): ${body.errorMessage ?? JSON.stringify(body)}`);
  }
  const lifetimeSeconds = Number(body.expires_in) || 3600;
  darajaTokenCache = { key, token: body.access_token, expiresAt: now + lifetimeSeconds * 1000 };
  return body.access_token;
}

export async function initiateStkPush(
  env: Env,
  params: { phone: string; amount: number; accountRef: string; desc: string },
  now = Date.now(),
): Promise<{ ok: true; checkoutRequestId: string; merchantRequestId: string } | { ok: false; error: string }> {
  if (!env.MPESA_CONSUMER_KEY || !env.MPESA_CONSUMER_SECRET || !env.MPESA_SHORTCODE || !env.MPESA_PASSKEY) {
    return { ok: false, error: "M-Pesa credentials are not configured in .env" };
  }
  const startedAt = Date.now();
  const mode = (env.MPESA_ENV ?? "sandbox").trim().toLowerCase();
  const token = await getDarajaToken(env);
  const timestamp = eatTimestamp(now);
  const password = btoa(`${env.MPESA_SHORTCODE}${env.MPESA_PASSKEY}${timestamp}`);
  const callbackUrl = env.MPESA_CALLBACK_URL?.trim() || `${ORIGIN}/mpesa/callback`;
  const desc = params.desc.replace(/[^a-zA-Z0-9 ]/g, "").slice(0, 13) || "Product order";

  const res = await fetch(`${darajaBase(env)}/mpesa/stkpush/v1/processrequest`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      BusinessShortCode: env.MPESA_SHORTCODE,
      Password: password,
      Timestamp: timestamp,
      TransactionType: env.MPESA_TRANSACTION_TYPE?.trim() || "CustomerPayBillOnline",
      Amount: Math.max(1, Math.round(params.amount)),
      PartyA: params.phone,
      PartyB: env.MPESA_SHORTCODE,
      PhoneNumber: params.phone,
      CallBackURL: callbackUrl,
      AccountReference: params.accountRef,
      TransactionDesc: desc,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ResponseCode?: string;
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    errorMessage?: string;
    ResponseDescription?: string;
    CustomerMessage?: string;
  };
  if (!res.ok || data.ResponseCode !== "0" || !data.CheckoutRequestID) {
    console.warn("mpesa_stk_rejected", JSON.stringify({ mode, httpStatus: res.status, responseCode: data.ResponseCode ?? null, description: data.errorMessage ?? data.ResponseDescription ?? null, elapsedMs: Date.now() - startedAt }));
    return { ok: false, error: data.errorMessage ?? data.ResponseDescription ?? `HTTP ${res.status}` };
  }
  console.info("mpesa_stk_accepted", JSON.stringify({ mode, elapsedMs: Date.now() - startedAt, accountReference: params.accountRef, checkoutRequestId: data.CheckoutRequestID, description: data.ResponseDescription ?? null, customerMessage: data.CustomerMessage ?? null }));
  return { ok: true, checkoutRequestId: data.CheckoutRequestID, merchantRequestId: data.MerchantRequestID ?? "" };
}

async function sendDm(env: Env, token: string, leadId: string, text: string, now: number): Promise<void> {
  await markOutgoing(env.DB, leadId, [text], now);
  const mid = await sendText(token, leadId, text);
  await recordBot(env.DB, leadId, text, mid, now).run();
  await ping(env, leadId);
}

export interface MpesaConfig {
  product_name: string;
  amount: number;
  product_link: string;
}

export async function getMpesaConfig(env: Pick<Env, "DB" | "SKOOL_LINK">): Promise<MpesaConfig> {
  const { results } = await env.DB.prepare(
    `SELECT key, value FROM settings WHERE key IN ('mpesa_product_name', 'mpesa_amount', 'mpesa_product_link', 'skool_link')`,
  ).all<{ key: string; value: string }>();
  const s = new Map(results.map((r) => [r.key, r.value]));
  const rawAmt = Number(s.get("mpesa_amount") ?? "1");
  return {
    product_name: s.get("mpesa_product_name")?.trim() || "Digital Product",
    amount: Number.isFinite(rawAmt) && rawAmt > 0 ? Math.round(rawAmt) : 1,
    product_link: s.get("mpesa_product_link")?.trim() || s.get("skool_link")?.trim() || env.SKOOL_LINK,
  };
}

export async function saveMpesaConfig(d1: D1Database, cfg: MpesaConfig): Promise<void> {
  const pairs: [string, string][] = [
    ["mpesa_product_name", cfg.product_name],
    ["mpesa_amount", String(cfg.amount)],
    ["mpesa_product_link", cfg.product_link],
  ];
  await d1.batch(
    pairs.map(([k, v]) =>
      d1.prepare(`INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value`).bind(k, v),
    ),
  );
}

export interface MpesaSessionOpts {
  product_name?: string;
  amount?: number;
  product_link?: string;
  confirm_message?: string;
}

/** Mark a lead as ready to pay via M-Pesa (via `request_mpesa` action or `mpesa_pay` / `mpesa_pay:<amount>` tag). */
export async function openMpesaSession(
  env: Pick<Env, "DB" | "SKOOL_LINK">,
  leadId: string,
  now: number,
  opts?: number | MpesaSessionOpts,
): Promise<void> {
  const cfg = await getMpesaConfig(env);
  const o: MpesaSessionOpts = typeof opts === "number" ? { amount: opts } : (opts ?? {});
  const amount = o.amount && o.amount > 0 ? Math.round(o.amount) : cfg.amount;
  const productName = o.product_name?.trim() || cfg.product_name;
  const confirmMsg = o.confirm_message?.trim() || null;
  const hasExplicitLink = o.product_link !== undefined;
  const productLink = hasExplicitLink ? o.product_link!.trim() : confirmMsg ? "" : cfg.product_link;

  await env.DB.prepare(
    `INSERT INTO mpesa_sessions (lead_id, amount, product_name, product_link, confirm_message, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT (lead_id) DO UPDATE SET
       amount = excluded.amount,
       product_name = excluded.product_name,
       product_link = excluded.product_link,
       confirm_message = excluded.confirm_message,
       expires_at = excluded.expires_at`,
  )
    .bind(leadId, amount, productName, productLink, confirmMsg, now + SESSION_TTL_MS)
    .run();
}

/** If the lead has an open M-Pesa session and replied with a Kenyan phone number, trigger STK Push. */
export async function handleMpesaPhoneReply(env: Env, token: string, leadId: string, text: string, now: number): Promise<boolean> {
  const session = await env.DB.prepare(`SELECT * FROM mpesa_sessions WHERE lead_id = ?1 AND expires_at > ?2`)
    .bind(leadId, now)
    .first<MpesaSession>();
  if (!session) return false;

  const retry = text.trim().match(/^(?:pay|retry)(?:\s+(.+))?$/i);
  const pending = await env.DB.prepare(
    `SELECT * FROM mpesa_payments
     WHERE lead_id = ?1 AND amount = ?2 AND product_name = ?3
       AND status IN ('initiating', 'pending', 'unknown') AND created_at >= ?4
     ORDER BY created_at DESC LIMIT 1`,
  )
    // Only suppress duplicates within this open payment session. A pending
    // request from an earlier purchase must not force every new purchase to
    // send the special RETRY command before its first STK push.
    .bind(leadId, session.amount, session.product_name, session.expires_at - SESSION_TTL_MS)
    .first<MpesaPayment>();

  if (pending && !retry) {
    await sendDm(
      env,
      token,
      leadId,
      `Your KES ${pending.amount} M-Pesa request is still pending and may arrive late. Check your phone before asking for another prompt. If you still want another attempt, reply RETRY${pending.phone ? ` (the saved number ending ${pending.phone.slice(-4)})` : ""}.`,
      now,
    );
    return true;
  }

  const phone = (retry?.[1] ? normalizeKenyanPhone(retry[1]) : null) ?? (retry && pending ? pending.phone : normalizeKenyanPhone(text));
  if (!phone) return false;

  const accountReference = `CC${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  let paymentId: number | null = null;
  try {
    const created = await env.DB.prepare(
      `INSERT INTO mpesa_payments (lead_id, phone, amount, product_name, product_link, confirm_message, account_reference, status, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'initiating', ?8) RETURNING id`,
    )
      .bind(leadId, phone, session.amount, session.product_name, session.product_link, session.confirm_message, accountReference, now)
      .first<{ id: number }>();
    if (!created) throw new Error("Could not record the M-Pesa attempt before sending it");
    paymentId = created.id;

    const stk = await initiateStkPush(
      env,
      { phone, amount: session.amount, accountRef: accountReference, desc: session.product_name },
      now,
    );
    if (!stk.ok) {
      await env.DB.prepare(`UPDATE mpesa_payments SET status = 'failed', result_desc = ?2 WHERE id = ?1`).bind(paymentId, stk.error).run();
      await logError(env.DB, "mpesa stk", `${leadId} ${phone}`, stk.error, now);
      await sendDm(env, token, leadId, `Couldn't send the M-Pesa prompt (${stk.error}). Please double-check your number (e.g. 0712345678) and reply again.`, now);
      return true;
    }

    await env.DB.prepare(
      `UPDATE mpesa_payments SET checkout_request_id = ?2, merchant_request_id = ?3, status = 'pending' WHERE id = ?1`,
    )
      .bind(paymentId, stk.checkoutRequestId, stk.merchantRequestId)
      .run();
  } catch (e) {
    if (paymentId !== null) {
      await env.DB.prepare(`UPDATE mpesa_payments SET status = 'unknown', result_desc = ?2 WHERE id = ?1`).bind(paymentId, String(e)).run().catch(() => {});
    }
    await logError(env.DB, "mpesa stk", `${leadId} ${phone}`, e, now);
    await sendDm(env, token, leadId, "I couldn't confirm whether M-Pesa received the request. Check your phone for a prompt before asking for another, since it could arrive late.", now).catch(() => {});
    return true;
  }

  await sendDm(
    env,
    token,
    leadId,
    `M-Pesa accepted the KES ${session.amount} request. The prompt may arrive late; check your phone before asking for another so you don't approve a duplicate. Your link will arrive here after payment is confirmed.`,
    now,
  ).catch((e) => logError(env.DB, "mpesa confirmation dm", `${leadId} ${paymentId}`, e, now));
  return true;
}

interface StkCallbackPayload {
  Body?: {
    stkCallback?: {
      MerchantRequestID?: string;
      CheckoutRequestID?: string;
      ResultCode?: number;
      ResultDesc?: string;
      CallbackMetadata?: { Item?: { Name?: string; Value?: string | number }[] };
    };
  };
}

/** Safaricom Daraja STK Push callback (`POST /mpesa/callback`). */
export async function handleMpesaCallback(req: Request, env: Env, now = Date.now()): Promise<Response> {
  const payload = (await req.json().catch(() => null)) as StkCallbackPayload | null;
  const cb = payload?.Body?.stkCallback;
  if (!cb?.CheckoutRequestID) {
    console.warn("mpesa_callback_missing_checkout_id");
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  }
  console.info("mpesa_callback_received", JSON.stringify({ checkoutRequestId: cb.CheckoutRequestID, resultCode: cb.ResultCode ?? null, description: cb.ResultDesc?.slice(0, 120) ?? null }));

  const payment = await env.DB.prepare(`SELECT * FROM mpesa_payments WHERE checkout_request_id = ?1`)
    .bind(cb.CheckoutRequestID)
    .first<MpesaPayment>();
  if (!payment) {
    console.warn("mpesa_callback_unmatched", cb.CheckoutRequestID);
    return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
  }
  if (payment.status === "paid" || payment.status === "failed") return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });

  const token = await db.getSetting(env.DB, "ig_token");
  if (cb.ResultCode === 0) {
    const items = cb.CallbackMetadata?.Item ?? [];
    const receipt = String(items.find((i) => i.Name === "MpesaReceiptNumber")?.Value ?? "");
    await env.DB.batch([
      env.DB.prepare(`UPDATE mpesa_payments SET status = 'paid', receipt = ?2, result_desc = ?3, paid_at = ?4 WHERE id = ?1`).bind(
        payment.id,
        receipt || null,
        cb.ResultDesc ?? "Success",
        now,
      ),
      env.DB.prepare(`DELETE FROM mpesa_sessions WHERE lead_id = ?1`).bind(payment.lead_id),
      env.DB.prepare(`DELETE FROM lead_tags WHERE subscriber_id = ?1 AND lower(tag) LIKE 'mpesa_pay%'`).bind(payment.lead_id),
      env.DB.prepare(`INSERT OR IGNORE INTO lead_tags (subscriber_id, tag, created_at) VALUES (?1, 'paid', ?2)`).bind(payment.lead_id, now),
      env.DB.prepare(`UPDATE leads SET stage = 'closed' WHERE subscriber_id = ?1`).bind(payment.lead_id),
    ]);

    if (token) {
      const refLine = receipt ? ` (Ref: ${receipt})` : "";
      let msg: string;
      if (payment.confirm_message) {
        const hadLinkVar = /\{\{LINK\}\}/i.test(payment.confirm_message);
        msg = payment.confirm_message
          .replace(/\{\{LINK\}\}/gi, payment.product_link)
          .replace(/\{\{PRODUCT\}\}/gi, payment.product_name)
          .replace(/\{\{RECEIPT\}\}/gi, receipt)
          .replace(/\{\{AMOUNT\}\}/gi, String(payment.amount))
          .trim();
        if (payment.product_link && !hadLinkVar) msg += `\n${payment.product_link}`;
      } else {
        msg = payment.product_link
          ? `Payment confirmed${refLine}! Here is your ${payment.product_name}: ${payment.product_link}`
          : `Payment confirmed${refLine}! Thank you for your ${payment.product_name} order.`;
      }
      await sendDm(env, token, payment.lead_id, msg, now).catch((e) =>
        logError(env.DB, "mpesa deliver", `${payment.lead_id} ${payment.id}`, e, now),
      );
    }
  } else {
    await env.DB.prepare(`UPDATE mpesa_payments SET status = 'failed', result_desc = ?2 WHERE id = ?1`)
      .bind(payment.id, cb.ResultDesc ?? "Payment not completed")
      .run();
    if (token) {
      await sendDm(
        env,
        token,
        payment.lead_id,
        `Your M-Pesa payment wasn't completed (${cb.ResultDesc ?? "cancelled"}). Reply with your M-Pesa number anytime to try again.`,
        now,
      ).catch((e) => logError(env.DB, "mpesa fail dm", `${payment.lead_id} ${payment.id}`, e, now));
    }
  }

  return Response.json({ ResultCode: 0, ResultDesc: "Accepted" });
}
