// DOM Elements
const logEl = document.getElementById('log');
const startBtn = document.getElementById('start');
const stopBtn = document.getElementById('stop');
const addressEl = document.getElementById('address');
const portEl = document.getElementById('port');
const deviceSelect = document.getElementById('outputDevice');
const statusIndicator = document.getElementById('statusIndicator');
const streamStatus = document.getElementById('streamStatus');
const streamDuration = document.getElementById('streamDuration');
const packetCount = document.getElementById('packetCount');
const bitrate = document.getElementById('bitrate');
const volumeSlider = document.getElementById('volumeSlider');
const volumeValue = document.getElementById('volumeValue');
const audioMeter = document.getElementById('audioMeter');
const clearLogBtn = document.getElementById('clearLog');
const toggleAutoScrollBtn = document.getElementById('toggleAutoScroll');
const settingsBtn = document.getElementById('settingsBtn');
const settingsModal = document.getElementById('settingsModal');
const closeSettingsBtn = document.getElementById('closeSettings');

// Tab Elements
const decodeTab = document.getElementById('decodeTab');
const encodeTab = document.getElementById('encodeTab');
const decodePage = document.getElementById('decodePage');
const encodePage = document.getElementById('encodePage');

// Encoding Elements
const audioInputDevice = document.getElementById('audioInputDevice');
const refreshAudioDevices = document.getElementById('refreshAudioDevices');
const destinationsList = document.getElementById('destinationsList');
const addDestination = document.getElementById('addDestination');
const startEncoding = document.getElementById('startEncoding');
const stopEncoding = document.getElementById('stopEncoding');
const encodingStatus = document.getElementById('encodingStatus');
const encodingDuration = document.getElementById('encodingDuration');
const activeDestinations = document.getElementById('activeDestinations');
const encodingLog = document.getElementById('encodingLog');
const clearEncodingLog = document.getElementById('clearEncodingLog');
const toggleEncodingAutoScroll = document.getElementById('toggleEncodingAutoScroll');
const processTabs = document.getElementById('processTabs');
const addNewProcess = document.getElementById('addNewProcess');


// State variables
let audioCtx;
let gainNode;
let audioAnalyser;
let dataArray;
let isStreaming = false;
let streamStartTime = null;
let packetCounter = 0;
let autoScroll = true;
let volume = 1.0;
let animationId;
let audioBufferQueue = [];
let isPlaying = false;
let audioSource = null;
let currentTime = 0;
let bufferDuration = 0.02; // 20ms buffers to match ptime
let nextPlayTime = 0;
let minBufferSize = 5; // Minimum 5 packets before starting playback (100ms buffer)
let bufferStarted = false;
let lastScheduledEndTime = 0;

// Encoding state variables
let encodingProcesses = new Map(); // Map of processId -> process data
let currentProcessId = null;
let encodingAutoScroll = true;
let audioDevices = [];
let destinations = [];
let nextProcessId = 1;

// Initialize audio context and analyser
async function initAudioContext() {
  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    
    // Resume audio context if suspended
    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
    
    gainNode = audioCtx.createGain();
    gainNode.gain.value = volume;
    
    audioAnalyser = audioCtx.createAnalyser();
    audioAnalyser.fftSize = 256;
    dataArray = new Uint8Array(audioAnalyser.frequencyBinCount);
    
    // Connect nodes
    gainNode.connect(audioAnalyser);
    audioAnalyser.connect(audioCtx.destination);
  }
}

// Process audio buffer queue with jitter buffer and gap prevention
function processAudioQueue() {
  if (!audioCtx) {
    console.log('DEBUG: audioCtx is null');
    return;
  }
  if (audioCtx.state === 'suspended') {
    console.log('DEBUG: audioCtx is suspended, trying to resume...');
    audioCtx.resume().then(() => {
      console.log('DEBUG: audioCtx resumed successfully');
      processAudioQueue(); // Retry after resuming
    });
    return;
  }
  console.log(`DEBUG: processAudioQueue called - queue: ${audioBufferQueue.length}, bufferStarted: ${bufferStarted}, ctxState: ${audioCtx.state}`);

  // Wait for minimum buffer before starting
  if (!bufferStarted && audioBufferQueue.length < minBufferSize) {
    return;
  }

  // Start buffer if we have enough packets
  if (!bufferStarted && audioBufferQueue.length >= minBufferSize) {
    bufferStarted = true;
    nextPlayTime = audioCtx.currentTime + 0.01; // Small delay to ensure smooth start
    lastScheduledEndTime = nextPlayTime;
  }

  // Schedule buffers but keep minimum reserve
  while (audioBufferQueue.length > 2) { // Keep 2 buffers in reserve
    const audioBuffer = audioBufferQueue.shift();
    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(gainNode);
    console.log(`DEBUG: Scheduling buffer - duration: ${audioBuffer.duration.toFixed(4)}s, gain: ${gainNode.gain.value}, samples: ${audioBuffer.length}`);

    // Calculate precise scheduling time
    const playTime = Math.max(nextPlayTime, audioCtx.currentTime);

    // Add tiny overlap to prevent gaps (0.5ms)
    const adjustedPlayTime = lastScheduledEndTime > audioCtx.currentTime
      ? lastScheduledEndTime - 0.0005
      : playTime;

    source.start(adjustedPlayTime);

    // Update timing for next buffer
    lastScheduledEndTime = adjustedPlayTime + audioBuffer.duration;
    nextPlayTime = lastScheduledEndTime;

    source.onended = () => {
      // Schedule next buffer if available
      if (audioBufferQueue.length > 0) {
        setTimeout(() => processAudioQueue(), 0);
      }
    };
  }

  // Handle buffer underrun - add silence to prevent pops
  if (bufferStarted && audioBufferQueue.length === 0 && lastScheduledEndTime <= audioCtx.currentTime) {
    addSilenceBuffer();
  }
}

// Add silence buffer to prevent pops during underruns
function addSilenceBuffer() {
  if (!audioCtx) return;

  const silenceDuration = 0.02; // 20ms of silence
  const silenceBuffer = audioCtx.createBuffer(1, silenceDuration * 48000, 48000);
  // Buffer is already silent (zeros), no need to fill

  const source = audioCtx.createBufferSource();
  source.buffer = silenceBuffer;
  source.connect(gainNode);
  source.start(audioCtx.currentTime);

  // Update timing
  lastScheduledEndTime = audioCtx.currentTime + silenceDuration;
  nextPlayTime = lastScheduledEndTime;
}

// Convert raw PCM data to AudioBuffer with proper alignment and clamping
async function pcmToAudioBuffer(pcmData) {
  try {
    // Ensure proper byte alignment for Int16Array
    if (pcmData.byteLength % 2 !== 0) {
      console.warn('PCM data not properly aligned, trimming last byte');
      pcmData = pcmData.slice(0, pcmData.byteLength - 1);
    }

    // Raw PCM data: 16-bit signed little-endian, 48kHz, mono
    const samples = new Int16Array(pcmData.buffer, pcmData.byteOffset, pcmData.byteLength / 2);

    // Validate sample count
    if (samples.length === 0) {
      console.warn('Empty PCM data received');
      return null;
    }

    const audioBuffer = audioCtx.createBuffer(1, samples.length, 48000);
    const channelData = audioBuffer.getChannelData(0);

    // Convert Int16 to Float32 with clamping to prevent overflow artifacts
    for (let i = 0; i < samples.length; i++) {
      let value = samples[i] / 32768.0;

      // Clamp values to prevent overflow noise
      if (value > 1.0) value = 1.0;
      if (value < -1.0) value = -1.0;

      // Apply tiny fade at boundaries to prevent clicks (first and last 32 samples)
      if (i < 32) {
        value *= (i / 32); // Fade in
      } else if (i >= samples.length - 32) {
        value *= ((samples.length - i) / 32); // Fade out
      }

      channelData[i] = value;
    }

    return audioBuffer;
  } catch (error) {
    console.error('Error creating audio buffer from PCM:', error);
    return null;
  }
}

// Update status indicator
function updateStatus(connected, message) {
  const indicator = statusIndicator.querySelector('div');
  const text = statusIndicator.querySelector('span');
  
  if (connected) {
    statusIndicator.className = 'status-indicator flex items-center space-x-2 px-3 py-2 rounded-full bg-green-500/20 border border-green-500/30';
    indicator.className = 'w-2 h-2 rounded-full bg-green-500 pulse';
    text.textContent = message || 'Connected';
  } else {
    statusIndicator.className = 'status-indicator flex items-center space-x-2 px-3 py-2 rounded-full bg-red-500/20 border border-red-500/30';
    indicator.className = 'w-2 h-2 rounded-full bg-red-500';
    text.textContent = message || 'Disconnected';
  }
}

// Update statistics
function updateStatistics() {
  if (isStreaming && streamStartTime) {
    const duration = Date.now() - streamStartTime;
    const hours = Math.floor(duration / 3600000);
    const minutes = Math.floor((duration % 3600000) / 60000);
    const seconds = Math.floor((duration % 60000) / 1000);
    streamDuration.textContent = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
  }
}

// Update audio meter
function updateAudioMeter() {
  if (audioAnalyser && isStreaming) {
    audioAnalyser.getByteFrequencyData(dataArray);
    const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
    const percentage = (average / 255) * 100;
    audioMeter.style.width = `${Math.min(percentage, 100)}%`;
    
    // Update bitrate (simplified calculation)
    const estimatedBitrate = Math.round(percentage * 128); // Rough estimation
    bitrate.textContent = `${estimatedBitrate} kbps`;
  }
}

// Enhanced logging with timestamps and formatting
function addLogEntry(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  const logEntry = document.createElement('div');
  logEntry.className = `log-entry mb-1 ${type === 'error' ? 'text-red-400' : type === 'warning' ? 'text-yellow-400' : 'text-gray-300'}`;
  logEntry.innerHTML = `<span class="text-gray-500">[${timestamp}]</span> ${message}`;
  
  // Remove placeholder if it exists
  const placeholder = logEl.querySelector('.text-gray-500.italic');
  if (placeholder) {
    placeholder.remove();
  }
  
  logEl.appendChild(logEntry);
  
  if (autoScroll) {
    logEl.scrollTop = logEl.scrollHeight;
  }
}

// Initialize audio devices
async function initializeAudioDevices() {
  try {
    // Request permission for audio devices
    await navigator.mediaDevices.getUserMedia({ audio: true });

    await refreshOutputDevices();

    // Listen for device changes (connect/disconnect)
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      addLogEntry('Audio devices changed, refreshing list...', 'info');
      await refreshOutputDevices();
    });

  } catch (error) {
    addLogEntry(`Error initializing audio devices: ${error.message}`, 'error');
  }
}

// Refresh output device list
async function refreshOutputDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioOutputs = devices.filter(d => d.kind === 'audiooutput');

    // Save current selection
    const currentSelection = deviceSelect.value;

    // Clear existing options except the first one
    while (deviceSelect.children.length > 1) {
      deviceSelect.removeChild(deviceSelect.lastChild);
    }

    audioOutputs.forEach(d => {
      let opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Device ${deviceSelect.children.length}`;
      deviceSelect.appendChild(opt);
    });

    // Restore selection if device still exists
    if (currentSelection && Array.from(deviceSelect.options).some(opt => opt.value === currentSelection)) {
      deviceSelect.value = currentSelection;
    }

    addLogEntry(`Found ${audioOutputs.length} audio output devices`, 'info');
  } catch (error) {
    addLogEntry(`Error refreshing audio devices: ${error.message}`, 'error');
  }
}

// Volume control
volumeSlider.addEventListener('input', (e) => {
  volume = e.target.value / 100;
  volumeValue.textContent = `${e.target.value}%`;
  if (gainNode) {
    gainNode.gain.value = volume;
  }
});

// Audio device change handler
deviceSelect.addEventListener('change', async (e) => {
  const deviceId = e.target.value;
  const deviceName = e.target.options[e.target.selectedIndex].text;

  if (!deviceId) {
    addLogEntry('No device selected', 'warning');
    return;
  }

  try {
    // Initialize audio context if not already done
    if (!audioCtx) {
      await initAudioContext();
    }

    // Use setSinkId to change the output device
    if (audioCtx.setSinkId) {
      await audioCtx.setSinkId(deviceId);
      addLogEntry(`Audio output changed to: ${deviceName}`, 'info');
    } else {
      addLogEntry('setSinkId not supported - output device cannot be changed in this browser', 'warning');
    }
  } catch (error) {
    addLogEntry(`Error changing audio device: ${error.message}`, 'error');
  }
});

// Clear log
clearLogBtn.addEventListener('click', () => {
  logEl.innerHTML = '<div class="text-gray-500 italic">[Logs will appear here...]</div>';
});

// Toggle auto-scroll
toggleAutoScrollBtn.addEventListener('click', () => {
  autoScroll = !autoScroll;
  toggleAutoScrollBtn.innerHTML = autoScroll ? 
    '<i class="fas fa-scroll mr-1"></i>Auto-scroll' : 
    '<i class="fas fa-lock mr-1"></i>Manual';
  toggleAutoScrollBtn.className = autoScroll ? 
    'px-3 py-1 rounded bg-accent hover:bg-cyan-600 text-sm transition-colors' :
    'px-3 py-1 rounded bg-gray-600 hover:bg-gray-500 text-sm transition-colors';
});

// Settings modal
settingsBtn.addEventListener('click', () => {
  settingsModal.classList.remove('hidden');
  settingsModal.classList.add('flex');
});

closeSettingsBtn.addEventListener('click', () => {
  settingsModal.classList.add('hidden');
  settingsModal.classList.remove('flex');
});

// Close modal on outside click
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) {
    settingsModal.classList.add('hidden');
    settingsModal.classList.remove('flex');
  }
});

// Tab switching functionality
function switchToPage(page) {
  // Hide all pages
  decodePage.classList.add('hidden');
  encodePage.classList.add('hidden');
  
  // Remove active class from all tabs
  decodeTab.classList.remove('active');
  encodeTab.classList.remove('active');
  
  // Show selected page and activate corresponding tab
  if (page === 'decode') {
    decodePage.classList.remove('hidden');
    decodeTab.classList.add('active');
    decodeTab.className = 'tab-button active flex-1 py-4 px-6 text-center font-semibold transition-all duration-300 border-b-2 border-accent bg-accent/10 text-accent';
    encodeTab.className = 'tab-button flex-1 py-4 px-6 text-center font-semibold transition-all duration-300 border-b-2 border-transparent hover:bg-white/5 text-gray-400 hover:text-white';
  } else if (page === 'encode') {
    encodePage.classList.remove('hidden');
    encodeTab.classList.add('active');
    encodeTab.className = 'tab-button active flex-1 py-4 px-6 text-center font-semibold transition-all duration-300 border-b-2 border-accent bg-accent/10 text-accent';
    decodeTab.className = 'tab-button flex-1 py-4 px-6 text-center font-semibold transition-all duration-300 border-b-2 border-transparent hover:bg-white/5 text-gray-400 hover:text-white';
    
    // Initialize encoding page if not already done
    if (encodingProcesses.size === 0) {
      initializeEncodingPage();
    }
  }
}

// Tab click event listeners
decodeTab.addEventListener('click', () => {
  switchToPage('decode');
});

encodeTab.addEventListener('click', () => {
  switchToPage('encode');
});

// ===== ENCODING FUNCTIONALITY =====

// Audio device detection using WebRTC APIs + FFmpeg fallback
async function detectAudioDevices() {
  try {
    addEncodingLogEntry('Detecting audio devices...', 'info');
    
    // Request microphone permission first to get device labels
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true });
      addEncodingLogEntry('Microphone permission granted', 'info');
    } catch (error) {
      addEncodingLogEntry('Microphone permission denied or not available', 'warning');
    }
    
    // Get WebRTC devices for user-friendly names
    const webrtcDevices = await navigator.mediaDevices.enumerateDevices();
    const webrtcAudioDevices = webrtcDevices.filter(device => device.kind === 'audioinput');
    
    // Get FFmpeg-compatible devices from main process
    let ffmpegDevices = [];
    try {
      ffmpegDevices = await window.api.detectAudioDevices();
    } catch (error) {
      addEncodingLogEntry('FFmpeg device detection failed, using WebRTC only', 'warning');
    }
    
    // Create a smart mapping between WebRTC and FFmpeg devices
    const combinedDevices = [];
    
    // Add default device first
    combinedDevices.push({
      id: 'default',
      name: 'Default Audio Device',
      type: 'default',
      ffmpegId: 'default'
    });
    
    // Process WebRTC devices and map them to FFmpeg devices
    webrtcAudioDevices.forEach(webrtcDevice => {
      if (!webrtcDevice.label) return; // Skip devices without labels
      
      // Try to find a matching FFmpeg device
      let matchingFFmpeg = null;
      
      // Look for exact name matches first
      matchingFFmpeg = ffmpegDevices.find(ffmpeg => 
        ffmpeg.name && webrtcDevice.label.toLowerCase().includes(ffmpeg.name.toLowerCase())
      );
      
      // If no exact match, try to match by device characteristics
      if (!matchingFFmpeg) {
        // Look for devices that might be the same hardware
        matchingFFmpeg = ffmpegDevices.find(ffmpeg => {
          const webrtcLower = webrtcDevice.label.toLowerCase();
          const ffmpegLower = ffmpeg.name.toLowerCase();
          
          // Check for common patterns
          return (webrtcLower.includes('built-in') && ffmpegLower.includes('analog')) ||
                 (webrtcLower.includes('usb') && ffmpegLower.includes('usb')) ||
                 (webrtcLower.includes('microphone') && ffmpegLower.includes('mic'));
        });
      }
      
      // If still no match, use the first available FFmpeg device or default
      if (!matchingFFmpeg) {
        matchingFFmpeg = ffmpegDevices.find(ffmpeg => ffmpeg.id !== 'default') || 
                        { id: 'default', type: 'default' };
      }
      
      // Add the device with WebRTC name and FFmpeg ID
      combinedDevices.push({
        id: webrtcDevice.deviceId,
        name: webrtcDevice.label,
        type: matchingFFmpeg.type || 'pulse',
        ffmpegId: matchingFFmpeg.id
      });
    });
    
    // Add any FFmpeg devices that weren't matched to WebRTC devices
    ffmpegDevices.forEach(ffmpegDevice => {
      if (ffmpegDevice.id === 'default') return; // Skip default, already added
      
      const alreadyMapped = combinedDevices.some(device => 
        device.ffmpegId === ffmpegDevice.id
      );
      
      if (!alreadyMapped) {
        combinedDevices.push({
          id: ffmpegDevice.id,
          name: ffmpegDevice.name,
          type: ffmpegDevice.type || 'ffmpeg',
          ffmpegId: ffmpegDevice.id
        });
      }
    });
    
    audioDevices = combinedDevices;
    populateAudioDeviceDropdown();
    addEncodingLogEntry(`Found ${combinedDevices.length} audio input devices`, 'info');
    
    // Log device details for debugging
    combinedDevices.forEach(device => {
      if (device.id === 'default') {
        addEncodingLogEntry(`  - ${device.name} (default)`, 'info');
      } else {
        addEncodingLogEntry(`  - ${device.name} → ${device.ffmpegId} (${device.type})`, 'info');
      }
    });
    
  } catch (error) {
    addEncodingLogEntry(`Error detecting audio devices: ${error.message}`, 'error');
    
    // Fallback to mock devices if detection fails
    const mockDevices = [
      { id: 'default', name: 'Default Audio Device', type: 'default', ffmpegId: 'default' },
      { id: 'mock-1', name: 'Built-in Microphone', type: 'ffmpeg', ffmpegId: 'hw:0' },
      { id: 'mock-2', name: 'USB Microphone', type: 'ffmpeg', ffmpegId: 'hw:1' }
    ];
    
    audioDevices = mockDevices;
    populateAudioDeviceDropdown();
    addEncodingLogEntry('Using fallback device list', 'warning');
  }
}

function populateAudioDeviceDropdown() {
  audioInputDevice.innerHTML = '';
  
  // Add placeholder option (disabled and selected by default)
  const placeholderOption = document.createElement('option');
  placeholderOption.value = '';
  placeholderOption.textContent = 'Select audio device...';
  placeholderOption.disabled = true;
  placeholderOption.selected = true;
  audioInputDevice.appendChild(placeholderOption);
  
  // Add real device options
  audioDevices.forEach(device => {
    const option = document.createElement('option');
    option.value = device.id;
    option.textContent = device.name;
    audioInputDevice.appendChild(option);
  });
}

// Destination management
function addDestinationRow() {
  const destinationId = Date.now();
  const destinationRow = document.createElement('div');
  destinationRow.className = 'destination-row flex items-center space-x-2 p-3 bg-surface rounded-lg border border-gray-600';
  destinationRow.innerHTML = `
    <div class="flex-1">
      <input type="text" placeholder="IP Address" class="destination-ip w-full px-3 py-2 rounded bg-gray-700 border border-gray-500 text-white text-sm" value="239.100.0.1">
    </div>
    <div class="w-20">
      <input type="text" placeholder="Port" class="destination-port w-full px-3 py-2 rounded bg-gray-700 border border-gray-500 text-white text-sm" value="5012">
    </div>
    <button class="remove-destination px-2 py-2 rounded bg-red-600 hover:bg-red-700 text-white text-sm transition-colors" data-id="${destinationId}">
      <i class="fas fa-trash"></i>
    </button>
  `;
  
  destinationsList.appendChild(destinationRow);
  
  // Add remove event listener
  destinationRow.querySelector('.remove-destination').addEventListener('click', () => {
    destinationRow.remove();
    updateDestinations();
  });
  
  // Add input event listeners
  destinationRow.querySelector('.destination-ip').addEventListener('input', updateDestinations);
  destinationRow.querySelector('.destination-port').addEventListener('input', updateDestinations);
  
  updateDestinations();
}

function updateDestinations() {
  destinations = [];
  const rows = destinationsList.querySelectorAll('.destination-row');
  
  rows.forEach(row => {
    const ip = row.querySelector('.destination-ip').value.trim();
    const port = row.querySelector('.destination-port').value.trim();
    
    if (ip && port) {
      destinations.push({ ip, port });
    }
  });
  
  activeDestinations.textContent = destinations.length;
}

// Process management
function createNewProcess() {
  const processId = `process_${nextProcessId++}`;
  const processData = {
    id: processId,
    name: `Process ${nextProcessId - 1}`,
    isRunning: false,
    startTime: null,
    destinations: [],
    audioDevice: ''
  };
  
  encodingProcesses.set(processId, processData);
  createProcessTab(processData);
  
  if (!currentProcessId) {
    switchToProcess(processId);
  }
  
  addEncodingLogEntry(`Created new process: ${processData.name}`, 'info');
}

function createProcessTab(processData) {
  const tab = document.createElement('div');
  tab.className = `process-tab flex items-center space-x-2 px-4 py-2 border-r border-surface cursor-pointer transition-all hover:bg-white/5 text-gray-400 hover:text-white`;
  tab.setAttribute('data-process-id', processData.id);
  tab.innerHTML = `
    <i class="fas fa-microphone text-sm"></i>
    <span class="text-sm font-medium">${processData.name}</span>
    <div class="status-indicator w-2 h-2 rounded-full ${processData.isRunning ? 'bg-green-500' : 'bg-gray-500'}"></div>
    <button class="close-tab ml-2 p-1 rounded hover:bg-red-600 text-gray-400 hover:text-white transition-all" data-process-id="${processData.id}">
      <i class="fas fa-times text-xs"></i>
    </button>
  `;
  
  // Add click event for tab switching (but not on close button)
  tab.addEventListener('click', (e) => {
    if (!e.target.closest('.close-tab')) {
      switchToProcess(processData.id);
    }
  });
  
  // Add close button event
  const closeBtn = tab.querySelector('.close-tab');
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    closeProcess(processData.id);
  });
  
  processTabs.appendChild(tab);
  
  // Set active state if this is the current process
  if (processData.id === currentProcessId) {
    tab.className = 'process-tab active flex items-center space-x-2 px-4 py-2 border-r border-surface cursor-pointer transition-all bg-accent/20 text-accent';
  }
}

function closeProcess(processId) {
  if (encodingProcesses.size <= 1) {
    addEncodingLogEntry('Cannot close the last process tab', 'warning');
    return;
  }
  
  const processData = encodingProcesses.get(processId);
  if (processData && processData.isRunning) {
    addEncodingLogEntry('Please stop the process before closing the tab', 'warning');
    return;
  }
  
  // Remove from processes map
  encodingProcesses.delete(processId);
  
  // Remove tab from DOM
  const tab = processTabs.querySelector(`[data-process-id="${processId}"]`);
  if (tab) {
    tab.remove();
  }
  
  // If this was the current process, switch to another one
  if (currentProcessId === processId) {
    const remainingProcesses = Array.from(encodingProcesses.keys());
    if (remainingProcesses.length > 0) {
      switchToProcess(remainingProcesses[0]);
    }
  }
  
  addEncodingLogEntry(`Closed process: ${processData.name}`, 'info');
}

function saveCurrentProcessSettings() {
  if (!currentProcessId) return;

  const processData = encodingProcesses.get(currentProcessId);
  if (processData) {
    // Save current UI settings to process data
    processData.audioDevice = audioInputDevice.value;

    // Save destinations
    processData.destinations = [];
    const rows = destinationsList.querySelectorAll('.destination-row');
    rows.forEach(row => {
      const ip = row.querySelector('.destination-ip').value.trim();
      const port = row.querySelector('.destination-port').value.trim();
      if (ip && port) {
        processData.destinations.push({ ip, port });
      }
    });

    encodingProcesses.set(currentProcessId, processData);
  }
}

function switchToProcess(processId) {
  if (currentProcessId === processId) return;
  
  // Save current process settings before switching
  saveCurrentProcessSettings();
  
  // Update tab styles - remove active from all tabs
  processTabs.querySelectorAll('.process-tab').forEach(tab => {
    tab.className = 'process-tab flex items-center space-x-2 px-4 py-2 border-r border-surface cursor-pointer transition-all hover:bg-white/5 text-gray-400 hover:text-white';
  });
  
  // Set active tab
  const currentTab = processTabs.querySelector(`[data-process-id="${processId}"]`);
  if (currentTab) {
    currentTab.className = 'process-tab active flex items-center space-x-2 px-4 py-2 border-r border-surface cursor-pointer transition-all bg-accent/20 text-accent';
  }
  
  currentProcessId = processId;
  const processData = encodingProcesses.get(processId);
  
  if (processData) {
    // Update UI with process data
    audioInputDevice.value = processData.audioDevice || '';

    // Update destinations
    destinationsList.innerHTML = '';
    if (processData.destinations && processData.destinations.length > 0) {
      processData.destinations.forEach(dest => {
        addDestinationRow();
        const lastRow = destinationsList.lastElementChild;
        lastRow.querySelector('.destination-ip').value = dest.ip;
        lastRow.querySelector('.destination-port').value = dest.port;
      });
    } else {
      // Add default destination if none exist
      addDestinationRow();
    }
    
    updateDestinations();
    addEncodingLogEntry(`Switched to process: ${processData.name}`, 'info');
  }
}

// Encoding log functions
function addEncodingLogEntry(message, type = 'info') {
  const timestamp = new Date().toLocaleTimeString();
  const logEntry = document.createElement('div');
  logEntry.className = `log-entry mb-1 ${type === 'error' ? 'text-red-400' : type === 'warning' ? 'text-yellow-400' : 'text-gray-300'}`;
  logEntry.innerHTML = `<span class="text-gray-500">[${timestamp}]</span> ${message}`;
  
  // Remove placeholder if it exists
  const placeholder = encodingLog.querySelector('.text-gray-500.italic');
  if (placeholder) {
    placeholder.remove();
  }
  
  encodingLog.appendChild(logEntry);
  
  if (encodingAutoScroll) {
    encodingLog.scrollTop = encodingLog.scrollHeight;
  }
}

// Event listeners for encoding
refreshAudioDevices.addEventListener('click', detectAudioDevices);
addDestination.addEventListener('click', addDestinationRow);
addNewProcess.addEventListener('click', createNewProcess);


// Add event listeners to save settings when they change
audioInputDevice.addEventListener('change', saveCurrentProcessSettings);

// Start/Stop encoding controls
startEncoding.addEventListener('click', async () => {
  if (!currentProcessId) {
    addEncodingLogEntry('No process selected', 'error');
    return;
  }
  
  const processData = encodingProcesses.get(currentProcessId);
  if (processData && processData.isRunning) {
    addEncodingLogEntry('Process is already running', 'warning');
    return;
  }
  
  // Save current settings
  saveCurrentProcessSettings();
  
  // Validate configuration
  if (!processData.audioDevice) {
    addEncodingLogEntry('Please select an audio device', 'error');
    return;
  }
  
  if (processData.destinations.length === 0) {
    addEncodingLogEntry('Please add at least one destination', 'error');
    return;
  }
  
  try {
    addEncodingLogEntry('Starting encoding process...', 'info');
    
    // Find device info from detected devices
    const selectedDevice = audioDevices.find(device => device.id === processData.audioDevice);
    const deviceType = selectedDevice ? selectedDevice.type : 'default';
    const ffmpegDeviceId = selectedDevice ? selectedDevice.ffmpegId : 'default';
    
    const result = await window.api.startEncoding({
      processId: currentProcessId,
      config: {
        audioDevice: ffmpegDeviceId, // Use FFmpeg-compatible device ID
        destinations: processData.destinations,
        deviceType: deviceType
      }
    });
    
    if (result.success) {
      processData.isRunning = true;
      processData.startTime = Date.now();
      encodingProcesses.set(currentProcessId, processData);
      
      // Update UI
      startEncoding.disabled = true;
      startEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-gray-600 text-gray-400 font-semibold cursor-not-allowed';
      stopEncoding.disabled = false;
      stopEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-danger hover:bg-red-600 text-white font-semibold transition-all transform hover:scale-105';
      
      encodingStatus.textContent = 'Running';
      
      // Update tab status
      updateProcessTabStatus(currentProcessId, true);
      
      // Start duration timer
      startDurationTimer();
    } else {
      addEncodingLogEntry(`Failed to start encoding: ${result.error}`, 'error');
    }
  } catch (error) {
    addEncodingLogEntry(`Error starting encoding: ${error.message}`, 'error');
  }
});

stopEncoding.addEventListener('click', async () => {
  if (!currentProcessId) {
    addEncodingLogEntry('No process selected', 'error');
    return;
  }
  
  const processData = encodingProcesses.get(currentProcessId);
  if (!processData || !processData.isRunning) {
    addEncodingLogEntry('Process is not running', 'warning');
    return;
  }
  
  try {
    addEncodingLogEntry('Stopping encoding process...', 'info');
    
    const result = await window.api.stopEncoding(currentProcessId);
    
    if (result.success) {
      processData.isRunning = false;
      processData.startTime = null;
      encodingProcesses.set(currentProcessId, processData);
      
      // Update UI
      startEncoding.disabled = false;
      startEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-success hover:bg-green-600 text-white font-semibold transition-all transform hover:scale-105';
      stopEncoding.disabled = true;
      stopEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-gray-600 text-gray-400 font-semibold cursor-not-allowed';
      
      encodingStatus.textContent = 'Stopped';
      encodingDuration.textContent = '00:00:00';
      
      // Update tab status
      updateProcessTabStatus(currentProcessId, false);
      
      // Stop duration timer
      stopDurationTimer();
    } else {
      addEncodingLogEntry(`Failed to stop encoding: ${result.error}`, 'error');
    }
  } catch (error) {
    addEncodingLogEntry(`Error stopping encoding: ${error.message}`, 'error');
  }
});

// Duration timer
let durationTimer = null;

function startDurationTimer() {
  if (durationTimer) return;
  
  durationTimer = setInterval(() => {
    const processData = encodingProcesses.get(currentProcessId);
    if (processData && processData.isRunning && processData.startTime) {
      const duration = Date.now() - processData.startTime;
      const hours = Math.floor(duration / 3600000);
      const minutes = Math.floor((duration % 3600000) / 60000);
      const seconds = Math.floor((duration % 60000) / 1000);
      encodingDuration.textContent = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
    }
  }, 1000);
}

function stopDurationTimer() {
  if (durationTimer) {
    clearInterval(durationTimer);
    durationTimer = null;
  }
}

function updateProcessTabStatus(processId, isRunning) {
  const tab = processTabs.querySelector(`[data-process-id="${processId}"]`);
  if (tab) {
    const statusIndicator = tab.querySelector('.status-indicator');
    if (statusIndicator) {
      statusIndicator.className = `status-indicator w-2 h-2 rounded-full ${isRunning ? 'bg-green-500 running' : 'bg-gray-500'}`;
    }
  }
}

clearEncodingLog.addEventListener('click', () => {
  encodingLog.innerHTML = '<div class="text-gray-500 italic">[Encoding logs will appear here...]</div>';
});

toggleEncodingAutoScroll.addEventListener('click', () => {
  encodingAutoScroll = !encodingAutoScroll;
  toggleEncodingAutoScroll.innerHTML = encodingAutoScroll ? 
    '<i class="fas fa-scroll mr-1"></i>Auto-scroll' : 
    '<i class="fas fa-lock mr-1"></i>Manual';
  toggleEncodingAutoScroll.className = encodingAutoScroll ? 
    'px-3 py-1 rounded bg-accent hover:bg-cyan-600 text-sm transition-colors' :
    'px-3 py-1 rounded bg-gray-600 hover:bg-gray-500 text-sm transition-colors';
});

// Initialize encoding page
function initializeEncodingPage() {
  detectAudioDevices();
  addDestinationRow(); // Add one default destination
  createNewProcess(); // Create first process
}

// IPC event handlers
window.api.onLog(msg => {
  if (msg.includes('Stream stopped')) {
    isStreaming = false;
    streamStartTime = null;
    updateStatus(false, 'Disconnected');
    streamStatus.textContent = 'Idle';
    startBtn.disabled = false;
    startBtn.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-success hover:bg-green-600 text-white font-semibold transition-all transform hover:scale-105';
  } else if (msg.includes('Launching ffmpeg')) {
    updateStatus(true, 'Connected');
    streamStatus.textContent = 'Streaming';
  }
  
  addLogEntry(msg, msg.toLowerCase().includes('error') ? 'error' : 'info');
});

window.api.onAudioChunk(async (base64Data) => {
  if (!isStreaming) return;

  packetCounter++;
  packetCount.textContent = packetCounter;

  try {
    const byteArray = Uint8Array.from(atob(base64Data), c => c.charCodeAt(0));

    // Debug: Log first few chunks
    if (packetCounter <= 5) {
      addLogEntry(`Received audio chunk ${packetCounter}, size: ${byteArray.length} bytes`, 'info');
    }

    // Initialize audio context if not already done
    if (!audioCtx) {
      await initAudioContext();
      addLogEntry('Audio context initialized', 'info');
    }

    // Convert PCM data to AudioBuffer
    const audioBuffer = await pcmToAudioBuffer(byteArray);
    if (audioBuffer) {
      audioBufferQueue.push(audioBuffer);

      // Process queue immediately if we have enough buffers or are already playing
      if (audioBufferQueue.length >= minBufferSize || bufferStarted) {
        processAudioQueue();
      }

      // Debug: Log buffer status periodically
      if (packetCounter <= 5 || packetCounter % 100 === 0) {
        addLogEntry(`Buffer status - Queue: ${audioBufferQueue.length}, Started: ${bufferStarted}, Duration: ${audioBuffer.duration.toFixed(3)}s`, 'info');
      }
    } else {
      if (packetCounter <= 10) {
        addLogEntry('Failed to create audio buffer', 'warning');
      }
    }
  } catch (error) {
    addLogEntry(`Error processing audio chunk: ${error.message}`, 'error');
  }
});

// Start stream
startBtn.addEventListener('click', async () => {
  if (isStreaming) return;
  
  const address = addressEl.value.trim();
  const port = portEl.value.trim();
  
  if (!address || !port) {
    addLogEntry('Please enter both address and port', 'error');
    return;
  }
  
  try {
    // Initialize audio context
    await initAudioContext();
    
    isStreaming = true;
    streamStartTime = Date.now();
    packetCounter = 0;
    audioBufferQueue = [];
    isPlaying = false;
    bufferStarted = false;
    nextPlayTime = 0;
    lastScheduledEndTime = 0;
    currentTime = audioCtx.currentTime;
    
    updateStatus(true, 'Connecting...');
    streamStatus.textContent = 'Connecting';
    startBtn.disabled = true;
    startBtn.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-gray-600 text-gray-400 font-semibold cursor-not-allowed';
    
    addLogEntry(`Starting stream to ${address}:${port}`, 'info');
    
    window.api.startStream({
      address: address,
      port: port
    });
    
    // Start statistics update loop
    const statsInterval = setInterval(() => {
      if (isStreaming) {
        updateStatistics();
        updateAudioMeter();
      } else {
        clearInterval(statsInterval);
      }
    }, 1000);
  } catch (error) {
    addLogEntry(`Error starting stream: ${error.message}`, 'error');
    isStreaming = false;
    updateStatus(false, 'Error');
  }
});

// Stop stream
stopBtn.addEventListener('click', () => {
  if (!isStreaming) return;
  
  isStreaming = false;
  streamStartTime = null;
  audioBufferQueue = [];
  isPlaying = false;
  bufferStarted = false;
  nextPlayTime = 0;
  lastScheduledEndTime = 0;
  currentTime = 0;
  
  updateStatus(false, 'Disconnected');
  streamStatus.textContent = 'Idle';
  startBtn.disabled = false;
  startBtn.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-success hover:bg-green-600 text-white font-semibold transition-all transform hover:scale-105';
  
  addLogEntry('Stream stopped', 'info');
  
  window.api.stopStream();
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey) {
    switch (e.key) {
      case 'Enter':
        e.preventDefault();
        if (!isStreaming) {
          startBtn.click();
        } else {
          stopBtn.click();
        }
        break;
      case 'l':
        e.preventDefault();
        clearLogBtn.click();
        break;
    }
  }
});

// Encoding log handler
window.api.onEncodingLog(({ processId, message, type = 'info' }) => {
  // Only show logs for the current process
  if (processId === currentProcessId) {
    addEncodingLogEntry(message, type);
    
    // Handle process state changes
    if (message.includes('Encoding process started successfully')) {
      const processData = encodingProcesses.get(processId);
      if (processData) {
        processData.isRunning = true;
        processData.startTime = Date.now();
        encodingProcesses.set(processId, processData);
        updateProcessTabStatus(processId, true);
      }
    } else if (message.includes('Encoding process stopped')) {
      const processData = encodingProcesses.get(processId);
      if (processData) {
        processData.isRunning = false;
        processData.startTime = null;
        encodingProcesses.set(processId, processData);
        updateProcessTabStatus(processId, false);
        
        // Update UI if this is the current process
        if (processId === currentProcessId) {
          startEncoding.disabled = false;
          startEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-success hover:bg-green-600 text-white font-semibold transition-all transform hover:scale-105';
          stopEncoding.disabled = true;
          stopEncoding.className = 'flex items-center justify-center space-x-2 py-3 px-4 rounded-lg bg-gray-600 text-gray-400 font-semibold cursor-not-allowed';
          encodingStatus.textContent = 'Stopped';
          encodingDuration.textContent = '00:00:00';
          stopDurationTimer();
        }
      }
    }
  }
});

// Initialize
initializeAudioDevices();
addLogEntry('RTP Multicast Player initialized', 'info');
addLogEntry('Press Ctrl+Enter to start/stop stream', 'info');
