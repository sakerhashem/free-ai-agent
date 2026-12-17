
const test = require("node:test");
const assert = require("node:assert/strict");

const classifyTask = require("../../src/services/taskClassifier");

function classify(prompt) {
    return classifyTask([
        { role: "user", content: prompt }
    ]);
}

test("classifies explicit programming tasks as coding", () => {
    assert.equal(
        classify("Write a JavaScript function that removes duplicates."),
        "coding"
    );

    assert.equal(
        classify("Debug this React component."),
        "coding"
    );

    assert.equal(
        classify("Maak een PHP functie voor gebruikersregistratie."),
        "coding"
    );
});

test("classifies reasoning questions correctly", () => {
    assert.equal(
        classify("Explain step by step why dividing by zero is undefined."),
        "reasoning"
    );

    assert.equal(
        classify("Analyze the advantages and disadvantages of this strategy."),
        "reasoning"
    );

    assert.equal(
        classify("Waarom is deze oplossing logisch?"),
        "reasoning"
    );
});

test("does not classify technical explanations as coding", () => {
    assert.equal(
        classify("Explain what a React component is."),
        "general"
    );

    assert.equal(
        classify("What are the main differences between React and Vue?"),
        "general"
    );

    assert.equal(
        classify("What is the difference between PHP and Python?"),
        "general"
    );
});

test("returns general for invalid or empty messages", () => {
    assert.equal(classifyTask([]), "general");
    assert.equal(classifyTask(null), "general");
    assert.equal(classifyTask([{ role: "assistant", content: "Hello" }]), "general");
});

test("does not route ordinary creation requests to coding models", () => {
    assert.equal(classify("Create a comparison of the best Belgian marketplaces."), "general");
    assert.equal(classify("Maak een rapport over de beste reisbestemmingen."), "general");
});

test("classifies universal task intents for planner routing", () => {
    const { classifyTaskIntent } = classifyTask;

    assert.equal(classifyTaskIntent({
        title: "Sell used electronics",
        description: "Compare Vinted, eBay and 2dehands fees."
    }).category, "marketplace");

    assert.equal(classifyTaskIntent({
        title: "Research selling used electronics",
        description: "Compare marketplaces, selling fees and buyer reach."
    }).category, "multi_domain");

    assert.equal(classifyTaskIntent({
        title: "Research suppliers",
        description: "Onderzoek en vergelijk betrouwbare leveranciers."
    }).category, "research");

    assert.equal(classifyTaskIntent({
        title: "Prepare invoices",
        description: "Verwerk facturen en boekhouding."
    }).category, "business_operations");

    assert.equal(classifyTaskIntent({
        title: "Fix the React bug",
        description: "Debug the API endpoint."
    }).category, "software_development");

    assert.equal(classifyTaskIntent({
        title: "Plan a holiday",
        description: "Compare hotels and flights."
    }).category, "personal_assistance");
});
