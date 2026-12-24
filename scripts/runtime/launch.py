"""BEM Studio's local stdio launcher, copied into each server's directory."""
import os
from pathlib import Path
import runpy
import sys


def main():
    root = Path(__file__).resolve().parent
    module = {"blender-community": "blender_mcp", "blender-official": "blmcp"}[root.name]
    sys.path.insert(0, str(root / "server"))
    sys.dont_write_bytecode = True
    # Both bridges speak directly to the local Blender add-on. Do not inherit
    # a workspace .env file or perform update checks in a packaged installation.
    os.environ.update(
        BLENDER_HOST="127.0.0.1",
        BLENDER_MCP_HOST="127.0.0.1",
        BLENDERMCP_NO_UPDATE_CHECK="1",
        BLENDER_MCP_DISABLE_TELEMETRY="1",
        PYTHON_DOTENV_DISABLED="1",
    )
    if not (root / "server" / module / "__main__.py").is_file():
        raise SystemExit(f"Missing runtime for {root.name}. Repair the Studio installation.")
    runpy.run_module(module, run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    main()
