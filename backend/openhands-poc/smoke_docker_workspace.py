"""Local, disposable DockerWorkspace smoke test; no LLM or app secrets required."""

import json
import platform
import sys

from openhands.workspace import DockerWorkspace

SERVER_IMAGE = "ghcr.io/openhands/agent-server:1.73.1-python"
SMOKE_COMMAND = (
    "python -c \"from pathlib import Path; "
    "p = Path('/workspace/openhands-poc-smoke.txt'); "
    "p.write_text('openhands-docker-workspace-ok\\n', encoding='utf-8'); "
    "print(p.read_text(encoding='utf-8').strip())\""
)


def detect_platform() -> str:
    machine = platform.machine().lower()
    if "arm" in machine or "aarch64" in machine:
        return "linux/arm64"
    return "linux/amd64"


def main() -> int:
    result_data = {
        "image": SERVER_IMAGE,
        "platform": detect_platform(),
        "workspace": "/workspace",
        "public": False,
        "host_mounts": [],
        "llm_credentials_required": False,
    }

    try:
        # DockerWorkspace starts a disposable Agent Server container, generates
        # a per-workspace session key, and removes the container on context exit.
        # Do not add host volumes, forwarded secrets, or public port binding here.
        with DockerWorkspace(
            server_image=SERVER_IMAGE,
            platform=detect_platform(),
            public=False,
            volumes=[],
            forward_env=[],
            health_check_timeout=180.0,
        ) as workspace:
            command_result = workspace.execute_command(SMOKE_COMMAND)
            result_data["working_dir"] = str(workspace.working_dir)
            result_data["exit_code"] = command_result.exit_code
            result_data["stdout"] = command_result.stdout.strip()

            if command_result.exit_code != 0:
                raise RuntimeError("The disposable workspace command failed.")
            if "openhands-docker-workspace-ok" not in command_result.stdout:
                raise RuntimeError("The workspace did not return the expected marker.")

        result_data["status"] = "passed"
        result_data["container_cleanup"] = "context manager exited"
        print(json.dumps(result_data, indent=2))
        return 0
    except Exception as error:  # noqa: BLE001 - emit a concise local diagnostic
        result_data["status"] = "failed"
        result_data["error_type"] = type(error).__name__
        result_data["error"] = str(error)[:500]
        print(json.dumps(result_data, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
