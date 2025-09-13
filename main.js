const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');

// State variables
let win;
let ffmpegProc;
let currentSdpFile = null;
let isWindowDestroyed = false;

// Encoding process management
let encodingProcesses = new Map(); // Map of processId -> { process, config }

// Generate SDP file content for RTP stream
function generateSdpContent(address, port) {
  return `v=0
o=- 0 0 IN IP4 ${address}
s=RTP Multicast Stream
c=IN IP4 ${address}/32
t=0 0
m=audio ${port} RTP/AVP 96
a=rtpmap:96 opus/48000/1
a=ptime:20
a=maxptime:40`;
}

// Create temporary SDP file
function createSdpFile(address, port) {
  const sdpContent = generateSdpContent(address, port);
  const tempDir = os.tmpdir();
  const sdpFileName = `stream_${Date.now()}.sdp`;
  const sdpFilePath = path.join(tempDir, sdpFileName);
  
  try {
    fs.writeFileSync(sdpFilePath, sdpContent);
    console.log('SDP file created:', sdpFilePath);
    console.log('SDP content:', sdpContent);
    return sdpFilePath;
  } catch (error) {
    console.error('Failed to create SDP file:', error);
    throw error;
  }
}

// Clean up SDP file
function cleanupSdpFile() {
  if (currentSdpFile && fs.existsSync(currentSdpFile)) {
    try {
      fs.unlinkSync(currentSdpFile);
      console.log('SDP file cleaned up:', currentSdpFile);
      currentSdpFile = null;
    } catch (error) {
      console.error('Failed to cleanup SDP file:', error);
    }
  }
}

// Get correct ffmpeg path depending on dev or packaged mode
function getFFmpegPath() {
  if (app.isPackaged) {
    // When packaged, ffmpeg.exe will be inside resources/ffmpeg/
    return path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe');
  } else {
    // In development, use local ffmpeg/ffmpeg.exe (or system ffmpeg on Linux)
    // For testing on Ubuntu, you can keep 'ffmpeg' to use system binary
    return process.platform === 'win32'
      ? path.join(__dirname, 'ffmpeg', 'ffmpeg.exe')
      : 'ffmpeg';
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200, // maybe increase size for better UI space
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile('index.html');
  
  // Track window destruction
  win.on('closed', () => {
    isWindowDestroyed = true;
    win = null;
  });
}

app.whenReady().then(createWindow);

ipcMain.handle('start-stream', (_, { address, port }) => {
  stopStream();

  try {
    // Create SDP file for the stream
    currentSdpFile = createSdpFile(address, port);
    
    const args = [
      '-protocol_whitelist', 'file,udp,rtp',
      '-i', currentSdpFile,
      '-acodec', 'pcm_s16le',
      '-ar', '48000',
      '-ac', '1',
      '-f', 's16le',
      'pipe:1'
    ];

    const ffmpegPath = getFFmpegPath();
    console.log('Platform:', process.platform);
    console.log('Is Packaged:', app.isPackaged);
    console.log('Launching ffmpeg from:', ffmpegPath);
    console.log('Using SDP file:', currentSdpFile);

    // Send log to renderer
    safeSendToRenderer('log', 'Launching ffmpeg...');

    ffmpegProc = spawn(ffmpegPath, args);

    ffmpegProc.stdout.on('data', chunk => {
      console.log('Received audio chunk:', chunk.length, 'bytes');
      safeSendToRenderer('audio-chunk', chunk.toString('base64'));
    });

    ffmpegProc.stderr.on('data', data => {
      safeSendToRenderer('log', data.toString());
    });

    ffmpegProc.on('error', (error) => {
      console.error('FFmpeg spawn error:', error);
      safeSendToRenderer('log', `FFmpeg Error: ${error.message}`);
      cleanupSdpFile();
    });

    ffmpegProc.on('close', () => {
      safeSendToRenderer('log', 'Stream stopped');
      cleanupSdpFile();
    });
    
  } catch (error) {
    console.error('Failed to start stream:', error);
    safeSendToRenderer('log', `Failed to start stream: ${error.message}`);
    cleanupSdpFile();
  }
});

ipcMain.handle('stop-stream', () => {
  stopStream();
});

// Audio device detection
ipcMain.handle('detect-audio-devices', async () => {
  try {
    const platform = process.platform;
    let command, args;
    
    if (platform === 'win32') {
      command = getFFmpegPath();
      args = ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'];
    } else if (platform === 'darwin') {
      command = getFFmpegPath();
      args = ['-f', 'avfoundation', '-list_devices', 'true', '-i', '""'];
  } else {
    // Linux - try PulseAudio first, then ALSA
    try {
      const { exec } = require('child_process');
      const util = require('util');
      const execAsync = util.promisify(exec);
      
      // Try PulseAudio first
      const { stdout } = await execAsync('pactl list short sources');
      const devices = [];
      const lines = stdout.split('\n').filter(line => line.trim());
      
      lines.forEach((line, index) => {
        const parts = line.split('\t');
        if (parts.length >= 2) {
          const id = parts[0];
          const name = parts[1];
          if (name && !name.includes('monitor')) {
            devices.push({ id: name, name: name, type: 'pulse' });
          }
        }
      });
      
      if (devices.length > 0) {
        return devices;
      }
    } catch (error) {
      console.log('PulseAudio not available, trying ALSA...');
    }
    
    // Fallback to ALSA
    command = getFFmpegPath();
    args = ['-f', 'alsa', '-list_devices', 'true', '-i', 'dummy'];
  }
    
    return new Promise((resolve, reject) => {
      const ffmpegProc = spawn(command, args);
      let stderr = '';
      
      ffmpegProc.stderr.on('data', (data) => {
        stderr += data.toString();
      });
      
      ffmpegProc.on('close', (code) => {
        try {
          const devices = parseAudioDevices(stderr, platform);
          resolve(devices);
        } catch (error) {
          reject(error);
        }
      });
      
      ffmpegProc.on('error', (error) => {
        reject(error);
      });
    });
    
  } catch (error) {
    console.error('Error detecting audio devices:', error);
    throw error;
  }
});

function parseAudioDevices(stderr, platform) {
  const devices = [];
  
  if (platform === 'win32') {
    // Parse DirectShow devices
    const lines = stderr.split('\n');
    let inAudioSection = false;
    
    lines.forEach(line => {
      if (line.includes('[dshow @')) {
        inAudioSection = true;
        return;
      }
      if (inAudioSection && line.includes('"') && line.includes('"')) {
        const match = line.match(/"([^"]+)"/);
        if (match) {
          const name = match[1];
          devices.push({ id: name, name: name });
        }
      }
    });
  } else if (platform === 'darwin') {
    // Parse AVFoundation devices
    const lines = stderr.split('\n');
    let inAudioSection = false;
    
    lines.forEach(line => {
      if (line.includes('[AVFoundation')) {
        inAudioSection = true;
        return;
      }
      if (inAudioSection && line.includes('[') && line.includes(']')) {
        const match = line.match(/\[(\d+)\] (.+)/);
        if (match) {
          const id = match[1];
          const name = match[2];
          devices.push({ id: id, name: name });
        }
      }
    });
  } else {
    // Parse ALSA devices
    const lines = stderr.split('\n');
    let inAudioSection = false;
    
    lines.forEach(line => {
      if (line.includes('card')) {
        inAudioSection = true;
        return;
      }
      if (inAudioSection && line.includes('device')) {
        const match = line.match(/device (\d+): (.+)/);
        if (match) {
          const deviceId = match[1];
          const name = match[2];
          devices.push({ id: `hw:0,${deviceId}`, name: name, type: 'alsa' });
        }
      }
    });
  }
  
  // Add default device
  if (devices.length > 0) {
    const defaultType = platform === 'linux' ? 'pulse' : 'default';
    devices.unshift({ id: 'default', name: 'Default Audio Device', type: defaultType });
  }
  
  return devices;
}

// Encoding process management
ipcMain.handle('start-encoding', async (_, { processId, config }) => {
  try {
    // Stop existing process if running
    if (encodingProcesses.has(processId)) {
      const existingProcess = encodingProcesses.get(processId);
      if (existingProcess.process) {
        existingProcess.process.kill();
      }
    }
    
    const ffmpegArgs = generateEncodingCommand(config);
    const ffmpegPath = getFFmpegPath();
    
    console.log('Starting encoding process:', processId);
    console.log('FFmpeg command:', ffmpegPath, ffmpegArgs.join(' '));
    console.log('Config:', config);
    
    // Test if the audio device is accessible first
    if (process.platform === 'linux' && config.deviceType === 'pulse') {
      console.log('Testing PulseAudio device:', config.audioDevice);
      
      // Test PulseAudio device availability
      const { exec } = require('child_process');
      exec('pactl list short sources', (error, stdout, stderr) => {
        if (error) {
          console.error('PulseAudio test error:', error);
        } else {
          console.log('Available PulseAudio sources:', stdout);
        }
      });
    }
    
    const ffmpegProc = spawn(ffmpegPath, ffmpegArgs);
    
    // Store process info
    encodingProcesses.set(processId, {
      process: ffmpegProc,
      config: config,
      startTime: Date.now()
    });
    
    // Handle process events
    let stderrBuffer = '';
    ffmpegProc.stderr.on('data', (data) => {
      const message = data.toString();
      stderrBuffer += message;
      safeSendToRenderer('encoding-log', { processId, message });
    });
    
    ffmpegProc.on('error', (error) => {
      console.error('Encoding process error:', error);
      safeSendToRenderer('encoding-log', { 
        processId, 
        message: `FFmpeg Error: ${error.message}`,
        type: 'error'
      });
      encodingProcesses.delete(processId);
    });
    
    ffmpegProc.on('close', (code) => {
      console.log(`Encoding process ${processId} closed with code ${code}`);
      
      // Log the full stderr output if there was an error
      if (code !== 0 && stderrBuffer) {
        console.error('FFmpeg stderr output:', stderrBuffer);
        safeSendToRenderer('encoding-log', { 
          processId, 
          message: `FFmpeg Error Output:\n${stderrBuffer}`,
          type: 'error'
        });
      }
      
      safeSendToRenderer('encoding-log', { 
        processId, 
        message: `Encoding process stopped (exit code: ${code})`,
        type: code === 0 ? 'info' : 'error'
      });
      encodingProcesses.delete(processId);
    });
    
    safeSendToRenderer('encoding-log', { 
      processId, 
      message: 'Encoding process started successfully',
      type: 'info'
    });
    
    return { success: true, processId };
    
  } catch (error) {
    console.error('Failed to start encoding process:', error);
    safeSendToRenderer('encoding-log', { 
      processId, 
      message: `Failed to start encoding: ${error.message}`,
      type: 'error'
    });
    return { success: false, error: error.message };
  }
});

ipcMain.handle('stop-encoding', (_, processId) => {
  try {
    if (encodingProcesses.has(processId)) {
      const processData = encodingProcesses.get(processId);
      if (processData.process) {
        processData.process.kill();
        safeSendToRenderer('encoding-log', { 
          processId, 
          message: 'Encoding process stopped',
          type: 'info'
        });
      }
      encodingProcesses.delete(processId);
      return { success: true };
    }
    return { success: false, error: 'Process not found' };
  } catch (error) {
    console.error('Failed to stop encoding process:', error);
    return { success: false, error: error.message };
  }
});

function generateEncodingCommand(config) {
  const { audioDevice, codec, bitrate, sampleRate, destinations, deviceType } = config;
  
  let args = [
    '-fflags', '+genpts+igndts',
    '-use_wallclock_as_timestamps', '1',
    '-fflags', 'nobuffer',
    '-flags', 'low_delay',
    '-strict', 'experimental'
  ];
  
  // Audio input configuration
  const platform = process.platform;
  if (platform === 'win32') {
    args.push('-f', 'dshow', '-i', `audio=${audioDevice}`);
  } else if (platform === 'darwin') {
    args.push('-f', 'avfoundation', '-i', `:${audioDevice}`);
  } else {
    // Linux - handle WebRTC device IDs and legacy device types
    if (deviceType === 'webrtc') {
      // For WebRTC devices, we need to use a different approach
      // We'll use PulseAudio with the default device or try to map to system devices
      if (audioDevice === 'default') {
        args.push('-f', 'pulse', '-i', 'default');
      } else {
        // For WebRTC device IDs, we'll use PulseAudio default
        // In a more advanced implementation, you could map WebRTC IDs to system devices
        args.push('-f', 'pulse', '-i', 'default');
      }
    } else if (deviceType === 'pulse') {
      args.push('-f', 'pulse', '-i', audioDevice);
    } else if (deviceType === 'alsa') {
      args.push('-f', 'alsa', '-i', audioDevice);
    } else {
      // Fallback detection based on device name
      if (audioDevice.includes('alsa') || audioDevice.startsWith('hw:')) {
        args.push('-f', 'alsa', '-i', audioDevice);
      } else {
        args.push('-f', 'pulse', '-i', audioDevice);
      }
    }
  }
  
  // Audio filters
  args.push('-filter:a', 'aresample=async=1000,alimiter=level_out=0.8:limit=0.1:release=8000:asc=1:asc_level=0.2');
  
  // Encoding settings
  args.push('-c:a', codec);
  args.push('-b:a', bitrate);
  args.push('-ar', sampleRate);
  args.push('-ac', '1');
  args.push('-application', 'voip');
  
  // Output configuration
  if (destinations.length === 1) {
    // Single destination - no tee needed
    args.push('-f', 'rtp', '-payload_type', '96', '-pkt_size', '1200', '-flush_packets', '1', `rtp://${destinations[0].ip}:${destinations[0].port}`);
  } else {
    // Multiple destinations - use tee
    const teeString = destinations.map(dest => 
      `[f=rtp:payload_type=96:pkt_size=1200:flush_packets=1]rtp://${dest.ip}:${dest.port}`
    ).join('|');
    args.push('-f', 'tee', teeString);
  }
  
  return args;
}

function stopStream() {
  if (ffmpegProc) {
    ffmpegProc.kill();
    ffmpegProc = null;
  }
  cleanupSdpFile();
}

app.on('window-all-closed', () => {
  // Clean up before quitting
  stopStream();
  stopAllEncodingProcesses();
  app.quit();
});

// Handle app quit
app.on('before-quit', () => {
  stopStream();
  stopAllEncodingProcesses();
});

// Handle process termination
process.on('SIGINT', () => {
  stopStream();
  stopAllEncodingProcesses();
  process.exit(0);
});

process.on('SIGTERM', () => {
  stopStream();
  stopAllEncodingProcesses();
  process.exit(0);
});

function stopAllEncodingProcesses() {
  encodingProcesses.forEach((processData, processId) => {
    if (processData.process) {
      processData.process.kill();
    }
  });
  encodingProcesses.clear();
}

// Safe function to send messages to renderer
function safeSendToRenderer(channel, data) {
  if (win && !win.isDestroyed() && !isWindowDestroyed) {
    try {
      win.webContents.send(channel, data);
    } catch (error) {
      console.log('Window destroyed, cannot send message');
    }
  }
}
