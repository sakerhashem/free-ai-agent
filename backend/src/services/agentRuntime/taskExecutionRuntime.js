const LANGGRAPH_FLAG = "ENABLE_LANGGRAPH_TASK_RUNTIME";

function isLangGraphRuntimeEnabled(env = process.env) {
    return env[LANGGRAPH_FLAG] === "true";
}

function createTaskExecutionRuntime({
    executeTask,
    env = process.env,
    loadLangGraph = () => import("@langchain/langgraph")
} = {}) {
    if (typeof executeTask !== "function") {
        throw new TypeError("Task execution runtime requires an executeTask function.");
    }

    if (!isLangGraphRuntimeEnabled(env)) {
        return {
            kind: "legacy",
            execute: executeTask
        };
    }

    let graphPromise;

    async function getGraph() {
        if (!graphPromise) {
            graphPromise = Promise.resolve().then(async () => {
                let langGraph;
                try {
                    langGraph = await loadLangGraph();
                } catch (error) {
                    const unavailable = new Error(
                        "LangGraph task runtime is enabled but @langchain/langgraph is not installed or could not be loaded."
                    );
                    unavailable.cause = error;
                    throw unavailable;
                }

                const { Annotation, StateGraph, START, END } = langGraph || {};
                if (
                    typeof Annotation?.Root !== "function" ||
                    typeof StateGraph !== "function" ||
                    typeof START !== "string" ||
                    typeof END !== "string"
                ) {
                    throw new TypeError("The installed LangGraph package does not expose the expected StateGraph API.");
                }

                const State = Annotation.Root({
                    taskId: Annotation(),
                    options: Annotation(),
                    execution: Annotation()
                });

                return new StateGraph(State)
                    .addNode("execute_existing_task", async state => ({
                        execution: await executeTask(state.taskId, state.options)
                    }))
                    .addEdge(START, "execute_existing_task")
                    .addEdge("execute_existing_task", END)
                    .compile();
            }).catch(error => {
                graphPromise = null;
                throw error;
            });
        }

        return graphPromise;
    }

    return {
        kind: "langgraph",
        async execute(taskId, options = {}) {
            if (typeof taskId !== "string" || !taskId.trim()) {
                throw new TypeError("LangGraph task execution requires a task id.");
            }

            const graph = await getGraph();
            const state = await graph.invoke({ taskId, options });
            if (!state || !Object.hasOwn(state, "execution")) {
                throw new Error("LangGraph task execution completed without an execution result.");
            }
            return state.execution;
        }
    };
}

module.exports = {
    LANGGRAPH_FLAG,
    isLangGraphRuntimeEnabled,
    createTaskExecutionRuntime
};
