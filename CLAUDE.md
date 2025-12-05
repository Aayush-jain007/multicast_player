# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

RTP Multicast Player - An Electron-based desktop application for receiving and playing RTP multicast audio streams, with encoding capabilities to transmit audio to multicast destinations. Uses FFmpeg for audio decoding/encoding and Web Audio API for playback.

## Development Commands

```bash
npm install    # Install dependencies
npm start      # Run in development mode
npm run dist   # Build Windows installer (outputs to dist/)
```

## Architecture

### File Structure
- `main.js` - Main process: Electron window, FFmpeg process management, SDP generation, IPC handlers
- `renderer.js` - Renderer process: UI logic, Web Audio API playback, encoding UI management
- `preload.js` - IPC bridge exposing `window.api` to renderer
- `index.html` - UI with Decode/Encode tabs, Tailwind CSS styling
- `index.css` - Custom CSS styles
- `ffmpeg/ffmpeg.exe` - Bundled Windows FFmpeg binary

### Decoding Pipeline (RTP → Audio)
1. User provides multicast address/port → Main generates SDP file in temp directory
2. FFmpeg spawned with `-protocol_whitelist file,udp,rtp` decodes RTP/Opus to raw PCM (s16le, 48kHz, mono)
3. Main buffers stdout into 1920-byte chunks (20ms) → sends base64-encoded via IPC `audio-chunk`
4. Renderer converts Int16→Float32, queues AudioBuffers, schedules playback with jitter buffer

### Encoding Pipeline (Audio → RTP)
1. FFmpeg captures from audio device (dshow/avfoundation/pulse/alsa depending on platform)
2. Encodes with libopus, outputs via tee muxer to multiple RTP destinations
3. Supports multiple concurrent encoding processes (Map in `encodingProcesses`)

### IPC Channels
| Channel | Direction | Purpose |
|---------|-----------|---------|
| `start-stream` | R→M | Begin decoding with {address, port} |
| `stop-stream` | R→M | Stop decoding FFmpeg process |
| `audio-chunk` | M→R | Base64 PCM data chunks |
| `log` | M→R | FFmpeg stderr/status messages |
| `detect-audio-devices` | R→M | List input devices for encoding |
| `start-encoding` | R→M | Begin encoding with {processId, config} |
| `stop-encoding` | R→M | Stop encoding process by ID |
| `encoding-log` | M→R | Encoding process logs |

### FFmpeg Integration
- Dev mode: Uses `ffmpeg/ffmpeg.exe` on Windows, system `ffmpeg` on Linux
- Packaged: `process.resourcesPath/ffmpeg/ffmpeg.exe`
- Decoding args: `-fflags nobuffer -flags low_delay` for minimal latency
- Encoding uses audio filters: `aresample=async=1000,alimiter` for timestamp sync

### Audio Buffer Management
- Minimum 5 packets (100ms) before playback starts
- Tiny overlap (0.5ms) between buffers prevents gaps
- Fade in/out (32 samples) at buffer boundaries prevents clicks
- Silence buffer inserted during underruns

## Platform Support
- **Windows**: Full support with bundled FFmpeg, DirectShow audio capture
- **macOS**: Requires system FFmpeg, uses AVFoundation
- **Linux**: Requires system FFmpeg, uses PulseAudio (preferred) or ALSA

## Key State Variables
- `main.js`: `ffmpegProc`, `encodingProcesses` (Map), `currentSdpFile`
- `renderer.js`: `audioBufferQueue`, `bufferStarted`, `encodingProcesses` (Map), `currentProcessId`

## Output Device Selection (Decode)
- Uses `navigator.mediaDevices.ondevicechange` to auto-refresh device list when devices connect/disconnect
- Uses `AudioContext.setSinkId(deviceId)` to route audio to selected output device
- Device list populated via `navigator.mediaDevices.enumerateDevices()` filtering for `audiooutput`

## Testing

No test framework configured. Manual testing required.

### Test RTP Stream Locally
```bash
# Send test tone (localhost)
ffmpeg -re -f lavfi -i "sine=frequency=440:duration=60" \
  -c:a libopus -b:a 96k -ar 48000 -ac 1 \
  -f rtp -payload_type 96 "rtp://127.0.0.1:5092"

# Send audio file
ffmpeg -re -i /path/to/audio.mp3 \
  -c:a libopus -b:a 96k -ar 48000 -ac 1 \
  -f rtp -payload_type 96 "rtp://127.0.0.1:5092"
```
Then in app: Address `127.0.0.1`, Port `5092`, click Start.