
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
        /\b(write|create|build|implement|develop|fix|debug|refactor|generate)\b.{0,80}\b(code|function|component|script|class|module|api|endpoint|program|software|application)\b/,
        /\b(schrijf|maak|bouw|implementeer|ontwikkel|repareer|herstructureer)\b.{0,80}\b(code|functie|component|script|klasse|module|api|endpoint|programma|software|applicatie)\b/,
        /\b(code|programming|programmeren|source code)\b/,
        /\b(write|create|build|implement|develop|fix|debug|refactor|generate|schrijf|maak|bouw|implementeer|ontwikkel|repareer)\b.{0,80}\b(javascript|typescript|python|java|php|react|node\.js)\b/,
        /\b(error|bug|exception|foutmelding)\b.{0,80}\b(fix|debug|solve|repair|oplossen|repareren)\b/,
        /\b(fix|debug|solve|repair|oplossen|repareren)\b.{0,80}\b(error|bug|exception|foutmelding)\b/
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

const TASK_INTENT_RULES = Object.freeze([
    { type: "software_development", patterns: [/\b(code|coding|programming|programmeren)\b/i, /\b(javascript|typescript|python|software|api|debug|bug|repository|repo)\b/i, /\b(website|applicatie|app bouwen|react|node\.js)\b/i] },
    { type: "marketplace", patterns: [/\b(sell|selling|verkopen|verkoop|kopen|aankoop)\b/i, /\b(advertentie|listing|marketplace|marktplaats|tweedehands)\b/i, /\b(2dehands|vinted|ebay|productprijs)\b/i] },
    { type: "business_operations", patterns: [/\b(invoice|factuur|administratie|business|bedrijf)\b/i, /\b(klantgegevens|boekhouding|offerte|contract|documenten verwerken)\b/i] },
    { type: "personal_assistance", patterns: [/\b(travel|reis|vakantie|holiday|afspraak|agenda|planning|route)\b/i, /\b(hotels?|flights?|vluchten?|restaurants?)\b/i] },
    { type: "research", patterns: [/\b(research|onderzoek|vergelijk|compare|analyseer|analyze)\b/i, /\b(bronnen|sources|marktanalyse|informatie verzamelen)\b/i] }
]);

function classifyTaskIntent(task = {}) {
    const text = [task.title, task.description]
        .filter(value => typeof value === "string")
        .join(" ")
        .trim();
    if (!text) return { category: "general", confidence: 0, matchedSignals: [] };

    const matches = TASK_INTENT_RULES
        .map(rule => ({
            category: rule.type,
            matchedSignals: rule.patterns.filter(pattern => pattern.test(text)).length
        }))
        .filter(result => result.matchedSignals > 0)
        .sort((a, b) => b.matchedSignals - a.matchedSignals);

    if (!matches.length) return { category: "general", confidence: 0.35, matchedSignals: [] };
    const best = matches[0];
    const tied = matches.length > 1 && matches[1].matchedSignals === best.matchedSignals;
    return {
        category: tied ? "multi_domain" : best.category,
        confidence: tied ? 0.45 : Math.min(0.95, 0.6 + best.matchedSignals * 0.15),
        matchedSignals: tied ? matches.slice(0, 2).map(item => item.category) : [best.category]
    };
}

module.exports = classifyTask;
module.exports.classifyTaskIntent = classifyTaskIntent;
module.exports.TASK_INTENT_CATEGORIES = Object.freeze([
    "general", "multi_domain", "research", "marketplace", "business_operations",
    "software_development", "personal_assistance"
]);
