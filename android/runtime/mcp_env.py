"""Restore only this server's private variables, without secrets in argv."""

import json
import os
import re
import sys

slot, cmd, *args = sys.argv[1:]
if not re.fullmatch(r"BEM_STUDIO_PRIVATE_MCP_\d+", slot):
    raise SystemExit("Invalid MCP environment slot")
env = json.loads(os.environ.pop(slot))
os.execvpe(cmd, [cmd, *args], {**os.environ, **env})
