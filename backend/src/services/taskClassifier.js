
function classifyTask(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        return "general";
    }

    const lastUserMessage = [...messages]
        .reverse()
        .find(message => message.role === "user");

    if (!lastUserMessage || typeof lastUserMessage.content !== "string") {
        return "general";
    }

    const prompt = lastUserMessage.content.toLowerCase();

    const codingKeywords = [
        "code", "javascript", "react", "php", "laravel",
        "python", "programming", "programmeren", "debug",
        "function", "component", "database", "api",
        "html", "css", "sql", "error"
    ];

    const reasoningKeywords = [
        "analyze", "analyseer", "reasoning", "reason",
        "compare", "vergelijk", "explain why",
        "waarom", "strategie", "complex", "evaluate",
        "evaluate", "stap voor stap", "solve", "oplossen"
    ];

    const containsKeyword = keywords =>
        keywords.some(keyword => prompt.includes(keyword));

    if (containsKeyword(codingKeywords)) {
        return "coding";
    }

    if (containsKeyword(reasoningKeywords)) {
        return "reasoning";
    }

    return "general";
}

module.exports = classifyTask;
