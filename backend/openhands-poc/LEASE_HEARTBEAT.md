# Task lease heartbeat helper

`createTaskLeaseHeartbeat` is a dependency-injected helper for long-running external work such as a future OpenHands conversation adapter.

- It renews ownership immediately before work starts, then on a bounded interval (default 20 seconds; allowed range 1–30 seconds).
- The injected `renewLease` callback must return `true` or an object with `owned: true`. Any other result or thrown error permanently marks the heartbeat as lost.
- Lease loss aborts the exposed `AbortSignal`, invokes the optional notification callback, and makes `assertOwned()` throw `TASK_LEASE_LOST`.
- Callers must pass the signal to cancellable upstream operations and call `assertOwned()` before persisting results. The helper does not itself cancel arbitrary promises or write task state.
- Always call and await `stop()` in a `finally` block. It clears the scheduled renewal and waits for an in-flight renewal to settle.

This helper is not wired into the task worker and does not enable OpenHands execution. A future adapter must provide a lease-fenced renewal callback using the existing task ID and worker ID, and must still fence all result persistence against the current lease.
