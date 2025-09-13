# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

RTP Multicast Player - An Electron-based desktop application for receiving and playing RTP multicast audio streams. It uses FFmpeg for audio decoding and Web Audio API for playback.

## Key Architecture

### Process Architecture
- **Main Process** (`main.js`): Manages Electron window, FFmpeg spawning, SDP file generation, and IPC handling
- **Renderer Process** (`renderer.js`): Handles UI, audio processing via Web Audio API, and stream statistics
- **Preload Script** (`preload.js`): Secure IPC bridge between main and renderer processes

### Audio Processing Pipeline
1. FFmpeg decodes RTP stream to raw PCM (16-bit, 48kHz, mono)
2. PCM data is piped from FFmpeg stdout to main process
3. Main process sends base64-encoded chunks to renderer via IPC
4. Renderer converts to AudioBuffer and plays via Web Audio API

### Key Technologies
- Electron v37.2.6 for desktop application framework
- FFmpeg binary for RTP/Opus decoding
- Web Audio API for audio playback and visualization
- Tailwind CSS for UI styling

## Development Commands

```bash
# Install dependencies
npm install

# Run the application in development mode
npm start

# Build Windows installer
npm run dist
```

## Important Implementation Details

### FFmpeg Integration
- FFmpeg binary location: `ffmpeg/ffmpeg.exe` (Windows)
- In packaged app: `process.resourcesPath/ffmpeg/ffmpeg.exe`
- Command structure: `ffmpeg -protocol_whitelist file,udp,rtp -i [SDP_FILE] -acodec pcm_s16le -ar 48000 -ac 1 -f s16le pipe:1`

### SDP File Generation
The app dynamically generates SDP files for RTP configuration with:
- Opus codec (payload type 96)
- 48kHz sample rate
- Mono channel
- 20ms packet time

### IPC Communication
Main-Renderer communication via:
- `start-stream`: Begin RTP stream with address/port
- `stop-stream`: Terminate current stream
- `audio-chunk`: Stream PCM data chunks
- `log`: Forward FFmpeg logs

### Audio Buffer Management
- PCM conversion: Int16 to Float32 (-1.0 to 1.0 range)
- Buffer queue with 100ms chunks for smooth playback
- Web Audio API gain node for volume control
- Analyser node for audio visualization

## Current Features & Limitations

### Features
- RTP multicast stream reception and playback
- Real-time audio level visualization
- Stream statistics (duration, packets, bitrate)
- Volume control and device selection
- Encoding tab for transmitting audio (in development)

### Limitations
- Windows-only FFmpeg binary (requires platform-specific binaries for cross-platform)
- Hardcoded for Opus codec only
- Mono audio only (no stereo/multi-channel)
- No video support

## Testing Considerations

No formal test framework is configured. Manual testing required for:
- RTP stream connection/disconnection
- Audio playback quality
- UI responsiveness
- FFmpeg process management
- Memory cleanup on stream stop