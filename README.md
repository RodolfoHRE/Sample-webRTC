# WebRTC Study: Send Video 📹 and Audio 🔊

This repository is a compact study/demo for WebRTC concepts using a simple Python-based signaling server. It demonstrates a 1-broadcaster → N-viewers model (similar to a live streaming scenario).


## Overview

- Capture local media (camera + microphone) in the browser using `getUserMedia`.
- Use WebRTC's `RTCPeerConnection` to negotiate P2P streaming.
- Use this project’s Python/AIOHTTP server as a simple signaling endpoint to exchange SDP offers/answers.
- The server receives the broadcaster's tracks and relays them to connected viewers using aiortc's `MediaRelay`.

This repository is intended for learning and experimentation, not for production use.

## What's included

- `app.py` — A minimal aiohttp + aiortc signaling server that accepts a broadcaster and multiple viewers.
- `static/` — Client UI (HTML/CSS/JS) with two roles: Broadcaster and Viewer.
- `requirements.txt` — Python dependencies used by the server.

## Requirements

- Python 3.9+
- Modern browser with WebRTC support (Chrome, Firefox, Edge)

## Recommended setup

1. Create and activate a virtual environment:

```bash
conda create -n env python=3.11
conda activate env
```

2. Install dependencies:

```bash
conda install -c conda-forge ffmpeg av
pip install -r requirements.txt
```

3. Generate self-signed TLS certificates (development only):

```bash
openssl req -x509 -newkey rsa:4096 -keyout key.pem -out cert.pem -days 365 -nodes -subj "/CN=localhost"
```

4. Run the server:

```bash
python app.py
```

The server starts on port `8000` with HTTPS. Open `https://localhost:8000` in your browser.

## Using the UI

- Open the page in a browser and select a role: **Broadcaster** or **Viewer**.
- As Broadcaster: select a camera, click **Start Broadcast**, allow media permissions, and the server will accept your tracks and relay them to viewers.
- As Viewer: click **Connect to Stream** to receive the live media from the broadcaster.

Notes:

- Browsers require HTTPS for camera/microphone access and WebRTC features — hence the TLS certificate requirement.
- When using self-signed certificates, the browser will warn about trust. For testing, allow the exception (do not do this for production).

## Environment and configuration

- The server reads environment variables (via `python-dotenv`) if you provide a `.env` file. Typical use-case: override settings for development.

## Troubleshooting

- If `getUserMedia` fails: check camera/microphone permissions and that no other app is blocking access.
- If viewers cannot connect: ensure the broadcaster is active and the server logs show incoming tracks.
- If TLS is the issue: verify `cert.pem` and `key.pem` exist and are readable by the server.

## License

This repository is for educational purposes. Check the `LICENSE` file for details.


