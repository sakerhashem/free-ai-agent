# OpenHands local smoke-test results

**Date:** 2026-12-23  
**Environment:** Windows x64, Python 3.14.11, OpenHands SDK 1.73.1,
Docker Desktop 4.103.0, Docker Engine 29.10.2, Linux/amd64.

## Result

**PASSED** — the pinned Agent Server image started as a disposable Docker
workspace, its health endpoint returned HTTP 200, and the smoke-test command
completed successfully.

Observed output:

- Image: `ghcr.io/openhands/agent-server:1.73.1-python`
- Workspace: `/workspace`
- `public=False`
- No host mounts
- No forwarded environment variables
- Command exit code: `0`
- Command output: `openhands-docker-workspace-ok`
- Final status: `passed`
- Cleanup: SDK context manager exited and Docker stop completed.

The Agent Server log reported that initialization completed and it was ready to
serve requests. Its health endpoint returned HTTP 200.

## Scope and limitations

This result confirms only the local Docker workspace startup, readiness, one
harmless command, output retrieval, and SDK context-manager cleanup for this
specific run.

It does **not** verify resource quotas, outbound-network restrictions, security
hardening, restart/reconciliation, cancellation, the Node.js adapter, LLM
execution, or worker integration. It does not authorize or enable production
execution. The smoke-test container was stopped; the downloaded image may
remain cached locally.

The raw run log was supplied in the project development conversation on
2026-12-23. No credentials or secrets are recorded in this report.
