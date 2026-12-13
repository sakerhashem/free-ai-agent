const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const { rateLimit } = require("express-rate-limit");


function createSecurityMiddleware({
    windowMs = 15 * 60 * 1000,
    apiLimit = 300,
    aiLimit = 20,
    operationLimit = 10
} = {}) {
    const allowedOrigins = [
        "http://localhost:5173",
        process.env.FRONTEND_URL
    ].filter(Boolean);

    const securityHeaders = helmet();

    const corsMiddleware = cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin)) {
                return callback(null, true);
            }

            return callback(new Error("Not allowed by CORS"));
        }
    });

    const apiLimiter = rateLimit({
        windowMs,
        limit: apiLimit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: {
            success: false,
            message: "Too many requests. Please try again later."
        }
    });

    const aiLimiter = rateLimit({
        windowMs,
        limit: aiLimit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: {
            success: false,
            message: "Too many AI requests. Please try again later."
        }
    });

    const operationLimiter = rateLimit({
        windowMs,
        limit: operationLimit,
        standardHeaders: "draft-8",
        legacyHeaders: false,
        message: {
            success: false,
            message: "Too many model operations. Please try again later."
        }
    });

    const jsonBodyParser = express.json({
        limit: "1mb"
    });

    return {
        securityHeaders,
        corsMiddleware,
        apiLimiter,
        aiLimiter,
        operationLimiter,
        jsonBodyParser
    };
}


module.exports = {
    createSecurityMiddleware
};