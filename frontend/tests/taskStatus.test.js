import test from "node:test";
import assert from "node:assert/strict";
import { getTaskStatusPresentation } from "../src/components/taskStatus.js";

test("keeps the normal completed label when integrity is valid", () => {
    assert.deepEqual(getTaskStatusPresentation({
        status: "completed",
        integrity: { valid: true, status: "consistent" }
    }), {
        label: "completed",
        className: "completed",
        warning: null
    });
});

test("replaces completed badge with an integrity warning for invalid stored results", () => {
    const presentation = getTaskStatusPresentation({
        status: "completed",
        integrity: { valid: false, status: "inconsistent", error: "Missing final report." }
    });

    assert.equal(presentation.label, "Integrity unverified");
    assert.equal(presentation.className, "integrity-unverified");
    assert.match(presentation.warning, /cannot be considered reliably completed/i);
});
