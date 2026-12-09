
import { BrowserRouter, Routes, Route, NavLink } from "react-router-dom";

import Dashboard from "./pages/Dashboard";
import History from "./pages/History";

function App() {
    return (
        <BrowserRouter>
            <div className="app">
                <nav className="main-nav">
                    <NavLink to="/" end>
                        Dashboard
                    </NavLink>

                    <NavLink to="/history">
                        Model History
                    </NavLink>
                </nav>

                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/history" element={<History />} />
                </Routes>
            </div>
        </BrowserRouter>
    );
}

export default App;
