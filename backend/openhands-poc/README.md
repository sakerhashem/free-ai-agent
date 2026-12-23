# OpenHands local Docker proof of concept

This is a **local-only, disposable sandbox smoke test** for the pinned OpenHands
v1.73.1 workspace package and Agent Server image. It is not connected to the
Free AI Agent worker, LangGraph, Prisma, Render, or production tasks.

## Existing basic smoke test

The basic test proves that the pinned Agent Server image starts as a disposable
Docker workspace, becomes healthy, accepts a harmless file-write/read command,
and is cleaned up by the SDK context manager. It uses `public=False`, no host
volume mounts, and no forwarded environment variables.

Run it from the repository root:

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

## Hardened local smoke test

After installing the pinned requirements above, run:

```powershell
python backend/openhands-poc/smoke_hardened_docker_workspace.py
```

This second test:
- creates a temporary Docker bridge network with `--internal` (no external route);
- starts the Agent Server with `public=False`, no host mounts, and no forwarded environment variables;
- applies a 2 GiB memory limit, 1 CPU limit, and 256 PID limit before running any workspace command;
- inspects Docker's actual container configuration and fails if privileged mode, host mounts, non-loopback published ports, or missing resource limits are found;
- probes a direct external IP connection and fails if egress succeeds;
- writes and reads one harmless marker file inside `/workspace`;
- removes the disposable container through the SDK context manager and removes the temporary Docker network.

The test does **not** create an OpenHands conversation, call an LLM, access the
Free AI Agent backend, or run a production task. It does not prove complete
container hardening, host-kernel isolation, restart reconciliation, or the
security of a remote Agent Server deployment. Resource limits are applied with
`docker update` immediately after the Agent Server starts and before any
workspace command; a hardened production image/deployment must enforce limits
at container creation time.

## Prerequisites

- Docker Desktop installed and running on Windows, macOS, or Linux.
- Python **3.14 recommended** (the pinned LiteLLM dependency supports Python
  3.10 through 3.14; Python 3.15 is not supported by this dependency set).
- Network access to pull
  `ghcr.io/openhands/agent-server:1.73.1-python` the first time.
- No LLM API key, application secret, database URL, or Render setting is needed.

## Security boundaries

- Run only on a development machine with Docker Desktop; the local SDK process
  controls the Docker daemon and therefore has powerful host-side access.
- Do not change `public=False` to `true` or publish the Agent Server on a
  LAN/public interface.
- Do not mount the repository, home directory, Docker socket, or application
  secrets into the agent container.
- Do not add provider keys, `OPENHANDS_AGENT_SERVER_API_KEY`, database URLs,
  or other credentials to either smoke test.
- A passing local test is a prerequisite for, not approval of, worker wiring or
  production execution.

See [SMOKE_TEST_RESULTS.md](./SMOKE_TEST_RESULTS.md) for the recorded basic
smoke test. The hardened test must be run separately; its result must not be
marked passed until it has actually completed on the developer machine.


## Isolated Agent Server + proxy SDK smoke test

The Docker Desktop internal-network configuration used by `DockerWorkspace`
cannot publish the Agent Server port on all Docker Desktop versions. The
isolated proxy test uses a project-owned local harness instead:

```powershell
python backend/openhands-poc/smoke_isolated_proxy_workspace.py
```

It creates a dedicated internal Docker network, starts the pinned Agent Server
without publishing a host port, and attaches a small Nginx proxy to both the
internal network and Docker's ordinary bridge. The proxy publishes a randomly
assigned port on `127.0.0.1` only and forwards requests to one fixed Agent
Server network alias. The SDK connects using `RemoteWorkspace` and a temporary
session API key.

The harness applies memory, CPU, PID, no-new-privileges, and dropped-capability
settings when creating the Agent Server container. It checks the actual Docker
configuration, exercises SDK command/upload/download operations, verifies the
downloaded bytes, and confirms that direct external TCP egress from the Agent
Server is blocked. Both containers and the temporary network are disposable.


The harness also checks the negative authentication path (an unauthenticated
Agent Server API request must return HTTP 401), verifies that the Agent Server
is attached only to its dedicated internal network, and confirms the proxy is
attached only to the default bridge plus that dedicated network. It inspects
that all Linux capabilities are dropped and `no-new-privileges` is enabled.

This is still a local proof of concept, not a production security certification.
The host-side test process controls Docker and the proxy is a deliberately
narrow network bridge; do not expose its port beyond loopback, add arbitrary
proxy routes, mount host files, or pass application/provider secrets. The test
does not create an agent conversation or call an LLM.
