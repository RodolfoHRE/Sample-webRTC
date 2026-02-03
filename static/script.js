// Estado global
let currentRole = null;
let broadcasterPC = null;
let viewerPC = null;
let localStream = null;

// ============================================================================
// FUNCIONES GENERALES
// ============================================================================

function log(message) {
    console.log(`[WebRTC Live] ${message}`);
}

function showPanel(panelId) {
    // Hide panels
    document.getElementById('broadcaster-panel').classList.add('hidden');
    document.getElementById('viewer-panel').classList.add('hidden');

    // Show requested panel (nav remains visible)
    if (panelId) {
        document.getElementById(panelId).classList.remove('hidden');
    }
}

function updateBroadcasterStats(state, viewerCount) {
    const stateElement = document.getElementById('broadcaster-state');
    const countElement = document.getElementById('viewer-count');
    
    if (stateElement) {
        stateElement.textContent = state;
        stateElement.className = `status-${state.toLowerCase().replace(' ', '-')}`;
    }
    if (countElement) {
        countElement.textContent = viewerCount;
    }
}

function updateViewerStats(state, quality = '---') {
    const stateElement = document.getElementById('viewer-state');
    const qualityElement = document.getElementById('connection-quality');
    
    if (stateElement) {
        stateElement.textContent = state;
        stateElement.className = `status-${state.toLowerCase().replace(' ', '-')}`;
    }
    if (qualityElement) {
        qualityElement.textContent = quality;
    }
}


// ============================================================================
// FUNCIONES DEL BROADCASTER
// ============================================================================

async function initBroadcaster() {
    currentRole = 'broadcaster';
    showPanel('broadcaster-panel');
    log('Broadcaster mode started');
    
    await loadCameras();
    updateBroadcasterStats('Ready', 0);
}

async function loadCameras() {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameraSelect = document.getElementById('camera-select');
    
    cameraSelect.innerHTML = '';
    const cameras = devices.filter(device => device.kind === 'videoinput');
    
    cameras.forEach((device, index) => {
        const option = document.createElement('option');
        option.value = device.deviceId;
        option.textContent = device.label || `Cámara ${index + 1}`;
        cameraSelect.appendChild(option);
    });
}

async function startBroadcast() {
    try {
        updateBroadcasterStats('Connecting...', 0);
        
        const cameraSelect = document.getElementById('camera-select');
        const constraints = {
            video: {
                deviceId: cameraSelect.value,
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: { ideal: 30 }
            },
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        };
        
        // Obtener stream de cámara y micrófono
        localStream = await navigator.mediaDevices.getUserMedia(constraints);
        document.getElementById('localVideo').srcObject = localStream;
        
        log('✅ Local stream obtained');
        
        // Crear conexión WebRTC
        broadcasterPC = new RTCPeerConnection({
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
        });
        
        // Añadir tracks del broadcaster
        localStream.getTracks().forEach(track => {
            broadcasterPC.addTrack(track, localStream);
            log(`📹 Track añadido: ${track.kind}`);
        });
        
        // Manejar cambios de estado de conexión
        broadcasterPC.onconnectionstatechange = () => {
            log(`🔄 Estado broadcaster: ${broadcasterPC.connectionState}`);
            updateBroadcasterStats(broadcasterPC.connectionState, 0);
        };
        
        broadcasterPC.oniceconnectionstatechange = () => {
            log(`🧊 Estado ICE: ${broadcasterPC.iceConnectionState}`);
        };
        
        // Crear oferta
        const offer = await broadcasterPC.createOffer();
        await broadcasterPC.setLocalDescription(offer);
        
        log('📝 Offer created');
        
        // Enviar oferta al servidor
        const response = await fetch('/broadcast', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                role: 'broadcaster',
                sdp: broadcasterPC.localDescription.sdp,
                type: broadcasterPC.localDescription.type
            })
        });
        
        if (!response.ok) {
            throw new Error(`Error: ${response.statusText}`);
        }
        
        const answer = await response.json();
        await broadcasterPC.setRemoteDescription(new RTCSessionDescription(answer));
        
        log('✅ Broadcast started successfully');
        updateBroadcasterStats('Streaming', 0);

        document.getElementById('start-broadcast').textContent = 'Stop Broadcast 🛑';
        document.getElementById('start-broadcast').onclick = stopBroadcast;
        
    } catch (error) {
        log(`❌ Error starting broadcast: ${error.message}`);
        updateBroadcasterStats('Error', 0);
        alert(`Error: ${error.message}`);
    }
}

async function stopBroadcast() {
    try {
        log('🛑 Stopping broadcast...');
        
        // Detener tracks
        if (localStream) {
            localStream.getTracks().forEach(track => track.stop());
            localStream = null;
        }
        
        // Cerrar conexión WebRTC
        if (broadcasterPC) {
            await broadcasterPC.close();
            broadcasterPC = null;
        }
        
        // Enviar notificación al servidor
        await fetch('/stop', { method: 'POST' });
        
        // Limpiar video
        document.getElementById('localVideo').srcObject = null;
        
        log('✅ Broadcast stopped');
        updateBroadcasterStats('Stopped', 0);

        document.getElementById('start-broadcast').textContent = 'Start Broadcast 🔴';
        document.getElementById('start-broadcast').onclick = startBroadcast;
        
    } catch (error) {
        log(`❌ Error deteniendo transmisión: ${error.message}`);
    }
}

// ============================================================================
// FUNCIONES DEL VIEWER
// ============================================================================

async function initViewer() {
    currentRole = 'viewer';
    showPanel('viewer-panel');
    log('Viewer mode started');

    updateViewerStats('Ready', 'Disconnected');
}

async function connectToStream() {
    try {
        updateViewerStats('Connecting...', 'Connecting...');
        
        // Crear conexión WebRTC
        viewerPC = new RTCPeerConnection({
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
        });
        
        // Manejar tracks recibidos
        viewerPC.ontrack = (event) => {
            log(`📹 Track recibido: ${event.track.kind}`);
            const remoteVideo = document.getElementById('remoteVideo');
            if (remoteVideo.srcObject !== event.streams[0]) {
                remoteVideo.srcObject = event.streams[0];
                log('✅ Stream remoto asignado');
            }
        };
        
        // Manejar cambios de estado
        viewerPC.onconnectionstatechange = () => {
            log(`🔄 Estado viewer: ${viewerPC.connectionState}`);
            updateViewerStats(viewerPC.connectionState, getConnectionQuality());
            
            if (viewerPC.connectionState === 'failed' || viewerPC.connectionState === 'closed') {
                disconnectFromStream();
            }
        };
        
        viewerPC.oniceconnectionstatechange = () => {
            log(`🧊 Estado ICE: ${viewerPC.iceConnectionState}`);
        };
        
        // Crear oferta de viewer (sin tracks locales)
        const offer = await viewerPC.createOffer({
            offerToReceiveAudio: true,
            offerToReceiveVideo: true
        });
        await viewerPC.setLocalDescription(offer);
        
        log('📝 Viewer offer created');
        
        // Enviar oferta al servidor
        const response = await fetch('/viewer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                role: 'viewer',
                sdp: viewerPC.localDescription.sdp,
                type: viewerPC.localDescription.type
            })
        });
        
        if (!response.ok) {
            const error = await response.text();
            throw new Error(error);
        }
        
        const answer = await response.json();
        await viewerPC.setRemoteDescription(new RTCSessionDescription(answer));
        
        log('✅ Connected to stream');
        updateViewerStats('Connected', getConnectionQuality());

        document.getElementById('connect-stream').textContent = 'Disconnect 🔌';
        document.getElementById('connect-stream').onclick = disconnectFromStream;
        
    } catch (error) {
        log(`❌ Error connecting: ${error.message}`);
        updateViewerStats('Error', 'Error');
        alert(`Error: ${error.message}`);
    }
}

async function disconnectFromStream() {
    try {
        log('🔌 Disconnecting...');
        
        if (viewerPC) {
            await viewerPC.close();
            viewerPC = null;
        }
        
        document.getElementById('remoteVideo').srcObject = null;
        
        log('✅ Disconnected');
        updateViewerStats('Disconnected', 'Disconnected');

        document.getElementById('connect-stream').textContent = 'Connect to Stream 📡';
        document.getElementById('connect-stream').onclick = connectToStream;
        
    } catch (error) {
        log(`❌ Error desconectando: ${error.message}`);
    }
}

function getConnectionQuality() {
    if (!viewerPC) return 'Desconectado';
    switch (viewerPC.iceConnectionState) {
        case 'connected':
        case 'completed':
            return 'Excellent';
        case 'checking':
            return 'Connecting...';
        case 'failed':
            return 'Failed';
        case 'disconnected':
            return 'Disconnected';
        default:
            return viewerPC.iceConnectionState;
    }
}

// ============================================================================
// INICIALIZACIÓN
// ============================================================================

window.addEventListener('DOMContentLoaded', () => {
    // Botones de rol
    document.getElementById('broadcaster-btn').onclick = initBroadcaster;
    document.getElementById('viewer-btn').onclick = initViewer;
    
    // Botones del broadcaster
    document.getElementById('start-broadcast').onclick = startBroadcast;
    document.getElementById('back-to-role').onclick = () => {
        if (broadcasterPC) {
            stopBroadcast();
        }
        showPanel(null);
        currentRole = null;
    };
    
    // Botones del viewer
    document.getElementById('connect-stream').onclick = connectToStream;
    document.getElementById('back-to-role-viewer').onclick = () => {
        if (viewerPC) {
            disconnectFromStream();
        }
        showPanel(null);
        currentRole = null;
    };
    
    log('🚀 App started');
});