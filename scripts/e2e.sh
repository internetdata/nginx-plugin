#!/bin/bash
# The module in real nginx, each beside the others: nginx's own image with both of its JavaScript engines, through
# js_access, and the releases Debian and Ubuntu package, through auth_request.
#   bash scripts/e2e.sh [<nginx image> | <nginx image>+njs | debian:<tag> | ubuntu:<tag>]...
set -euo pipefail

node="${NODE_IMAGE:-node:24-slim}"
servers=("$@")
[ "${#servers[@]}" -gt 0 ] || servers=(nginx:1.31.11 nginx:1.31.11+njs debian:trixie-20261123-slim ubuntu:24.04)

here="$(cd "$(dirname "$0")/.." && pwd)"
network="internetdata-nginx-$$"
work="$(mktemp -d)"
trap 'docker ps -aq --filter "network=$network" | xargs -r docker rm -f > /dev/null; docker network rm "$network" > /dev/null; rm -rf "$work"' EXIT
docker network create "$network" > /dev/null
subnet="$(docker network inspect -f '{{(index .IPAM.Config 0).Subnet}}' "$network")"
echo 'staff:{PLAIN}secret' > "$work/staff"
chmod -R a+rX "$work"

# One server's nginx.conf: <host> <load line> <http lines> <server line> <what a checked location has>.
config() {
    cat <<CONF
$2
events {}
http {
    access_log off;
    resolver 127.0.0.11;
    set_real_ip_from $subnet;
    real_ip_header X-Forwarded-For;
    include /etc/nginx/internetdata/internetdata.conf;
    $3
    js_var \$internetdata_api_key test-key;
    js_var \$internetdata_base_url http://api-$1:9001/;

    server { listen 80; server_name plain.test; location / { proxy_pass http://stand-in:9002; } }
    server {
        listen 80; server_name tag.test; $4
        js_fetch_timeout 1s;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
    server {
        listen 80; server_name fastcgi.test; $4
        location / { $5 include /etc/nginx/internetdata/fastcgi.conf; fastcgi_pass stand-in:9003; }
    }
    server {
        listen 80; server_name refuse.test; $4
        location / {
            set \$internetdata_block "VPN tor";
            set \$internetdata_block_countries "KP, SE";
            set \$internetdata_block_asns "AS15169";
            set \$internetdata_allow_ips "203.0.113.0/24, 2001:db8::1";
            $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002;
        }
        location /open { proxy_pass http://stand-in:9002; }
        location /login {
            set \$internetdata_block_countries GB;
            $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002;
        }
        location /staff {
            satisfy any;
            auth_basic staff;
            auth_basic_user_file /etc/nginx/staff;
            set \$internetdata_block vpn;
            $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002;
        }
    }
    server {
        listen 80; server_name log.test; $4
        set \$internetdata_block vpn;
        set \$internetdata_allow_countries "US CA";
        set \$internetdata_block_companies "Example Hosting, Inc.; 31173.SE";
        set \$internetdata_action log;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
        # nginx refuses to list a folder, which is no refusal of ours.
        location /listing/ { $5 alias /etc/nginx/; }
    }
    server {
        listen 80; server_name other.test; $4
        set \$internetdata_api_key test-key-2;
        set \$internetdata_cache_ttl 0;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
    server {
        listen 80; server_name quiet.test; $4
        set \$internetdata_block vpn;
        set \$internetdata_action log;
        set \$internetdata_forward off;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
    server {
        listen 80; server_name closed.test; $4
        set \$internetdata_fail_closed on;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
    server {
        listen 80; server_name trial.test; $4
        set \$internetdata_fail_closed on;
        set \$internetdata_action log;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
    server {
        listen 80; server_name broken.test; $4
        set \$internetdata_block proxies;
        location / { $5 include /etc/nginx/internetdata/proxy.conf; proxy_pass http://stand-in:9002; }
    }
}
CONF
}

run() {
    local asked="$1" image="${1%+njs}" host="${1//[.:+]/-}" route=js_access packaged
    host="${host%%-20*}"
    case "$asked" in
        debian:* | ubuntu:*)
            image="internetdata-nginx-test:$host" route=auth_request
            docker build -q -t "$image" - > /dev/null <<DOCKER
FROM ${asked}
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends nginx libnginx-mod-http-js ca-certificates > /dev/null
CMD ["nginx", "-g", "daemon off;"]
DOCKER
            config "$host" "include /etc/nginx/modules-enabled/*.conf;" "" "include /etc/nginx/internetdata/auth.conf;" \
                "auth_request /internetdata/check;" > "$work/$host.conf"
            ;;
        *)
            local engine=qjs
            [ "$asked" = "$image" ] || engine=njs
            config "$host" "load_module modules/ngx_http_js_module.so;" "js_engine $engine;" "" "js_access internetdata.access;" \
                > "$work/$host.conf"
            ;;
    esac
    echo "$network-$host" > "$work/$asked.name"
    docker run --rm --detach --name "$network-$host" --network "$network" --network-alias "$host" \
        -v "$here:/etc/nginx/internetdata:ro" -v "$work/$host.conf:/etc/nginx/nginx.conf:ro" \
        -v "$work/staff:/etc/nginx/staff:ro" "$image" > /dev/null
    docker run --rm --network "$network" -v "$here/scripts/visit.mjs:/visit.mjs:ro" "$node" node /visit.mjs "$host" "$route" || return 1
    packaged="$(docker logs "$network-$host" 2>&1; docker exec "$network-$host" sh -c 'cat /var/log/nginx/error.log 2> /dev/null' || true)"
    grep -qF 'internetdata: $internetdata_block is "proxies", and proxies is none of vpn' <<< "$packaged" ||
        { echo "the log never said which setting is wrong"; return 1; }
    grep -qF 'which crawlers are genuine' <<< "$packaged" || { echo "the log never warned of refusing a search engine"; return 1; }
}

aliases=()
for asked in "${servers[@]}" ; do
    alias="${asked//[.:+]/-}"
    aliases+=(--network-alias "api-${alias%%-20*}")
done
docker run --rm --detach --network "$network" --network-alias stand-in "${aliases[@]}" \
    -v "$here/scripts/stand-in.mjs:/stand-in.mjs:ro" "$node" node /stand-in.mjs > /dev/null
declare -A runs
for asked in "${servers[@]}" ; do
    run "$asked" > "$work/$asked.log" 2>&1 &
    runs[$asked]=$!
done
failed=0
for asked in "${servers[@]}" ; do
    if wait "${runs[$asked]}"; then
        echo "ok: $asked runs the module ($(tail -1 "$work/$asked.log"))"
        continue
    fi
    failed=1
    { echo "$asked:"; cat "$work/$asked.log"; } >&2
    # In nginx's own image that file is the terminal, which a plain cat would wait on.
    name="$(cat "$work/$asked.name" 2> /dev/null)" &&
        { docker logs "$name" 2>&1; docker exec "$name" sh -c 'cat /var/log/nginx/error.log 2> /dev/null'; } |
            grep -vE 'notice|docker-entrypoint' | tail -20 >&2 || true
done
exit "$failed"
