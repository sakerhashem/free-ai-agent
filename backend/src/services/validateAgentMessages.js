
function validateAgentMessages(messages) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("Conversation messages are required");
    }

    if (messages.length > 50) {
        throw new Error("Conversation cannot contain more than 50 messages");
    }

    const validMessages = messages.every(message =>
        message &&
        ["user", "assistant"].includes(message.role) &&
        typeof message.content === "string" &&
        message.content.trim().length > 0 &&
        message.content.length <= 10000
    );

    if (!validMessages) {
        throw new Error("Invalid conversation messages");
    }

    return true;
}

module.exports = validateAgentMessages;
