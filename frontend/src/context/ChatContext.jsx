
import { createContext, useContext, useEffect, useState } from "react";
import { askAgent } from "../services/agentService";

const ChatContext = createContext(null);

function createConversation() {
    return {
        id: crypto.randomUUID(),
        title: "New Chat",
        messages: [],
        createdAt: new Date().toISOString()
    };
}

export function ChatProvider({ children }) {
    const [chatData, setChatData] = useState(() => {
        try {
            const savedData = localStorage.getItem("ai-agent-conversations");

            if (savedData) {
                const parsedData = JSON.parse(savedData);

                if (
                    Array.isArray(parsedData.conversations) &&
                    parsedData.conversations.length > 0
                ) {
                    return parsedData;
                }
            }
        } catch (error) {
            console.error("Failed to load conversations:", error);
        }

        const conversation = createConversation();

        return {
            conversations: [conversation],
            activeConversationId: conversation.id
        };
    });

    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    const activeConversation = chatData.conversations.find(
        conversation => conversation.id === chatData.activeConversationId
    );

    const messages = activeConversation?.messages ?? [];

    useEffect(() => {
        localStorage.setItem(
            "ai-agent-conversations",
            JSON.stringify(chatData)
        );
    }, [chatData]);

    function newChat() {
        if (loading) return;

        const conversation = createConversation();

        setChatData(previous => ({
            conversations: [conversation, ...previous.conversations],
            activeConversationId: conversation.id
        }));

        setError("");
    }

    function selectConversation(id) {

        setChatData(previous => ({
            ...previous,
            activeConversationId: id
        }));

        setError("");
    }

    function renameConversation(id, newTitle) {
        const title = newTitle.trim();

        if (!title) return;

        setChatData(previous => ({
            ...previous,
            conversations: previous.conversations.map(conversation =>
                conversation.id === id
                    ? { ...conversation, title }
                    : conversation
            )
        }));
    }

    function deleteConversation(id) {
         const confirmed = window.confirm(
            "Weet je zeker dat je dit gesprek wilt verwijderen?"
        );

        if (!confirmed) return;

        if (loading) return;

        setChatData(previous => {
            const remaining = previous.conversations.filter(
                conversation => conversation.id !== id
            );

            if (remaining.length === 0) {
                const conversation = createConversation();

                return {
                    conversations: [conversation],
                    activeConversationId: conversation.id
                };
            }

            return {
                conversations: remaining,
                activeConversationId:
                    previous.activeConversationId === id
                        ? remaining[0].id
                        : previous.activeConversationId
            };
        });

        setError("");
    }

    async function sendMessage(prompt) {
        const userMessage = prompt.trim();

        if (!userMessage || loading || !activeConversation) return;

        const conversationId = activeConversation.id;

        const updatedMessages = [
            ...activeConversation.messages,
            { role: "user", content: userMessage }
        ];

        setChatData(previous => {
            const updatedConversations = previous.conversations.map(conversation =>
                conversation.id === conversationId
                    ? {
                        ...conversation,
                        title: conversation.messages.length === 0
                            ? userMessage.slice(0, 40)
                            : conversation.title,
                        messages: updatedMessages,
                        updatedAt: new Date().toISOString()
                    }
                    : conversation
            );

            updatedConversations.sort(
                (a, b) =>
                    new Date(b.updatedAt || b.createdAt) -
                    new Date(a.updatedAt || a.createdAt)
            );

            return {
                ...previous,
                conversations: updatedConversations
            };
        });

        setLoading(true);
        setError("");

        try {
            const result = await askAgent(updatedMessages);

            setChatData(previous => ({
                ...previous,
                conversations: previous.conversations.map(conversation =>
                    conversation.id === conversationId
                        ? {
                            ...conversation,
                            messages: [
                                ...conversation.messages,
                                {
                                    role: "assistant",
                                    content: result.answer,
                                    provider: result.provider,
                                    model: result.model
                                }
                            ]
                        }
                        : conversation
                )
            }));
        } catch (error) {
            setError(error.message);
        } finally {
            setLoading(false);
        }
    }

    return (
        <ChatContext.Provider
            value={{
                conversations: chatData.conversations,
                activeConversationId: chatData.activeConversationId,
                messages,
                loading,
                error,
                sendMessage,
                newChat,
                selectConversation,
                deleteConversation,
                renameConversation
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
