const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const createTaskWorker = require("../../src/services/taskWorker");
const { SAFE_TOOLS } = require("../../src/services/taskTools");
const { isValidFinalReport, REPORT_FORMAT_V2 } = require("../../src/services/taskResultValidation");

const TEST_TASK_ID = process.env.ISOLATED_TASK_ID?.trim() || "";
const ENABLED = process.env.RUN_ISOLATED_TASK_WORKER_INTEGRATION === "1";
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const snapshotTasks = tasks => tasks
    .map(task => ({
        ...task,
        leaseExpiresAt: task.leaseExpiresAt?.toISOString() ?? null,
        nextRunAt: task.nextRunAt.toISOString(),
        updatedAt: task.updatedAt.toISOString()
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

test("isolated worker executes only the explicitly configured existing test task", {
    skip: !ENABLED,
    timeout: 360000
}, async () => {
    require("dotenv").config();
    const prisma = require("../../src/database/prismaClient");
    const workerId = `isolated-integration-${randomUUID()}`;
    let worker;

    try {
        const connectivity = await prisma.$queryRaw`SELECT 1 AS reachable`;
        assert.equal(Number(connectivity[0].reachable), 1, "PostgreSQL must be reachable");

        assert.ok(TEST_TASK_ID, "set ISOLATED_TASK_ID to the exact task id created for this integration run");
        const initial = await prisma.agentTask.findUnique({
            where: { id: TEST_TASK_ID },
            include: { steps: { orderBy: { stepNumber: "asc" } } }
        });
        assert.ok(initial, "the explicitly named integration task must exist");
        assert.equal(initial.autoRun, true, "integration task must be explicitly opted into automatic execution");
        assert.ok(initial.steps.length > 0, "integration task must have persisted steps");
        assert.ok(initial.steps.some(step => step.toolName === "web_search"), "prototype task must include live web research");
        assert.ok(process.env.TAVILY_API_KEY?.trim(), "TAVILY_API_KEY must be configured before starting the isolated worker");
        assert.ok(Buffer.byteLength(process.env.TASK_REPORT_HMAC_SECRET || "", "utf8") >= 32, "TASK_REPORT_HMAC_SECRET must contain at least 32 bytes before starting the isolated worker");
        assert.ok(
            initial.steps.every(step => Object.hasOwn(SAFE_TOOLS, step.toolName)),
            "every step must use the existing safe tool allowlist"
        );

        const othersBefore = await prisma.agentTask.findMany({
            where: { id: { not: TEST_TASK_ID } },
            select: {
                id: true,
                status: true,
                attempts: true,
                workerId: true,
                leaseExpiresAt: true,
                progress: true,
                nextRunAt: true,
                updatedAt: true
            }
        });
        const activeOtherTasks = othersBefore.filter(task =>
            ["planning", "running"].includes(task.status) &&
            task.workerId && task.leaseExpiresAt && task.leaseExpiresAt > new Date()
        );
        assert.equal(activeOtherTasks.length, 0, "no other live task lease may be active during this integration test");

        if (initial.status === "completed") {
            assert.equal(initial.progress, 100);
            assert.ok(initial.steps.every(step => step.status === "completed" && step.output !== null));
            assert.equal(initial.result?.format, REPORT_FORMAT_V2);
            assert.equal(isValidFinalReport(initial.result, initial.steps, initial), true, "existing completed task must contain a valid signed evidence report");
            assert.ok(initial.result.claimEvidenceSnapshot.sources.length > 0, "final report must retain retrieved source evidence");
            const apiResponse = await fetch(`http://127.0.0.1:${process.env.PORT || 5000}/api/tasks/${TEST_TASK_ID}`);
            assert.equal(apiResponse.status, 200);
            const apiBody = await apiResponse.json();
            assert.equal(apiBody.task?.status, "completed");
            assert.equal(apiBody.task?.integrity?.valid, true, "task API must confirm report integrity");
            assert.equal(apiBody.task?.result?.format, REPORT_FORMAT_V2);
            const othersAfter = await prisma.agentTask.findMany({
                where: { id: { not: TEST_TASK_ID } },
                select: {
                    id: true,
                    status: true,
                    attempts: true,
                    workerId: true,
                    leaseExpiresAt: true,
                    progress: true,
                    nextRunAt: true,
                    updatedAt: true
                }
            });
            assert.deepEqual(snapshotTasks(othersAfter), snapshotTasks(othersBefore));
            return;
        }

        const isReportRetry = initial.status === "execution_failed" &&
            initial.steps.every(step => step.status === "completed" && step.output !== null);
        assert.ok(
            initial.status === "planned" || isReportRetry,
            "integration task must be planned or awaiting a report-generation retry"
        );
        assert.ok(
            isReportRetry
                ? initial.steps.every(step => step.status === "completed" && step.output !== null)
                : initial.steps.every(step => step.status === "pending"),
            "planned tasks must have pending steps; report retries must retain completed step outputs"
        );

        worker = createTaskWorker({
            prismaClient: prisma,
            workerId,
            taskIdFilter: TEST_TASK_ID,
            config: {
                pollingIntervalMs: 250,
                concurrency: 1,
                leaseDurationMs: 6000,
                shutdownTimeoutMs: 30000,
                retryBackoffBaseMs: 500,
                retryBackoffMaxMs: 300000,
                candidateBatchSize: 10
            }
        });
        assert.equal(worker.getState().taskIdFilter, TEST_TASK_ID);
        worker.start();

        const deadline = Date.now() + 300000;
        let current = initial;
        let observedLeaseOwner = false;
        while (Date.now() < deadline) {
            current = await prisma.agentTask.findUnique({
                where: { id: TEST_TASK_ID },
                include: { steps: { orderBy: { stepNumber: "asc" } } }
            });
            if (current?.workerId === workerId && current.leaseExpiresAt instanceof Date) {
                observedLeaseOwner = true;
            }
            if (["completed", "failed", "cancelled", "awaiting_approval"].includes(current?.status)) break;
            await wait(150);
        }

        // The last database snapshot may still show "running" while a provider call
        // is finishing. Drain the isolated worker, then read the durable task state
        // again before asserting completion or report integrity.
        const shutdown = await worker.stop({ timeoutMs: 30000 });
        worker = null;
        assert.equal(shutdown.timedOut, false, "isolated worker must drain before final task assertions");
        current = await prisma.agentTask.findUnique({
            where: { id: TEST_TASK_ID },
            include: { steps: { orderBy: { stepNumber: "asc" } } }
        });

        assert.equal(current?.status, "completed", `worker should complete the test task after draining; actual status: ${current?.status}`);
        assert.equal(observedLeaseOwner, true, "workerId and lease should be persisted while the task is active");
        assert.equal(current.progress, 100);
        assert.ok(current.attempts > 0);
        assert.equal(current.workerId, null, "completed task should release worker ownership");
        assert.equal(current.leaseExpiresAt, null, "completed task should release its lease");
        assert.ok(current.startedAt instanceof Date);
        assert.ok(current.completedAt instanceof Date);
        assert.ok(current.steps.every(step => step.status === "completed"));
        assert.ok(current.steps.every(step => Object.hasOwn(SAFE_TOOLS, step.toolName)));
        assert.ok(current.steps.every(step => step.output !== null && step.attempts > 0));
        assert.ok(current.steps.every(step => step.startedAt instanceof Date && step.completedAt instanceof Date));
        assert.equal(current.result?.format, REPORT_FORMAT_V2, "worker must persist the versioned final research report");
        assert.equal(isValidFinalReport(current.result, current.steps, current), true, "persisted final report must pass HMAC and evidence-integrity validation");
        assert.ok(current.result.claimEvidenceSnapshot.sources.length > 0, "final report must retain retrieved source evidence");
        assert.ok(current.result.claimEvidenceSnapshot.claimEvidenceHmac, "final report must include its integrity signature");
        assert.deepEqual(
            current.steps.map(step => step.stepNumber),
            initial.steps.map(step => step.stepNumber),
            "worker must preserve the existing ordered plan"
        );

        const apiResponse = await fetch(`http://127.0.0.1:${process.env.PORT || 5000}/api/tasks/${TEST_TASK_ID}`);
        assert.equal(apiResponse.status, 200, "task detail API should return the completed task");
        const apiBody = await apiResponse.json();
        assert.equal(apiBody.success, true);
        assert.equal(apiBody.task.id, TEST_TASK_ID);
        assert.equal(apiBody.task.status, current.status);
        assert.equal(apiBody.task.progress, current.progress);
        assert.equal(apiBody.task.integrity?.valid, true, "task detail API must expose a valid integrity result");
        assert.equal(apiBody.task.result?.format, REPORT_FORMAT_V2);
        assert.equal(isValidFinalReport(apiBody.task.result, current.steps, current), true, "API response must contain the same valid signed report");
        assert.deepEqual(
            apiBody.task.steps.map(step => ({ stepNumber: step.stepNumber, status: step.status, attempts: step.attempts })),
            current.steps.map(step => ({ stepNumber: step.stepNumber, status: step.status, attempts: step.attempts }))
        );

        const othersAfter = await prisma.agentTask.findMany({
            where: { id: { not: TEST_TASK_ID } },
            select: {
                id: true,
                status: true,
                attempts: true,
                workerId: true,
                leaseExpiresAt: true,
                progress: true,
                nextRunAt: true,
                updatedAt: true
            }
        });
        assert.deepEqual(snapshotTasks(othersAfter), snapshotTasks(othersBefore), "no other task may be changed by the isolated worker");
    } finally {
        if (worker) await worker.stop({ timeoutMs: 30000 });
        await prisma.$disconnect();
    }
});
