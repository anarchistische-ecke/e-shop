#!/usr/bin/env python3
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request

def run(args, **kwargs):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=40, **kwargs).stdout.strip()

def main(repo):
    tag = secrets.token_hex(5)
    net = f"storage-policy-{tag}"
    container = f"storage-policy-minio-{tag}"
    bucket = f"storage-policy-test-{tag}"
    key, secret = f"synthetic{tag}", f"scratch-only-{tag}"
    storage_env = {
        "DIRECTUS_STORAGE_S3_KEY": key,
        "DIRECTUS_STORAGE_S3_SECRET": secret,
        "DIRECTUS_STORAGE_S3_BUCKET": bucket,
    }
    compose_env = {
        **os.environ,
        **storage_env,
        "DIRECTUS_KEY": "audit-storage-key",
        "DIRECTUS_SECRET": "audit-storage-secret",
        "DIRECTUS_ADMIN_EMAIL": "storage-audit@example.test",
        "DIRECTUS_ADMIN_PASSWORD": "scratch-not-a-real-password",
    }
    minio_image = "minio/minio:RELEASE.2025-09-07T16-13-09Z"
    mc_image = "minio/mc:RELEASE.2025-08-13T08-35-41Z"
    run(["docker", "network", "create", net])
    started = False
    try:
        run(["docker", "run", "-d", "--name", container, "--network", net, "--network-alias", "storage",
             "-p", "127.0.0.1::9000", "-e", f"MINIO_ROOT_USER={key}", "-e", f"MINIO_ROOT_PASSWORD={secret}",
             minio_image, "server", "/data"])
        started = True
        binding = run(["docker", "port", container, "9000/tcp"])
        assert binding.startswith("127.0.0.1:")
        origin = f"http://{binding}"
        port = binding.split(":")[-1]
        opener = build_opener(ProxyHandler({}))

        def fetch(path, method="GET"):
            try:
                with opener.open(Request(f"{origin}/{path}", method=method), timeout=3) as response:
                    return response.status, response.read()
            except HTTPError as exc:
                return exc.code, exc.read()

        for _ in range(50):
            try:
                if fetch("minio/health/ready")[0] == 200:
                    break
            except (URLError, OSError):
                pass
            time.sleep(0.25)
        else:
            raise RuntimeError("Scratch MinIO did not become ready")

        def mc(command):
            shell = (
                f'/usr/bin/mc alias set scratch http://storage:9000 "{key}" "{secret}" >/dev/null\n'
                + command
            )
            return run(["docker", "run", "--rm", "--network", net, "--entrypoint", "/bin/sh",
                        mc_image, "-ec", shell])

        data = "synthetic media policy"
        paths = {
            "products/proof.png", "categories/proof.png", "media/products/proof.png", "media/categories/proof.png",
            "nested/derivatives/products/proof.png", "nested/derivatives/categories/proof.png",
            "550e8400-e29b-41d4-a716-446655440000.png",
            "media-upload-pending/products/proof.png", "media/media-upload-pending/proof.png",
            "media/root/proof.png", "products-extra/proof.png",
        }
        root_key = "550e8400-e29b-41d4-a716-446655440000.png"
        mc("\n".join([
            f"/usr/bin/mc mb scratch/{bucket}",
            f'printf "%s" "{data}" >/tmp/synthetic',
            *(f"/usr/bin/mc cp /tmp/synthetic scratch/{bucket}/{path}" for path in sorted(paths)),
        ]))

        def init(prefix):
            mc(f"/usr/bin/mc anonymous set download scratch/{bucket}")
            assert fetch(f"{bucket}/{root_key}") == (200, data.encode())
            assert fetch(f"{bucket}/?list-type=2")[0] == 200
            env = {**compose_env, "MEDIA_DERIVATIVES_PATH_PREFIX": prefix}
            config = json.loads(run(["docker", "compose", "-f", str(repo / "directus/docker-compose.yml"),
                                     "config", "--format", "json"], env=env))
            service = config["services"]["storage-init"]
            entrypoint, *args = service["entrypoint"]
            runtime_env = [part for pair in service["environment"].items() for part in ("-e", "=".join(pair))]
            assert "http://storage:9000" in args[-1]
            args[-1] = args[-1].replace("$$", "$")
            run(["docker", "run", "--rm", "--network", net, *runtime_env,
                 "--entrypoint", entrypoint, service["image"], *args])
            normalized = prefix.strip("/") or "media"
            allowed = {"products/proof.png", "categories/proof.png",
                       f"{normalized}/products/proof.png", f"{normalized}/categories/proof.png"}
            for path in sorted(paths):
                url_path = f"{bucket}/{path}"
                expected = 200 if path in allowed else 403
                actual, body = fetch(url_path)
                assert actual == expected, (url_path, expected, actual)
                assert fetch(url_path, "HEAD")[0] == expected, (url_path, "HEAD", expected)
                if expected == 200:
                    assert body == data.encode(), path
            assert fetch(f"{bucket}/?list-type=2")[0] == 403
            print(f"{normalized}: 4 anonymous GET/HEAD successes, 7 denials, ListBucket 403")

        init("")
        init("/nested/derivatives//")
        assert mc(f"/usr/bin/mc cat scratch/{bucket}/{root_key}") == data
        shared = mc(f"/usr/bin/mc share download --expire 15m scratch/{bucket}/{root_key}")
        presigned = re.search(r"Share:\s+(http://storage:9000/\S+)", shared)
        assert presigned
        result = run(["curl", "--silent", "--show-error", "--fail", "--noproxy", "*",
                      "--connect-to", f"storage:9000:127.0.0.1:{port}", presigned[1]])
        assert result == data
        print("Private root CMS object retained authenticated and presigned reads")
    finally:
        if started:
            run(["docker", "rm", "-fv", container])
        run(["docker", "network", "rm", net])

if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
