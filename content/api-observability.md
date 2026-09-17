# Observability for APIs: answer three questions

Observability is not a dashboard count. It is the ability to answer questions
about a running system without shipping new code. For an API, three questions
cover most incidents.

## The three questions

1. **Is the service healthy?** — success rate, latency, saturation.
2. **Where is the problem?** — which dependency, which endpoint, which tenant.
3. **What changed?** — deploy, config, traffic shift, data.

If your telemetry cannot answer these in minutes, more dashboards will not help.
Start with the questions and work backwards to the signals.

## SLIs and error budgets

A service-level indicator is a ratio of good events to valid events. Choose a few:

- Availability: non-5xx responses / all responses.
- Latency: requests under 300 ms / all requests.
- Correctness: responses matching a contract check / sampled responses.

Turn the SLI into an objective (SLO) and derive an error budget: if the SLO is
99.9% over 30 days, the budget is about 43 minutes of full outage. The budget
turns reliability into a finite resource. When it is exhausted, feature work
pauses and reliability work starts. That is a policy decision, not a dashboard.

## Structured logs

Logs should be events, not prose. Emit one JSON object per request with stable
keys:

```json
{
  "level": "info",
  "request_id": "01J...",
  "route": "POST /orders",
  "status": 201,
  "duration_ms": 42,
  "tenant": "acme",
  "trace_id": "4bf92f3577b34da6"
}
```

Rules that pay off:

- One log line per request, plus lines for exceptional branches.
- Never log secrets, tokens, or full request bodies.
- Include the trace id so logs and traces join.
- Use a request id generated at the edge and propagated downstream.

## Traces across service boundaries

A trace is a tree of spans. Each span records an operation, its duration, and its
parent. Instrument the inbound request, every outbound call, and the database
query. Propagate the trace context in a header (`traceparent` in W3C format) so a
downstream service continues the same trace.

The payoff is the waterfall: when a request takes 900 ms, the trace shows whether
the time is in your code, a downstream call, or a slow query. Without it, teams
argue about whose service is slow.

Sample deliberately. Keep 100% of errors and a small percentage of successes.
Tail-based sampling at the collector is worth the complexity once volume is high.

## Dashboards that answer "is it me?"

A useful dashboard has three rows:

1. **Golden signals** — traffic, errors, latency, saturation, per route.
2. **Dependencies** — the same signals for each downstream service and database.
3. **Change markers** — deploys, feature flags, config changes.

The change markers are the most underrated. Most incidents are self-inflicted,
and the fastest diagnosis is often "we deployed twenty minutes ago".

## Alerts that page a human

Page on symptoms, not causes:

- error budget burn rate above a threshold;
- p95 latency above the SLO for five minutes;
- queue depth or dead-letter growth beyond a bound.

Do not page on CPU, disk, or a single 500. Those are causes and noise. A page
should mean a user is affected and a human must act now. Everything else is a
ticket or a dashboard.

The test of an observability setup is simple: during the next incident, can you
answer the three questions before someone suggests restarting the service?
