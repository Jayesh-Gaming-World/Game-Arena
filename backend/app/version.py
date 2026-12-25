import json
import os
import re
from pathlib import Path

from fastapi import APIRouter, Response

router = APIRouter()
ROOT = Path(__file__).resolve().parents[2]


def read_build():
    manifest = ROOT / "web" / "build-info.json"
    if manifest.is_file():
        build = json.loads(manifest.read_text())
        # Container builds may only receive Vercel metadata at runtime.
        # Keep the embedded ID so stale clients still detect a new bundle.
        if os.getenv("VERCEL_ENV"):
            build["environment"] = os.environ["VERCEL_ENV"]
            sha = os.getenv("VERCEL_GIT_COMMIT_SHA", "")
            if not build.get("revision") and re.fullmatch("[a-f0-9]{40}", sha):
                build["revision"] = sha
        return build
    # Serverless functions may be packaged separately from the web output.
    package = ROOT / "package.json"
    sha = os.getenv("VERCEL_GIT_COMMIT_SHA", "")
    return {
        "revision": sha if re.fullmatch("[a-f0-9]{40}", sha) else None,
        "id": os.getenv("VERCEL_DEPLOYMENT_ID"),
        "environment": os.getenv("VERCEL_ENV", "local"),
        "version": json.loads(package.read_text())["version"] if package.is_file() else None,
        "builtAt": None, "dirty": False, "protocol": 1,
    }


BUILD = read_build()


def build_label():
    revision = BUILD["revision"]
    return (revision or "unknown") + ("-dirty" if BUILD["dirty"] else "") + "@" + (BUILD["id"] or "unknown")


@router.get("/api/version")
def version(response: Response):
    response.headers["Cache-Control"] = "no-store"
    return BUILD
