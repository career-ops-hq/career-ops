# Keep this version aligned with the exact playwright dependency in package.json.
# The image digest below also pins Chromium, Node, and the base operating system.
FROM mcr.microsoft.com/playwright:v1.65.2-noble@sha256:d25b33f3d4d72b7cdc149823ebe8ced8df5d9cd2ceb543cfc92e1bfac071d2e5

# Freeze font files and Poppler (including transitive dependencies) independently
# of when CI rebuilds the image. Only the Ubuntu archive signing key is trusted.
# Without --error-on=any a failed snapshot fetch only warns, and the build then fails later with a misleading "Unable to locate package".
# The install retries too: apt's own retries span under a minute, and an outage can begin after the update succeeds.
RUN rm -f /etc/apt/sources.list /etc/apt/sources.list.d/nodesource.list \
    && printf '%s\n' \
      'Types: deb' \
      'URIs: https://snapshot.ubuntu.com/ubuntu/20260901T000000Z/' \
      'Suites: noble noble-updates noble-security' \
      'Components: main universe' \
      'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg' \
      'Check-Valid-Until: no' \
      > /etc/apt/sources.list.d/ubuntu.sources \
    && for attempt in 1 2 3 4 5; do \
         apt-get update --error-on=any && break; \
         [ "$attempt" -lt 5 ] || exit 1; \
         sleep $((attempt * 20)); \
       done \
    && for attempt in 1 2 3 4 5; do \
         apt-get install -y --no-install-recommends \
           fonts-liberation fonts-noto-cjk poppler-utils python3 && break; \
         [ "$attempt" -lt 5 ] || exit 1; \
         sleep $((attempt * 20)); \
       done \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

ENV TZ=UTC LANG=C.UTF-8 LC_ALL=C.UTF-8 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /work
