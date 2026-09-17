# A database table is a perfectly good queue

The instinct when you need a queue is to reach for Kafka, RabbitMQ, or SQS. Those
are excellent tools. But if you already run PostgreSQL and your throughput is
measured in hundreds or thousands of jobs per second — not millions — a table is
a queue with better operational properties than you expect.

## Start with the constraint

A queue has four jobs: store work durably, hand it to exactly one worker, retry
failures, and stop after a bound. A table can do all four with a status column, a
timestamp, and a transaction.

The database you already have gives you atomic writes, backups, point-in-time
recovery, and one place to query the state. The broker gives you throughput and
partitioning. Pick the property you actually need.

## The claim query

The naive worker does `SELECT` then `UPDATE`. Two workers can select the same row
and both send it. `SELECT ... FOR UPDATE SKIP LOCKED` fixes the race in
PostgreSQL: a second worker skips rows that are already locked instead of
blocking.

```sql
UPDATE event
SET status = 'DELIVERING', claimed_by = $1, claimed_at = now()
WHERE id = (
  SELECT id FROM event
  WHERE status IN ('PENDING', 'RETRYING')
    AND next_attempt_at <= now()
  ORDER BY next_attempt_at
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING id;
```

An optimistic alternative is a compare-and-set update with a `WHERE status = ...`
guard. It is portable across databases and safe under concurrency: a lost race
returns zero rows and the worker moves on.

## Visibility timeouts

A worker that dies mid-delivery leaves the row stuck in `DELIVERING` forever.
Record `claimed_at` and have a reaper move stale rows back to `RETRYING` after a
timeout longer than the delivery timeout:

```sql
UPDATE event
SET status = 'RETRYING', claimed_by = NULL, claimed_at = NULL
WHERE status = 'DELIVERING' AND claimed_at < now() - interval '2 minutes';
```

This is the same idea as a visibility timeout in SQS. Without it, every crash
costs you a permanently stuck event.

## Retries and dead letters

Store `attempt_count`, `max_attempts`, `next_attempt_at`, and `last_error` on the
row. On failure, compute the next attempt with exponential backoff. When the
count reaches the limit, set status to `DEAD` and stop. The dead-letter queue is
just a query:

```sql
SELECT * FROM event WHERE status = 'DEAD' ORDER BY received_at DESC;
```

Replay resets the run and schedules the row immediately, preserving the attempt
history.

## Scaling out

Polling adds latency (the poll interval) and load (one query per interval per
worker). For a handful of workers this is negligible. As you add workers, add an
index on `(status, next_attempt_at)` and claim in batches. `SKIP LOCKED` keeps
workers from blocking each other.

If the database becomes the bottleneck, the table is still valuable: keep it as
the source of truth and publish an outbox row to a broker. You get the broker's
throughput without losing the transactional write.

## When a broker earns its keep

Move to Kafka or RabbitMQ when you need:

- sustained throughput beyond what one database can absorb;
- fan-out to many independent consumers;
- long retention and replay of the whole stream, not per-event retries;
- cross-team contracts around topics and schemas.

Until then, a table is one fewer system to operate, one fewer failure mode, and
one fewer place for state to disagree with itself.

## Operational notes

- Index the due query; it runs constantly.
- Keep payloads out of the hot index — store large bodies separately if needed.
- Monitor queue depth and the age of the oldest pending row.
- Alert on dead-letter growth, not just error rate.
- Vacuum and archive delivered rows on a schedule.
