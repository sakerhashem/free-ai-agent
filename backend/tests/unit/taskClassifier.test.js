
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
