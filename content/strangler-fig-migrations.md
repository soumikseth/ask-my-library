# Strangler-fig migrations without a big-bang rewrite

A monolith is not a mistake. It is the accumulated success of a system that grew
faster than its boundaries. The mistake is the rewrite: eighteen months, a
parallel team, a launch date, and a business that cannot wait. Most big-bang
rewrites fail not because the new system is bad, but because the old system keeps
changing while the new one is being built.

The strangler-fig pattern replaces a system incrementally. New code grows around
the old, requests are routed to whichever implementation is ready, and the
monolith shrinks one capability at a time.

## Why big-bang rewrites fail

- The old system does not freeze. Every bug fix and feature lands twice.
- The new system is judged on parity, not improvement, for a year.
- The cutover is a single irreversible event with no rehearsal.
- The team loses the domain knowledge embedded in the old code.

Incremental migration trades a dramatic launch for a series of boring, reversible
steps. Boring is the point.

## Find the seams

Use event storming or a domain interview to identify bounded contexts: scheduling,
billing, notifications, identity. A good seam has its own data, its own rate of
change, and a small surface area to the rest of the system.

Do not start with the most entangled context. Start with one that is valuable
enough to prove the pattern and isolated enough to cut over safely.

## Route at the edge

Put a router in front of both systems. The router decides, per request or per
capability, whether traffic goes to the monolith or the new service. It can be an
API gateway, a reverse proxy, or a feature flag in the application.

```text
client -> gateway -> /scheduling/*  -> new service
                  -> /*             -> monolith
```

Routing at the edge keeps the decision in one place and makes rollback a config
change rather than a deploy.

## Anti-corruption layers

During the transition, callers should not know which implementation they are
talking to. An anti-corruption layer translates between the legacy model and the
new domain model:

- Legacy DTOs in, clean domain objects out.
- Legacy quirks contained in one adapter, not spread through new code.
- A stable contract at the boundary, even while both sides change.

Without this layer, the new service inherits the monolith's model and you have
paid for a rewrite without getting a new design.

## Sequence the cutover

1. Mirror reads. Send a copy of traffic to the new service and compare responses.
2. Shift a small percentage of writes behind a flag.
3. Move one capability at a time, starting with the lowest-risk caller.
4. Keep the monolith's endpoint alive behind the router until every caller has
   moved.
5. Delete the old path only after the new one has run clean for a full business
   cycle.

## Rollback is part of the design

Every step must be reversible within minutes. That means:

- The old code path stays deployed until the new one is proven.
- Data written by the new service is readable by the old one, or the cutover is
  read-only.
- The router can flip back without a data migration.

A migration where rollback requires a database restore is not incremental.

## When the monolith is gone

The last step is deletion: remove the old routes, the old tables, and the
anti-corruption layer. Deletion is what makes the migration real. A strangler
that never deletes the host has just added a second system to maintain.
