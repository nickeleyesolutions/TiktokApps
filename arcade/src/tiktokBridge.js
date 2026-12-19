// Connection manager for tiktok-live-connector (v2.x).
// Emits ('raw', kind, payload) for every event the game cares about and
// ('status', {...}) whenever the connection state changes.
//
// Reconnects with exponential backoff + jitter, so a dropped WebSocket does
// not end the show. The game state lives in the stage page, so a reconnect
// never resets the match.
//
// DEVICE_BLOCKED: TikTok's WebSocket server refuses the upgrade and names the
// reason in its handshake-msg header (the connector only passes it on). A fresh
// connection gets a fresh identity from the sign server, so a few quick retries
// with a different browser preset usually clear a one-off block; a block that
// keeps coming back points at the server's IP, so the bridge then waits minutes
// instead of hammering (which would also use up the sign server's anonymous
// quota). TIKTOK_PROXY (socks5h://127.0.0.1:1080 from an SSH tunnel to a home
// PC, or an http:// proxy) sends TikTok traffic out through another IP.
import { EventEmitter } from 'node:events';
import { TikTokLiveConnection, WebcastEvent, ControlEvent, Devices, Screens, Locations, SignatureRateLimitError } from 'tiktok-live-connector';

const QUICK_BLOCK_RETRIES = 3; // fast retries with a new identity before cooling down
const BLOCK_COOLDOWN_MS = [3, 6, 10, 15].map((m) => m * 60000);

export function classifyError(e) {
  const text = String((e && e.name) || '') + ' ' + String((e && e.message) || e || '');
  if (/offline|not live|not started|isn.?t online|not online|UserOffline/i.test(text)) return 'offline';
  if (/DEVICE_BLOCKED/i.test(text)) return 'blocked';
  if ((e && (e instanceof SignatureRateLimitError || e.name === 'SignatureRateLimitError')) || /rate.?limit|too many connections/i.test(text)) return 'ratelimit';
  return 'error';
}

// Plain-language line for the director.
export function explainError(kind, msg) {
  if (kind === 'blocked') return 'TikTok refused the connection from this server (DEVICE_BLOCKED). Retrying with a new identity; if it keeps happening, see "TikTok connection blocked" in GOOGLE_CLOUD.md.';
  if (kind === 'ratelimit') return 'The signing service asked us to slow down. Waiting before the next try.';
  return msg;
}

async function proxyAgent(url) {
  if (/^socks/i.test(url)) {
    const { SocksProxyAgent } = await import('socks-proxy-agent');
    return new SocksProxyAgent(url);
  }
  const { HttpsProxyAgent } = await import('https-proxy-agent');
  return new HttpsProxyAgent(url);
}

const pick = (arr, avoid) => {
  let i = Math.floor(Math.random() * arr.length);
  if (arr.length > 1 && arr[i] === avoid) i = (i + 1) % arr.length;
  return arr[i];
};

// Close a connection we no longer want, including one still in its WebSocket
// handshake: the connector's disconnect() does nothing before CONNECTED, and ws
// keeps a refused upgrade open while an 'unexpected-response' listener exists.
function retire(conn) {
  try {
    if (conn.wsClient && conn.wsClient.terminate) conn.wsClient.terminate();
  } catch {
    /* already closed */
  }
  return Promise.resolve()
    .then(() => conn.disconnect())
    .catch(() => {});
}

const EVENTS = [
  ['chat', WebcastEvent.CHAT],
  ['gift', WebcastEvent.GIFT],
  ['like', WebcastEvent.LIKE],
  ['share', WebcastEvent.SHARE],
  ['follow', WebcastEvent.FOLLOW],
  ['member', WebcastEvent.MEMBER],
  ['roomUser', WebcastEvent.ROOM_USER],
  ['streamEnd', WebcastEvent.STREAM_END],
];

export class TikTokBridge extends EventEmitter {
  constructor({ signApiKey, proxy, factory } = {}) {
    super();
    this.factory = factory || ((user, opts) => new TikTokLiveConnection(user, opts)); // tests pass a fake
    this.signApiKey = signApiKey || undefined;
    this.proxy = proxy || '';
    this.agentP = null; // one proxy agent, shared by every attempt
    this.direct = false; // true = skip the proxy for this attempt (the tunnel is down)
    this.blocked = 0; // DEVICE_BLOCKED in a row
    this.cooldowns = 0;
    this.conn = null;
    this.username = '';
    this.wanted = false;
    this.attempt = 0;
    this.timer = null;
    this.gen = 0; // bumped by connect()/disconnect(); an attempt from an older generation stops
    this.lastDevice = Devices[6]; // the connector's default preset
    this.state = { status: 'idle', username: '', roomId: '', error: '', attempt: 0 };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('status', this.state);
  }

  async connect(username) {
    const gen = ++this.gen;
    await this.stop();
    if (gen !== this.gen) return; // a newer connect() or disconnect() won
    this.username = String(username || '').replace(/^@/, '').trim();
    if (!this.username) return;
    this.wanted = true;
    this.attempt = 0;
    this.blocked = 0;
    this.cooldowns = 0;
    this.direct = false;
    this.open(gen);
  }

  async open(gen = this.gen) {
    if (!this.wanted || gen !== this.gen) return;
    this.setState({ status: 'connecting', username: this.username, attempt: this.attempt, retryInMs: 0 });
    const opts = {
      signApiKey: this.signApiKey,
      processInitialData: false, // do not replay old chat as new joins
      enableExtendedGiftInfo: false,
    };
    // after a block, look like a different desktop browser on each try
    if (this.blocked > 0) {
      this.lastDevice = pick(Devices, this.lastDevice);
      opts.clientPresets = { device: this.lastDevice, screen: pick(Screens), location: pick(Locations) };
    }
    const viaProxy = !!this.proxy && !this.direct;
    if (viaProxy) {
      try {
        this.agentP = this.agentP || proxyAgent(this.proxy);
        const agent = await this.agentP;
        opts.webClientOptions = { agent: { http: agent, https: agent } };
        opts.wsClientOptions = { agent };
      } catch (e) {
        this.agentP = null;
        console.warn('[tiktok] TIKTOK_PROXY ignored:', e.message);
      }
    }
    if (!this.wanted || gen !== this.gen) return;
    const conn = this.factory(this.username, opts);
    this.conn = conn;
    const mine = () => this.conn === conn;
    for (const [kind, ev] of EVENTS) conn.on(ev, (data) => mine() && this.emit('raw', kind, data));
    conn.on(ControlEvent.DISCONNECTED, () => {
      if (!mine()) return;
      this.setState({ status: 'disconnected' });
      this.scheduleReconnect();
    });
    conn.on(ControlEvent.ERROR, (err) => {
      if (!mine()) return;
      const msg = (err && (err.info || (err.exception && err.exception.message))) || String(err);
      this.setState({ error: String(msg).slice(0, 200) });
    });
    try {
      const st = await conn.connect();
      if (!mine()) return void retire(conn);
      // The live check can report a stale room as live ("room not started").
      // Only call it connected when TikTok's room info says the room is live (status 2).
      const info = st && st.roomInfo && (st.roomInfo.data || st.roomInfo);
      if (info && info.status !== undefined && info.status !== 2) throw Object.assign(new Error('room is not live (status ' + info.status + ')'), { name: 'UserOfflineError' });
      if (info && info.message === 'room not started') throw Object.assign(new Error('room not started'), { name: 'UserOfflineError' });
      this.attempt = 0;
      this.blocked = 0;
      this.cooldowns = 0;
      this.direct = false;
      this.setState({ status: 'connected', roomId: st && st.roomId ? String(st.roomId) : '', error: '', retryInMs: 0 });
      console.log(`[tiktok] connected to @${this.username} room ${this.state.roomId}`);
    } catch (e) {
      if (!mine()) return void retire(conn);
      // e.g. "The requested user isn't online :(" from the connector
      const kind = classifyError(e);
      this.conn = null; // so its late 'disconnected' event does not overwrite the status below
      retire(conn);
      const msg = String((e && e.message) || e).slice(0, 200);
      console.warn(`[tiktok] connect failed (@${this.username}):`, msg);
      if (kind === 'offline') {
        this.blocked = 0;
        this.setState({ status: 'waiting-for-live', error: msg });
        return this.scheduleReconnect(30000);
      }
      // with a proxy: if the tunnel fails, try straight from this server once,
      // then go back to the tunnel (a working tunnel is never abandoned for good)
      if (this.proxy) this.direct = viaProxy && kind === 'error';
      if (kind === 'blocked') {
        this.blocked++;
        if (this.blocked <= QUICK_BLOCK_RETRIES) {
          this.setState({ status: 'blocked', error: explainError(kind, msg) });
          return this.scheduleReconnect(2500 * this.blocked);
        }
        const wait = BLOCK_COOLDOWN_MS[Math.min(this.cooldowns++, BLOCK_COOLDOWN_MS.length - 1)];
        this.blocked = 1; // next round: a fresh identity, then quick retries again
        this.setState({ status: 'blocked', error: explainError(kind, msg) });
        return this.scheduleReconnect(wait);
      }
      if (kind === 'ratelimit') {
        const ra = Number(e && e.retryAfter); // milliseconds (connector converts Retry-After)
        const wait = Number.isFinite(ra) && ra > 0 ? ra : 120000;
        this.setState({ status: 'error', error: explainError(kind, msg) });
        return this.scheduleReconnect(Math.min(30 * 60000, Math.max(30000, wait)));
      }
      this.setState({ status: 'error', error: msg });
      this.scheduleReconnect(0);
    }
  }

  scheduleReconnect(minDelay = 0) {
    if (!this.wanted || this.timer) return;
    this.attempt++;
    // offline: a steady ~30 s check, so going live is picked up quickly;
    // errors: exponential backoff up to 60 s
    const base = minDelay > 0 ? minDelay : Math.min(60000, 2000 * Math.pow(2, this.attempt - 1));
    const delay = base * (0.85 + Math.random() * 0.3);
    const keep = this.state.status === 'waiting-for-live' || this.state.status === 'blocked';
    this.setState({ status: keep ? this.state.status : 'reconnecting', attempt: this.attempt, retryInMs: Math.round(delay) });
    const gen = this.gen;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.open(gen);
    }, delay);
  }

  async stop() {
    this.wanted = false;
    clearTimeout(this.timer);
    this.timer = null;
    const c = this.conn;
    this.conn = null;
    if (c) await retire(c);
  }

  async disconnect() {
    ++this.gen;
    await this.stop();
    this.setState({ status: 'idle', roomId: '', error: '', attempt: 0, retryInMs: 0 });
  }
}
