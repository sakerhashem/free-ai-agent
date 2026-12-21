import { BrowserRouter, Routes, Route, NavLink } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import History from "./pages/History";
import Chat from "./pages/Chat";
import { ChatProvider } from "./context/ChatContext";
import Benchmark from "./pages/Benchmark";
import Tasks from "./pages/Tasks";
import Projects from "./pages/Projects";
import Worker from "./pages/Worker";
import AgentOverview from "./pages/AgentOverview";

function App() {
    return (
        <ChatProvider>
            <BrowserRouter>
                <div className="app">
                    <nav className="main-nav">
                        <NavLink to="/" end>Dashboard</NavLink>
                        <NavLink to="/agent">Agent</NavLink>
                        <NavLink to="/history">Model History</NavLink>
                        <NavLink to="/benchmark">Benchmark</NavLink>
                        <NavLink to="/tasks">Tasks</NavLink>
                        <NavLink to="/projects">Projects</NavLink>
                        <NavLink to="/worker">Worker</NavLink>
                        <NavLink to="/chat">AI Chat</NavLink>
                    </nav>

                    <Routes>
                        <Route path="/" element={<Dashboard />} />
                        <Route path="/agent" element={<AgentOverview />} />
                        <Route path="/history" element={<History />} />
                        <Route path="/benchmark" element={<Benchmark />} />
                        <Route path="/tasks" element={<Tasks />} />
                        <Route path="/projects" element={<Projects />} />
                        <Route path="/worker" element={<Worker />} />
                        <Route path="/chat" element={<Chat />} />
                    </Routes>
                </div>
            </BrowserRouter>
        </ChatProvider>
    );
}

export default App;
