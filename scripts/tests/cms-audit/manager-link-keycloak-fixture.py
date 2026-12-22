#!/usr/bin/env python3
"""Generate a synthetic Keycloak 26.5.5 manager-link fixture into a scratch dir.

Usage: manager-link-keycloak-fixture.py <scratch-dir>

Writes:
  <scratch-dir>/cms-manager-link-audit-realm.json  (Keycloak realm import)
  <scratch-dir>/.env.manager-link                  (0600 dotenv credentials)

All credentials are synthetic and unique per run. Never reuse for production.
"""

import json
import os
import secrets
import sys

REALM = "cms-manager-link-audit"
CLIENT_ID = "cms-manager-link-storefront"
LOOPBACK_ORIGIN = "http://localhost:13086"
REDIRECT_URI = "http://localhost:13086/*"
KEYCLOAK_VERSION = "26.5.5"


def build_realm(username: str, password: str, email: str) -> dict:
    return {
        "realm": REALM,
        "enabled": True,
        # NONE is only acceptable for this isolated container fixture.
        "sslRequired": "NONE",
        "registrationAllowed": False,
        "roles": {
            "realm": [
                {
                    "name": "MANAGER",
                    "description": "Synthetic manager role; resource server normalizes to ROLE_MANAGER.",
                }
            ]
        },
        "clients": [
            {
                "clientId": CLIENT_ID,
                "name": "CMS Manager Link Storefront",
                "enabled": True,
                "protocol": "openid-connect",
                "publicClient": True,
                "standardFlowEnabled": True,
                "implicitFlowEnabled": False,
                "directAccessGrantsEnabled": False,
                "serviceAccountsEnabled": False,
                "rootUrl": LOOPBACK_ORIGIN,
                "baseUrl": LOOPBACK_ORIGIN,
                "redirectUris": [REDIRECT_URI],
                "webOrigins": [LOOPBACK_ORIGIN],
                "attributes": {
                    "pkce.code.challenge.method": "S256",
                },
                "defaultClientScopes": ["profile", "email", "roles", "web-origins"],
            }

        ],
        "users": [
            {
                "username": username,
                "email": email,
                "enabled": True,
                "emailVerified": True,
                "firstName": "Manager",
                "lastName": "Link",
                "requiredActions": [],
                "credentials": [
                    {
                        "type": "password",
                        "value": password,
                        "temporary": False,
                    }
                ],
                "realmRoles": ["MANAGER"],
            }
        ],
    }


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        sys.stderr.write(
            "usage: manager-link-keycloak-fixture.py <scratch-dir>\n"
        )
        return 2

    scratch_dir = argv[1]
    os.makedirs(scratch_dir, exist_ok=True)

    suffix = secrets.token_hex(8)  # lowerhex
    username = f"manager-link-{suffix}"
    email = f"{username}@example.test"
    password = secrets.token_urlsafe(32)

    realm = build_realm(username, password, email)
    realm_path = os.path.join(scratch_dir, f"{REALM}-realm.json")
    with open(realm_path, "w", encoding="utf-8") as fh:
        json.dump(realm, fh, indent=2, sort_keys=False)
        fh.write("\n")

    env_path = os.path.join(scratch_dir, ".env.manager-link")
    fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(f"CMS_MANAGER_LINK_USERNAME={username}\n")
        fh.write(f"CMS_MANAGER_LINK_PASSWORD={password}\n")
        fh.write(f"CMS_MANAGER_LINK_EMAIL={email}\n")
    os.chmod(env_path, 0o600)

    # Do not print secrets; just note paths.
    sys.stdout.write(
        f"wrote {realm_path} and {env_path} (keycloak {KEYCLOAK_VERSION} fixture)\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
