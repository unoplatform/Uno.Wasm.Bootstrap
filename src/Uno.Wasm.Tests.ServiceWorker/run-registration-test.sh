#!/bin/bash
# usage: run-registration-test.sh <wwwroot of the RayTracer> <wwwroot of the RayTracer published with WasmShellEnableServiceWorker=false>
set -e

cd "$(dirname "${BASH_SOURCE[0]}")"
npm install --no-audit --no-fund

node registration.js "$1" "$2" 8005
