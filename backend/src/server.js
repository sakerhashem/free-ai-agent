
// Import packages
const askGemini = require("./providers/gemini");
const getGeminiModels = require("./providers/geminiModels");
const askGroq = require("./providers/groq");
const getGroqModels = require("./providers/groqModels");
const askOpenRouter = require("./providers/openrouter");
const getOpenRouterModels = require("./providers/openrouterModels");
const askNvidia = require("./providers/nvidia");
const getNvidiaModels = require("./providers/nvidiaModels");
const getAllModels = require("./services/modelDiscovery");
const filterFreeModels = require("./services/freeModelFilter");
const checkModelHealth = require("./services/modelHealthCheck");
const selectBestModel = require("./services/selectBestModel");
const getModelStatistics = require("./services/modelStatistics");
const askAgent = require("./services/aiAgent");
const startModelScheduler = require("./services/modelScheduler");
const createEmbeddedTaskWorker = require("./services/embeddedTaskWorker");
const express = require("express");
const getModelHistory = require("./services/modelHistory");
const getModelStats = require("./services/modelStats");
const { getAvailableModels, refreshAvailableModels } = require("./services/modelCache");
const getFreeModelsWithStatus = require("./services/modelList");
const getBenchmarkHistory = require("./services/benchmarkHistory");
const getAggregatedBenchmarks = require("./services/benchmarkAggregation");
const getBenchmarkRanking = require("./services/benchmarkRanking");
const runBenchmarks = require("./services/benchmarkRunner");
const { logger } = require("./services/logger");
const { createSecurityMiddleware } = require("./middleware/security");
const { createAgentTask, getAgentTasks, getAgentTask, cancelAgentTask, retryAgentTask, updateAgentTask, approveAgentTask, requireAgentTaskStepApproval, approveAgentTaskStep, deleteAgentTask, annotateTaskIntegrity } = require("./services/agentTaskService");
const planAgentTask = require("./services/taskPlanner");
const executeAgentTask = require("./services/taskExecutionService");
const { addTaskAttachment } = require("./services/taskAttachmentService");
const { addProjectDocuments } = require("./services/projectTaskDocumentService");
const { createProject, listProjects, getProject, updateProject, deleteProject, addProjectMemory, deleteProjectMemory } = require("./services/projectService");
const { addProjectDocument, getProjectDocument, deleteProjectDocument } = require("./services/projectDocumentService");
const { createProjectAccessMiddleware, createProjectSessionToken, PROJECT_SESSION_COOKIE, PROJECT_SESSION_TTL_MS } = require("./middleware/projectAccess");
const prisma = require("./database/prismaClient");
const { getTaskWorkerStatus } = require("./services/workerHeartbeatService");
const { getWorkerReadiness } = require("./services/workerReadinessService");
const { getOpenHandsRuntimeStatus } = require("./services/agentRuntime/openHandsRuntimeStatus");

require("dotenv").config();

// Create Express application
const app = express();

// Trust the Render reverse proxy
app.set("trust proxy", 1);

// Security middleware configuration
const {
    securityHeaders,
    corsMiddleware,
    apiLimiter,
    aiLimiter,
    operationLimiter,
    jsonBodyParser
} = createSecurityMiddleware();

// Middleware
app.use(securityHeaders);
app.use(corsMiddleware);
app.use("/api", apiLimiter);
app.use(jsonBodyParser);

const {
    requireProjectAccess,
    requireProjectTaskAccess,
    requireProjectTasksAccess,
    requireProjectAccessForTaskCreation,
    requireProjectAccessForTaskUpdate
} = createProjectAccessMiddleware({
    getTask: getAgentTask,
    hasProjectTasks: async () => Boolean(await prisma.agentTask.findFirst({
        where: { projectId: { not: null } },
        select: { id: true }
    }))
});

// Request logging
app.use((req, res, next) => {
    const startTime = Date.now();

    res.on("finish", () => {
        logger.info("HTTP request completed", {
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            durationMs: Date.now() - startTime
        });
    });

    next();
});

// Test route
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Free AI Agent API is running!"
    });
});

// Health check route
app.get("/api/worker/status", async (req, res) => {
    try {
        const status = await getTaskWorkerStatus({ prismaClient: prisma });
        return res.json({ success: true, worker: status });
    } catch (error) {
        logger.error("Failed to fetch task worker status", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(503).json({ success: false, message: "Worker status is temporarily unavailable." });
    }
});

app.get("/api/worker/readiness", async (req, res) => {
    try {
        const readiness = await getWorkerReadiness({ prismaClient: prisma });
        return res.status(readiness.ready ? 200 : 503).json({ success: readiness.ready, readiness });
    } catch (error) {
        logger.error("Failed to inspect worker readiness", {
            errorName: typeof error?.name === "string" ? error.name : "Error"
        });
        return res.status(503).json({
            success: false,
            message: "Worker readiness is temporarily unavailable."
        });
    }
});

// OpenHands remains hard-disabled until the isolated Docker proof of concept is complete.
app.get("/api/openhands/status", (req, res) => {
    res.json({ success: true, openHands: getOpenHandsRuntimeStatus() });
});

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        status: "healthy",
        agent: "Free AI Agent",
        timestamp: new Date().toISOString()
    });
});

// Start server
const PORT = process.env.PORT || 5000;

// Gemini route handler
app.post("/api/ai/gemini", aiLimiter, async (req, res) => {
    try {
        const { prompt } = req.body;

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                success: false,
                message: "Prompt is required"
            });
        }

        const answer = await askGemini(prompt);

        res.json({
            success: true,
            provider: "Gemini",
            answer
        });

    } catch (error) {
        logger.error("Gemini error", { error });

        res.status(500).json({
            success: false,
            message: "Gemini request failed"
        });
    }
});

app.get("/api/models/gemini", async (req, res) => {
    try {
        const models = await getGeminiModels();

        res.json({
            success: true,
            provider: "Gemini",
            total: models.length,
            models: models
        });

    } catch (error) {
        logger.error("Gemini models error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve Gemini models"
        });
    }
});

// groq route handler
app.post("/api/ai/groq", aiLimiter, async (req, res) => {
    try {
        const { prompt } = req.body;

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                success: false,
                message: "Prompt is required"
            });
        }

        const answer = await askGroq(prompt);

        res.json({
            success: true,
            provider: "Groq",
            answer
        });

    } catch (error) {
        logger.error("Groq error", { error });

        res.status(500).json({
            success: false,
            message: "Groq request failed"
        });
    }
});

app.get("/api/models/groq", async (req, res) => {
    try {
        const models = await getGroqModels();

        res.json({
            success: true,
            provider: "Groq",
            total: models.length,
            models: models
        });

    } catch (error) {
        logger.error("Groq models error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve Groq models"
        });
    }
});

// openrouter route handler
app.post("/api/ai/openrouter", aiLimiter, async (req, res) => {
    try {
        const { prompt } = req.body;

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                success: false,
                message: "Prompt is required"
            });
        }

        const answer = await askOpenRouter(prompt);

        res.json({
            success: true,
            provider: "OpenRouter",
            answer
        });

    } catch (error) {
        logger.error("OpenRouter error", { error });

        res.status(500).json({
            success: false,
            message: "OpenRouter request failed"
        });
    }
});

app.get("/api/models/openrouter", async (req, res) => {
    try {
        const models = await getOpenRouterModels();

        res.json({
            success: true,
            provider: "OpenRouter",
            total: models.length,
            models: models
        });

    } catch (error) {
        logger.error("OpenRouter models error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve OpenRouter models"
        });
    }
});

// nvidia route handler
app.post("/api/ai/nvidia", aiLimiter, async (req, res) => {
    try {
        const { prompt } = req.body;

        if (!prompt || !prompt.trim()) {
            return res.status(400).json({
                success: false,
                message: "Prompt is required"
            });
        }

        const answer = await askNvidia(prompt);

        res.json({
            success: true,
            provider: "NVIDIA",
            answer
        });

    } catch (error) {
        logger.error("NVIDIA error", { error });

        res.status(500).json({
            success: false,
            message: "NVIDIA request failed"
        });
    }
});

app.get("/api/models/nvidia", async (req, res) => {
    try {
        const models = await getNvidiaModels();

        res.json({
            success: true,
            provider: "NVIDIA",
            total: models.length,
            models: models
        });

    } catch (error) {
        logger.error("NVIDIA models error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve NVIDIA models"
        });
    }
});

app.get("/api/models", async (req, res) => {
    try {
        const models = await getAllModels();

        const providers = [...new Set(
            models.map(model => model.provider)
        )];

        res.json({
            success: true,
            total: models.length,
            providers: providers,
            models: models
        });

    } catch (error) {
        logger.error("Model discovery error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve models"
        });
    }
});

app.get("/api/models/free", async (req, res) => {
    try {
        const models = await getFreeModelsWithStatus();

        const providers = [...new Set(
            models.map(model => model.provider)
        )];

        res.json({
            success: true,
            total: models.length,
            providers,
            models
        });

    } catch (error) {
        logger.error("Free models error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve free models"
        });
    }
});

app.post("/api/models/health", operationLimiter, async (req, res) => {
    try {
        const { modelId } = req.body;

        if (!modelId || !modelId.trim()) {
            return res.status(400).json({
                success: false,
                message: "Model ID is required"
            });
        }

        const result = await checkModelHealth(modelId);

        res.json({
            success: true,
            result: result
        });

    } catch (error) {
        logger.error("Health check error", { error });

        res.status(500).json({
            success: false,
            message: "Health check failed"
        });
    }
});

app.get("/api/models/check-free", operationLimiter, async (req, res) => {
    try {
        const results = await getAvailableModels();

        const availableModels = results.filter(
            model => model.available
        );

        res.json({
            success: true,
            total: results.length,
            available: availableModels.length,
            unavailable: results.length - availableModels.length,
            models: results
        });

    } catch (error) {
        logger.error("Free models check error", { error });

        res.status(500).json({
            success: false,
            message: "Could not check free models"
        });
    }
});

app.get("/api/models/best", async (req, res) => {
    try {
        const models = await getAvailableModels();

        const bestModel = selectBestModel(models);

        if (!bestModel) {
            return res.status(404).json({
                success: false,
                message: "No available free models found"
            });
        }

        res.json({
            success: true,
            message: "Best free model selected",
            model: bestModel
        });

    } catch (error) {
        logger.error("Best model selection error", { error });

        res.status(500).json({
            success: false,
            message: "Could not select best model"
        });
    }
});

app.post("/api/agent/ask", aiLimiter, async (req, res) => {
    try {
        const { messages } = req.body;

        const result = await askAgent(messages);

        res.json({
            success: true,
            provider: result.provider,
            model: result.model,
            answer: result.answer
        });

    } catch (error) {
        logger.error("AI Agent error", { error });

        const isValidationError = [
            "Conversation messages are required",
            "Conversation cannot contain more than 50 messages",
            "Invalid conversation messages"
        ].includes(error.message);

        if (isValidationError) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        res.status(500).json({
            success: false,
            message: "AI Agent request failed"
        });
    }
});



app.get("/api/models/statistics", async (req, res) => {
    try {
        const result = await getAllModels();

        const statistics = getModelStatistics(
            Array.isArray(result) ? result : result.models
        );

        res.json({
            success: true,
            statistics
        });
    } catch (error) {
        logger.error("Model statistics error", { error });

        res.status(500).json({
            success: false,
            message: "Could not retrieve model statistics"
        });
    }
});


app.get("/api/models/test-health", operationLimiter, async (req, res) => {
    try {
        const testModels = [
            {
                provider: "Gemini",
                id: "gemini-3.1-flash-lite"
            },
            {
                provider: "Groq",
                id: "openai/gpt-oss-20b"
            },
            {
                provider: "OpenRouter",
                id: "meta/muse-ember-1.1:free"
            },
            {
                provider: "NVIDIA",
                id: "nvidia/nemotron-3.5-bolt-e4b"
            }
        ];

        const results = [];

        for (const model of testModels) {
            const result = await checkModelHealth(model);
            results.push(result);
        }

        res.json({
            success: true,
            results
        });

    } catch (error) {
        logger.error("Health test error", { error });

        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

// Model controlehistorie ophalen
app.get("/api/models/history", async (req, res) => {
    try {
        const limit = Math.min(
            Math.max(parseInt(req.query.limit) || 50, 1),
            100
        );

        const history = await getModelHistory(limit);

        res.json({
            success: true,
            total: history.length,
            history
        });

    } catch (error) {
        logger.error("Failed to fetch model history", { error });

        res.status(500).json({
            success: false,
            message: "Failed to fetch model history"
        });
    }
});

// Modelstatistieken ophalen
app.get("/api/models/stats", async (req, res) => {
    try {
        const stats = await getModelStats();

        res.json({
            success: true,
            stats
        });

    } catch (error) {
        logger.error("Failed to fetch model stats", { error });

        res.status(500).json({
            success: false,
            message: "Failed to fetch model statistics"
        });
    }
});

// Manually start a benchmark run
app.post("/api/benchmarks/run", operationLimiter, async (req, res) => {
    try {
        const result = await runBenchmarks();

        if (!result) {
            return res.status(409).json({
                success: false,
                message: "A benchmark is already running."
            });
        }

        res.json({
            success: true,
            message: "Benchmark completed successfully.",
            benchmarkRun: result.benchmarkRun,
            totalResults: result.results.length,
            successfulResults: result.results.filter(
                item => item.success
            ).length
        });
    } catch (error) {
        logger.error("Manual benchmark failed", { error });

        res.status(500).json({
            success: false,
            message: "Benchmark execution failed."
        });
    }
});

// Benchmarkgeschiedenis ophalen
// Geaggregeerde benchmarktrends ophalen
app.get("/api/benchmarks/trends", async (req, res) => {
    try {
        const trends = await getAggregatedBenchmarks();

        const categories = ["coding", "reasoning", "general"];

        const rankings = await Promise.all(
            categories.map(category => getBenchmarkRanking(category, trends))
        );

        const rankingMap = new Map();

        rankings.flat().forEach(ranking => {
            rankingMap.set(
                `${ranking.provider}:${ranking.model}:${ranking.category}`,
                ranking
            );
        });

        const enrichedTrends = trends.map(trend => {
            const ranking = rankingMap.get(
                `${trend.provider}:${trend.model}:${trend.category}`
            );

            return {
                ...trend,
                reliabilityScore: ranking?.reliabilityScore ?? null,
                speedScore: ranking?.speedScore ?? null,
                trendScore: ranking?.trendScore ?? null,
                confidenceScore: ranking?.confidenceScore ?? null,
                overallScore: ranking?.overallScore ?? null
            };
        });

        res.json({
            success: true,
            total: enrichedTrends.length,
            trends: enrichedTrends
        });

    } catch (error) {
        logger.error("Failed to fetch benchmark trends", { error });

        res.status(500).json({
            success: false,
            message: "Failed to fetch benchmark trends"
        });
    }
});

app.get("/api/benchmarks/history", async (req, res) => {
    try {
        const limit = Math.min(
            Math.max(parseInt(req.query.limit) || 20, 1),
            100
        );

        const history = await getBenchmarkHistory(limit);

        res.json({
            success: true,
            total: history.length,
            history
        });

    } catch (error) {
        logger.error("Failed to fetch benchmark history", { error });

        res.status(500).json({
            success: false,
            message: "Failed to fetch benchmark history"
        });
    }
});


app.post("/api/models/refresh", operationLimiter, async (req, res) => {
    try {
        const models = await refreshAvailableModels();

        res.json({
            success: true,
            total: models.length,
            message: "Models refreshed successfully"
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            message: error.message
        });
    }
});

/* =========================================
   PROJECTS AND PERSISTENT CONTEXT API
========================================= */

// Exchange the one-time project key for a short-lived HttpOnly browser session.
app.post("/api/projects/session", operationLimiter, (req, res) => {
    const configured = process.env.PROJECT_MEMORY_ACCESS_TOKEN;
    const supplied = typeof req.body?.token === "string" ? req.body.token : "";
    if (typeof configured !== "string" || configured.trim() !== configured || Buffer.byteLength(configured, "utf8") < 32) {
        return res.status(503).json({ success: false, code: "PROJECT_ACCESS_NOT_CONFIGURED", message: "Project access is not configured on this server." });
    }
    const { timingSafeEqual } = require("node:crypto");
    const expected = Buffer.from(configured, "utf8");
    const actual = Buffer.from(supplied, "utf8");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        return res.status(401).json({ success: false, code: "PROJECT_ACCESS_REQUIRED", message: "The project access token is incorrect." });
    }
    res.cookie(PROJECT_SESSION_COOKIE, createProjectSessionToken(configured), {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/api",
        maxAge: PROJECT_SESSION_TTL_MS
    });
    return res.json({ success: true, expiresInSeconds: PROJECT_SESSION_TTL_MS / 1000 });
});

app.get("/api/projects/session", requireProjectAccess, (req, res) => res.json({ success: true, authenticated: true }));

app.delete("/api/projects/session", (req, res) => {
    res.clearCookie(PROJECT_SESSION_COOKIE, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/api"
    });
    return res.json({ success: true });
});

// Create a reusable project workspace.
app.post("/api/projects", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const project = await createProject(req.body || {});
        return res.status(201).json({ success: true, project });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to create project", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to create project." });
    }
});

app.get("/api/projects", requireProjectAccess, async (req, res) => {
    try {
        const projects = await listProjects({ limit: req.query.limit });
        return res.json({ success: true, total: projects.length, projects });
    } catch (error) {
        logger.error("Failed to list projects", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to fetch projects." });
    }
});

app.get("/api/projects/:id", requireProjectAccess, async (req, res) => {
    try {
        const project = await getProject(req.params.id);
        if (!project) return res.status(404).json({ success: false, message: "Project not found." });
        return res.json({ success: true, project });
    } catch (error) {
        logger.error("Failed to fetch project", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to fetch project." });
    }
});

app.post("/api/projects/:id/documents", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await addProjectDocument(req.params.id, req.body || {});
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project not found." });
        return res.status(201).json({ success: true, document: result.document });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to add project document", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to add project document." });
    }
});

app.get("/api/projects/:id/documents/:documentId", requireProjectAccess, async (req, res) => {
    try {
        const document = await getProjectDocument(req.params.id, req.params.documentId);
        if (!document) return res.status(404).json({ success: false, message: "Project document not found." });
        return res.json({ success: true, document });
    } catch (error) {
        logger.error("Failed to fetch project document", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to fetch project document." });
    }
});

app.delete("/api/projects/:id/documents/:documentId", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await deleteProjectDocument(req.params.id, req.params.documentId);
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project document not found." });
        return res.json({ success: true, message: "Project document deleted." });
    } catch (error) {
        logger.error("Failed to delete project document", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to delete project document." });
    }
});

app.patch("/api/projects/:id", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await updateProject(req.params.id, req.body || {});
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project not found." });
        return res.json({ success: true, project: result.project });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to update project", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to update project." });
    }
});

app.delete("/api/projects/:id", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await deleteProject(req.params.id);
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project not found." });
        return res.json({ success: true, message: "Project deleted. Linked tasks were detached." });
    } catch (error) {
        logger.error("Failed to delete project", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to delete project." });
    }
});

app.post("/api/projects/:id/memories", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await addProjectMemory(req.params.id, req.body || {});
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project not found." });
        return res.status(201).json({ success: true, memory: result.memory });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to save project memory", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to save project memory." });
    }
});

app.delete("/api/projects/:id/memories/:memoryId", operationLimiter, requireProjectAccess, async (req, res) => {
    try {
        const result = await deleteProjectMemory(req.params.id, req.params.memoryId);
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Project memory not found." });
        return res.json({ success: true, message: "Project memory deleted." });
    } catch (error) {
        logger.error("Failed to delete project memory", { errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to delete project memory." });
    }
});

/* =========================================
   AUTONOMOUS TASK API
========================================= */

// Create task
app.post("/api/tasks", operationLimiter, requireProjectAccessForTaskCreation, async (req, res) => {
    try {
        const task = await createAgentTask(req.body || {});

        res.status(201).json({
            success: true,
            message: "Task created successfully.",
            task
        });
    } catch (error) {
        if (error instanceof TypeError) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        logger.error("Failed to create agent task", { error });

        res.status(500).json({
            success: false,
            message: "Failed to create task."
        });
    }
});

// Explicitly approve a task that was configured to wait for human approval.
app.post("/api/tasks/:id/approve", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await approveAgentTask(req.params.id);
        const statusCode = result.kind === "not_found" ? 404
            : result.kind === "approved" || result.kind === "already_approved" ? 200
                : result.kind === "in_progress" ? 409 : 400;
        return res.status(statusCode).json({
            success: ["approved", "already_approved"].includes(result.kind),
            message: {
                approved: "Task approved. It is ready for manual execution or the opted-in cloud worker.",
                already_approved: "Task was already approved.",
                not_found: "Task not found.",
                not_required: "This task does not require approval.",
                not_awaiting_approval: "Task is not waiting for approval.",
                in_progress: "Task is currently owned by a worker and cannot be approved."
            }[result.kind] || "Task approval could not be applied.",
            task: result.task || null
        });
    } catch (error) {
        logger.error("Failed to approve agent task", { taskId: req.params.id, errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to approve task." });
    }
});

// Attach a small text-based document before planning starts.
app.post("/api/tasks/:id/attachments", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await addTaskAttachment(req.params.id, req.body || {});
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Task not found." });
        if (result.kind === "locked") return res.status(409).json({ success: false, message: "Attachments can only be added before task planning or execution.", task: result.task });
        return res.status(201).json({ success: true, message: "Attachment added successfully.", task: result.task, attachment: result.attachment });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to attach document to agent task", { taskId: req.params.id, errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to add attachment." });
    }
});

// Attach existing documents from the task's own project workspace.
app.post("/api/tasks/:id/project-documents", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await addProjectDocuments(req.params.id, req.body?.documentIds);
        if (result.kind === "not_found") return res.status(404).json({ success: false, message: "Task not found." });
        if (result.kind === "project_required") return res.status(400).json({ success: false, message: "The task must belong to a project before selecting its documents." });
        if (result.kind === "documents_not_found") return res.status(404).json({ success: false, message: "One or more selected documents do not belong to this task's project." });
        if (result.kind === "locked") return res.status(409).json({ success: false, message: "Project documents can only be attached before task planning or execution." });
        if (result.kind === "already_attached") return res.json({ success: true, message: "These project documents are already attached.", task: result.task, attachedCount: 0 });
        return res.status(201).json({ success: true, message: "Project documents attached.", task: result.task, attachedCount: result.attachedCount });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to attach project documents to task", { taskId: req.params.id, errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to attach project documents." });
    }
});

// Get all tasks
app.get("/api/tasks", requireProjectTasksAccess, async (req, res) => {
    try {
        const tasks = await getAgentTasks({
            limit: req.query.limit,
            status: req.query.status
        });

        res.json({
            success: true,
            total: tasks.length,
            tasks
        });
    } catch (error) {
        logger.error("Failed to fetch agent tasks", {
            operation: "GET /api/tasks",
            errorName: typeof error?.name === "string" ? error.name : "Error",
            errorCode: typeof error?.code === "string" ? error.code : undefined
        });

        res.status(500).json({
            success: false,
            message: "Failed to fetch tasks."
        });
    }
});

// Get task details and steps
app.get("/api/tasks/:id", requireProjectTaskAccess, async (req, res) => {
    try {
        const task = await getAgentTask(req.params.id);

        if (!task) {
            return res.status(404).json({
                success: false,
                message: "Task not found."
            });
        }

        if (task.integrity?.valid === false) {
            return res.status(409).json({
                success: false,
                code: "TASK_INTEGRITY_ERROR",
                message: task.integrity.error,
                task
            });
        }

        res.json({
            success: true,
            task
        });
    } catch (error) {
        logger.error("Failed to fetch agent task", { error });

        res.status(500).json({
            success: false,
            message: "Failed to fetch task."
        });
    }
});

// Generate and persist a task plan. Step execution is intentionally separate.
app.post("/api/tasks/:id/plan", aiLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const task = await getAgentTask(req.params.id);

        if (!task) {
            return res.status(404).json({
                success: false,
                message: "Task not found."
            });
        }

        const result = await planAgentTask(task);

        if (result.kind !== "planned") {
            return res.status(409).json({
                success: false,
                message: result.kind === "already_planned"
                    ? "Task already has a plan."
                    : "Task planning is already in progress.",
                task: annotateTaskIntegrity(result.task)
            });
        }

        return res.json({
            success: true,
            message: "Task plan created successfully.",
            task: annotateTaskIntegrity(result.task)
        });
    } catch (error) {
        logger.error("Failed to plan agent task", { taskId: req.params.id, error });

        return res.status(500).json({
            success: false,
            message: "Failed to create task plan."
        });
    }
});

// Execute a persisted plan using only the safe task tool allowlist.
app.post("/api/tasks/:id/execute", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await executeAgentTask(req.params.id, { enforceNextRunAt: true });
        const task = annotateTaskIntegrity(result.task);
        if (result.kind === "deferred") {
            return res.status(202).json({
                success: false,
                deferred: true,
                message: "Task retry is scheduled. No model request was made because its persisted cooldown has not expired.",
                retryAt: result.retryAt || task?.nextRunAt || null,
                task
            });
        }
        const responseKind = result.kind === "completed" && task?.integrity?.valid === false
            ? "integrity_error"
            : result.kind;
        const statusCode = responseKind === "not_found"
            ? 404
            : responseKind === "completed"
                ? 200
                : ["failed", "integrity_error"].includes(responseKind)
                    ? 422
                    : 409;

        return res.status(statusCode).json({
            success: responseKind === "completed",
            ...(responseKind === "integrity_error" ? { code: "TASK_INTEGRITY_ERROR" } : {}),
            message: {
                completed: "Task execution completed successfully.",
                failed: "Task execution failed.",
                integrity_error: task?.integrity?.error || result.error || "Stored task results are inconsistent.",
                cancelled: "Task was cancelled.",
                approval_required: "Approval is required before this step can run.",
                in_progress: "Task is already being executed.",
                not_found: "Task not found."
            }[responseKind] || "Task execution did not complete.",
            task,
            ...(result.error ? { error: result.error } : {}),
            ...(result.stepNumber ? { stepNumber: result.stepNumber } : {})
        });
    } catch (error) {
        if (error?.deferred === true) {
            const task = annotateTaskIntegrity(await getAgentTask(req.params.id));
            return res.status(202).json({
                success: false,
                deferred: true,
                message: "Temporary model-provider limit. The task and completed research are saved; execution is deferred until the provider retry time.",
                retryAt: task?.nextRunAt || error.retryAt || null,
                task
            });
        }

        logger.error("Failed to execute agent task", { taskId: req.params.id, error });
        return res.status(500).json({
            success: false,
            message: "Failed to execute task."
        });
    }
});

// Cancel task
app.patch("/api/tasks/:id/cancel", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await cancelAgentTask(req.params.id);

        if (result.kind === "not_found") {
            return res.status(404).json({
                success: false,
                message: "Task not found."
            });
        }

        if (result.kind === "already_finished") {
            return res.status(409).json({
                success: false,
                message: `Task is already ${result.task.status}.`
            });
        }

        if (result.kind === "in_progress") {
            return res.status(409).json({
                success: false,
                message: "Task status changed while cancellation was being applied.",
                task: result.task
            });
        }

        res.json({
            success: true,
            message: "Task cancelled successfully.",
            task: result.task
        });
    } catch (error) {
        logger.error("Failed to cancel agent task", { error });

        res.status(500).json({
            success: false,
            message: "Failed to cancel task."
        });
    }
});

// Retry a failed or execution_failed task.
app.post("/api/tasks/:id/retry", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await retryAgentTask(req.params.id);

        if (result.kind === "not_found") {
            return res.status(404).json({ success: false, message: "Task not found." });
        }

        if (result.kind === "not_retryable") {
            return res.status(409).json({
                success: false,
                message: `Task cannot be retried (status: ${result.task.status}).`
            });
        }

        if (result.kind === "in_progress") {
            return res.status(409).json({
                success: false,
                message: "Task is currently being executed and cannot be retried.",
                task: result.task
            });
        }

        const retryAt = result.task?.nextRunAt || null;
        const retryIsDeferred = retryAt && new Date(retryAt).getTime() > Date.now();
        return res.status(retryIsDeferred ? 202 : 200).json({
            success: true,
            deferred: Boolean(retryIsDeferred),
            message: retryIsDeferred
                ? "Task reset for retry, but its existing provider cooldown is preserved. It is not executable before retryAt."
                : "Task reset for retry and is now eligible for execution. An active worker is required for automatic execution.",
            retryAt,
            task: result.task
        });
    } catch (error) {
        logger.error("Failed to retry agent task", { taskId: req.params.id, error });
        res.status(500).json({ success: false, message: "Failed to retry task." });
    }
});

// Set a human-approval gate on an individual plan step.
app.post("/api/tasks/:id/steps/:stepNumber/require-approval", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await requireAgentTaskStepApproval(req.params.id, Number(req.params.stepNumber));
        const statusCode = result.kind === "not_found" || result.kind === "step_not_found" ? 404
            : ["in_progress", "not_editable", "step_not_editable"].includes(result.kind) ? 409 : 200;
        return res.status(statusCode).json({
            success: ["required", "already_required"].includes(result.kind),
            message: {
                required: "This step now requires your approval before it can run.",
                already_required: "This step already requires approval.",
                not_found: "Task not found.",
                step_not_found: "Plan step not found.",
                in_progress: "The task is currently running and cannot be changed.",
                not_editable: "This task is not in an editable planning state.",
                step_not_editable: "This step can no longer be changed."
            }[result.kind] || "Step approval requirement could not be applied.",
            task: result.task || null
        });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to require step approval", { taskId: req.params.id, errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to require step approval." });
    }
});

// Approve one plan step; execution remains subject to task-level approval and auto-run settings.
app.post("/api/tasks/:id/steps/:stepNumber/approve", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await approveAgentTaskStep(req.params.id, Number(req.params.stepNumber));
        const statusCode = result.kind === "not_found" || result.kind === "step_not_found" ? 404
            : ["in_progress", "step_not_awaiting_approval"].includes(result.kind) ? 409 : 200;
        return res.status(statusCode).json({
            success: ["approved", "already_approved"].includes(result.kind),
            message: {
                approved: "Step approved. The task may continue when all required approvals are complete.",
                already_approved: "Step was already approved.",
                not_found: "Task not found.",
                step_not_found: "Plan step not found.",
                not_required: "This step does not require approval.",
                in_progress: "The task is currently running and cannot be changed.",
                step_not_awaiting_approval: "This step is not waiting for approval."
            }[result.kind] || "Step approval could not be applied.",
            task: result.task || null
        });
    } catch (error) {
        if (error instanceof TypeError) return res.status(400).json({ success: false, message: error.message });
        logger.error("Failed to approve task step", { taskId: req.params.id, errorName: typeof error?.name === "string" ? error.name : "Error" });
        return res.status(500).json({ success: false, message: "Failed to approve step." });
    }
});

// Update task (title, description, priority).
app.patch("/api/tasks/:id", operationLimiter, requireProjectTaskAccess, requireProjectAccessForTaskUpdate, async (req, res) => {
    try {
        const { title, description, priority, projectId, autoRun, requiresApproval } = req.body || {};
        const result = await updateAgentTask(req.params.id, { title, description, priority, ...(Object.prototype.hasOwnProperty.call(req.body || {}, "projectId") ? { projectId } : {}), ...(Object.prototype.hasOwnProperty.call(req.body || {}, "autoRun") ? { autoRun } : {}), ...(Object.prototype.hasOwnProperty.call(req.body || {}, "requiresApproval") ? { requiresApproval } : {}) });

        if (result.kind === "not_found") {
            return res.status(404).json({ success: false, message: "Task not found." });
        }

        if (result.kind === "in_progress") {
            return res.status(409).json({
                success: false,
                message: "Task is currently being executed and cannot be edited.",
                task: result.task
            });
        }

        if (result.kind === "already_finished") {
            return res.status(409).json({
                success: false,
                message: `Task is already ${result.task.status} and cannot be edited.`
            });
        }

        res.json({
            success: true,
            message: "Task updated successfully.",
            task: result.task
        });
    } catch (error) {
        if (error instanceof TypeError) {
            return res.status(400).json({ success: false, message: error.message });
        }
        logger.error("Failed to update agent task", { taskId: req.params.id, error });
        res.status(500).json({ success: false, message: "Failed to update task." });
    }
});

// Delete task.
app.delete("/api/tasks/:id", operationLimiter, requireProjectTaskAccess, async (req, res) => {
    try {
        const result = await deleteAgentTask(req.params.id);

        if (result.kind === "not_found") {
            return res.status(404).json({ success: false, message: "Task not found." });
        }

        if (result.kind === "in_progress") {
            return res.status(409).json({
                success: false,
                message: "Task is currently being executed and cannot be deleted.",
                task: result.task
            });
        }

        res.json({
            success: true,
            message: "Task deleted successfully.",
            task: result.task
        });
    } catch (error) {
        logger.error("Failed to delete agent task", { taskId: req.params.id, error });
        res.status(500).json({ success: false, message: "Failed to delete task." });
    }
});

// Centralized error handling
app.use((err, req, res, next) => {
    if (err.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            message: "Request body is too large. Maximum size is 1 MB."
        });
    }

    logger.error("Unhandled request error", {
        message: err.message,
        status: err.status
    });

    res.status(err.status || 500).json({
        success: false,
        message: "Internal server error."
    });
});



let scheduler;
let shutdownPromise;
const embeddedTaskWorker = createEmbeddedTaskWorker();

const server = app.listen(PORT, () => {
    logger.info("Free AI Agent server started", {
        port: PORT
    });

    scheduler = startModelScheduler();
    embeddedTaskWorker.startAfterServerListen();
});

async function shutdown(signal) {
    if (shutdownPromise) {
        return shutdownPromise;
    }

    shutdownPromise = (async () => {
        logger.info("Server shutdown started", {
            signal
        });

        const serverClosed = new Promise(resolve => {
            server.close(resolve);
        });

        const backgroundShutdowns = [Promise.resolve().then(() => embeddedTaskWorker.stop())];
        if (scheduler) backgroundShutdowns.push(Promise.resolve().then(() => scheduler.stop()));

        const shutdownResults = await Promise.allSettled(backgroundShutdowns);
        shutdownResults.forEach(result => {
            if (result.status === "rejected") {
                logger.error("Background service shutdown failed", { error: result.reason });
            }
        });

        await serverClosed;

        logger.info("Server shutdown completed");
    })();

    return shutdownPromise;
}

process.once("SIGINT", () => {
    shutdown("SIGINT").catch(error => {
        logger.error("Server shutdown failed", { error });
        process.exitCode = 1;
    });
});

process.once("SIGTERM", () => {
    shutdown("SIGTERM").catch(error => {
        logger.error("Server shutdown failed", { error });
        process.exitCode = 1;
    });
});
