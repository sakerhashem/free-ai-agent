const test = require("node:test");
const assert = require("node:assert/strict");
const {
    TaskLeaseHeartbeatError,
    createTaskLeaseHeartbeat
} = require("../../src/services/agentRuntime/taskLeaseHeartbeat");

function fakeTimers() {
    const timers = [];
    return {
        timers,
        setTimeoutImpl(fn, delay) {
            const timer = { fn, delay, cleared: false };
            timers.push(timer);
            return timer;
        },
        clearTimeoutImpl(timer) {
            timer.cleared = true;
        }
    };
}

test("task lease heartbeat renews immediately and keeps renewing until stopped", async () => {
    const clock = fakeTimers();
    let renewals = 0;
    const heartbeat = createTaskLeaseHeartbeat({
        renewLease: async () => {
            renewals += 1;
            return { owned: true };
        },
        intervalMs: 5000,
        ...clock
    });

    await heartbeat.start();
    assert.equal(renewals, 1);
    assert.equal(clock.timers.length, 1);
    assert.equal(clock.timers[0].delay, 5000);

    await clock.timers[0].fn();
    assert.equal(renewals, 2);
    assert.equal(clock.timers.length, 2);

    await heartbeat.stop();
    assert.equal(clock.timers[1].cleared, true);
    assert.equal(heartbeat.signal.aborted, false);
});

test("task lease heartbeat aborts and reports lease loss when ownership is rejected", async () => {
    const clock = fakeTimers();
    const observed = [];
    const heartbeat = createTaskLeaseHeartbeat({
        renewLease: async () => ({ owned: false }),
        onLeaseLost: error => observed.push(error.code),
        ...clock
    });

    await assert.rejects(heartbeat.start(), error =>
        error instanceof TaskLeaseHeartbeatError && error.code === "TASK_LEASE_LOST");
    assert.equal(heartbeat.lost, true);
    assert.equal(heartbeat.signal.aborted, true);
    assert.deepEqual(observed, ["TASK_LEASE_LOST"]);
    assert.equal(clock.timers.length, 0);
    await assert.rejects(async () => heartbeat.assertOwned(), error => error.code === "TASK_LEASE_LOST");
});

test("task lease heartbeat converts renewal errors into a fenced lease-loss signal", async () => {
    const heartbeat = createTaskLeaseHeartbeat({
        renewLease: async () => { throw new Error("database detail"); }
    });

    await assert.rejects(heartbeat.start(), error =>
        error.code === "TASK_LEASE_LOST" && error.message.includes("no longer owned"));
    assert.equal(heartbeat.signal.aborted, true);
});

test("task lease heartbeat stop waits for an in-flight renewal", async () => {
    const clock = fakeTimers();
    let renewals = 0;
    let finishRenewal;
    let settled = false;
    const heartbeat = createTaskLeaseHeartbeat({
        renewLease: () => {
            renewals += 1;
            if (renewals === 1) return true;
            return new Promise(resolve => { finishRenewal = resolve; });
        },
        ...clock
    });

    await heartbeat.start();
    const ticking = clock.timers[0].fn();
    await new Promise(resolve => setImmediate(resolve));
    const stopping = heartbeat.stop().then(() => { settled = true; });
    assert.equal(settled, false);
    finishRenewal(true);
    await Promise.all([ticking, stopping]);
    assert.equal(settled, true);
});

test("task lease heartbeat validates its callback and bounded interval", () => {
    assert.throws(() => createTaskLeaseHeartbeat(), /renewal function is required/);
    assert.throws(() => createTaskLeaseHeartbeat({
        renewLease: async () => true,
        intervalMs: 100
    }), /between 1000 and 30000/);
});


test("task lease heartbeat does not hide a lost lease when stopping during an in-flight renewal", async () => {
    const clock = fakeTimers();
    let renewals = 0;
    let finishRenewal;
    const heartbeat = createTaskLeaseHeartbeat({
        renewLease: () => {
            renewals += 1;
            return renewals === 1
                ? true
                : new Promise(resolve => { finishRenewal = resolve; });
        },
        ...clock
    });

    await heartbeat.start();
    const ticking = clock.timers[0].fn();
    await new Promise(resolve => setImmediate(resolve));
    const stopping = heartbeat.stop();
    finishRenewal(false);
    await ticking;
    await assert.rejects(stopping, error => error.code === "TASK_LEASE_LOST");
    assert.equal(heartbeat.lost, true);
    assert.equal(heartbeat.signal.aborted, true);
});
