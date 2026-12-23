"""Hardened local-only Docker smoke test for the pinned OpenHands Agent Server.

This test uses an internal Docker network (no external egress), applies resource
limits before running any workspace command, and inspects the actual container
configuration. It does not create an agent conversation or call an LLM.
"""

import json
import platform
import subprocess
import sys
import uuid

from openhands.workspace import DockerWorkspace

SERVER_IMAGE = "ghcr.io/openhands/agent-server:1.73.1-python"
MEMORY_BYTES = 2 * 1024 * 1024 * 1024
CPU_COUNT = 1.0
PIDS_LIMIT = 256
NETWORK_NAME = f"free-ai-agent-openhands-poc-{uuid.uuid4().hex[:10]}"


def run_docker(*args: str) -> str:
    result = subprocess.run(
        ["docker", *args],
        check=False,
        capture_output=True,
        text=True,
        timeout=30,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()[:500]
        raise RuntimeError(f"docker {' '.join(args[:2])} failed: {detail}")
    return result.stdout.strip()


def detect_platform() -> str:
    machine = platform.machine().lower()
    return "linux/arm64" if "arm" in machine or "aarch64" in machine else "linux/amd64"


def inspect_and_assert_container(container_id: str) -> dict:
    raw = run_docker("inspect", container_id)
    inspected = json.loads(raw)[0]
    host = inspected["HostConfig"]
    config = inspected["Config"]

    if host.get("Privileged") is not False:
        raise RuntimeError("The OpenHands container must not be privileged.")
    if host.get("Binds") or inspected.get("Mounts"):
        raise RuntimeError("The OpenHands container must not have host mounts.")
    if host.get("NetworkMode") != NETWORK_NAME:
        raise RuntimeError("The OpenHands container is not on the isolated network.")
    if int(host.get("Memory") or 0) < MEMORY_BYTES:
        raise RuntimeError("The OpenHands container memory limit was not applied.")
    if int(host.get("NanoCpus") or 0) < int(CPU_COUNT * 1_000_000_000):
        raise RuntimeError("The OpenHands container CPU limit was not applied.")
    if not 0 < int(host.get("PidsLimit") or 0) <= PIDS_LIMIT:
        raise RuntimeError("The OpenHands container PID limit is missing or too high.")

    bindings = host.get("PortBindings") or {}
    for entries in bindings.values():
        for entry in entries or []:
            if entry.get("HostIp") not in ("127.0.0.1", "::1"):
                raise RuntimeError("The OpenHands server port is not loopback-only.")

    network = run_docker("network", "inspect", NETWORK_NAME)
    network_info = json.loads(network)[0]
    if network_info.get("Internal") is not True:
        raise RuntimeError("The Docker network does not have internal isolation enabled.")

    # Report environment variable names only; never print values or session keys.
    env_names = sorted(
        item.split("=", 1)[0]
        for item in (config.get("Env") or [])
        if "=" in item
    )
    return {
        "privileged": host.get("Privileged"),
        "host_mounts": len(inspected.get("Mounts") or []),
        "network_internal": network_info.get("Internal"),
        "network_mode": host.get("NetworkMode"),
        "memory_limit_bytes": host.get("Memory"),
        "nano_cpus": host.get("NanoCpus"),
        "pids_limit": host.get("PidsLimit"),
        "published_ports_loopback_only": True,
        "container_environment_variable_names": env_names,
    }


def main() -> int:
    result = {
        "image": SERVER_IMAGE,
        "platform": detect_platform(),
        "public": False,
        "host_mounts_requested": [],
        "forwarded_environment_variables": [],
        "network_egress": "blocked",
        "agent_conversation_created": False,
        "llm_called": False,
    }
    network_created = False

    try:
        run_docker(
            "network", "create", "--driver", "bridge", "--internal", NETWORK_NAME
        )
        network_created = True

        # DockerWorkspace publishes only to 127.0.0.1 when public=False.
        # The internal network has no external route. Resource limits are
        # applied immediately after startup, before any workspace command.
        with DockerWorkspace(
            server_image=SERVER_IMAGE,
            platform=detect_platform(),
            public=False,
            volumes=[],
            forward_env=[],
            network=NETWORK_NAME,
            health_check_timeout=180.0,
        ) as workspace:
            container_id = getattr(workspace, "_container_id", None)
            if not isinstance(container_id, str) or not container_id:
                raise RuntimeError("The SDK did not expose its disposable container ID.")

            run_docker(
                "update",
                "--memory",
                str(MEMORY_BYTES),
                "--memory-swap",
                str(MEMORY_BYTES),
                "--cpus",
                str(CPU_COUNT),
                "--pids-limit",
                str(PIDS_LIMIT),
                container_id,
            )
            result["container_policy"] = inspect_and_assert_container(container_id)

            # Confirm a direct external TCP connection cannot leave the sandbox.
            egress_probe = (
                'python -c "import socket; '
                "s=socket.socket(); s.settimeout(3); "
                "rc=s.connect_ex(('1.1.1.1',443)); s.close(); "
                "print('egress-available' if rc == 0 else 'egress-blocked')" 
                '"'
            )
            probe = workspace.execute_command(egress_probe)
            if probe.exit_code != 0 or "egress-blocked" not in probe.stdout:
                raise RuntimeError("The isolated workspace can reach an external IP.")

            smoke = workspace.execute_command(
                "python -c \"from pathlib import Path; "
                "p=Path('/workspace/openhands-hardened-smoke.txt'); "
                "p.write_text('openhands-hardened-workspace-ok\\\\n',encoding='utf-8'); "
                "print(p.read_text(encoding='utf-8').strip())\""
            )
            if smoke.exit_code != 0 or "openhands-hardened-workspace-ok" not in smoke.stdout:
                raise RuntimeError("The harmless workspace file test failed.")

            result["exit_code"] = smoke.exit_code
            result["stdout"] = smoke.stdout.strip()

        remaining = subprocess.run(
            ["docker", "inspect", container_id],
            check=False,
            capture_output=True,
            text=True,
            timeout=15,
        )
        if remaining.returncode == 0:
            raise RuntimeError("The disposable Agent Server container was not removed.")

        result["status"] = "passed"
        result["container_cleanup"] = "container removal verified"
        print(json.dumps(result, indent=2))
        return 0
    except Exception as error:  # noqa: BLE001 - concise local diagnostic
        result["status"] = "failed"
        result["error_type"] = type(error).__name__
        result["error"] = str(error)[:500]
        print(json.dumps(result, indent=2), file=sys.stderr)
        return 1
    finally:
        if network_created:
            try:
                run_docker("network", "rm", NETWORK_NAME)
            except Exception as cleanup_error:  # noqa: BLE001
                print(
                    f"WARNING: could not remove temporary Docker network: {cleanup_error}",
                    file=sys.stderr,
                )


if __name__ == "__main__":
    raise SystemExit(main())
