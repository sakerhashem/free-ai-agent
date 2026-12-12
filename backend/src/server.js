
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
const checkFreeModels = require("./services/checkFreeModels");
const selectBestModel = require("./services/selectBestModel");
const getModelStatistics = require("./services/modelStatistics");
const askAgent = require("./services/aiAgent");
const startModelScheduler = require("./services/modelScheduler");
const express = require("express");
const cors = require("cors");
const getModelHistory = require("./services/modelHistory");
const getModelStats = require("./services/modelStats");
const { refreshAvailableModels } = require("./services/modelCache");
const getFreeModelsWithStatus = require("./services/modelList");
const getBenchmarkHistory = require("./services/benchmarkHistory");
const getAggregatedBenchmarks = require("./services/benchmarkAggregation");
const getBenchmarkRanking = require("./services/benchmarkRanking");

require("dotenv").config();

// Create Express application
const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Test route
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Free AI Agent API is running!"
    });
});

// Health check route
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

app.post("/api/ai/gemini", async (req, res) => {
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
        console.error("Gemini error:", error.response?.data || error.message);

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
        console.error(
            "Gemini models error:",
            error.response?.data || error.message
        );

        res.status(500).json({
            success: false,
            message: "Could not retrieve Gemini models"
        });
    }
});


app.post("/api/ai/groq", async (req, res) => {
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
        console.error("Groq error:", error.response?.data || error.message);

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
        console.error(
            "Groq models error:",
            error.response?.data || error.message
        );

        res.status(500).json({
            success: false,
            message: "Could not retrieve Groq models"
        });
    }
});


app.post("/api/ai/openrouter", async (req, res) => {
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
        console.error(
            "OpenRouter error:",
            error.response?.data || error.message
        );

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
        console.error(
            "OpenRouter models error:",
            error.response?.data || error.message
        );

        res.status(500).json({
            success: false,
            message: "Could not retrieve OpenRouter models"
        });
    }
});

app.post("/api/ai/nvidia", async (req, res) => {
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
        console.error(
            "NVIDIA error:",
            error.response?.data || error.message
        );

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
        console.error(
            "NVIDIA models error:",
            error.response?.data || error.message
        );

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
        console.error("Model discovery error:", error.message);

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
        console.error("Free models error:", error.message);

        res.status(500).json({
            success: false,
            message: "Could not retrieve free models"
        });
    }
});

app.post("/api/models/health", async (req, res) => {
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
        console.error("Health check error:", error.message);

        res.status(500).json({
            success: false,
            message: "Health check failed"
        });
    }
});

app.get("/api/models/check-free", async (req, res) => {
    try {
        const results = await checkFreeModels();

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
        console.error(
            "Free models check error:",
            error.message
        );

        res.status(500).json({
            success: false,
            message: "Could not check free models"
        });
    }
});

app.get("/api/models/best", async (req, res) => {
    try {
        const models = await checkFreeModels();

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
        console.error(
            "Best model selection error:",
            error.message
        );

        res.status(500).json({
            success: false,
            message: "Could not select best model"
        });
    }
});

app.post("/api/agent/ask", async (req, res) => {
    try {
        const { messages } = req.body;

        if (!Array.isArray(messages) || messages.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Conversation messages are required"
            });
        }

        const result = await askAgent(messages);

        res.json({
            success: true,
            provider: result.provider,
            model: result.model,
            answer: result.answer
        });

    } catch (error) {
        console.error(
            "AI Agent error:",
            error.response?.data || error.message
        );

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
        console.error("Model statistics error:", error.message);

        res.status(500).json({
            success: false,
            message: "Could not retrieve model statistics"
        });
    }
});


app.get("/api/models/test-health", async (req, res) => {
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
        console.error("Health test error:", error.message);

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
        console.error("Failed to fetch model history:", error.message);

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
        console.error("Failed to fetch model stats:", error.message);

        res.status(500).json({
            success: false,
            message: "Failed to fetch model statistics"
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
            categories.map(category => getBenchmarkRanking(category))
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
        console.error(
            "Failed to fetch benchmark trends:",
            error.message
        );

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
        console.error(
            "Failed to fetch benchmark history:",
            error.message
        );

        res.status(500).json({
            success: false,
            message: "Failed to fetch benchmark history"
        });
    }
});


app.post("/api/models/refresh", async (req, res) => {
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



app.listen(PORT, () => {
    console.log(`Free AI Agent running on http://localhost:${PORT}`);

    startModelScheduler();
});
