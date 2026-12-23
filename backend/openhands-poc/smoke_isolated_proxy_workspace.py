"""Local-only OpenHands SDK smoke test behind a loopback proxy.

The Agent Server has no published host port and runs on an internal Docker
network. A narrowly configured Nginx container is the only bridge between the
host SDK process and the isolated Agent Server. This test creates no agent
conversation and calls no LLM.
"""

from __future__ import annotations

import json
import os
import platform
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.error import URLError
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from openhands.sdk.workspace import RemoteWorkspace

AGENT_IMAGE = "ghcr.io/openhands/agent-server:1.73.1-python"
PROXY_IMAGE = "nginx:1.27-alpine"
MEMORY_BYTES = 2 * 1024 * 1024 * 1024
CPU_LIMIT = "1.0"
PIDS_LIMIT = "256"
HEALTH_TIMEOUT_SECONDS = 180
RUN_ID = uuid.uuid4().hex[:12]
NETWORK = f"free-ai-agent-oh-{RUN_ID}"
AGENT_NAME = f"free-ai-agent-oh-agent-{RUN_ID}"
PROXY_NAME = f"free-ai-agent-oh-proxy-{RUN_ID}"


def docker(*args: str, input_text: str | None = None, timeout: int = 45) -> str:
    result = subprocess.run(
        ["docker", *args],
        input=input_text,
        check=False,
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if result.returncode:
        detail = (result.stderr or result.stdout).strip()[-1200:]
        raise RuntimeError(f"docker {' '.join(args[:3])} failed: {detail}")
    return result.stdout.strip()


def inspect_container(name: str) -> dict:
    return json.loads(docker("inspect", name))[0]


def wait_for_proxy(base_url: str, timeout: int) -> None:
    deadline = time.monotonic() + timeout
    last_error = "not attempted"
    while time.monotonic() < deadline:
        try:
            with urlopen(f"{base_url}/health", timeout=3) as response:
                if response.status == 200:
                    return
        except Exception as error:  # noqa: BLE001 - bounded readiness retry
            last_error = f"{type(error).__name__}: {error}"
        time.sleep(2)
    raise RuntimeError(f"Agent Server did not become healthy through proxy: {last_error}")


def assert_container_policy(agent: dict, network: dict) -> dict:
    host = agent["HostConfig"]
    if host.get("Privileged") is not False:
        raise RuntimeError("Agent Server must not run privileged.")
    if host.get("Binds") or agent.get("Mounts"):
        raise RuntimeError("Agent Server must not have host mounts.")
    if host.get("NetworkMode") != NETWORK:
        raise RuntimeError("Agent Server is not attached to the dedicated network.")
    if host.get("PortBindings"):
        raise RuntimeError("Agent Server must not publish any host port.")
    if int(host.get("Memory") or 0) < MEMORY_BYTES:
        raise RuntimeError("Agent Server memory limit missing.")
    if int(host.get("NanoCpus") or 0) < 1_000_000_000:
        raise RuntimeError("Agent Server CPU limit missing.")
    if int(host.get("PidsLimit") or 0) != int(PIDS_LIMIT):
        raise RuntimeError("Agent Server PID limit missing.")
    if "ALL" not in (host.get("CapDrop") or []):
        raise RuntimeError("Agent Server must drop all Linux capabilities.")
    if "no-new-privileges:true" not in (host.get("SecurityOpt") or []):
        raise RuntimeError("Agent Server must enable no-new-privileges.")
    if network.get("Internal") is not True:
        raise RuntimeError("Docker network must have Internal=true.")
    agent_networks = set((agent.get("NetworkSettings", {}).get("Networks") or {}).keys())
    if agent_networks != {NETWORK}:
        raise RuntimeError("Agent Server must be attached only to its dedicated internal network.")
    return {
        "privileged": host.get("Privileged"),
        "host_mounts": len(agent.get("Mounts") or []),
        "network_internal": network.get("Internal"),
        "agent_host_port_bindings": host.get("PortBindings") or {},
        "memory_limit_bytes": host.get("Memory"),
        "nano_cpus": host.get("NanoCpus"),
        "pids_limit": host.get("PidsLimit"),
        "cap_drop": host.get("CapDrop") or [],
        "security_options": host.get("SecurityOpt") or [],
        "agent_networks": sorted(agent_networks),
    }


def assert_proxy_policy(proxy: dict) -> dict:
    networks = set((proxy.get("NetworkSettings", {}).get("Networks") or {}).keys())
    if networks != {"bridge", NETWORK}:
        raise RuntimeError("Proxy must be attached only to the default bridge and this dedicated network.")
    ports = proxy.get("NetworkSettings", {}).get("Ports") or {}
    bindings = ports.get("80/tcp") or []
    if len(bindings) != 1 or bindings[0].get("HostIp") != "127.0.0.1":
        raise RuntimeError("Proxy must publish exactly one loopback-only host port.")
    return {
        "networks": sorted(networks),
        "host_binding": f"127.0.0.1:{bindings[0]['HostPort']}",
    }


def assert_proxy_requires_auth(base_url: str) -> None:
    request = Request(f"{base_url}/api/conversations/count", method="GET")
    try:
        with urlopen(request, timeout=5) as response:
            status = response.status
    except HTTPError as error:
        status = error.code
    if status != 401:
        raise RuntimeError(f"Unauthenticated Agent Server API request must return HTTP 401, got {status}.")


def main() -> int:
    agent_started = False
    proxy_started = False
    network_created = False
    workspace: RemoteWorkspace | None = None
    result: dict = {
        "agent_image": AGENT_IMAGE,
        "proxy_image": PROXY_IMAGE,
        "agent_conversation_created": False,
        "llm_called": False,
        "host_mounts": [],
        "forwarded_host_environment": [],
    }

    try:
        docker("network", "create", "--driver", "bridge", "--internal", NETWORK)
        network_created = True

        session_key = secrets.token_urlsafe(48)
        docker(
            "run", "--detach",
            "--name", AGENT_NAME,
            "--network", NETWORK,
            "--network-alias", "openhands-agent",
            "--memory", str(MEMORY_BYTES),
            "--memory-swap", str(MEMORY_BYTES),
            "--cpus", CPU_LIMIT,
            "--pids-limit", str(PIDS_LIMIT),
            "--security-opt", "no-new-privileges:true",
            "--cap-drop", "ALL",
            "--env", f"SESSION_API_KEY={session_key}",
            AGENT_IMAGE,
            "--host", "0.0.0.0", "--port", "8000",
        )
        agent_started = True

        # The proxy is loopback-only on the host and attached to the isolated
        # network solely to reach this fixed Agent Server DNS alias.
        docker(
            "run", "--detach",
            "--name", PROXY_NAME,
            "--network", "bridge",
            "--publish", "127.0.0.1::80",
            PROXY_IMAGE,
        )
        proxy_started = True
        docker("network", "connect", NETWORK, PROXY_NAME)

        nginx_config = """\
server {
    listen 80;
    server_name _;
    client_max_body_size 20m;

    location = /health {
        proxy_pass http://openhands-agent:8000/health;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_connect_timeout 5s;
        proxy_read_timeout 10s;
    }

    location / {
        limit_except GET POST PUT PATCH DELETE OPTIONS { deny all; }
        proxy_pass http://openhands-agent:8000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Session-API-Key $http_x_session_api_key;
        proxy_set_header Authorization $http_authorization;
        proxy_set_header Connection "";
        proxy_connect_timeout 10s;
        proxy_send_timeout 60s;
        proxy_read_timeout 600s;
        proxy_request_buffering off;
    }
}
"""
        docker(
            "exec", "-i", PROXY_NAME,
            "sh", "-c", "cat > /etc/nginx/conf.d/default.conf",
            input_text=nginx_config,
        )
        docker("exec", PROXY_NAME, "nginx", "-t")
        docker("exec", PROXY_NAME, "nginx", "-s", "reload")

        proxy = inspect_container(PROXY_NAME)
        proxy_policy = assert_proxy_policy(proxy)
        base_url = f"http://{proxy_policy['host_binding']}"
        wait_for_proxy(base_url, HEALTH_TIMEOUT_SECONDS)

        agent = inspect_container(AGENT_NAME)
        network_info = json.loads(docker("network", "inspect", NETWORK))[0]
        result["container_policy"] = assert_container_policy(agent, network_info)
        result["proxy_policy"] = proxy_policy
        assert_proxy_requires_auth(base_url)
        result["unauthenticated_api_status"] = 401

        workspace = RemoteWorkspace(
            working_dir="/workspace",
            host=base_url,
            api_key=session_key,
            auth_scheme="session_api_key",
            read_timeout=60,
        )

        command = workspace.execute_command(
            'python -c "print(\'OPENHANDS_ISOLATED_PROXY_OK\')"',
            timeout=30,
        )
        if command.exit_code != 0 or "OPENHANDS_ISOLATED_PROXY_OK" not in command.stdout:
            raise RuntimeError(f"SDK command test failed: {command.model_dump()}")
        result["command"] = command.model_dump()

        payload = b"OpenHands isolated proxy SDK test\n"
        upload = workspace.file_upload(payload, "/workspace/proxy-sdk-test.txt")
        if not upload.success:
            raise RuntimeError(f"SDK upload failed: {upload.model_dump()}")
        with tempfile.TemporaryDirectory() as temp_dir:
            destination = Path(temp_dir) / "downloaded-test.txt"
            download = workspace.file_download("/workspace/proxy-sdk-test.txt", destination)
            if not download.success or destination.read_bytes() != payload:
                raise RuntimeError(f"SDK download verification failed: {download.model_dump()}")
        result["upload"] = upload.model_dump()
        result["download"] = download.model_dump()
        result["file_content_verified"] = True

        # Prove the Agent Server itself has no direct external TCP route.
        egress = workspace.execute_command(
            'python -c "import socket; s=socket.socket(); s.settimeout(3); '
            "rc=s.connect_ex(('1.1.1.1',443)); s.close(); "
            "print('egress-available' if rc == 0 else 'egress-blocked')\"",
            timeout=15,
        )
        if egress.exit_code != 0 or "egress-blocked" not in egress.stdout:
            raise RuntimeError(f"Agent Server egress probe failed: {egress.model_dump()}")
        result["agent_egress"] = "blocked"

        result["status"] = "passed"
        print(json.dumps(result, indent=2))
        return 0

    except Exception as error:  # noqa: BLE001 - concise local diagnostic
        result["status"] = "failed"
        result["error_type"] = type(error).__name__
        result["error"] = str(error)[:1200]
        print(json.dumps(result, indent=2), file=sys.stderr)
        return 1

    finally:
        if workspace is not None:
            try:
                workspace.reset_client()
            except Exception:
                pass
        for name, started in ((PROXY_NAME, proxy_started), (AGENT_NAME, agent_started)):
            if started:
                subprocess.run(
                    ["docker", "rm", "--force", name],
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
        if network_created:
            subprocess.run(
                ["docker", "network", "rm", NETWORK],
                check=False,
                capture_output=True,
                text=True,
                timeout=30,
            )


if __name__ == "__main__":
    raise SystemExit(main())
