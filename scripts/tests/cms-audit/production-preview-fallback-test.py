import json
import os
from pathlib import Path
import re
import subprocess

preview = "https://preview.example.test"
storefront = "https://storefront.example.test"
site = "https://site.example.test"
cases = (
    ("explicit", preview, storefront, site, preview),
    ("storefront fallback", "", storefront, site, storefront),
    ("site fallback", "", "", site, site),
    ("no cross-origin frame", "", "", "", ""),
)
names = ("DIRECTUS_STOREFRONT_OPS_PREVIEW_BASE_URL", "STOREFRONT_PUBLIC_URL", "REACT_APP_SITE_URL")

for filename in ("docker-compose.prod.yml", "docker-compose.runtime-slot.yml"):
    text = Path(filename).read_text()
    required = re.findall(r"\$\{([A-Z_0-9]+):\?", text)
    base = {key: os.environ[key] for key in ("HOME", "PATH")}
    base.update({key: "19884" if key.endswith("_PORT") else "audit" for key in required})
    base["RUNTIME_RELEASE_DIR"] = str(Path.cwd())
    for label, explicit, public, site_url, expected in cases:
        env = base | dict(zip(names, (explicit, public, site_url)))
        result = subprocess.run(
            ["docker", "compose", "--env-file", "/dev/null", "-f", filename, "config",
             "--format", "json", "--no-env-resolution"],
            env=env, capture_output=True, timeout=15, text=True,
        )
        if result.returncode:
            raise SystemExit(result.stderr)
        directus = json.loads(result.stdout)["services"]["directus"]["environment"]
        assert directus["STOREFRONT_OPS_PREVIEW_BASE_URL"] == expected, (filename, label)
        assert directus["CONTENT_SECURITY_POLICY_DIRECTIVES__FRAME_SRC"].split() == (
            ["'self'", "blob:", expected] if expected else ["'self'", "blob:"]
        ), (filename, label)
        print(f"{filename} {label}: passed")
