
import { BrowserRouter, Routes, Route, NavLink } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import History from "./pages/History";
import Chat from "./pages/Chat";
import { ChatProvider } from "./context/ChatContext";
import Benchmark from "./pages/Benchmark";
import Tasks from "./pages/Tasks";

function App() {
    return (
        <ChatProvider>
            <BrowserRouter>
                <div className="app">
                    <nav className="main-nav">
                        <NavLink to="/" end>Dashboard</NavLink>
                        <NavLink to="/history">Model History</NavLink>
                        <NavLink to="/benchmark">Benchmark</NavLink>
                        <NavLink to="/tasks">Tasks</NavLink>
                        <NavLink to="/chat">AI Chat</NavLink>
                    </nav>

                    <Routes>
                        <Route path="/" element={<Dashboard />} />
                        <Route path="/history" element={<History />} />
                        <Route path="/benchmark" element={<Benchmark />} />
                        <Route path="/tasks" element={<Tasks />} />
                        <Route path="/chat" element={<Chat />} />
                    </Routes>
                </div>
            </BrowserRouter>
        </ChatProvider>
    );
}

export default App;
