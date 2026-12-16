# ADR 0013: Optional TLS + HTTP/2 listener on the gateway, next to plain HTTP

Date: 2026-12-16 · Status: accepted for dev (production TLS is still SEC-0003 / SEC-1222..1225)

## Context
On slow 3G the chart sends 20+ parallel FHIR/REST reads (BUG-0087, BUG-0094). Over HTTP/1.1 a browser opens at most
6 connections per host (Chromium, Firefox and Safari all use 6), so the rest wait in the browser's queue, each paying
the full round trip once a connection frees up. HTTP/2 (RFC 9113) multiplexes all requests on one connection, but
browsers only negotiate it over TLS via ALPN (no browser supports cleartext h2c). The gateway (upstream O3 nginx image,
`--with-http_v2_module`) served port 80 only. Upstream's `docker-compose.ssl.yml` + certbot replaces the gateway config
wholesale and would drop our overlay locations (ai-gateway, relay, caching).

## Decision
- The gateway server body (headers, gzip, every location) moves unchanged into `docker/gateway/agenticmrs-locations.inc.template`.
  Port 80 (`agenticmrs-default.conf.template`) and the new TLS server (`agenticmrs-h2.conf.template`: `listen 443 ssl`,
  `http2 on`, TLS 1.2/1.3) both include it, so they always serve the same routes. Rendered config of port 80 verified
  identical to before.
- The TLS server is opt-in through a compose override, `docker/compose.h2.yml` (host port `AGENTICMRS_H2_PORT`, default 8443).
  The Makefile adds it when `docker/data/certs/h2/fullchain.pem` exists (`AGENTICMRS_H2=0|1` overrides). A fresh clone
  without a cert is plain HTTP exactly as before.
- Certificates: `make h2-cert` (`docker/gateway/h2-cert.sh`) creates a local dev CA and a server certificate (localhost,
  127.0.0.1, `H2_CERT_HOSTS`) in `docker/data/certs/h2/`, git-ignored. A local CA rather than a bare self-signed cert so a
  test phone can trust it once: browsers do not cache responses fetched with certificate errors. The CA carries
  critical nameConstraints (localhost, loopback, the `H2_CERT_HOSTS` entries) so, if its key leaks, it cannot sign for
  any other site; it is re-made whenever the host list changes.
- Port 80 stays (ui-tester lanes, ai-gateway session check, phones without the CA). No redirect to https in dev.

## Consequences
- Dev phones and Playwright can measure and use HTTP/2 (`tests/e2e/specs/setup-h2.spec.ts`; Chromium trusts the dev
  cert via `--ignore-certificate-errors-spki-list`).
- Two origins (`http://host` and `https://host:8443`) have separate cookies and storage: a session on one is not on the other.
- WebSockets (`/relay`) work over the TLS port: browsers open them on HTTP/1.1 (`wss://`, the phone picks the scheme from
  the page).
- Production still needs a real certificate, TLS only with a redirect from :80, HSTS, Secure cookies and an explicit
  cipher policy (SEC-0003, SEC-1222, SEC-1223, SEC-1224; dev CA key SEC-1225). HTTP/3 (QUIC, `--with-http_v3_module` is in the image) is a
  possible later step for lossy mobile links; not done here.
