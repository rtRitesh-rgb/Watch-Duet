# Couch Cinema

Run it:

    npm install
    npm start        # http://localhost:3000

Other devices need to reach your machine. On the same Wi-Fi, use your LAN IP (http://192.168.x.x:3000).
Over the internet, use a tunnel such as `cloudflared tunnel --url http://localhost:3000` or `ngrok http 3000`.

Calls, camera/mic and screen wake-lock only work on HTTPS or localhost, so a tunnel (which gives you HTTPS) is the easiest way to test on two devices.

Uploads are stored in a temp folder and deleted when the host closes the room, when an empty room expires (10 min), or when the server stops.
