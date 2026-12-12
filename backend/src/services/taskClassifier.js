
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

    // Herken expliciete programmeeropdrachten.
    const codingPatterns = [
        /\b(write|create|build|implement|develop|fix|debug|refactor|generate)\b/,
        /\b(schrijf|maak|bouw|implementeer|ontwikkel|repareer|debug|herstructureer)\b/,
        /\b(write|generate|create)\s+(some\s+)?(code|a function|a component)\b/,
        /\b(code|programming|programmeren)\b.*\b(help|write|create|fix|debug)\b/,
        /\b(error|bug|exception)\b.*\b(fix|debug|solve|repair)\b/
    ];

    // Herken expliciete redeneer- en analysevragen.
    const reasoningPatterns = [
        /\b(analyze|analyse|analyseer|reason|reasoning|evaluate)\b/,
        /\b(why|waarom|explain why|leg uit waarom)\b/,
        /\b(solve|oplossen|bereken|calculate)\b/,
        /\b(step by step|stap voor stap)\b/,
        /\b(strategy|strategie|logical reasoning|logisch redeneren)\b/
    ];

    const matchesPattern = patterns =>
        patterns.some(pattern => pattern.test(prompt));

    // Programmeeracties hebben voorrang op algemene redeneervragen.
    if (matchesPattern(codingPatterns)) {
        return "coding";
    }

    if (matchesPattern(reasoningPatterns)) {
        return "reasoning";
    }

    return "general";
}

module.exports = classifyTask;
