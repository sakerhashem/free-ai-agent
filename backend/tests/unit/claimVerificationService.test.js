const test = require("node:test");
const assert = require("node:assert/strict");
const {
    verifyClaims,
    chunkVerificationPayload
} = require("../../src/services/claimVerificationService");

const sourceUrl = "https://example.test/fees";
const quote = "The platform charges a seller commission of twelve percent.";
const sourceMap = new Map([[sourceUrl, {
    url: sourceUrl,
    title: "Seller fees",
    status: "retrieved",
    qualityStatus: "relevant",
    textTruncated: false,
    text: `Seller terms: ${quote} The commission applies to completed sales.`
}]]);
const claims = [{
    claimId: "C1",
    claimText: "The platform charges a seller commission of twelve percent.",
    sourceUrls: [sourceUrl]
}];

function response(
    assessment = "supported",
    evidenceQuotes = [quote],
    model = { provider: "TestProvider", model: "same-model" }
) {
    return {
        ...model,
        answer: JSON.stringify({
            claims: [{
                claimId: "C1",
                sources: [{ sourceUrl, assessment, evidenceQuotes }]
            }]
        })
    };
}

function responseForBundle(messages, sources, model) {
    const manifest = JSON.parse(messages[0].content.replace(/^Verification manifest:\n/, ""));
    return {
        ...model,
        answer: JSON.stringify({
            claims: manifest.claims.map(claim => ({
                claimId: claim.claimId,
                sources: claim.sourceUrls.map(url => ({
                    sourceUrl: url,
                    assessment: "supported",
                    evidenceQuotes: [sources.get(url).text.slice(0, 200)]
                }))
            }))
        })
    };
}

test("does not treat two reviews from the same model configuration as independent support", async () => {
    const calls = [];
    const results = await verifyClaims(claims, sourceMap, {
        ask: async (_messages, options) => {
            calls.push(options);
            assert.equal(options.responseFormat, "json_object");
            return response();
        }
    });

    assert.equal(calls.length, 2);
    assert.match(calls[0].systemInstruction, /evidence verifier/i);
    assert.match(calls[1].systemInstruction, /adversarial evidence reviewer/i);
    assert.doesNotMatch(calls[1].systemInstruction, /\bindependent\b/i);
    assert.equal(results[0].validationStatus, "partially_supported");
    assert.deepEqual(results[0].sourceAssessments, [{ sourceUrl, status: "partially_supported" }]);
});

test("supports a claim only when distinct model configurations agree", async () => {
    let call = 0;
    const results = await verifyClaims(claims, sourceMap, {
        ask: async () => response("supported", [quote], {
            provider: call++ === 0 ? "ProviderA" : "ProviderB",
            model: "model"
        })
    });

    assert.equal(results[0].validationStatus, "supported");
    assert.deepEqual(results[0].sourceAssessments, [{ sourceUrl, status: "supported" }]);
});

test("repairs malformed JSON with another model and uses a distinct model for the challenge pass", async () => {
    const calls = [];
    const results = await verifyClaims(claims, sourceMap, {
        ask: async (_messages, options) => {
            calls.push(options);
            assert.equal(options.responseFormat, "json_object");
            assert.equal(options.includeResponseMetadata, true);
            if (calls.length === 1) {
                return { provider: "ProviderA", model: "model-a", answer: "not json" };
            }
            if (calls.length === 2) {
                assert.ok(options.excludedModelConfigurations.includes("providera\u0000model-a"));
                return response("supported", [quote], { provider: "ProviderB", model: "model-b" });
            }
            assert.ok(options.excludedModelConfigurations.includes("providerb\u0000model-b"));
            return response("supported", [quote], { provider: "ProviderC", model: "model-c" });
        }
    });

    assert.equal(calls.length, 3);
    assert.equal(results[0].validationStatus, "supported");
});

test("keeps complete source texts and claims together in bounded bundles for large tasks", async () => {
    const fullSourceText = "T".repeat(10000);
    const fullSourceMap = new Map([[sourceUrl, {
        ...sourceMap.get(sourceUrl),
        text: fullSourceText
    }]]);
    const [fullSourceBundle] = chunkVerificationPayload(claims, fullSourceMap);
    assert.equal(fullSourceBundle.messages[1].content, fullSourceText);
    assert.equal(fullSourceBundle.messages[1].content.length, 10000);

    const manyClaims = Array.from({ length: 35 }, (_, index) => ({
        claimId: `C${index + 1}`,
        claimText: `Claim ${index + 1} describes a documented seller fee.`,
        sourceUrls: [sourceUrl]
    }));
    const calls = [];
    const results = await verifyClaims(manyClaims, sourceMap, {
        ask: async (messages, options) => {
            const isChallenge = /adversarial evidence reviewer/i.test(options.systemInstruction);
            calls.push({
                messages,
                options,
                manifest: JSON.parse(messages[0].content.replace(/^Verification manifest:\n/, ""))
            });
            return responseForBundle(messages, sourceMap, {
                provider: isChallenge ? "ProviderB" : "ProviderA",
                model: "review-model"
            });
        }
    });

    assert.equal(results.length, manyClaims.length);
    assert.ok(results.every(result => result.validationStatus === "supported"));
    assert.equal(calls.length, 6);
    const verifiedClaimIds = [];
    let usedLargerOutputBudget = false;
    for (let index = 0; index < calls.length; index += 2) {
        const primary = calls[index];
        const challenge = calls[index + 1];
        assert.deepEqual(primary.manifest, challenge.manifest);
        assert.ok(primary.manifest.claims.length <= 16);
        assert.deepEqual(primary.messages.slice(1).map(message => message.content), [
            sourceMap.get(sourceUrl).text
        ]);
        assert.ok(primary.messages.every(message => message.content.length <= 10000));
        if (primary.options.maxTokens > 2048) usedLargerOutputBudget = true;
        assert.ok(primary.options.maxTokens <= 4096);
        assert.ok(primary.options.requiredContextTokens > primary.options.maxTokens);
        verifiedClaimIds.push(...primary.manifest.claims.map(claim => claim.claimId));
    }
    assert.equal(new Set(verifiedClaimIds).size, manyClaims.length);
    assert.equal(usedLargerOutputBudget, true);
});

test("splits an oversized claim into independently verified source bundles", async () => {
    const sourceUrls = Array.from({ length: 8 }, (_, index) =>
        `https://example.test/large-${index}`
    );
    const oversizedSourceMap = new Map(sourceUrls.map(url => [url, {
        ...sourceMap.get(sourceUrl),
        url,
        text: "x".repeat(10000)
    }]));
    const claimWithLargeContext = [{
        ...claims[0],
        sourceUrls
    }];
    const calls = [];
    const results = await verifyClaims(claimWithLargeContext, oversizedSourceMap, {
        ask: async (messages, options) => {
            const isChallenge = /adversarial evidence reviewer/i.test(options.systemInstruction);
            const manifest = JSON.parse(messages[0].content.replace(/^Verification manifest:\n/, ""));
            calls.push({ manifest, messages, options });
            return responseForBundle(messages, oversizedSourceMap, {
                provider: isChallenge ? "ProviderB" : "ProviderA",
                model: "review-model"
            });
        }
    });

    assert.equal(calls.length, 16);
    assert.ok(calls.every(call => call.manifest.claims.length === 1));
    assert.ok(calls.every(call => call.manifest.claims[0].sourceUrls.length === 1));
    assert.ok(calls.every(call => call.messages.length === 2));
    assert.ok(calls.every(call => call.options.requiredContextTokens <= 24000));
    assert.equal(results.length, 1);
    assert.equal(results[0].claimId, "C1");
    assert.equal(results[0].validationStatus, "supported");
    assert.deepEqual(
        results[0].sourceAssessments.map(item => item.sourceUrl).sort(),
        [...sourceUrls].sort()
    );
});

test("does not infer independent review when provider and model metadata are missing", async () => {
    const results = await verifyClaims(claims, sourceMap, {
        ask: async () => ({ answer: response().answer })
    });

    assert.equal(results[0].validationStatus, "partially_supported");
});

test("marks model disagreement and truncated source context as partial or contradicted", async () => {
    let call = 0;
    const disagreement = await verifyClaims(claims, sourceMap, {
        ask: async () => response(++call === 1 ? "supported" : "contradicted", [quote])
    });
    assert.equal(disagreement[0].validationStatus, "contradicted");

    const truncatedSources = new Map([[sourceUrl, { ...sourceMap.get(sourceUrl), textTruncated: true }]]);
    const truncated = await verifyClaims(claims, truncatedSources, {
        ask: async () => response()
    });
    assert.equal(truncated[0].validationStatus, "partially_supported");
});

test("retries malformed JSON once and fails permanently when the repaired response is invalid", async () => {
    let calls = 0;
    const repaired = await verifyClaims(claims, sourceMap, {
        ask: async (_messages, options) => {
            calls += 1;
            if (calls === 1) return { answer: "not json" };
            const isChallenge = /adversarial evidence reviewer/i.test(options.systemInstruction);
            return response("supported", [quote], {
                provider: isChallenge ? "ProviderB" : "ProviderA",
                model: "test-model"
            });
        }
    });
    assert.equal(calls, 3);
    assert.equal(repaired[0].validationStatus, "supported");

    calls = 0;
    await assert.rejects(
        verifyClaims(claims, sourceMap, {
            ask: async () => { calls += 1; return { answer: "not json" }; }
        }),
        error => error.errorCategory === "permanent" &&
            error.service === "claim_verification" &&
            error.validationStage === "claim_verification_response" &&
            /not valid JSON/.test(error.message) &&
            /not valid JSON/.test(error.validationDetail)
    );
    assert.equal(calls, 2);
});

test("downgrades invented quotes to insufficient evidence", async () => {
    const badQuote = response("supported", ["This fabricated quote is not in the page at all."]);
    let calls = 0;
    const repaired = await verifyClaims(claims, sourceMap, {
        ask: async (_messages, options) => {
            calls += 1;
            if (calls === 1) return badQuote;
            if (/verbatim from one exact contiguous passage/i.test(options.systemInstruction)) {
                assert.match(options.systemInstruction, /insufficient_evidence/i);
                assert.match(options.systemInstruction, /quote that is not in the retrieved source/i);
                return response("insufficient_evidence", [], {
                    provider: "ProviderB",
                    model: "repair-model"
                });
            }
            return response("insufficient_evidence", [], {
                provider: "ProviderC",
                model: "challenge-model"
            });
        }
    });
    assert.equal(calls, 2);
    assert.equal(repaired[0].validationStatus, "insufficient_evidence");
    assert.deepEqual(repaired[0].evidenceQuotes, []);

    const badUrl = {
        answer: JSON.stringify({
            claims: [{
                claimId: "C1",
                sources: [{
                    sourceUrl: "https://fake.example.test/",
                    assessment: "supported",
                    evidenceQuotes: [quote]
                }]
            }]
        })
    };
    await assert.rejects(
        verifyClaims(claims, sourceMap, { ask: async () => badUrl }),
        /remained invalid after one repair attempt/
    );
});


test("repairs source assessments that contain too many evidence quotes", async () => {
    const secondQuote = "The commission applies to completed sales.";
    let calls = 0;
    const repaired = await verifyClaims(claims, sourceMap, {
        ask: async (_messages, options) => {
            calls += 1;
            const isRepair = /Your previous response failed validation/i.test(options.systemInstruction);
            if (calls === 1) {
                return response("supported", [quote, secondQuote], {
                    provider: "ProviderA",
                    model: "review-model"
                });
            }
            if (isRepair) {
                assert.match(options.systemInstruction, /maximum of one quote/i);
                assert.match(options.systemInstruction, /never return multiple evidenceQuotes/i);
                return response("supported", [quote], {
                    provider: "ProviderA",
                    model: "review-model"
                });
            }
            return response("supported", [quote], {
                provider: "ProviderB",
                model: "challenge-model"
            });
        }
    });

    assert.equal(calls, 3);
    assert.equal(repaired[0].validationStatus, "supported");
    assert.deepEqual(repaired[0].evidenceQuotes, [{ sourceUrl, quote }]);
});

test("downgrades overlong verifier quotes to insufficient evidence", async () => {
    const longQuote = "q".repeat(501);
    const longSourceMap = new Map([[sourceUrl, {
        ...sourceMap.get(sourceUrl),
        text: longQuote
    }]]);
    const results = await verifyClaims(claims, longSourceMap, {
        ask: async (_messages, options) => response("supported", [longQuote], {
            provider: /adversarial evidence reviewer/i.test(options.systemInstruction)
                ? "ProviderB"
                : "ProviderA",
            model: "review-model"
        })
    });
    assert.equal(results[0].validationStatus, "insufficient_evidence");
    assert.deepEqual(results[0].evidenceQuotes, []);
});

test("model outage and timeout never result in a supported claim", async () => {
    await assert.rejects(
        verifyClaims(claims, sourceMap, {
            ask: async () => { throw new Error("provider unavailable"); }
        }),
        error => error.service === "claim_verification" && error.errorCategory === "transient"
    );

    let calls = 0;
    await assert.rejects(
        verifyClaims(claims, sourceMap, {
            timeoutMs: 5,
            ask: async () => { calls += 1; return new Promise(() => {}); }
        }),
        error => error.name === "TimeoutError" && error.errorCategory === "transient"
    );
    assert.equal(calls, 1);
});

test("claims with no retrieved source are assigned insufficient evidence without model calls", async () => {
    let calls = 0;
    const results = await verifyClaims([{
        claimId: "C2",
        claimText: "A claim with no source.",
        sourceUrls: []
    }], sourceMap, {
        ask: async () => { calls += 1; return response(); }
    });
    assert.equal(calls, 0);
    assert.equal(results[0].validationStatus, "insufficient_evidence");
    assert.deepEqual(results[0].sourceAssessments, []);
});

test("reports the exact invalid source-assessment field without weakening validation", async () => {
    const invalidResponse = {
        answer: JSON.stringify({
            claims: [{
                claimId: "C1",
                sources: [{
                    sourceUrl,
                    assessment: "SUPPORTED",
                    evidenceQuotes: [quote]
                }]
            }]
        })
    };

    await assert.rejects(
        verifyClaims(claims, sourceMap, {
            ask: async () => invalidResponse
        }),
        error =>
            error.errorCategory === "permanent" &&
            error.validationStage === "claim_verification_response" &&
            /unsupported assessment value/.test(error.validationDetail) &&
            /unsupported assessment value/.test(error.message)
    );
});



test("downgrades omitted source assessments and unverifiable quotes to insufficient evidence", async () => {
    const secondUrl = "https://example.test/returns";
    const expandedSourceMap = new Map([
        ...sourceMap,
        [secondUrl, {
            ...sourceMap.get(sourceUrl),
            url: secondUrl,
            title: "Returns",
            text: "Returns are accepted within thirty days of delivery."
        }]
    ]);
    const expandedClaims = [{
        ...claims[0],
        sourceUrls: [sourceUrl, secondUrl]
    }];
    const results = await verifyClaims(expandedClaims, expandedSourceMap, {
        ask: async (_messages, options) => {
            const isChallenge = /adversarial evidence reviewer/i.test(options.systemInstruction);
            return {
                provider: isChallenge ? "ProviderB" : "ProviderA",
                model: "review-model",
                answer: JSON.stringify({
                    claims: [{
                        claimId: "C1",
                        sources: [{
                            sourceUrl,
                            assessment: "supported",
                            evidenceQuotes: ["invented quote not in page"]
                        }]
                    }]
                })
            };
        }
    });

    assert.equal(results[0].validationStatus, "insufficient_evidence");
    assert.deepEqual(results[0].sourceAssessments, [
        { sourceUrl, status: "insufficient_evidence" },
        { sourceUrl: secondUrl, status: "insufficient_evidence" }
    ]);
    assert.deepEqual(results[0].evidenceQuotes, []);
});
