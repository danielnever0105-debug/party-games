/* Room-code online play for the party games. One screen hosts, everyone else joins with a four letter code.
   Devices connect straight to each other (WebRTC, through PeerJS). The public PeerJS server only introduces them.
   Nothing is stored anywhere: when the host closes the page, the room is gone. */
(() => {
  const LIB = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js', QR = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
  const loaded = {}, load = u => loaded[u] ??= new Promise((r, j) => { const s = document.createElement('script'); s.src = u; s.onload = r; s.onerror = () => { delete loaded[u]; j(Error('offline')) }; document.head.append(s) });
  const wait = ms => new Promise(r => setTimeout(r, ms)), DEAD = 13000, BEAT = 4000;
  const post = (c, o) => { try { if (c && c.open) c.send(JSON.stringify(o)) } catch (e) { } };
  const read = m => { try { const o = JSON.parse(m); return o && typeof o === 'object' ? o : {} } catch (e) { return {} } };
  let lock = null; const awake = async () => { try { if (!document.hidden) lock = await navigator.wakeLock.request('screen') } catch (e) { } };
  let on = 0; document.addEventListener('visibilitychange', () => { if (on) awake() });

  // open a Peer, resolves once the introducer has accepted it
  const open = id => new Promise((res, rej) => {
    const p = id ? new Peer(id) : new Peer(), t = setTimeout(() => { p.destroy(); rej(Error('timeout')) }, 15000);
    p.once('open', () => { clearTimeout(t); res(p) });
    p.once('error', e => { clearTimeout(t); if (!p.open) { p.destroy(); rej(e) } });
  });

  const code = () => Array.from({ length: 4 }, () => 'BCDFGHJKLMNPRSTVWXZ'[Math.random() * 19 | 0]).join('');

  /* host(game, {code, onPeers}) -> {code, send(pid, data), peers(), close()}
     onPeers gets [{pid, live, ...everything that player has set}] whenever anything changes. */
  async function host(game, { code: want, onPeers }) {
    await load(LIB); let c = want || code(), peer, shut = false;
    for (let i = 0; ; i++) try { peer = await open('partygames-' + game + '-' + c); break } catch (e) { if (e.type !== 'unavailable-id' || i > 20) throw e; if (want) await wait(4000); else c = code() }
    const all = new Map(), last = new Map(), list = () => [...all.values()].map(x => ({ ...x.data, pid: x.pid, live: x.live }));
    let q = 0; const tell = () => { if (!q) q = setTimeout(() => { q = 0; if (!shut) onPeers(list()) }, 20) };
    peer.on('connection', k => {
      let who = null; k.on('data', m => {
        const o = read(m); if (o.t === 'hi' && typeof o.pid === 'string' && o.pid.length > 5 && o.pid.length < 40) {
          if (all.size > 11 && !all.has(o.pid)) return k.close();
          const old = all.get(o.pid); if (old && old.k !== k) try { old.k.close() } catch (e) { }
          who = { pid: o.pid, k, live: true, at: Date.now(), data: {} }; all.set(o.pid, who); if (last.has(o.pid)) post(k, { t: 's', d: last.get(o.pid) })
        }
        if (!who || all.get(who.pid) !== who) return; who.at = Date.now(); const back = !who.live; who.live = true;
        if (o.d && typeof o.d === 'object') { who.data = o.d; tell() } else if (back) tell()
      });
      k.on('close', () => { if (who && all.get(who.pid) === who) { who.live = false; tell() } }); k.on('error', () => { });
    });
    peer.on('disconnected', () => { if (!shut) setTimeout(() => { if (!shut && !peer.destroyed) try { peer.reconnect() } catch (e) { } }, 1500) }); peer.on('error', () => { });
    const beat = setInterval(() => { for (const w of all.values()) { post(w.k, { t: 'p' }); if (w.live && Date.now() - w.at > DEAD) { w.live = false; tell() } } }, BEAT); on++; awake();
    return { code: c, peers: list, send(pid, d) { last.set(pid, d); post(all.get(pid)?.k, { t: 's', d }) }, drop(pid) { all.delete(pid); last.delete(pid) }, close() { shut = true; on--; clearInterval(beat); for (const w of all.values()) post(w.k, { t: 'bye' }); setTimeout(() => peer.destroy(), 300) } }
  }

  /* join(game, code, {hello, onData, onState}) -> {set(patch), close()}
     hello and every later set() are merged into one object that is resent after a dropped connection. onState: 'on' | 'off' | 'nohost' | 'bye' */
  async function join(game, c, { hello, onData, onState }) {
    await load(LIB); let id; try { id = sessionStorage.partyPid ||= Math.random().toString(36).slice(2) + Date.now().toString(36) } catch (e) { id = Math.random().toString(36).slice(2) + Date.now().toString(36) }
    let mine = { ...hello }, peer = null, k = null, shut = false, at = 0, st = '', busy = false; const state = s => { if (s !== st && !shut) { st = s; onState(s) } };
    const go = async () => {
      if (busy || shut) return; busy = true; try {
        if (!peer || peer.destroyed || peer.disconnected) { peer?.destroy(); peer = await open(); peer.on('error', e => { if (e.type === 'peer-unavailable') state('nohost') }) }
        try { k?.close() } catch (e) { } const n = k = peer.connect('partygames-' + game + '-' + c, { reliable: true });
        await new Promise(r => {
          const t = setTimeout(r, 9000); n.on('open', () => { at = Date.now(); post(n, { t: 'hi', pid: id, d: mine }); clearTimeout(t); r() });
          n.on('data', m => { if (n !== k || shut) return; at = Date.now(); const o = read(m); if (o.t === 'bye') return state('bye'); state('on'); if (o.t === 's') onData(o.d) }); n.on('close', () => { if (n === k) state('off') }); n.on('error', () => { }); peer.once('error', () => { clearTimeout(t); r() })
        });
        if (!n.open && !st) state('nohost')
      } catch (e) { state('off') } busy = false
    };
    const beat = setInterval(() => { if (k?.open && Date.now() - at < DEAD) post(k, { t: 'p' }); else { if (st === 'on') state('off'); if (st !== 'bye' || Math.random() < .3) go() } }, BEAT); on++; awake(); go();
    return { pid: id, set(p) { Object.assign(mine, p); post(k, { t: 'm', d: mine }) }, close() { shut = true; on--; clearInterval(beat); try { k?.close() } catch (e) { } setTimeout(() => peer?.destroy(), 200) } }
  }

  const link = c => location.href.split('#')[0] + '#' + c;
  async function qr(el, c) { try { await load(QR); const q = qrcode(0, 'M'); q.addData(link(c)); q.make(); el.innerHTML = q.createSvgTag({ cellSize: 4, margin: 8, scalable: true }); const s = el.querySelector('svg'); s.style.cssText = 'width:100%;height:auto;display:block;border-radius:8px'; s.setAttribute('aria-label', 'QR code to join this game') } catch (e) { el.remove() } }
  const hash = () => { const h = location.hash.slice(1).toUpperCase(); return /^[BCDFGHJKLMNPRSTVWXZ]{4}$/.test(h) ? h : '' };
  window.PartyNet = { host, join, link, qr, hash };
})();
