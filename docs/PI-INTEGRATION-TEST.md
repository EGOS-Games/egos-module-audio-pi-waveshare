# Pi Zero 2W Integration Test Checklist

Run these manually on the Pi after deploying the `feature/rpi-waveshare-audio` branch. The unit tests (`npm test`) validate everything that doesn't require real ALSA hardware. This checklist covers what they can't.

## Pre-flight

- [ ] `aplay -l` shows `wm8960soundcard` as card 1
- [ ] `/etc/asound.conf` matches `configuration/asound.conf`
- [ ] `node --version` ≥ 20
- [ ] `npm install` succeeds in the module directory
- [ ] `alsa-utils` installed (`which aplay` returns a path)
- [ ] Drop a test WAV into `data/audio/test-tone.wav` — must be **44.1 kHz stereo 16-bit PCM**. Any other format will be rejected at load time.

## Smoke

- [ ] `npm start` logs:
  - `egos-module-audio starting ...` with a `clientId=audio-<6 hex from MAC>`
  - `loaded N preloaded samples from ...`
  - `aplay` spawns without error (no MCLK errors in stderr)
- [ ] `top` shows the node process using <15% CPU at idle
- [ ] No continuous stderr output from aplay during idle

## MQTT commands

Send from an MQTT client (e.g. `mosquitto_pub`) or via egos-cloud to `<clientId>/device/audio1/output` (replace `<clientId>` with the actual value the module logs on startup, e.g. `audio-a1b2c3`):

- [ ] `{"command":"play","parameters":{"url":"/home/pi/.../test-tone.wav","trackId":0,"volume":80}}` → audio plays from speaker
- [ ] `{"command":"volume","parameters":{"trackId":0,"volume":30}}` → volume drops in real time (no restart)
- [ ] `{"command":"pause","parameters":{"trackId":0}}` → audio stops
- [ ] `{"command":"resume","parameters":{"trackId":0}}` → audio resumes from where it paused
- [ ] `{"command":"stop","parameters":{"trackId":0}}` → audio stops permanently
- [ ] Two plays on trackId 0 and 1 simultaneously → both audible, mixed, no distortion
- [ ] `{"command":"loop","parameters":{"trackId":0,"loop":true}}` during playback → track restarts on end
- [ ] `{"command":"setOutput","parameters":{"outputDevice":"hdmi"}}` → next play comes out HDMI (if HDMI wired)
- [ ] `{"command":"setOutput","parameters":{"outputDevice":"speaker"}}` → subsequent plays come out the Waveshare HAT again
- [ ] `{"command":"stop","parameters":{}}` → all tracks stop

## Resilience

- [ ] `pkill aplay` → logs "aplay exited" and auto-respawns within 1 s; next `play` command still works
- [ ] `SIGTERM` on the node process → clean shutdown, no orphaned aplay, exit code 0
- [ ] Play a missing file → error logged, no crash, MQTT error published on the output error topic
- [ ] Play a wrong-format WAV (e.g. 48 kHz) → handler logs an error, no crash

## State publishing

- [ ] Subscribe to `<clientId>/device/audio1/state` — heartbeat arrives every 1 s with current tracks array
- [ ] After each command the state update reflects the new mixer state within ~50 ms
- [ ] `lastCommand` and `lastCommandTime` fields update on every command
