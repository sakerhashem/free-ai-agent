
import { createContext, useContext, useEffect, useState } from "react";
import { askAgent } from "../services/agentService";

const ChatContext = createContext(null);

export function ChatProvider({ children }) {
    const [messages, setMessages] = useState(() => {
        try {
            const savedMessages = localStorage.getItem("ai-agent-chat");
            return savedMessages ? JSON.parse(savedMessages) : [];
        } catch (error) {
            console.error("Failed to load chat history:", error);
            return [];
        }
    });

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        localStorage.setItem("ai-agent-chat", JSON.stringify(messages));
    }, [messages]);

    async function sendMessage(prompt) {
        const userMessage = prompt.trim();

        if (!userMessage || loading) return;

        const conversation = [
            ...messages,
            { role: "user", content: userMessage }
        ];

        setMessages(conversation);
        setLoading(true);
        setError("");

        try {
            const result = await askAgent(conversation);

            setMessages(previousMessages => [
                ...previousMessages,
                {
                    role: "assistant",
                    content: result.answer,
                    provider: result.provider,
                    model: result.model
                }
            ]);
        } catch (error) {
            setError(error.message);
        } finally {
            setLoading(false);
        }
    }

    function newChat() {
        if (loading) return;

        setMessages([]);
        setError("");
    }

    return (
        <ChatContext.Provider
            value={{
                messages,
                loading,
                error,
                sendMessage,
                newChat
            }}
        >
            {children}
        </ChatContext.Provider>
    );
}

export function useChat() {
    const context = useContext(ChatContext);

    if (!context) {
        throw new Error("useChat must be used inside ChatProvider");
    }

    return context;
}
