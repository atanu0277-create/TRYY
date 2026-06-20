# LUDO ONLINE - Real-Time Multiplayer Arena 🎲🏆

A highly optimized, production-ready, full-stack real-time multiplayer Ludo board game featuring a gorgeous glassmorphism visual layout, a server-authoritative state engine, a fair play seed-dice engine, local stats serialization, and complete mobile-first responsive scaling.

Built strictly with clean, vanilla client technologies and standard backend frameworks for maximum portability, performance, and low-latency execution.

---

## 🌟 Core Features

- **Real-Time Synchronized Sockets**: Bidirectional game state stream via Socket.io with lightweight delta updates and instant reconnection recovery.
- **Server Authoritative Mechanics**: Zero cheating, double rolls, or illegal positioning. The server computes all spawns, steps, safe cells, captures, and turn passes.
- **Glassmorphism Aesthetic Design**: Deep space backdrop with beautiful glows, typography pairings, physical board symmetries, and animated micro-feedback transitions.
- **3D Rotating Dice Component**: Built with CSS 3D Transforms and keyframe shakes to present proper matching facial dots (⚀ 1 - ⚅ 6) dynamically upon server receipt.
- **Advanced Positional Clustering**: Automatically clusters and scales multiple overlapping counters when layered on specific cells, ensuring all tokens remain perfectly visible.
- **Synthesized Web Audio**: Oscillator-generated custom sound fx (for dice shakes, steps, captures, turn timers, and victory sweeps) with zero loading overhead.
- **Graceful Reconnection Reservation**: Automatically holds game slots for up to 60 seconds if players disconnect, allowing instant restore on browser refresh.
- **Complete PWA Architecture**: Native offline caching and install-to-homescreen capabilities enabled by offline service-workers and manifest specifications.
- **Spectator Pipeline**: Late-joiners or finished players automatically pipeline to live Spectator views with real-time observer metrics.
- **Persistent Stats Dashboard**: Keeps track of Games Played, Wins, Win Rate %, Captures, and Explored Coordinates in the browser’s `localStorage`.

---

## 🛠️ Technological Stack

- **Backend Architecture**: Node.js, Express.js, Custom Alphabet Nanoid, Sockets.io
- **Frontend Layer**: HTML5 Canvas, Vanilla CSS3 / Tailwind, Glassmorphic components, CSS 3D layout engine
- **Audio synthesis**: Web Audio API (Sine/Triangle oscillators, custom noises)
- **Data isolation**: Structured, thread-safe in-memory room tables

---

## 📦 Directory Structure

```text
├── package.json          # Node dependency configurations & scripts
├── server.js             # High-capacity multiplayer controller & HTTP static serving
├── public/
│   ├── index.html        # Glassmorphic user dashboard
│   ├── style.css         # 3D transforms, keyframe shakes & transitions
│   ├── client.js         # Frontend game loops, audio synthesizers & socket callbacks
│   ├── board-data.js     # Coordinates grid mappings of traditional 15x15 board
│   ├── manifest.json     # Progressive Web App metadata & launching orientations
│   └── service-worker.js # Asset precaching of static offline frames
└── README.md             # Standard user documentation
```

---

## ⚙️ Quick Start Installation

Ensure you have [Node.js](https://nodejs.org) (v16 or higher) installed on your system.

1. **Clone or Extract the Workspace**:
   ```bash
   git clone <repository-link-url>
   cd ludo-online-multiplayer
   ```

2. **Install Dependencies**:
   ```bash
   npm install
   ```

3. **Start the Arena Server**:
   ```bash
   npm start
   ```

4. **Play Game**:
   Open browser and load: [http://localhost:3000](http://localhost:3000)

---

## 🎲 Rules and How To Play

1. **Host a Match**:
   - Enter your Nickname.
   - Select Game Size (2, 3, or 4 Players).
   - Select your preferred Team Color (Red, Blue, Green, or Yellow).
   - Click **Generate Arena**.
2. **Invite Opponents**:
   - Copy the prominent **7-Character Room Code** displayed in the header.
   - Share the code with your friends.
3. **Join an Active Room**:
   - Contenders visit the page, enter their Nickname, select **Join Code** tab, paste the 7-character room code, and hit **Join Lobby**.
4. **Prepare to Launch**:
   - Contenders select their preferred colors from the remaining pool.
   - Players click **Ready**.
   - Once all slots are occupied and marked Ready, the host clicks **Launch Arena**!
5. **Gameplay Flow**:
   - Each player has **30 seconds** to act.
   - Tap the 3D Cube to roll the dice.
   - Select any blinking/glowing token to move it clockwise.
   - **Spawning out of Base**: Requires rolling a **6** (places a token on the starting track cell).
   - **Extra Turns**: Earned by rolling a **6**, capturing an opponent, or bringing a token home. (Consecutive 6 limit is 3, after which turn passes).
   - **Captures**: Landing on an opponent's token back-sends them to their Base, except on Golden Star safe zones.
   - **Victory**: Bring all 4 tokens home (center triangle) to secure your rank!

---

## 🚢 Deployment Guide

### 1. Renting on Render.com (Recommended Free Tier)
1. Fork or push the source code to a GitHub repository.
2. Sign in to your [Render Dashboard](https://render.com) and click **New > Web Service**.
3. Link your GitHub account and select your Ludo repository.
4. Apply these configuration values:
   - **Runtime**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
5. Click **Deploy Web Service**.

### 2. Railway.app Deployment
1. Log into your [Railway Dashboard](https://railway.app).
2. Create a **New Project > Deploy from GitHub repo**.
3. Railway automatically detects `package.json` configurations and boots `npm start` instantly behind a reverse proxy mapping.

### 3. Deploy via Docker Container
You can containerize the applet easily. Create a `Dockerfile` at root:
```dockerfile
FROM node:18-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --production
COPY . .
EXPOSE 3000
CMD ["npm", "start"]
```
Build and run:
```bash
docker build -t ludo-multiplayer .
docker run -p 3000:3000 ludo-multiplayer
```

### 4. VPS Deployment using PM2
To run forever or in background threads on a Virtual Private Server (Ubuntu/Debian):
```bash
sudo npm install -g pm2
pm2 start server.js --name "ludo-arena"
pm2 save
pm2 startup
```

---

## 🔒 Security Compliance & High Concurrency

- **Input Sanitization**: Client nickname values are stripped of HTML tags, sanitized on server, and clipped to 12 characters to prevent room injection and cross-site scripting (XSS).
- **Socket Isolation**: State broadcasts are targeted strictly to room channels `io.to(roomCode)` in order to keep bandwidth overhead minimal and support thousands of concurrent rooms.
- **Empty Room Purger**: Completed rooms and empty/inactive pre-game lobbies are automatically garbage collected to prevent memory leaks in production runtime.

---

## 📜 License

This project is licensed under the terms of the MIT License. Feel free to copy, modify, and distribute it.
