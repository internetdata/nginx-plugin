#!/bin/bash
# Packs what nginx loads into internetdata-nginx.tar.gz, the release's download.
set -euo pipefail
cd "$(dirname "$0")/.."
tar -czf internetdata-nginx.tar.gz --owner=0 --group=0 --mode=u=rwX,go=rX \
    internetdata.js internetdata.conf auth.conf proxy.conf fastcgi.conf LICENSE
