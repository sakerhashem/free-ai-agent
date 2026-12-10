
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useChat } from "../context/ChatContext";

function Chat() {
    const [prompt, setPrompt] = useState("");

    const {
        conversations,
        activeConversationId,
        messages,
        loading,
        error,
        sendMessage,
        newChat,
        selectConversation,
        deleteConversation
    } = useChat();

    const messagesEndRef = useRef(null);
    const chatTopRef = useRef(null);

    useEffect(() => {
        messagesEndRef.current?.scrollIntoView({
            behavior: "smooth"
        });
    }, [messages, loading]);

    async function handleSubmit(event) {
        event.preventDefault();

        if (!prompt.trim() || loading) return;

        const userMessage = prompt.trim();

        setPrompt("");

        await sendMessage(userMessage);
    }

    function scrollToTop() {
    chatTopRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });
}

    return (
        <div className="dashboard">
            <div className="chat-layout">

                <aside className="chat-sidebar">
                    <button
                        className="new-chat-button"
                        onClick={newChat}
                        disabled={loading}
                    >
                        + New Chat
                    </button>

                    <h3>Chat History</h3>

                    <div className="conversation-list">
                        {conversations.map(conversation => (
                            <div
                                key={conversation.id}
                                className={`conversation-item ${
                                    conversation.id === activeConversationId ? "active" : ""
                                }`}
                            >
                                <button
                                    className="conversation-title"
                                    onClick={() => selectConversation(conversation.id)}
                                >
                                    {conversation.title}
                                </button>

                                <button
                                    className="delete-chat-button"
                                    onClick={() => deleteConversation(conversation.id)}
                                    disabled={loading}
                                    title="Delete conversation"
                                >
                                    ×
                                </button>
                            </div>
                        ))}
                    </div>
                </aside>
                
                <div className="chat-main">

                    <div ref={chatTopRef} />
                    {messages.length > 6 && (
                        <button
                            className="scroll-top-button"
                            onClick={scrollToTop}
                            title="Scroll to top"
                        >
                            ↑ Naar boven
                        </button>
                    )}

                    <header className="dashboard-header">
                        <div>
                            <h1>AI Chat</h1>
                            <p>Ask questions and get answers from your AI Agent.</p>
                        </div>
                    </header>

                    <section className="dashboard-content">
                        <div className="chat-messages">
                            {messages.map((message, index) => (
                                <div
                                    className={`chat-message ${message.role}`}
                                    key={index}
                                >
                                    <strong>
                                        {message.role === "user" ? "You" : "AI Agent"}
                                    </strong>

                                    <div className="markdown-content">
                                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                                            {message.content}
                                        </ReactMarkdown>
                                    </div>

                                    {message.provider && (
                                        <small>
                                            Provider: {message.provider} |
                                            Model: {message.model}
                                        </small>
                                    )}
                                </div>
                            ))}

                            {loading && (
                                <p>AI Agent is thinking...</p>
                            )}

                            {error && (
                                <p className="error-message">{error}</p>
                            )}

                            <div ref={messagesEndRef} />
                        </div>

                        <form className="chat-form" onSubmit={handleSubmit}>
                            <input
                                type="text"
                                value={prompt}
                                onChange={(event) => setPrompt(event.target.value)}
                                placeholder="Ask your AI Agent..."
                                disabled={loading}
                            />

                            <button
                                type="submit"
                                disabled={loading || !prompt.trim()}
                            >
                                {loading ? "Sending..." : "Send"}
                            </button>
                        </form>
                    </section>

                </div> 

            </div>
        </div>
    );
}

export default Chat;
