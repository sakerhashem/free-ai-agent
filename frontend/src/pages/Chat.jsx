
import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useChat } from "../context/ChatContext";

function Chat() {
    const [prompt, setPrompt] = useState("");

    const {
        messages,
        loading,
        error,
        sendMessage,
        newChat
    } = useChat();

    const messagesEndRef = useRef(null);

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

    return (
        <div className="dashboard">
            <header className="dashboard-header">
                <div>
                    <h1>AI Chat</h1>
                    <p>Ask questions and get answers from your AI Agent.</p>
                </div>

                <button
                    className="new-chat-button"
                    onClick={newChat}
                    disabled={loading || messages.length === 0}
                >
                    + New Chat
                </button>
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
    );
}

export default Chat;
