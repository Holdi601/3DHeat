# The reverse proxy image for a public session (docs/multiplayer.md, "Your own
# domain, through a reverse proxy"): an nginx release without known
# vulnerabilities, pinned by digest, with its Alpine packages brought up to
# date (fixes that land before the next nginx image). Raise the release and
# digest with every nginx security advisory; CI scans the built image daily
# (.github/workflows/cve-scan.yml).
FROM nginx:1.31.10-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae
RUN apk upgrade --no-cache
USER nginx
