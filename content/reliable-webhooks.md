# Designing webhooks that survive retries

Webhooks look trivial: POST a JSON body to a URL. In production they are a
distributed system with an unreliable participant, and the failure modes are
boring and expensive. A receiver is down for ninety seconds, a response is slow,
a deploy restarts the worker — and the event that mattered is gone.

The fix is not a bigger timeout. It is treating delivery as a durable state
machine.

## The failure modes nobody tests

- The target returns `500` for a request it actually processed.
- The target times out after applying the change.
- The relay crashes after sending but before recording success.
- Two workers pick up the same event and send it twice.
- A payload is accepted, then silently dropped because the queue had no retry.

Every one of these is a duplicate-delivery problem, a lost-delivery problem, or
both. The design has to assume the network is adversarial and the receiver is
buggy.

## Make delivery idempotent

A relay cannot promise exactly-once delivery over HTTP. The receiver can always
process a request and fail before responding. The honest contract is
**at-least-once** delivery plus a stable idempotency key.

Assign every event a stable id at ingest time and send it on every attempt:

```
X-Webhook-Id: 7b07f49d-568a-4338-9cbc-9ec2bd9db808
X-Webhook-Attempt: 2
```

The receiver stores the id and ignores a repeat. Retries and manual replays reuse
the same id, so a duplicate is detectable even days later. This is the same shape
Stripe and GitHub use, and it is the only contract that survives a crash between
"processed" and "responded".

## Sign every payload

An unsigned webhook is an open endpoint: anyone who learns the URL can post
anything. Sign the payload with a shared secret.

The signature must cover a timestamp as well as the body, otherwise a captured
request is valid forever:

```text
signature = HMAC-SHA256(secret, timestamp + "." + rawBody)
```

Send both values:

```
X-Webhook-Timestamp: 1796839790
X-Webhook-Signature: sha256=0e6a4648...
```

The receiver recomputes the HMAC over the raw bytes it received — not a
re-serialised object, whose key order may differ — and compares in constant time.
Reject timestamps older than a few minutes to bound replay attacks.

## Back off, then dead-letter

Retrying immediately turns a brief outage into a self-inflicted denial of
service. Use exponential backoff with a cap: 2s, 4s, 8s, 16s, up to five
minutes. Add jitter if many events share a schedule.

After a bounded number of attempts, stop. Move the event to a **dead-letter**
state instead of dropping it. A dead letter is an operational artifact: someone
can inspect the last error, fix the target, and replay the event.

## Replay is a product feature

Replay is not an admin convenience bolted on later; it is the recovery path for
the dead-letter queue. It should reset the run state, preserve the attempt
history, and keep the same `X-Webhook-Id`. Attempt numbering should continue
across replays so the timeline is not rewritten.

## What to measure

- Delivery success rate by endpoint, not just globally.
- Time to first successful delivery (p50/p95).
- Retry depth: how many events need more than one attempt.
- Dead-letter count and age — an old dead letter is an unread alert.
- Signature verification failures at the receiver.

None of these require a broker. They require that every attempt is recorded as a
row and that the state machine is visible.
