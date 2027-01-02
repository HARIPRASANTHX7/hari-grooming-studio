# Mudizo Web Push — setup (free VAPID, no paid service)

## Honest status

Lock-screen push does **not** work yet. The code is ready and inert:

- `customer/sw.js` and `partner/sw.js` handle `push` and
  `notificationclick` (Mudizo logo icon/badge, tap opens/focuses the app).
- `shared/config.js` has `window.MUDIZO_VAPID_PUBLIC_KEY = ''` — empty
  until step 3 below. Both apps already load `../shared/config.js`
  before `script.js`, so both will see the key once it is filled in.
- `supabase/functions/send-push/index.ts` is the sender Edge Function.
  It is **not deployed** and has no secrets yet.

Until every step below is done there is no lock-screen push; the
existing in-app alerts (sound/vibration/popup while the app is open)
are unchanged. This uses standard Web Push with VAPID keys: free, no
third-party account, no per-message cost. OneSignal is the common
alternative, but it needs Hari to create an account and accept their
terms/SDK in the app — that is Hari's decision, and it is not needed
for this setup.

The subscribe side also has to run on each device: after login the
app asks notification permission, calls `pushManager.subscribe()`
with the public key, and saves the result via the
`save_push_subscription` RPC (partner app code for this checks
`window.MUDIZO_VAPID_PUBLIC_KEY` and stays off while it is empty).
No subscription row for a user = nothing to send to.

## Step 1 — Create the `push_subscriptions` table

Run `supabase/coordination-push.sql` in the Supabase SQL Editor
(project `pvoyrdakuakurkhfdbwx`) if it has not been run yet — its
section 9 creates `public.push_subscriptions`
(`user_id, endpoint, p256dh, auth, app_role`, one row per
browser/device) with own-row RLS, plus the
`save_push_subscription` / `delete_push_subscription` RPCs the apps
call. Do not create a second, different version of the table.
The Edge Function reads rows with the service-role key, which
bypasses RLS, and deletes dead endpoints (404/410) the same way.

## Step 2 — Generate the VAPID key pair (once, keep forever)

On any computer with Node installed:

```bash
npx web-push generate-vapid-keys
```

This prints a public key and a private key.

- **Public key** → goes in the website (step 3). Safe to publish.
- **Private key** → goes ONLY into Supabase Edge Function secrets
  (step 4). Never in this repo, never in `shared/config.js`, never
  in chat/screenshots. Save it in a password manager as backup.

Do not regenerate later: a new key pair invalidates every existing
subscription, and every partner/customer would have to re-subscribe.

## Step 3 — Put the public key in the site

In `shared/config.js`:

```js
window.MUDIZO_VAPID_PUBLIC_KEY = '<public key from step 2>';
```

Then deploy the site the normal way. The empty string means "push
not set up", and subscribe code must skip when it is empty.

## Step 4 — Set the Edge Function secrets

Also invent `PUSH_SEND_SECRET`: a long random value (32+ characters,
e.g. from a password manager or `openssl rand -hex 32`). It is the
password the database webhook uses to prove it may send push. Keep
it only in Supabase secrets and in the webhook header (step 6) —
never in the repo.

Supabase Dashboard → Edge Functions → Secrets, add:

| Name | Value |
|---|---|
| `VAPID_PUBLIC_KEY` | public key from step 2 |
| `VAPID_PRIVATE_KEY` | private key from step 2 |
| `VAPID_SUBJECT` | `mailto:<an email Hari controls>` (push services require a contact; use the company support mail once it exists) |
| `PUSH_SEND_SECRET` | the random secret above |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected by
Supabase automatically — do not add or copy them anywhere.

CLI equivalent, if Hari uses the Supabase CLI:

```bash
supabase secrets set --project-ref pvoyrdakuakurkhfdbwx \
  VAPID_PUBLIC_KEY='...' VAPID_PRIVATE_KEY='...' \
  VAPID_SUBJECT='mailto:...' PUSH_SEND_SECRET='...'
```

## Step 5 — Deploy the sender function

The code is already in the repo at
`supabase/functions/send-push/index.ts`. Deploy it with the Supabase
CLI (Hari logs in with his own Supabase account):

```bash
supabase functions deploy send-push \
  --project-ref pvoyrdakuakurkhfdbwx --no-verify-jwt
```

`--no-verify-jwt` is required because the caller is a database
webhook, not a logged-in user. The function itself rejects any
request without the correct `x-push-secret` header, and fails
closed if `PUSH_SEND_SECRET` is not set.

## Step 6 — Fire it on every new booking (Database Webhook)

Supabase Dashboard → Database → Webhooks → Create a new webhook:

- Table: `public.bookings`, Events: **Insert** only
- Type: HTTP Request, Method: **POST**
- URL: `https://pvoyrdakuakurkhfdbwx.supabase.co/functions/v1/send-push`
- HTTP header: `x-push-secret` = the secret from step 4
- Payload: leave the default (it contains `record`, the new booking)

How the recipient is worked out: the booking row only has
`studio_id`, so the function looks up `studios.owner_id` for that
studio and pushes to that partner's subscriptions. It composes
"New booking — Mudizo Partner" with the customer name, date and
time (never the customer mobile). It skips walk-ins (the partner
created those), non-confirmed bookings, and demo studios whose
`owner_id` is still null.

Do this in the dashboard, not with a SQL trigger in the repo: a
`pg_net` trigger would need the `x-push-secret` value written into
SQL, and secrets must not live in the repo.

## Step 7 — Test before trusting it

1. On the partner phone, open the partner app, log in, allow
   notifications, and confirm a row appears in
   `push_subscriptions` for that user (Table Editor).
2. Send a manual test (replace the secret and user id; the user id
   is the partner's `profiles.id`):

   ```bash
   curl -X POST \
     https://pvoyrdakuakurkhfdbwx.supabase.co/functions/v1/send-push \
     -H 'Content-Type: application/json' \
     -H 'x-push-secret: <PUSH_SEND_SECRET>' \
     -d '{"user_ids":["<partner profile uuid>"],
          "title":"Mudizo Partner","body":"Push test",
          "url":"/partner/","tag":"test"}'
   ```

   Expect `{"sent":1,...}` and a lock-screen notification. Tapping
   it must open/focus the partner app.
3. Make a real test booking for that studio and confirm the partner
   phone buzzes with the app closed. Only then call push live.

Dead subscriptions (browser uninstalled, permission revoked) return
404/410 from the push service; the function deletes those rows
automatically.

## Device reality

- **Android Chrome / installed PWA:** works once the above is done
  and the user grants notification permission.
- **iPhone/iPad:** Web Push works only on iOS 16.4+ **and** only
  when Mudizo is installed to the Home Screen (Share → Add to Home
  Screen) and opened from there. In a normal Safari tab there is no
  push — this is an Apple restriction, not a Mudizo bug.
- Permission must be granted per device/browser; a partner with two
  phones gets one subscription row per phone, and both buzz.
- Delivery is best-effort by the browser push services: usually
  seconds, but a phone that is offline gets it when it reconnects
  (the function sets a 12-hour TTL, after which the alert is
  dropped as stale).
