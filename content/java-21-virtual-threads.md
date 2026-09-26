# Virtual threads in Java 21: where they actually help

Java 21 made virtual threads a standard feature. The pitch is simple: write
blocking code, get the scalability of asynchronous code. The reality is more
specific, and the places where virtual threads *do not* help matter as much as
the places where they do.

## The problem with platform threads

A platform thread is a thin wrapper over an operating-system thread. They are
expensive: roughly a megabyte of stack and a scheduler slot. A server with a
fixed pool of 200 threads can serve 200 concurrent blocking requests. The 201st
waits, even if all 200 are idle on a database call.

Asynchronous code works around this by never blocking a thread: callbacks,
`CompletableFuture`, reactive streams. It scales, but it is harder to read, stack
traces lose their context, and every library in the call path has to cooperate.

## What changes

A virtual thread is scheduled by the JVM, not the OS. Blocking on I/O unmounts it
from its carrier thread, freeing the carrier for other work. You can have
hundreds of thousands of them. The programming model stays blocking:

```java
try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
    var futures = requests.stream()
        .map(request -> executor.submit(() -> callDownstream(request)))
        .toList();
    for (var future : futures) {
        results.add(future.get());
    }
}
```

No reactive operators, no callback pyramid. The code reads like the synchronous
version because it is.

## Where virtual threads shine

- **I/O-bound request handlers** — REST calls, JDBC queries, file reads.
- **Fan-out aggregation** — calling five services in parallel and joining.
- **Per-request concurrency** — one virtual thread per request instead of a
  shared pool with a queue.
- **Migrating blocking libraries** — you keep the library and remove the pool
  sizing anxiety.

## Where they do not help

- **CPU-bound work.** A virtual thread does not create CPU. A fixed pool sized to
  the core count is still the right tool.
- **Synchronized blocks that pin the carrier.** Before Java 24, blocking inside a
  `synchronized` block can pin the virtual thread to its carrier. Prefer
  `ReentrantLock` in hot paths.
- **Native calls that block.** The JVM cannot unmount a thread stuck in native
  code.
- **Unbounded downstream concurrency.** Virtual threads make it easy to open
  10,000 database connections. The database is still the bottleneck; use a
  semaphore or a connection pool limit.

## Migrating an executor safely

Start with one service and one code path. Replace
`Executors.newFixedThreadPool(n)` with `newVirtualThreadPerTaskExecutor()`. Keep
timeouts, keep bulkheads, and add a semaphore around any downstream dependency
with a hard concurrency limit.

Measure before and after: throughput, p95 latency, carrier-thread utilisation,
and downstream error rate. A migration that improves throughput but saturates
the database has moved the problem, not solved it.

## Measuring the change

A useful benchmark holds the downstream latency constant and increases
concurrency. On platform threads, throughput plateaus at the pool size. On
virtual threads, it should keep climbing until a real bottleneck appears — the
database pool, the network, or the CPU. If it plateaus early, find the pinned
carrier or the exhausted connection pool; the thread model is rarely the cause.
