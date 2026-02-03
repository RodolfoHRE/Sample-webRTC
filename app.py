import ssl
import asyncio
import socket
from aiohttp import web
from aiortc import RTCPeerConnection, RTCSessionDescription
from aiortc.contrib.media import MediaRelay
from aiortc import MediaStreamTrack
from rich.console import Console
import os
import json

from dotenv import load_dotenv


# Cargar variables de entorno desde el archivo .env
load_dotenv(override=True)


# Crea la aplicación web con aiohttp
app = web.Application()
# Configura la consola para imprimir mensajes
console = Console()

ROOT = os.path.dirname(os.path.abspath(__file__))

# Estado global: broadcaster y viewers
broadcaster_connection = None
viewers = {}  # Diccionario de viewers conectados

# Media relay para retransmitir streams
media_relay = MediaRelay()
# Lista de tracks actuales del broadcaster (audio/video)
broadcaster_tracks = []


class LatestTrack(MediaStreamTrack):
    """Wrap a source track and expose only the latest frame to the consumer.

    This prevents per-viewer relay queues from growing when a viewer is
    temporarily unable to keep up, by keeping a single-slot buffer.
    """

    def __init__(self, source_track):
        super().__init__()
        self.kind = source_track.kind
        self._source = source_track
        self._queue = asyncio.Queue(maxsize=1)
        self._task = asyncio.create_task(self._pump())
        self._ended = False

    async def _pump(self):
        try:
            while True:
                frame = await self._source.recv()
                # keep only the latest frame in the queue
                if self._queue.full():
                    try:
                        _ = self._queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                await self._queue.put(frame)
        except Exception:
            self._ended = True
            # Wake any waiting consumer
            try:
                self._queue.put_nowait(None)
            except Exception:
                pass

    async def recv(self):
        if self._ended:
            raise asyncio.CancelledError()
        frame = await self._queue.get()
        if frame is None:
            raise asyncio.CancelledError()
        return frame

    def stop(self):
        try:
            if not self._task.done():
                self._task.cancel()
        except Exception:
            pass


async def home(request):
    """Serve the main HTML page"""
    return web.FileResponse('static/index.html')


async def broadcast_offer(request):
    """
    Endpoint para que el broadcaster inicie la transmisión.
    """
    global broadcaster_connection
    
    params = await request.json()
    role = params.get('role')
    
    if role != 'broadcaster':
        return web.Response(status=400, text="Solo broadcasters pueden usar este endpoint")
    
    if broadcaster_connection is not None:
        return web.Response(status=409, text="Ya hay un broadcaster activo")

    offer_sdp = RTCSessionDescription(
        sdp=params['sdp'],
        type=params['type']
    )

    broadcaster_connection = RTCPeerConnection()
    broadcaster_id = "broadcaster_main"

    console.log(f"🎙️ [BROADCASTER] New stream started")
    console.log(f"📡 Viewers connected: {len(viewers)}")

    # Manejar tracks del broadcaster (video/audio que transmite)
    @broadcaster_connection.on('track')
    def on_broadcaster_track(track):
        console.log(f"📹 [BROADCASTER] Received track: {track.kind}")
        # Guardar track para futuros viewers
        broadcaster_tracks.append(track)
        
        # Retransmitir el track a todos los viewers
        for viewer_id, viewer_pc in viewers.items():
            try:
                # Suscribirse al track del broadcaster a través de media_relay y añadir al viewer
                relayed = media_relay.subscribe(track)
                wrapped = LatestTrack(relayed)
                viewer_pc.addTrack(wrapped)
                console.log(f"📤 [BROADCAST] Added {track.kind} (relayed) to viewer {viewer_id}")
            except Exception as e:
                console.log(f"❌ Error retransmitiendo a {viewer_id}: {e}")

        @track.on('ended')
        async def on_track_ended():
            console.log(f"🛑 [BROADCASTER] Track ended: {track.kind}")

    # Manejar cierre de conexión del broadcaster
    @broadcaster_connection.on('connectionstatechange')
    def on_broadcaster_connection_state_change():
        console.log(f"🔄 [BROADCASTER] State: {broadcaster_connection.connectionState}")
        
        if broadcaster_connection.connectionState == 'failed' or broadcaster_connection.connectionState == 'closed':
            close_broadcaster()

    # Configurar respuesta SDP
    await broadcaster_connection.setRemoteDescription(offer_sdp)
    answer = await broadcaster_connection.createAnswer()
    await broadcaster_connection.setLocalDescription(answer)

    console.log(f"✅ [BROADCASTER] Stream configured")

    return web.Response(
        content_type="application/json",
        text=json.dumps({
            "sdp": broadcaster_connection.localDescription.sdp, 
            "type": broadcaster_connection.localDescription.type
        }),
    )


async def viewer_offer(request):
    """
    Endpoint para que los viewers se conecten y reciban la transmisión.
    """
    global broadcaster_connection
    
    if broadcaster_connection is None:
        return web.Response(status=503, text="No hay transmisión activa")

    params = await request.json()
    role = params.get('role')
    
    if role != 'viewer':
        return web.Response(status=400, text="Solo viewers pueden usar este endpoint")

    offer_sdp = RTCSessionDescription(
        sdp=params['sdp'],
        type=params['type']
    )

    viewer_connection = RTCPeerConnection()
    viewer_id = f"viewer_{len(viewers) + 1}"
    viewers[viewer_id] = viewer_connection

    console.log(f"👁️ [VIEWER] {viewer_id} connected")
    console.log(f"📊 [VIEWERS] Total connected: {len(viewers)}")

    # Manejar cierre de conexión del viewer
    @viewer_connection.on('connectionstatechange')
    def on_viewer_connection_state_change():
        console.log(f"🔄 [VIEWER {viewer_id}] State: {viewer_connection.connectionState}")
        
        if viewer_connection.connectionState == 'failed' or viewer_connection.connectionState == 'closed':
            close_viewer(viewer_id)

    # Establecer la descripción remota primero
    await viewer_connection.setRemoteDescription(offer_sdp)

    # Si ya tenemos tracks del broadcaster, suscribir y añadirlos ANTES de crear la answer
    if broadcaster_tracks:
        for track in broadcaster_tracks:
            try:
                relayed = media_relay.subscribe(track)
                wrapped = LatestTrack(relayed)
                viewer_connection.addTrack(wrapped)
                console.log(f"📤 [BROADCAST] Added existing track to {viewer_id}")
            except Exception as e:
                console.log(f"❌ Error adding existing track to viewer {viewer_id}: {e}")

    # Crear y establecer la respuesta SDP
    answer = await viewer_connection.createAnswer()
    await viewer_connection.setLocalDescription(answer)

    console.log(f"✅ [VIEWER {viewer_id}] Connection configured")

    return web.Response(
        content_type="application/json",
        text=json.dumps({
            "sdp": viewer_connection.localDescription.sdp, 
            "type": viewer_connection.localDescription.type,
            "viewerId": viewer_id
        }),
    )


def close_broadcaster():
    """Cierra la conexión del broadcaster y notifica a todos los viewers"""
    global broadcaster_connection
    
    if broadcaster_connection:
        console.log(f"🔴 [BROADCASTER] Closing stream...")
        
        # Cerrar todas las conexiones de viewers
        for viewer_id in list(viewers.keys()):
            close_viewer(viewer_id)
        
        broadcaster_connection = None
        console.log(f"✅ [BROADCASTER] Stream finished")


def close_viewer(viewer_id):
    """Cierra la conexión de un viewer específico"""
    if viewer_id in viewers:
        viewer_pc = viewers[viewer_id]
        try:
            asyncio.create_task(viewer_pc.close())
            console.log(f"👋 [VIEWER {viewer_id}] Disconnected")
        except Exception as e:
            console.log(f"❌ Error cerrando viewer {viewer_id}: {e}")
        
        del viewers[viewer_id]
        console.log(f"📊 [VIEWERS] Total connected: {len(viewers)}")


async def stop_broadcast(request):
    """Endpoint to stop the broadcast"""
    close_broadcaster()
    return web.Response(text="ok")

# Función para obtener la IP de la red privada
def get_private_ip():
    """Get private network IP for access from other machines"""
    try:
        # Crear un socket temporal para obtener la IP local
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            # Conectar a una dirección remota (no necesita estar accesible)
            s.connect(("8.8.8.8", 80))
            private_ip = s.getsockname()[0]
            return private_ip
    except Exception as e:
        console.log(f"❌ Error obteniendo IP privada: {e}")
        return "No disponible"

ssl_context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
ssl_context.load_cert_chain(certfile='cert.pem', keyfile='key.pem')

app.router.add_static('/static/', os.path.join(ROOT, 'static'), show_index=True)
app.router.add_get('/', home)
app.router.add_post('/broadcast', broadcast_offer)
app.router.add_post('/viewer', viewer_offer)
app.router.add_post('/stop', stop_broadcast)


if __name__ == '__main__':
    # Obtener la IP de la red privada
    private_ip = get_private_ip()
    port = 8000
    
    console.log("🚀 Starting WebRTC Live server...")
    console.log("=" * 60)
    console.log("📡 Access URLs:")
    console.log(f"🏠 Local:        https://localhost:{port}")
    console.log(f"🌐 Private:      https://{private_ip}:{port}")
    console.log("=" * 60)
    console.log("📺 Model: 1 Broadcaster + N Viewers (like Twitch/YouTube Live)")
    console.log("🎙️ Broadcaster:  Stream camera and microphone")
    console.log("👁️ Viewers:      Receive the live stream")
    console.log("=" * 60)
    
    web.run_app(app, host='0.0.0.0', port=port, ssl_context=ssl_context)