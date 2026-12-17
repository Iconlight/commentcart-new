import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeD1 } from "./d1shim";
import * as db from "../src/db";
import { handleMpesaCallback, handleMpesaPhoneReply, normalizeKenyanPhone, openMpesaSession } from "../src/mpesa";
import type { Env } from "../src/setter";

const LEAD = "990011";

function makeEnv(): Env {
  return {
    DB: makeD1(),
    ANTHROPIC_API_KEY: "test",
    MANYCHAT_API_KEY: "",
    INBOUND_SECRET: "s",
    ADMIN_PASSWORD: "pw",
    REVIEW_PASSWORD: "rv",
    AI: {} as Ai,
    SKOOL_LINK: "https://example.com/product",
    AUTOPILOT: "false",
    REPLY_DELAY_MIN_S: "2",
    REPLY_DELAY_MAX_S: "5",
    TRANSPORT: "meta",
    META_IG_APP_ID: "100000000000001",
    META_APP_SECRET: "sec",
    META_VERIFY_TOKEN: "vt",
    MPESA_ENV: "sandbox",
    MPESA_CONSUMER_KEY: "ck",
    MPESA_CONSUMER_SECRET: "cs",
    MPESA_SHORTCODE: "174379",
    MPESA_PASSKEY: "passkey",
    MPESA_TRANSACTION_TYPE: "CustomerPayBillOnline",
    MPESA_CALLBACK_URL: "https://example.com/mpesa/callback",
  };
}

describe("M-Pesa Daraja STK Push", () => {
  let env: Env;
  const sent: string[] = [];
  const stkBodies: Record<string, unknown>[] = [];
  let checkoutNumber = 0;

  beforeEach(async () => {
    env = makeEnv();
    sent.length = 0;
    stkBodies.length = 0;
    checkoutNumber = 0;
    await db.setSetting(env.DB, "ig_token", "tok");
    await db.setSetting(env.DB, "mpesa_product_name", "Starter Kit");
    await db.setSetting(env.DB, "mpesa_amount", "500");
    await db.setSetting(env.DB, "mpesa_product_link", "https://example.com/kit");
    await db.recordInbound(env.DB, { subscriber_id: LEAD, username: "buyer", first_name: "Buyer", text: "buy", mid: "m1" }, 1000);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/oauth/v1/generate")) {
          return new Response(JSON.stringify({ access_token: "daraja_tok" }), { status: 200 });
        }
        if (url.includes("/mpesa/stkpush/v1/processrequest")) {
          stkBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          checkoutNumber++;
          return new Response(
            JSON.stringify({ ResponseCode: "0", CheckoutRequestID: `ws_CO_${checkoutNumber}`, MerchantRequestID: `mr_${checkoutNumber}` }),
            { status: 200 },
          );
        }
        if (url.includes("/me/messages")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { message?: { text?: string } };
          if (body.message?.text) sent.push(body.message.text);
          return new Response(JSON.stringify({ message_id: `mid_${sent.length}` }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("normalizes Kenyan phone numbers", () => {
    expect(normalizeKenyanPhone("0712345678")).toBe("254712345678");
    expect(normalizeKenyanPhone("0112 345 678")).toBe("254112345678");
    expect(normalizeKenyanPhone("+254712345678")).toBe("254712345678");
    expect(normalizeKenyanPhone("my number is 254712345678")).toBe("254712345678");
    expect(normalizeKenyanPhone("how much is it?")).toBeNull();
  });

  it("triggers STK push on phone reply and delivers link on callback success", async () => {
    await openMpesaSession(env, LEAD, 2000);
    const handled = await handleMpesaPhoneReply(env, "tok", LEAD, "0712345678", 3000);
    expect(handled).toBe(true);
    expect(sent[0]).toContain("M-Pesa accepted the KES 500 request");
    expect(stkBodies[0]).toMatchObject({
      TransactionType: "CustomerPayBillOnline",
      Amount: 500,
      PartyA: "254712345678",
      PartyB: "174379",
      PhoneNumber: "254712345678",
      CallBackURL: "https://example.com/mpesa/callback",
      TransactionDesc: "Starter Kit",
    });
    expect(stkBodies[0].AccountReference).toMatch(/^CC[0-9a-f]{8}$/i);
    const attempt = await env.DB.prepare(`SELECT status, account_reference FROM mpesa_payments WHERE checkout_request_id = 'ws_CO_1'`).first<{
      status: string;
      account_reference: string;
    }>();
    expect(attempt).toEqual({ status: "pending", account_reference: stkBodies[0].AccountReference });

    const cbReq = new Request("https://example.com/mpesa/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Body: {
          stkCallback: {
            CheckoutRequestID: "ws_CO_1",
            ResultCode: 0,
            ResultDesc: "The service request is processed successfully.",
            CallbackMetadata: { Item: [{ Name: "MpesaReceiptNumber", Value: "QWE123RTY" }] },
          },
        },
      }),
    });
    const res = await handleMpesaCallback(cbReq, env, 4000);
    expect(res.status).toBe(200);
    expect(sent[1]).toContain("QWE123RTY");
    expect(sent[1]).toContain("https://example.com/kit");

    const row = await env.DB.prepare(`SELECT status, receipt FROM mpesa_payments WHERE checkout_request_id = 'ws_CO_1'`).first<{
      status: string;
      receipt: string;
    }>();
    expect(row?.status).toBe("paid");
    expect(row?.receipt).toBe("QWE123RTY");

    const tag = await env.DB.prepare(`SELECT tag FROM lead_tags WHERE subscriber_id = ?1 AND tag = 'paid'`).bind(LEAD).first<{ tag: string }>();
    expect(tag?.tag).toBe("paid");
  });

  it("records failure and sends retry prompt when user cancels", async () => {
    await openMpesaSession(env, LEAD, 2000);
    await handleMpesaPhoneReply(env, "tok", LEAD, "0712345678", 3000);

    const cbReq = new Request("https://example.com/mpesa/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Body: {
          stkCallback: {
            CheckoutRequestID: "ws_CO_1",
            ResultCode: 1032,
            ResultDesc: "Request cancelled by user",
          },
        },
      }),
    });
    await handleMpesaCallback(cbReq, env, 4000);
    expect(sent[1]).toContain("Request cancelled by user");
    const row = await env.DB.prepare(`SELECT status FROM mpesa_payments WHERE checkout_request_id = 'ws_CO_1'`).first<{ status: string }>();
    expect(row?.status).toBe("failed");
  });

  it("supports per-automation custom confirmation message without a link", async () => {
    await openMpesaSession(env, LEAD, 2000, {
      product_name: "Chicken Biryani",
      amount: 850,
      confirm_message: "your order has been received and sent, You can call 07xxx for updates",
    });
    await handleMpesaPhoneReply(env, "tok", LEAD, "0712345678", 3000);
    expect(sent[0]).toContain("KES 850");

    const cbReq = new Request("https://example.com/mpesa/callback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        Body: {
          stkCallback: {
            CheckoutRequestID: "ws_CO_1",
            ResultCode: 0,
            ResultDesc: "Success",
            CallbackMetadata: { Item: [{ Name: "MpesaReceiptNumber", Value: "ABC999XYZ" }] },
          },
        },
      }),
    });
    await handleMpesaCallback(cbReq, env, 4000);
    expect(sent[1]).toBe("your order has been received and sent, You can call 07xxx for updates");
  });

  it("blocks an accidental duplicate while a prompt is pending, but allows an explicit retry", async () => {
    await openMpesaSession(env, LEAD, 2000);
    await handleMpesaPhoneReply(env, "tok", LEAD, "0712345678", 3000);
    await handleMpesaPhoneReply(env, "tok", LEAD, "0712345678", 4000);
    expect(stkBodies).toHaveLength(1);
    expect(sent.at(-1)).toContain("still pending and may arrive late");

    await handleMpesaPhoneReply(env, "tok", LEAD, "RETRY", 5000);
    expect(stkBodies).toHaveLength(2);
    expect(stkBodies[1].PhoneNumber).toBe("254712345678");
    expect(stkBodies[1].AccountReference).not.toBe(stkBodies[0].AccountReference);
  });
});
