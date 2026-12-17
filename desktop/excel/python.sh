#!/bin/sh
ASIDE_PYTHON_HOME="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
unset PYTHONPATH
export PYTHONHOME="$ASIDE_PYTHON_HOME"
exec "$ASIDE_PYTHON_HOME/bin/python3.13" -B -s "$@"
