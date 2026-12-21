const test = require("node:test");
const assert = require("node:assert/strict");
const {
    LANGGRAPH_FLAG,
    isLangGraphRuntimeEnabled,
    createTaskExecutionRuntime
} = require("../../src/services/agentRuntime/taskExecutionRuntime");

function createFakeLangGraph() {
    const calls = { nodes: [], edges: [], compiles: 0, invocations: 0 };
    const Annotation = Object.assign(
        () => ({ channel: "state" }),
        { Root: schema => ({ schema }) }
    );

    class StateGraph {
        constructor(state) {
            this.state = state;
            this.nodes = new Map();
        }
        addNode(name, handler) {
            this.nodes.set(name, handler);
            calls.nodes.push(name);
            return this;
        }
        addEdge(from, to) {
            calls.edges.push([from, to]);
            return this;
        }
        compile() {
            calls.compiles += 1;
            return {
                invoke: async state => {
                    calls.invocations += 1;
                    return this.nodes.get("execute_existing_task")(state);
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

test("only the explicit true feature flag enables LangGraph", () => {
    assert.equal(isLangGraphRuntimeEnabled({}), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "false" }), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "TRUE" }), false);
    assert.equal(isLangGraphRuntimeEnabled({ [LANGGRAPH_FLAG]: "true" }), true);
});

test("LangGraph runtime delegates execution through one compiled graph and reuses it", async () => {
    const fake = createFakeLangGraph();
    const executions = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        loadLangGraph: async () => fake.module,
        executeTask: async (taskId, options) => {
            executions.push({ taskId, options });
            return { kind: "completed", taskId };
        }
    });

    assert.equal(runtime.kind, "langgraph");
    assert.deepEqual(await runtime.execute("task-1", { workerId: "worker-1" }), {
        kind: "completed",
        taskId: "task-1"
    });
    assert.deepEqual(await runtime.execute("task-2", { workerId: "worker-2" }), {
        kind: "completed",
        taskId: "task-2"
    });
    assert.equal(fake.calls.compiles, 1);
    assert.equal(fake.calls.invocations, 2);
    assert.deepEqual(fake.calls.nodes, ["execute_existing_task"]);
    assert.deepEqual(fake.calls.edges, [["__start__", "execute_existing_task"], ["execute_existing_task", "__end__"]]);
    assert.deepEqual(executions, [
        { taskId: "task-1", options: { workerId: "worker-1" } },
        { taskId: "task-2", options: { workerId: "worker-2" } }
    ]);
});


test("real installed LangGraph package compiles and invokes the feature-flagged runtime", async () => {
    const executions = [];
    const runtime = createTaskExecutionRuntime({
        env: { [LANGGRAPH_FLAG]: "true" },
        executeTask: async (taskId, options) => {
            executions.push({ taskId, options });
            return { kind: "completed", taskId };
        }
    });

    assert.equal(runtime.kind, "langgraph");
    assert.deepEqual(await runtime.execute("real-package-task", {
        workerId: "real-package-worker",
        leaseDurationMs: 120000
    }), {
        kind: "completed",
        taskId: "real-package-task"
    });
    assert.deepEqual(executions, [{
        taskId: "real-package-task",
        options: {
            workerId: "real-package-worker",
            leaseDurationMs: 120000
        }
    }]);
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
