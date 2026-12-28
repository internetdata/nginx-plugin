# Changelog

What each release changed for you, newest first. Each line is a commit's summary, linked to its full description and diff.

## 1.0.3 - 2026-12-28

### Fixes

- Ask somebody nobody could look up to try again in a minute, where `$internetdata_fail_closed` showed them your `$internetdata_block_message` ([`c13a645`](https://github.com/internetdata/nginx-plugin/commit/c13a645dbbf55d477da90c77bfdc1e85e911b4e1))

## 1.0.2 - 2026-12-26

### Fixes

- Let visitors through while a lookup can't be made where `$internetdata_action` is `log`, with `$internetdata_fail_closed` on too: they were all refused ([`eedd51c`](https://github.com/internetdata/nginx-plugin/commit/eedd51ccdafa13feb189859f1bb1ebf9faea34a3))
- Keep an answer when another lookup of the same address fails after it: a visitor on a refused VPN could pass for ten seconds ([`eedd51c`](https://github.com/internetdata/nginx-plugin/commit/eedd51ccdafa13feb189859f1bb1ebf9faea34a3))
- Count one stalled address as one failure: three requests from it stopped everybody's lookups for half a minute ([`eedd51c`](https://github.com/internetdata/nginx-plugin/commit/eedd51ccdafa13feb189859f1bb1ebf9faea34a3))
- Give the whole path of `fastcgi.conf` in the README: nginx has a file of its own by that name, which leaves a visitor's own `X-InternetData-` headers in place ([`eedd51c`](https://github.com/internetdata/nginx-plugin/commit/eedd51ccdafa13feb189859f1bb1ebf9faea34a3))

## 1.0.1 - 2026-12-23

### Fixes

- Never count a privacy relay, such as iCloud Private Relay, as a proxy ([`e36c726`](https://github.com/internetdata/nginx-plugin/commit/e36c726f5f1b19befa81d8687625c14b0cf413e5))

## 1.0.0 - 2026-12-23

### Features

- Look up every visitor in nginx with njs, and refuse the ones your rules match ([`8f290f4`](https://github.com/internetdata/nginx-plugin/commit/8f290f4df244b92946b4e406cc2e13d04a58c669))
