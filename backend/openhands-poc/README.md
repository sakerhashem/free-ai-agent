# OpenHands local Docker proof of concept

This is a **local-only, disposable sandbox smoke test** for the pinned OpenHands
v1.73.1 workspace package and Agent Server image. It is not connected to the
Free AI Agent worker, LangGraph, Prisma, Render, or production tasks.

## What this test proves

- The pinned Agent Server image can be started as a disposable Docker workspace.
- The workspace API becomes ready and accepts a harmless file-write/read command.
- The test runs with `public=False`, no host volume mounts, and no forwarded
  environment variables.
- The SDK context manager exits and performs container cleanup.

It does **not** prove outbound-network restrictions, container hardening, resource
quotas, restart reconciliation, the Node.js HTTP adapter, or end-to-end LLM
execution. Those remain separate acceptance checks.

## Prerequisites

- Docker Desktop installed and running on Windows, macOS, or Linux.
- Python **3.14 recommended** (the pinned LiteLLM dependency supports Python
  3.10 through 3.14; Python 3.15 is not supported by this dependency set).
- Network access to pull
  `ghcr.io/openhands/agent-server:1.73.1-python` the first time.
- No LLM API key, application secret, database URL, or Render setting is needed.

## Run on Windows PowerShell

From the repository root:

```powershell
docker context use desktop-linux
docker version
py -3.14 -m venv .venv-openhands-poc
.\.venv-openhands-poc\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r backend/openhands-poc/requirements.txt
python -m pip check
python backend/openhands-poc/smoke_docker_workspace.py
```

The script exits with code 0 and prints JSON with `"status": "passed"` when
the disposable workspace starts and the harmless command succeeds. It exits
non-zero with a short diagnostic if Docker, image pulling, readiness, or command
execution fails.

See [SMOKE_TEST_RESULTS.md](./SMOKE_TEST_RESULTS.md) for the successful local
Windows/Docker Desktop run recorded on 2026-12-23.

After it exits, inspect Docker Desktop or run:

```powershell
docker ps --filter "ancestor=ghcr.io/openhands/agent-server:1.73.1-python"
```

The smoke-test container should no longer be running. The image may remain cached.

## Security boundaries

- Run this only on a development machine with Docker Desktop; the local SDK
  process controls the Docker daemon and therefore has powerful host-side access.
- The agent container is started with `public=False`; do not change this to
  `true` or publish its port on a LAN/public interface.
- The test explicitly passes no host volumes and forwards no environment
  variables. Do not mount the repository, home directory, Docker socket, or
  application secrets into the agent container.
- Do not add `LLM_API_KEY`, `OPENHANDS_AGENT_SERVER_API_KEY`, database URLs,
  or other credentials to this smoke test.
- The test uses no agent conversation and performs no network research or
  external side effect. The only write is a marker file inside the disposable
  container.

A passing smoke test is a prerequisite for, not approval of, any worker wiring.
