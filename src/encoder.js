// The ffmpeg command that turns the browser's JPEG pictures into the
// station's stream: H.264 baseline, no B-frames, short key frame distance,
// published to the local RTSP server. The pacer delivers the frame rate;
// each picture keeps the time it arrived. An fps filter here would hold one
// or two pictures (about 60 ms more from touch to picture).

export function ffmpegArgs(config, publishUrl) {
  const filters = [];
  // The browser already delivers this size; the filter only guards against
  // a page that reports another one. Browser JPEGs are full range; the
  // stream is the usual limited (TV) range.
  filters.push(`scale=${config.captureWidth}:${config.captureHeight}:flags=bilinear:in_range=pc:out_range=tv`);
  if (config.cropTop) filters.push(`crop=${config.width}:${config.height}:0:${config.cropTop}`);
  filters.push("format=yuv420p");
  return [
    "-hide_banner", "-nostats", "-loglevel", "error",
    // Without a tiny probe size ffmpeg reads ~5 MB of pictures (about 8 s)
    // before it publishes anything.
    "-fflags", "nobuffer", "-probesize", "32", "-analyzeduration", "0", "-fpsprobesize", "0",
    "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(config.fps), "-use_wallclock_as_timestamps", "1", "-i", "pipe:0",
    "-vf", filters.join(","), "-fps_mode", "passthrough",
    "-an",
    "-c:v", "libx264", "-profile:v", "baseline", "-preset", config.x264_preset, "-tune", "zerolatency",
    "-bf", "0", "-g", String(config.gop), "-keyint_min", String(config.gop),
    "-color_range", "tv",
    "-b:v", `${config.bitrate}k`, "-maxrate", `${config.bitrate}k`, "-bufsize", `${config.vbvBuffer}k`,
    "-f", "rtsp", "-rtsp_transport", "tcp", publishUrl,
  ];
}

export function go2rtcConfig({ apiPort, rtspPort, path }) {
  return [
    "api:",
    `  listen: "127.0.0.1:${apiPort}"`,
    "rtsp:",
    `  listen: "127.0.0.1:${rtspPort}"`,
    "webrtc:",
    '  listen: ""',
    "srtp:",
    '  listen: ""',
    "log:",
    "  level: warn",
    "streams:",
    `  ${path}:`,
    "",
  ].join("\n");
}
