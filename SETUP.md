# SETUP.md: from this folder to a live CommentCart

**If you're a person:** you don't need this page. Run `npm run setup` and follow it. The README has the short version.

**If you're Claude (or another coding agent):** the user said "set this up". This page is your runbook. Assume they have never used a terminal: explain each step in a sentence of plain words before you do it, do everything you can yourself, and only hand them what needs their hands (signing in, codes and terms Meta asks them for, pasting a secret into `.env`, approving access to their account). With a browser tool you do Meta's dashboard clicks too (section 3). One thing at a time. Tick steps off in chat as they land.

## Rules

- **`npm run setup` does the work.** Don't run wrangler commands by hand, don't edit `wrangler.jsonc` or `src/brand.ts` (they are built from `templates/` and `fewchat.config.json`), and don't re-implement its steps. If it stops, it says why and what to do; fix that and run it again. It always continues where it left off.
- **Secrets never go in chat.** The user pastes them into `.env` themselves. Never `cat .env`, never read `MY-SETUP.md` aloud (it holds their console password): tell the user to open it.
- **Never use `--replace`** unless the user says the existing Worker is an old CommentCart of theirs.
- You can't answer the script's questions as it runs, so pass the answers as flags (below). Run by an agent, it never asks: it pauses, prints what it needs, and exits.

## 0. Before you start

Check, and help with whatever is missing:

- `node -v` is 22 or newer. If not: nodejs.org, the LTS installer, then reopen the terminal.
- They have an **Instagram professional account** (Business or Creator). In the Instagram app: Settings → Account type and tools → Switch to professional account. Free.
- They have a **Facebook account** they can log in to (for Meta's developer site).
- A **Cloudflare account** is created during setup if they don't have one. Setting up and trying CommentCart is free; real use needs Workers Paid, $5 a month. Tell them now, so it isn't a surprise later.

## 1. Three answers

Ask, one at a time:

1. Their Instagram username.
2. Their name or business name. It's shown on the privacy page Meta requires.
3. A contact email. Also shown on that page, so one they're fine with being public.

Optional: their website, and one link their DMs should be able to send (a site, shop or community). Without one, setup uses their Instagram profile, and they can change it later in the console's Settings.

## 2. Run setup

```bash
npm run setup -- --handle=<username> --business="<name>" --email=<email>
```

Add `--website=<site>` and `--link=<https link>` if they gave them.

A browser tab opens for Cloudflare: tell them to sign in (or create a free account) and click **Allow**. Then setup creates the database and queue, builds the tables, makes their passwords, puts CommentCart live, and writes `MY-SETUP.md`. It pauses at "Waiting on the Meta app".

If it pauses earlier:

- **More than one Cloudflare account**: it lists them. Ask which, run again with `--account=<id>`.
- **No workers.dev address yet** (brand-new Cloudflare accounts): they pick a subdomain once at dash.cloudflare.com → Workers & Pages. Then run setup again.
- **A Worker with this name already exists**: ask whether it's an old CommentCart of theirs. If not, run again with `--name=fewchat-2`.
- **Anything about their plan**: Workers Paid, $5 a month, at dash.cloudflare.com → Workers & Pages → Plans.

## 3. The Meta app (you click when you can, they sign in)

**Do the clicks yourself when you can.** If you have a browser tool that acts in the user's own browser (Claude in Chrome, or computer use), do the steps below in it yourself, in their signed-in browser: create the app, the configuration, the redirect, the permissions, the App settings, Publish. Hand over only what's theirs:

- **Logging in** to Facebook, and any password Meta asks for on the way (it re-asks when an app is created). Never type a password.
- **Registering as a Meta developer** (step 1): Meta sends codes to their phone or email and asks them to accept its terms.
- **Creating a business portfolio** if they have none (step 2): their name and business email.
- **Adding their Instagram account to the portfolio** if it isn't there (step 3): it asks for their Instagram login.
- **The App secret**: they paste it into `.env` after `META_APP_SECRET=` (you run setup, so nothing prompts them; if they run `npm run setup` in their own terminal, it asks with the input hidden). Don't read it off the page yourself. The App ID and Configuration ID aren't secret: read them and pass them as `--app-id` / `--config-id`.
- **Meta's final sharing screen** (business portfolio, Page, Instagram account, Confirm) when they log in to CommentCart: it grants access to their account, so they click it, or you do only after they've said yes to exactly that.

You don't set the webhook: `npm run setup` sets it through Meta's API once it has the App ID and secret (Unified login apps), after waiting for the new address to answer. If Meta ever refuses, run setup again; if it keeps refusing, the user sets it by hand (API setup with Unified login → 3. Configure webhooks) and copies the verify token themselves from the `META_VERIFY_TOKEN=` line in `.env` (don't repeat it in chat). On an older Instagram-login app the webhook is step 5 and the verify token is in `MY-SETUP.md`: the user copies it from there.

Without a browser tool: tell the user to open `MY-SETUP.md` in this folder. It has the steps with their own addresses already filled in, to copy and paste. Walk them through one step at a time and wait for "done" after each. Their address is the `url` in `fewchat.config.json`, if you need to refer to it.

**Two kinds of Meta app.** Every app created since late October 2026 only offers **API setup with Unified login**: that's the default, and the steps below. An older app that still shows **API setup with Instagram login** uses the older steps: run `npm run setup -- --login=instagram` and `MY-SETUP.md` is rewritten with those (their numbers differ from these). `login` in `fewchat.config.json` says which one an install uses.

The steps (Unified login), so you can answer questions (in every address, `<url>` is theirs):

1. developers.facebook.com/apps, logged in with the Facebook account that manages the Instagram account. Register as a developer if asked.
2. **Create app** → any name → use case **Content management → Manage messaging & content on Instagram** → their business portfolio (or a new one) → **Create app**.
3. The Instagram account must be in that business portfolio (business.facebook.com/settings → Accounts → Instagram accounts). That's how it's picked at login: no Instagram password, no tester role.
4. Dashboard → **Customize the Manage messaging & content on Instagram use case** → **API setup with Unified login** ("API setup with Instagram login is not available for newer apps" is expected) → **Create new configuration** → **Create from template**. Note the **Configuration ID** (its token never expires).
5. **Register a new redirect URL** on the same page: `<url>/auth/callback`, Save.
6. **Use cases → Customize → Permissions and features**: **Add** `business_management` and `pages_show_list`. The configuration only offers permissions the use case has.
7. **Facebook Login for Business → Configurations → Edit**: assets **Pages** on, **Ad accounts** off; permissions `business_management`, `pages_show_list`, `instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments` (ads and content_publish off). Save.
8. **App settings → Basic**: app domain (the address without `https://`), privacy `<url>/privacy`, terms `<url>/terms`, data deletion `<url>/data-deletion`, a category; note the **App ID** and **App secret**. Then **Publish** in the left menu → **Publish**. No icon, App Review or tester role needed. (These settings can't be set through the API unless the app owner turns that on under App settings → Advanced, so they stay a click step.)

The webhook isn't a step: setup sets it (`connectWebhook` in `scripts/setup.mjs`, `POST /<app id>/subscriptions` with the app's own token), and `npm run check` confirms it points at their address. If Meta refuses, setup prints the manual way (API setup with Unified login → 3. Configure webhooks).

**The Page is what makes DMs arrive.** At login Meta asks for a business portfolio, a Page (marked optional) and the Instagram account. If the Instagram account is linked to a Facebook Page (Business settings → Instagram accounts → the account → Connected assets) and that Page isn't shared, comments still arrive by webhook but DMs never do (Meta documents this as a temporary limitation; confirmed live 2026-11-27). CommentCart's missed-DM sync still records them within a minute, so nothing is lost, but automations and the AI answer late. Fix: log in again (`<url>/auth/start`) and share the Page.

The older steps (Instagram login):

1. and 2. as above, but the use case is **Other** → type **Business**.
3. Add the **Instagram** product → **API setup with Instagram login**.
4. Note the **Instagram app ID** and **Instagram app secret** on that page.
5. **Configure webhooks**: callback URL `<url>/meta`, verify token from `MY-SETUP.md`. Verify and save, then switch on the fields `messages`, `messaging_postbacks`, `messaging_seen`, `messaging_referral`, `message_reactions`, `message_edit`, `comments`, `live_comments`.
6. **Set up Instagram business login** (unfold that section first: the button does nothing while it's folded) → Business login settings: OAuth redirect URI `<url>/auth/callback`, deauthorize callback `<url>/deauthorize`, data deletion request URL `<url>/data-deletion`.
7. **App settings → Basic**: app domain (the address without `https://`), privacy policy URL `<url>/privacy`, terms URL `<url>/terms`, data deletion callback `<url>/data-deletion`, a category, an app icon (`assets/icon.png` works). Save.
8. **App roles → Roles**: add their Instagram account as an **Instagram tester**, then accept it in Instagram: Settings → Website permissions → Apps and websites → Tester invites.
9. Switch the app from Development to **Live**. Meta may ask for a data use checkup or business details first. **App Review is not needed** for an account they own.

Meta moves things around. If a label isn't where a step says, look for the nearest match on the same page before sending the user elsewhere.

Then:

- Have the user paste the **App secret** (older apps: the **Instagram app secret**) into `.env`, after `META_APP_SECRET=`, and say done.
- Ask for the **App ID** and the **Configuration ID** (numbers, not secret; older apps: the **Instagram app ID** only) and run:

```bash
npm run setup -- --app-id=<App ID> --config-id=<Configuration ID>
```

It stores the secret, puts the final version live and pauses at "Connect your Instagram account".

## 4. Connect Instagram

Tell the user to, on a computer (the button isn't shown on phones):

1. Open `<url>/login` and click **Log in with Instagram**.
2. Log in as the account they gave in step 1 and approve. On a Unified login app, Meta asks which assets to share: their business portfolio, the Facebook Page the Instagram account is linked to, and that Instagram account only. The first sign-in connects the account; any other Instagram account is turned away.

If Meta shows an error instead, it names the cause (the redirect URL from step 5, or on an older Instagram-login app the tester invite). CommentCart's own errors say what to fix ("Meta didn't share an Instagram account" = `business_management` is missing from the configuration). They can always get in with the password from `MY-SETUP.md` on the same page, then click **Connect Instagram** at the top left.

Then run:

```bash
npm run check
```

Every line should have a ✓ except "Nothing has ever arrived from Instagram", which is next.

## 5. Prove it

From a **second** Instagram account (a friend's or a spare; a message to yourself doesn't count):

1. **A DM.** Send the account a DM. It should be in the console's Inbox within seconds, and `npm run check` now shows Instagram's last delivery. Nothing arriving means the app isn't published (step 8; older apps 9) or the webhook isn't set (`npm run check` says; `npm run setup` sets it again) in almost every case. Arriving only after a minute or so (the sync, not the webhook) on a Unified login app means the linked Facebook Page wasn't shared at login: log in again at `<url>/auth/start` and pick it.
2. **A comment automation.** In the console: Automation → New Automation → the template **Comment keyword → DM link** → pick a post, a test keyword and their link → **Publish**. Comment the keyword from the second account: the DM arrives within seconds.

Done = both worked. Show them where things are: the console address, `MY-SETUP.md`, `npm run check`, `npm run update`.

Then the plan: if their Cloudflare account is still on the free plan, tell them CommentCart needs Workers Paid ($5 a month) before they rely on it or move automations over from another tool: dash.cloudflare.com → Workers & Pages → Plans. On the free plan Cloudflare cuts each background run off after 10 milliseconds of processing, so delays longer than 15 seconds, follow-ups, retries, broadcasts and phone alerts stop working.

## 6. Offer the extras, one question each

- **Phone alerts** (recommended): install the free ntfy app, subscribe to a long random topic, put it in `.env` as `ALERT_TOPIC=`, run `npm run setup`.
- **AI replies (beta)**: docs/AI.md. When they say "help me write the AI script": interview them one short question at a time (what they sell, the price, what's inside, real member results, who buys), and ask them to paste 10 to 20 messages they really typed to people in their DMs. Build the voice from those messages, not from adjectives. Fill every `<<FILL: ...>>` in `src/prompt.ts` and `src/knowledge.ts`, keep the framework, objections and actions as written, then `npm run setup`. They add `ANTHROPIC_API_KEY=` to `.env` themselves.
- **Also running Manychat on this account?** Read CLAUDE.md, "Manychat", before moving any keyword over.
- **Past conversations**: `scripts/backfill.mjs` imports DM history (CLAUDE.md, Lab Notes). 90 days is plenty.
