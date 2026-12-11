const classifyTask = require("./taskClassifier");

const testCases = [
    {
        prompt: "Help me een React component te bouwen",
        expected: "coding"
    },
    {
        prompt: "Analyseer dit probleem en leg uit waarom het gebeurt",
        expected: "reasoning"
    },
    {
        prompt: "Wat is de hoofdstad van België?",
        expected: "general"
    },
    {
        prompt: "Help me met een PHP database API",
        expected: "coding"
    },
    {
        prompt: "Vergelijk deze twee strategieën",
        expected: "reasoning"
    }
];

for (const test of testCases) {
    const result = classifyTask([
        { role: "user", content: test.prompt }
    ]);

    console.log({
        prompt: test.prompt,
        expected: test.expected,
        actual: result,
        passed: result === test.expected
    });
}