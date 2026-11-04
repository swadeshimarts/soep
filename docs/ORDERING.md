# Ordering flow

Guests order from the menu page, the restaurant's team handles it on the order desk, the guest tracks it live and pays.
It is **off for every restaurant** until the owner switches it on (dashboard → Orders & staff), so existing menus are untouched.

## The flow

| # | Who | What | Status after |
|---|-----|------|--------------|
| 1 | Customer | Opens the menu (QR), browses | |
| 2 | Customer | Adds / removes dishes ("+ Add", − / +) | |
| 3 | Customer | "Proceed to check out": reviews the bill, enters name, mobile and table, submits | `placed` |
| 4 | Manager | Sees the bill on the order desk (a beep and an alert) | |
| 5 | Manager | Edits items if needed, then "Confirm & send to kitchen" (the kitchen ticket, KOT). Can still edit while it is cooking: the kitchen sees an "Updated" list | `confirmed` |
| 6 | Kitchen in-charge | Sees the KOT, cooks, taps "Food Ready" | `ready` |
| 7 | Customer | The page shows "Your food is ready!" (banner, sound, vibration, optional notification) | |
| 8 | Table supplier | Takes the food, taps "Delivered to table" | `served` |
| 9 | Customer | Adds a tip (any amount) and pays online (Razorpay) or asks to pay at the counter; the manager records counter payments | `paid` |

A guest can cancel until step 5; the manager can reject or cancel until the food is ready. Nothing else goes backwards.

## Who can see and do what

* **Customer**: only their own order, proved by a token returned when they place it (kept on their phone). Name and mobile are remembered for next time.
* **Manager** (and the owner, via "Open the order desk"): everything, including customer name, mobile and money. Confirms, edits, rejects, takes counter payments.
* **Kitchen in-charge**: confirmed orders only, items and notes, no customer details and no prices. "Food Ready".
* **Table supplier**: ready orders only: table, items. "Delivered to table".

Staff logins are created by the owner (Orders & staff → Your team) and sign in on the normal login page; they land on `/staff`.

## Realtime and the problems it solves

Live updates use Server-Sent Events (`/api/v1/staff/stream`, `/api/v1/public/orders/{id}/stream`): plain HTTP, no extra service.
Each staff role is sent only the fields it may see, and the kitchen / table supplier are never sent an order that is not theirs yet.

| Problem | How it is handled |
|---|---|
| Two people press the same button | Every status change is one atomic database update that only succeeds from the expected status. One wins; the other gets `409` with the order as it is now |
| Two managers edit the same order | Edits carry the order `version`; a stale edit is refused with the current order (no silent overwrite) |
| Guest double-taps Submit / retries on a bad network | Idempotency key per cart: one order, same token returned. Order numbers never skip |
| Phone locks, tab sleeps, Wi-Fi drops | The page reloads the current order on every (re)connect, when the tab becomes visible, and every 20-30 s as a safety net |
| Customer closes the page right after paying | Razorpay webhook records the payment (signature checked, amount must match) |
| Tip changed after the payment started | The old Razorpay order is discarded and a new one is created |
| Wrong prices / totals sent by a browser | The server recomputes everything from the menu; item names and prices are copied into the order, so later menu edits do not change it |
| Idle connection cut by a proxy | A heartbeat every 20 s; `X-Accel-Buffering: no` so nginx does not hold events back |

Limits to know: delivery is "at most once" (a missed event is fixed by the reload above, not replayed); the live hub is in the memory of one Node process, which is how the server runs today (several instances would need a shared channel, for example MongoDB change streams); the "food ready" message reaches a guest who left the page only through the browser's Notification permission (an SMS / WhatsApp message would need a provider).

## Online payments (Razorpay)

The owner adds their own Razorpay keys (Orders & staff → Online payments); they are stored encrypted and never shown again.
In the Razorpay dashboard add the webhook URL shown on that page with events `payment.captured` and `order.paid`, using the same webhook secret.
Without keys, guests use "Pay at the counter". Table QR codes (`/m/<slug>?table=5`) fill in the table number.
