# [<img src="https://s3.internetdata.io/internetdata-public/brand/mark.svg" alt="InternetData" height="28"/>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin) InternetData nginx Module

[![release](https://img.shields.io/github/v/release/internetdata/nginx-plugin)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/internetdata/nginx-plugin)](LICENSE)

The official [InternetData](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin) module for nginx. It looks up every visitor's IP address before their request reaches your app, and hands the app their country, network and company in request headers. It can refuse visitors by any of those, or by whether they come through a VPN, a proxy or Tor.

It's written in [njs](https://nginx.org/en/docs/njs/), the JavaScript that nginx runs itself, so there's nothing to compile. Lookups go to the InternetData API. To keep them on your own server, load our databases with [nginx's GeoIP2 module](https://docs.internetdata.io/integrations/nginx?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin) instead.

## Getting Started

1. Create a free API key, with no card, in the [InternetData console](https://app.internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin).
2. Install nginx's JavaScript module. nginx's own packages call it `nginx-module-njs`, and its Docker image has it. On Debian's or Ubuntu's nginx, see [Debian and Ubuntu packages](#debian-and-ubuntu-packages).
3. Download this module:

```bash
sudo mkdir -p /etc/nginx/internetdata
curl -fsSL https://github.com/internetdata/nginx-plugin/releases/latest/download/internetdata-nginx.tar.gz |
  sudo tar -xz -C /etc/nginx/internetdata
```

4. Load it in `nginx.conf`, with your key and the visitors to refuse:

```nginx
load_module modules/ngx_http_js_module.so;

events {}

http {
    resolver 1.1.1.1 8.8.8.8;
    resolver_timeout 3s;
    js_engine qjs;
    include /etc/nginx/internetdata/internetdata.conf;

    js_var $internetdata_api_key "YOUR_API_KEY";
    js_var $internetdata_block "tor";
    js_var $internetdata_block_countries "CU IR KP";

    server {
        listen 80;
        server_name shop.example.com;

        location / {
            js_access internetdata.access;
            include /etc/nginx/internetdata/proxy.conf;
            proxy_set_header Host $host;
            proxy_pass http://127.0.0.1:3000;
        }
    }
}
```

5. Check and load it: `sudo nginx -t && sudo nginx -s reload`.

`resolver` is where nginx looks up the API's own address: your network's DNS server, or a public one as above. With no rules, the module refuses no one and only tells your app who each visitor is. A location without `js_access` isn't checked, but give it `proxy.conf` too where it reaches the same app: that file is what drops the headers a visitor makes up.

Where a location has `satisfy any` and a password, a visitor the module lets through still needs the password, and one it refuses stays refused.

Keep the line with your key in a file only root can read, and `include` it: nginx reads its configuration as root.

### Debian and Ubuntu packages

`sudo apt install libnginx-mod-http-js` installs an older njs, without `js_access`. nginx asks the module through `auth_request` there. Leave out `load_module` and `js_engine`, include `auth.conf` in the `server` block, and use `auth_request` in place of `js_access`:

```nginx
    server {
        listen 80;
        server_name shop.example.com;
        include /etc/nginx/internetdata/auth.conf;

        location / {
            auth_request /internetdata/check;
            include /etc/nginx/internetdata/proxy.conf;
            proxy_set_header Host $host;
            proxy_pass http://127.0.0.1:3000;
        }
    }
```

On this route, `set` a setting in a location and never in the `server` block, whose `set` lines nginx runs again for the check. And don't combine it with `satisfy any`, where a visitor who passes the check would be let past a password.

### PHP and other FastCGI apps

For a location with `fastcgi_pass`, put `include /etc/nginx/internetdata/fastcgi.conf;` in place of the `proxy.conf` line. Give the whole path: `fastcgi.conf` alone is nginx's own file, and with that one a visitor could send these headers themselves. PHP then reads `$_SERVER['HTTP_X_INTERNETDATA_COUNTRY']`.

### Behind a load balancer or CDN

Have nginx's [realip module](https://nginx.org/en/docs/http/ngx_http_realip_module.html) take the visitor's address from the proxy in front, trusting only that proxy's ranges. The module looks up the address it sets:

```nginx
    set_real_ip_from 10.0.0.0/8;
    real_ip_header X-Forwarded-For;
    real_ip_recursive on;
```

## Read the visitor

Your app gets a header for each thing that is known, and none for what isn't. A header the visitor sends under one of these names never reaches it, so it can trust them. (nginx drops one spelled with underscores or dots by itself: leave `underscores_in_headers` off and `ignore_invalid_headers` on, as they are by default.) Each is also an nginx variable, for a log format or a rule of your own.

| Header | Variable | Example | What it holds |
| --- | --- | --- | --- |
| `X-InternetData-Country` | `$internetdata_country` | `NL` | Where the address is, as a two-letter code |
| `X-InternetData-City` | `$internetdata_city` | `Amsterdam` | The city, in UTF-8 |
| `X-InternetData-ASN` | `$internetdata_asn` | `39351` | The AS number of the network |
| `X-InternetData-AS-Name` | `$internetdata_as_name` | `31173 Services AB` | Who runs that network |
| `X-InternetData-Network-Type` | `$internetdata_network_type` | `hosting` | `isp`, `hosting`, `business`, `education` or `government` |
| `X-InternetData-Company` | `$internetdata_company` | `31173 Services Netherlands` | The company behind the address |
| `X-InternetData-Company-Domain` | `$internetdata_company_domain` | `31173.se` | Its domain |
| `X-InternetData-Company-Type` | `$internetdata_company_type` | `business` | What kind of organization it is |
| `X-InternetData-VPN` | `$internetdata_vpn` | `1` | `1` for a VPN server, else `0` |
| `X-InternetData-VPN-Provider` | `$internetdata_vpn_provider` | `mullvad` | Whose VPN it is, where that's known |
| `X-InternetData-Proxy` | `$internetdata_proxy` | `0` | `1` for a public, residential, mobile, datacenter or ISP proxy |
| `X-InternetData-Tor` | `$internetdata_tor` | `0` | `1` for a Tor node |
| `X-InternetData-Relay` | `$internetdata_relay` | `0` | `1` for a privacy relay, such as iCloud Private Relay |
| `X-InternetData-Hosting` | `$internetdata_hosting` | `1` | `1` for a server at a hosting or cloud provider |
| `X-InternetData-Matched` | `$internetdata_matched` | `vpn,country` | The rules this visitor matched |
| `X-InternetData-Error` | `$internetdata_error` | `quota_exceeded` | Why a lookup failed |

## Settings

Declare each setting once, in the `http` block, with `js_var`. A list takes commas or spaces.

| Variable | Default | What it does |
| --- | --- | --- |
| `$internetdata_api_key` | | Your API key |
| `$internetdata_block` | | Signals to act on, from the table below |
| `$internetdata_block_countries` | | Countries to act on, as two-letter codes |
| `$internetdata_allow_countries` | | The only countries to let through; set this or the one above |
| `$internetdata_block_asns` | | Networks to act on by AS number, such as `AS9009` |
| `$internetdata_block_companies` | | Companies to act on by domain or full name, separated by semicolons |
| `$internetdata_action` | `block` | `block` answers a visitor who matches with a `403`; `log` lets them through marked |
| `$internetdata_allow_ips` | | Addresses and ranges never looked up |
| `$internetdata_block_message` | | The sentence a visitor your rules refuse reads, in place of one naming what was found |
| `$internetdata_fail_closed` | `off` | `on` refuses visitors while a lookup can't be made, or marks them where `$internetdata_action` is `log` |
| `$internetdata_forward` | `on` | `off` leaves everything but the match and the error out of the headers |
| `$internetdata_cache_ttl` | `3600` | How long an answer is kept, in seconds, up to a day |

To give a location rules of its own, use `set` inside it. A second `js_var` of the same name would change every location instead, since nginx keeps the last one it reads:

```nginx
        location /login {
            set $internetdata_block "tor vpn resproxy";
            js_access internetdata.access;
            include /etc/nginx/internetdata/proxy.conf;
            proxy_pass http://127.0.0.1:3000;
        }
```

A setting that's wrong stops the module checking anyone until it's fixed, and nginx's error log names it.

## Signals

| Signal | Matches | Answered on |
| --- | --- | --- |
| `tor` | Any Tor node | a free key |
| `relay` | iCloud Private Relay and company web gateways, mostly ordinary people | a free key |
| `vpn` | Commercial and self-hosted VPN servers | a paid plan |
| `pubproxy` | Open proxies anyone can connect through | a paid plan that includes it |
| `resproxy` | Home connections rented out as proxies | a paid plan that includes it |
| `mobproxy` | Phone connections rented out as proxies | a paid plan that includes it |
| `dcproxy` | Proxies running in datacenters | a paid plan that includes it |
| `ispproxy` | Datacenter proxies on an internet provider's address space | a paid plan that includes it |
| `hosting` | Servers at hosting and cloud providers | a paid plan |
| `smtp` | Addresses that run a mail server | a paid plan that includes it |

Country and network rules work on a free key, and company rules on a paid plan that includes the company, at the volume you need. The [pricing page](https://internetdata.io/pricing?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin) says which plan answers what. A rule on something your plan doesn't answer never matches, and the error log says so once an hour.

A crawler whose operator vouches for its address, such as Googlebot, is never refused, where your plan answers `bot`. Without that, let the ranges your search engines publish through with `$internetdata_allow_ips` before you act on `hosting` or let in only some countries. The log reminds you once. A privacy relay never matches `hosting` or a proxy signal, though many of its addresses are both, since most people on one have an iPhone or a company laptop. `relay` alone decides about them.

## Costs and failures

An address is looked up once and its answer kept for an hour, in memory every nginx worker shares. Requests that arrive together from one address share a lookup. Private addresses are never looked up. `js_fetch_keepalive 8;`, on nginx's own packages, keeps connections to the API open between lookups.

If the API doesn't answer in time, or your quota is used up, the visitor goes through with the reason in `$internetdata_error`, unless `$internetdata_fail_closed` is `on`. `js_fetch_timeout`, which `internetdata.conf` sets to 2.5 seconds, bounds each step of a lookup, and `resolver_timeout` the DNS query before it. After three failures in a row, lookups rest for half a minute, so an outage holds up a few visitors and not all of them.

## What it sends

The visitor's IP address, with your API key, to `https://api.internetdata.io`. Nothing else about the visitor leaves your server.

## Development

`node --test 'test/*.test.mjs'` runs the rules' tests. `bash scripts/e2e.sh` runs the module in Docker, in nginx's own image with both of its JavaScript engines and in Debian's and Ubuntu's packages.

## Other Libraries

There are official InternetData client libraries available for many languages including PHP, Python, Go, Java, and Ruby. See our GitHub at https://github.com/internetdata for more.

## About InternetData

Geolocation, anonymity, ownership, network, service and domain data for any IP address, AS or domain, by API or as databases you download.

[<picture><source media="(prefers-color-scheme: dark)" srcset="https://s3.internetdata.io/internetdata-public/brand/logo-dark.svg"><img src="https://s3.internetdata.io/internetdata-public/brand/logo.svg" alt="InternetData" height="40"/></picture>](https://internetdata.io/?utm_source=readme&utm_medium=referral&utm_campaign=nginx-plugin)

## License

This project is licensed under the [MIT License](LICENSE).
