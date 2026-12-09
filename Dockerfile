# The renderer image for the Home Assistant app and for plain Docker:
# Node supervising Chromium, ffmpeg (libx264) and go2rtc, all from Alpine.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

# Packages of Alpine 3.24 as they are at build time: Alpine keeps only the
# newest build of a package (Chromium gets security updates every few
# weeks), so exact versions would break the build after each of them. The
# base image above is pinned by digest.
RUN apk add --no-cache \
        chromium \
        ffmpeg \
        font-liberation \
        font-noto-emoji \
        go2rtc \
        nodejs \
    # Mesa's LLVM-based renderer (about 220 MB) comes with Chromium's GBM
    # library but is only loaded for GPU drawing, which the headless
    # browser does not do (--disable-gpu). ldd fails the build if a program
    # of the renderer needs it after all.
    && rm -f /usr/lib/libLLVM.so.* /usr/lib/libgallium-*.so \
    && ldd /usr/lib/chromium/chromium /usr/bin/ffmpeg /usr/bin/ffprobe /usr/bin/node > /dev/null \
    && addgroup -S -g 10001 renderer \
    && adduser -S -D -H -u 10001 -G renderer -s /sbin/nologin renderer

WORKDIR /app
COPY package.json LICENSE NOTICE ./
COPY src ./src

# Node reads the options as root (Supervisor writes /data/options.json for
# root alone). Only Supervisor socket sign-in needs a root parent after that.
# Chromium, ffmpeg and go2rtc always run as the user renderer.
# Containers give Chromium no user namespaces for its sandbox.
ENV RENDERER_CHROMIUM=/usr/bin/chromium \
    RENDERER_FFMPEG=/usr/bin/ffmpeg \
    RENDERER_FFPROBE=/usr/bin/ffprobe \
    RENDERER_GO2RTC=/usr/bin/go2rtc \
    RENDERER_CHILD_UID=10001 \
    RENDERER_CHILD_GID=10001 \
    RENDERER_NO_SANDBOX=1 \
    NODE_ENV=production

ARG BUILD_ARCH=amd64
ARG BUILD_VERSION=dev
LABEL io.hass.type="app" \
      io.hass.name="C300X Dashboard Renderer" \
      io.hass.arch="${BUILD_ARCH}" \
      io.hass.version="${BUILD_VERSION}" \
      org.opencontainers.image.title="C300X Dashboard Renderer" \
      org.opencontainers.image.source="https://github.com/memphi2/ha-c300x-dashboard" \
      org.opencontainers.image.licenses="Apache-2.0"

EXPOSE 8564/tcp 8565/tcp 8566/tcp 8567/tcp
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
    CMD wget -q -O /dev/null "http://127.0.0.1:${RENDERER_HTTP_PORT:-8565}/health" || exit 1
CMD ["node", "/app/src/main.js"]
