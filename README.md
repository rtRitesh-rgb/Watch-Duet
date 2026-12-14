<div align="center">

# 🍿 Couch Cinema

**Movie night, even when you’re apart.**

Watch a video in perfect step with someone, with chat and calls right beside it.

![Node](https://img.shields.io/badge/node-%E2%89%A520-ff8fa8)
![WebSocket](https://img.shields.io/badge/sync-WebSocket-ffc39a)
![WebRTC](https://img.shields.io/badge/calls-WebRTC-b9a4bd)

</div>

---

## ✨ Features

| | |
|---|---|
| 🎬 **Synced playback** | Play, pause and seek together, with gentle drift correction |
| 💬 **Live chat** | Typing indicator, emoji, and floating hearts |
| 📞 **Calls** | Voice or video in a draggable bubble |
| 💌 **Easy invites** | Share a link, a 6-character code or a QR code |
| 🖥️ **Viewing modes** | Theater, picture-in-picture and fullscreen |
| 🧹 **Cleans up** | Videos are deleted when the room closes |

Each room seats **two people**.

## 🚀 Quick start

```bash
npm install
npm start          # http://localhost:3000
```

1. Enter your name and **Create a room**.
2. Tap **Invite** and send the link.
3. **Choose a video** (mp4, mkv, webm, mov or m4v) and press play.

> [!TIP]
> Calls, camera, mic and screen wake-lock need HTTPS or localhost. To test on two devices, run `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`.

mp4 (H.264) and webm play most reliably. Some browsers can’t play mkv or mov.

## ☁️ Cloud storage (Cloudflare R2)

Without R2, uploads go to a temporary folder on your machine, which is meant for development. For production, copy `.env.example` to `.env`, fill it in and run `npm run dev` (on a host, set the same variables and run `npm start`).

| Variable | Purpose |
|---|---|
| `R2_ACCOUNT_ID` | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | R2 API token |
| `R2_BUCKET` | Bucket name |
| `PUBLIC_ORIGIN` | Your public URL, used to check WebSocket origins |

Add this CORS rule to the bucket, using your own address:

```json
[{ "AllowedOrigins": ["https://your-app.example.com"], "AllowedMethods": ["PUT", "GET"], "AllowedHeaders": ["content-type"] }]
```

R2 uploads are limited to 5 GB. Rooms live in memory, so run a single server instance. If the server crashes, files can be left behind, so add a bucket lifecycle rule too.

## ⌨️ Shortcuts

| Key | Action | Key | Action |
|---|---|---|---|
| `Space` / `K` | Play or pause | `F` | Fullscreen |
| `←` / `→` | Skip 10 seconds | `T` | Theater |
| `M` | Mute | `P` | Pop out |
| `C` | Chat (theater or fullscreen) | | |

On touch screens, tap to play or pause and double-tap a side to skip.

## 🔧 Troubleshooting

- **Upload fails with R2:** check the bucket CORS rule.
- **Call never connects:** the app uses STUN only, so some mobile or office networks need a TURN server.
- **Empty rooms** expire after 10 minutes.
