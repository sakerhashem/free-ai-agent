
const modelProfiles = {
    "openai/gpt-oss-120b": {
        coding: 3,
        reasoning: 3,
        general: 3
    },

    "openai/gpt-oss-20b": {
        coding: 3,
        reasoning: 2,
        general: 3
    },

    "meta/muse-ember-1.1:free": {
        coding: 3,
        reasoning: 2,
        general: 3
    },

    "recursive/flint-v1.1:free": {
        coding: 3,
        reasoning: 2,
        general: 2
    }
};

function getModelScore(model, taskType) {
    const profile = modelProfiles[model.id];

    if (!profile) {
        return 1;
    }

    return profile[taskType] ?? 1;
}

module.exports = getModelScore;
