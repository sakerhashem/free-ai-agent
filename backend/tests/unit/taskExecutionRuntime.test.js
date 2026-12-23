const test = require("node:test");
const assert = require("node:assert/strict");
const {
    LANGGRAPH_FLAG,
    isLangGraphRuntimeEnabled,
    createTaskExecutionRuntime
} = require("../../src/services/agentRuntime/taskExecutionRuntime");

function createFakeLangGraph() {
    const calls = { nodes: [], edges: [], conditionalEdges: [], compiles: 0, invocations: 0 };
    const Annotation = Object.assign(
        () => ({ channel: "state" }),
        { Root: schema => ({ schema }) }
    );

    class StateGraph {
        constructor(state) {
            this.state = state;
            this.nodes = new Map();
            this.edges = [];
            this.conditionalEdges = [];
        }
        addNode(name, handler) {
            this.nodes.set(name, handler);
            calls.nodes.push(name);
            return this;
        }
        addEdge(from, to) {
            this.edges.push([from, to]);
            calls.edges.push([from, to]);
            return this;
        }
        addConditionalEdges(from, route) {
            this.conditionalEdges.push([from, route]);
            calls.conditionalEdges.push(from);
            return this;
        }
        compile() {
            calls.compiles += 1;
            return {
                invoke: async initialState => {
                    calls.invocations += 1;
                    let state = { ...initialState };
                    let next = this.edges.find(([from]) => from === "__start__")?.[1];
                    while (next && next !== "__end__") {
                        const update = await this.nodes.get(next)(state);
                        state = { ...state, ...update };
                        const directEdge = this.edges.find(([from]) => from === next);
                        const conditionalEdge = this.conditionalEdges.find(([from]) => from === next);
                        next = directEdge
                            ? directEdge[1]
                            : conditionalEdge
                                ? conditionalEdge[1](state)
                                : undefined;
                    }
                    return state;
                }
            };
        }
    }

    return { module: { Annotation, StateGraph, START: "__start__", END: "__end__" }, calls };
}

test("legacy task runtime remains the default when the feature flag is absent", async () => {
    const expected = { kind: "completed" };
    const executeTask = async (taskId, options) => ({ taskId, options, ...expected });
    const runtime = createTaskExecutionRuntime({ executeTask, env: {} });

    assert.equal(runtime.kind, "legacy");
    assert.equal(await runtime.execute("task-1", { workerId: "worker-1" }).then(result => result.kind), "completed");
});

test("legacy runtime forwards lease renewal and cancellation callbacks to persisted-step execution", async () => {
    const calls = [];
    const renewLease = async () => true;
    const isCancelled = async () => false;
    const runtime = createTaskExecutionRuntime({
        executeTask: async (taskId, options) => {
            const result = await options.executeStepWithRuntime({
                task: { id: taskId },
                step: { id: "step-legacy", stepNumber: 1 },
                workerId: "worker-legacy",
                leaseDurationMs: 120000,
                renewLease,
                isCancelled,
                executeStep: async (...args) => {
                    calls.push(args);
                    return { kind: "completed" };
                }
            });
            return result;
        },
        env: {}
    });

    assert.equal(runtime.kind, "legacy");
    const result = await runtime.execute("legacy-task");
    assert.equal(result.kind, "completed");
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].id, "legacy-task");
    assert.equal(calls[0][1].id, "step-legacy");
    assert.equal(calls[0][2], "worker-legacy");
    assert.equal(calls[0][3], 120000);
    assert.equal(calls[0][4].renewLease, renewLease);
    assert.equal(calls[0][4].isCancelled, isCancelled);
});

test("only the explicit true feature flag enables LangGraph", () => {
    assert.equal(isLangGraphRuntimeEnabled({}), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "false" }), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "TRUE" }), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "true" }), true);
});

test("LangGraph lifecycle graph loads, executes, reconciles and reuses one compiled graph", async () => {
    const fake = createFakeLangGraph();
    const executions = [];
    const snapshots = [
        { id: "task-1", status: "planned", steps: [] },
        { id: "task-1", status: "completed", steps: [{ id: "step-1", status: "completed" }] },
        { id: "task-2", status: "planned", steps: [] },
        { id: "task-2", status: "completed", steps: [{ id: "step-2", status: "completed" }] }
    ];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        loadTask: async taskId => snapshots.shift(),
        executeTask: async (taskId, options) => {
            executions.push({ taskId, options });
            return { kind: "completed", task: { id: taskId, status: "running" } };
        }
    });

    assert.equal(runtime.kind, "langgraph");
    const first = await runtime.execute("task-1", { workerId: "worker-1" });
    const second = await runtime.execute("task-2", { workerId: "worker-2" });
    assert.equal(first.task.status, "completed");
    assert.equal(second.task.status, "completed");
    assert.equal(fake.calls.compiles, 4);
    assert.equal(fake.calls.invocations, 2);
    assert.deepEqual(fake.calls.nodes, [
        "finalize_persisted_task",
        "execute_persisted_step",
        "select_next_step",
        "execute_persisted_step",
        "load_persisted_task",
        "validate_persisted_plan",
        "execute_task_cycle",
        "reconcile_persisted_task"
    ]);
    assert.deepEqual(fake.calls.conditionalEdges, ["select_next_step", "execute_persisted_step"]);
    assert.deepEqual(fake.calls.edges, [
        ["__start__", "finalize_persisted_task"],
        ["finalize_persisted_task", "__end__"],
        ["__start__", "execute_persisted_step"],
        ["execute_persisted_step", "__end__"],
        ["__start__", "select_next_step"],
        ["__start__", "load_persisted_task"],
        ["load_persisted_task", "validate_persisted_plan"],
        ["validate_persisted_plan", "execute_task_cycle"],
        ["execute_task_cycle", "reconcile_persisted_task"],
        ["reconcile_persisted_task", "__end__"]
    ]);
    assert.deepEqual(executions.map(({ taskId, options }) => ({
        taskId,
        workerId: options.workerId,
        hasStepRuntime: typeof options.executeStepWithRuntime === "function"
    })), [
        { taskId: "task-1", workerId: "worker-1", hasStepRuntime: true },
        { taskId: "task-2", workerId: "worker-2", hasStepRuntime: true }
    ]);
});

test("LangGraph finalization node delegates to the lease-owning task service", async () => {
    const fake = createFakeLangGraph();
    const calls = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        executeTask: async (taskId, options) => {
            const result = await options.finalizeTaskWithRuntime({
                finalizeTask: async () => {
                    calls.push("finalize");
                    return { kind: "completed", taskId };
                }
            });
            return result;
        }
    });

    assert.deepEqual(await runtime.execute("finalize-task"), {
        kind: "completed",
        taskId: "finalize-task"
    });
    assert.deepEqual(calls, ["finalize"]);
    assert.ok(fake.calls.nodes.includes("finalize_persisted_task"));
    assert.ok(fake.calls.edges.some(edge => edge[0] === "__start__" && edge[1] === "finalize_persisted_task"));
});

test("LangGraph step subgraph delegates one persisted step to the lease-fenced executor", async () => {
    const fake = createFakeLangGraph();
    const calls = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        executeTask: async (taskId, options) => {
            const result = await options.executeStepWithRuntime({
                task: { id: taskId },
                step: { id: "step-1", stepNumber: 1 },
                workerId: "worker-1",
                leaseDurationMs: 120000,
                renewLease: async () => true,
                isCancelled: async () => false,
                executeStep: async (...args) => {
                    calls.push(args);
                    return { kind: "completed" };
                }
            });
            return { kind: result.execution.kind };
        }
    });

    assert.deepEqual(await runtime.execute("task-step"), { kind: "completed" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].id, "task-step");
    assert.equal(calls[0][1].id, "step-1");
    assert.equal(calls[0][2], "worker-1");
    assert.equal(calls[0][3], 120000);
    assert.equal(await calls[0][4].renewLease(), true);
    assert.equal(await calls[0][4].isCancelled(), false);
    assert.ok(fake.calls.nodes.includes("execute_persisted_step"));
});

test("LangGraph owns persisted-step selection and repeats until every step is complete", async () => {
    const fake = createFakeLangGraph();
    const remaining = [
        { id: "step-1", stepNumber: 1 },
        { id: "step-2", stepNumber: 2 },
        { id: "step-3", stepNumber: 3 }
    ];
    const executed = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        executeTask: async (taskId, options) => {
            const result = await options.orchestrateTaskSteps({
                selectNextStep: async () => remaining[0] || null,
                executeSelectedStep: async step => {
                    executed.push(step.id);
                    remaining.shift();
                    return null;
                }
            });
            return { kind: result ? result.kind : "all_steps_completed", taskId };
        }
    });

    assert.deepEqual(await runtime.execute("loop-task"), {
        kind: "all_steps_completed",
        taskId: "loop-task"
    });
    assert.deepEqual(executed, ["step-1", "step-2", "step-3"]);
    assert.ok(fake.calls.conditionalEdges.includes("select_next_step"));
    assert.ok(fake.calls.conditionalEdges.includes("execute_persisted_step"));
});

test("LangGraph stops its persisted-step loop when the guarded service returns a terminal result", async () => {
    const fake = createFakeLangGraph();
    const executed = [];
    const terminal = { kind: "rate_limited", retryAt: "later" };
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        executeTask: async (taskId, options) => {
            const result = await options.orchestrateTaskSteps({
                selectNextStep: async () => ({ id: "step-1", stepNumber: 1 }),
                executeSelectedStep: async step => {
                    executed.push(step.id);
                    return terminal;
                }
            });
            return result;
        }
    });

    assert.deepEqual(await runtime.execute("paused-task"), terminal);
    assert.deepEqual(executed, ["step-1"]);
});

test("LangGraph validates the persisted plan before entering the guarded execution cycle", async () => {
    const fake = createFakeLangGraph();
    const calls = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        loadTask: async taskId => ({ id: taskId, status: "planned", steps: [] }),
        validateTaskPlan: async taskId => {
            calls.push(taskId);
            return { kind: "valid", valid: true };
        },
        executeTask: async taskId => ({ kind: "completed", task: { id: taskId, status: "completed" } })
    });

    const result = await runtime.execute("validated-task");
    assert.equal(result.kind, "completed");
    assert.deepEqual(calls, ["validated-task"]);
});

test("LangGraph lifecycle graph returns not_found without invoking executor", async () => {
    const fake = createFakeLangGraph();
    let executions = 0;
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        loadTask: async () => null,
        executeTask: async () => {
            executions += 1;
            return { kind: "completed" };
        }
    });

    assert.deepEqual(await runtime.execute("missing-task"), { kind: "not_found", task: null });
    assert.equal(executions, 0);
});

test("LangGraph lifecycle graph returns cancelled without invoking executor", async () => {
    const fake = createFakeLangGraph();
    let executions = 0;
    const cancelledTask = { id: "task-cancelled", status: "cancelled" };
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        loadTask: async () => cancelledTask,
        executeTask: async () => {
            executions += 1;
            return { kind: "completed" };
        }
    });

    assert.deepEqual(await runtime.execute("task-cancelled"), {
        kind: "cancelled",
        task: cancelledTask
    });
    assert.equal(executions, 0);
});

test("real installed LangGraph package compiles and invokes the lifecycle graph", async () => {
    const loaded = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadTask: async taskId => {
            loaded.push(taskId);
            return { id: taskId, status: loaded.length === 1 ? "planned" : "completed", steps: [] };
        },
        executeTask: async (taskId, options) => ({
            kind: "completed",
            task: { id: taskId, status: "running" },
            options
        })
    });

    assert.equal(runtime.kind, "langgraph");
    const result = await runtime.execute("real-package-task", {
        workerId: "real-package-worker",
        leaseDurationMs: 120000
    });
    assert.equal(result.kind, "completed");
    assert.equal(result.task.status, "completed");
    assert.deepEqual(loaded, ["real-package-task", "real-package-task"]);
});

test("LangGraph runtime rejects invalid task ids before invoking the graph", async () => {
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => createFakeLangGraph().module,
        executeTask: async () => ({ kind: "completed" })
    });
    await assert.rejects(() => runtime.execute(" "), /requires a task id/);
});

test("LangGraph runtime reports a missing package clearly and allows a later retry", async () => {
    let loads = 0;
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => {
            loads += 1;
            if (loads === 1) throw new Error("module not found");
            return createFakeLangGraph().module;
        },
        executeTask: async () => ({ kind: "completed" })
    });

    await assert.rejects(() => runtime.execute("task-1"), /not installed or could not be loaded/);
    assert.deepEqual(await runtime.execute("task-1"), { kind: "completed" });
    assert.equal(loads, 2);
});
