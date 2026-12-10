
import { useState } from "react";
import { askAgent } from "../services/agentService";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function Chat() {
    const [prompt, setPrompt] = useState("");
    const [messages, setMessages] = useState([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    async function handleSubmit(event) {
        event.preventDefault();

        if (!prompt.trim() || loading) return;

        const userMessage = prompt.trim();

        setMessages((previousMessages) => [
            ...previousMessages,
            { role: "user", content: userMessage }
        ]);

        setPrompt("");
        setLoading(true);
        setError("");

        try {
            const result = await askAgent(userMessage);

            setMessages((previousMessages) => [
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

    return (
        <div className="dashboard">
            <header className="dashboard-header">
                <div>
                    <h1>AI Chat</h1>
                    <p>Ask questions and get answers from your AI Agent.</p>
                </div>
            </header>

            <section className="dashboard-content">
                <div className="chat-messages">
                    {messages.map((message, index) => (
                        <div className={`chat-message ${message.role}`} key={index}>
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
                                    Provider: {message.provider} | Model: {message.model}
                                </small>
                            )}
                        </div>
                    ))}

                    {loading && <p>AI Agent is thinking...</p>}

                    {error && <p className="error-message">{error}</p>}
                </div>

                <form className="chat-form" onSubmit={handleSubmit}>
                    <input
                        type="text"
                        value={prompt}
                        onChange={(event) => setPrompt(event.target.value)}
                        placeholder="Ask your AI Agent..."
                        disabled={loading}
                    />

                    <button type="submit" disabled={loading || !prompt.trim()}>
                        {loading ? "Sending..." : "Send"}
                    </button>
                </form>
            </section>
        </div>
    );
}

export default Chat;
