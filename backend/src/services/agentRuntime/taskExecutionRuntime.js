const LANGGRAPH_FLAG = "ENABLE_LANGGRAPH_TASK_RUNTIME";

function isLangGraphRuntimeEnabled(env = process.env) {
    return env[LANGGRAPH_FLAG] === "true";
}

function createTaskExecutionRuntime({
    executeTask,
    loadTask,
    validateTaskPlan,
    env = process.env,
    loadLangGraph = () => import("@langchain/langgraph")
} = {}) {
    if (typeof executeTask !== "function") {
        throw new TypeError("Task execution runtime requires an executeTask function.");
    }
    if (validateTaskPlan !== undefined && typeof validateTaskPlan !== "function") {
        throw new TypeError("Task execution runtime validateTaskPlan must be a function when provided.");
    }
    if (loadTask !== undefined && typeof loadTask !== "function") {
        throw new TypeError("Task execution runtime loadTask must be a function when provided.");
    }

    if (!isLangGraphRuntimeEnabled(env)) {
        // Keep the legacy executor as the default, but expose the same
        // lease-fenced lifecycle context used by the LangGraph step graph.
        // Long-running runtimes must not depend on LangGraph being enabled
        // to renew the task lease or observe cancellation.
        return {
            kind: "legacy",
            execute(taskId, options = {}) {
                const executeStepWithRuntime = stepContext => {
                    if (!stepContext || typeof stepContext !== "object" ||
                        typeof stepContext.executeStep !== "function") {
                        throw new TypeError("Legacy step runtime requires an executeStep callback.");
                    }
                    return stepContext.executeStep(
                        stepContext.task,
                        stepContext.step,
                        stepContext.workerId,
                        stepContext.leaseDurationMs,
                        {
                            renewLease: stepContext.renewLease,
                            isCancelled: stepContext.isCancelled
                        }
                    );
                };
                return executeTask(taskId, { ...options, executeStepWithRuntime });
            }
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

                // Report generation and final persistence are orchestrated as a
                // separate graph phase. The callback remains inside the task service,
                // which owns report validation, lease fencing and database writes.
                const FinalizationState = Annotation.Root({
                    finalizeTask: Annotation(),
                    finalizationResult: Annotation()
                });
                const finalizationGraph = new StateGraph(FinalizationState)
                    .addNode("finalize_persisted_task", async state => ({
                        finalizationResult: await state.finalizeTask()
                    }))
                    .addEdge(START, "finalize_persisted_task")
                    .addEdge("finalize_persisted_task", END)
                    .compile();

                // The task service retains ownership of the task lease and all
                // persistence/retry decisions. It delegates each actual tool step
                // through this compiled LangGraph subgraph while that lease is held.
                const StepState = Annotation.Root({
                    task: Annotation(),
                    step: Annotation(),
                    workerId: Annotation(),
                    leaseDurationMs: Annotation(),
                    executeStep: Annotation(),
                    renewLease: Annotation(),
                    isCancelled: Annotation(),
                    execution: Annotation()
                });
                const stepGraph = new StateGraph(StepState)
                    .addNode("execute_persisted_step", async state => ({
                        execution: await state.executeStep(
                            state.task,
                            state.step,
                            state.workerId,
                            state.leaseDurationMs,
                            { renewLease: state.renewLease, isCancelled: state.isCancelled }
                        )
                    }))
                    .addEdge(START, "execute_persisted_step")
                    .addEdge("execute_persisted_step", END)
                    .compile();

                // LangGraph now owns persisted-step selection and repetition. The
                // task service supplies lease-scoped callbacks and remains the
                // authority for every state transition and terminal decision.
                const StepLoopState = Annotation.Root({
                    selectNextStep: Annotation(),
                    executeSelectedStep: Annotation(),
                    stepExecutionResult: Annotation()
                });
                const stepLoopGraph = new StateGraph(StepLoopState)
                    .addNode("select_next_step", async state => ({
                        selectedStep: await state.selectNextStep()
                    }))
                    .addNode("execute_persisted_step", async state => ({
                        stepExecutionResult: await state.executeSelectedStep(state.selectedStep)
                    }))
                    .addEdge(START, "select_next_step")
                    .addConditionalEdges("select_next_step", state =>
                        state.selectedStep ? "execute_persisted_step" : END
                    )
                    .addConditionalEdges("execute_persisted_step", state =>
                        state.stepExecutionResult ? END : "select_next_step"
                    )
                    .compile();

                const State = Annotation.Root({
                    taskId: Annotation(),
                    options: Annotation(),
                    taskBefore: Annotation(),
                    planValidation: Annotation(),
                    selectedStep: Annotation(),
                    execution: Annotation(),
                    taskAfter: Annotation()
                });

                return new StateGraph(State)
                    .addNode("load_persisted_task", async state => ({
                        taskBefore: loadTask ? await loadTask(state.taskId) : null
                    }))
                    .addNode("validate_persisted_plan", async state => {
                        if (!validateTaskPlan || !state.taskBefore || state.taskBefore.status === "cancelled") {
                            return { planValidation: null };
                        }
                        return { planValidation: await validateTaskPlan(state.taskId) };
                    })
                    .addNode("execute_task_cycle", async state => {
                        if (loadTask && !state.taskBefore) {
                            return { execution: { kind: "not_found", task: null } };
                        }
                        if (state.taskBefore?.status === "cancelled") {
                            return { execution: { kind: "cancelled", task: state.taskBefore } };
                        }
                        const executeStepWithRuntime = stepContext => stepGraph.invoke(stepContext);
                        const orchestrateTaskSteps = loopContext => stepLoopGraph.invoke(loopContext)
                            .then(loopState => loopState.stepExecutionResult || null);
                        return {
                            execution: await executeTask(state.taskId, {
                                ...state.options,
                                executeStepWithRuntime,
                                orchestrateTaskSteps,
                                finalizeTaskWithRuntime: context => finalizationGraph.invoke(context)
                                    .then(finalizationState => finalizationState.finalizationResult)
                            })
                        };
                    })
                    .addNode("reconcile_persisted_task", async state => {
                        if (!loadTask || !state.execution || state.execution.kind === "not_found") {
                            return { taskAfter: state.taskBefore };
                        }
                        const taskAfter = await loadTask(state.taskId);
                        const execution = taskAfter && Object.hasOwn(state.execution, "task")
                            ? { ...state.execution, task: taskAfter }
                            : state.execution;
                        return { taskAfter, execution };
                    })
                    .addEdge(START, "load_persisted_task")
                    .addEdge("load_persisted_task", "validate_persisted_plan")
                    .addEdge("validate_persisted_plan", "execute_task_cycle")
                    .addEdge("execute_task_cycle", "reconcile_persisted_task")
                    .addEdge("reconcile_persisted_task", END)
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
