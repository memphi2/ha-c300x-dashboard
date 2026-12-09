// Directories for the browser profile and the RTSP server's settings.
// When the children run as another user the directories belong to that user.

import { chownSync, mkdirSync, rmSync } from "node:fs";

// Chromium's helper processes may still write for a moment after the
// browser process has ended.
export function removeDir(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}

export function ownedDir(dir, identity = {}, { fresh = false } = {}) {
  if (fresh) removeDir(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (identity.uid) chownSync(dir, identity.uid, identity.gid);
  return dir;
}

// The children get no credentials and a home of their own.
export function childEnv(env = process.env, home) {
  const out = { ...env };
  if (home) Object.assign(out, { HOME: home, XDG_CONFIG_HOME: `${home}/.config`, XDG_CACHE_HOME: `${home}/.cache` });
  delete out.HASSIO_TOKEN;
  delete out.SUPERVISOR_TOKEN;
  delete out.RENDERER_ACCESS_TOKEN;
  delete out.RENDERER_TOUCH_PSK;
  delete out.RENDERER_MEDIA_PSK;
  return out;
}
