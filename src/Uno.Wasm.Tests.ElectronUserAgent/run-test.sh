#!/bin/bash
# usage: run-test.sh <published wwwroot of the RayTracer sample>
set -e

cd "$(dirname "${BASH_SOURCE[0]}")"
npm install --no-audit --no-fund

node app.js "$1" 8004
