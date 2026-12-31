// Le relais du tableau partagé de Classeur. Il fait passer les changements d'un PC à l'autre et garde la dernière version,
// pour que vous n'ayez pas besoin d'être connectés en même temps.
// Tout arrive déjà chiffré : la clé est dans le code d'invitation, qui ne passe jamais par ici. Le relais ne peut rien lire.
import { DurableObject } from 'cloudflare:workers';

const TAILLE = 1_400_000, SIGNE = 4_000, PLACES = 10, JOUR = 86_400_000, OUBLI = 180 * JOUR;
const empreinte = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((n) => n.toString(16).padStart(2, '0')).join('');
const JETON = /^[a-f0-9]{64}$/;

export class Salle extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS garde (cle TEXT PRIMARY KEY, valeur) WITHOUT ROWID');
    // Les « tu es là ? » ne réveillent pas le relais : il dort dès que personne n'écrit.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('?', '!'));
    this.rythme = new WeakMap();
  }
  lire(cle) { return this.ctx.storage.sql.exec('SELECT valeur FROM garde WHERE cle = ?', cle).toArray()[0]?.valeur; }
  poser(cle, valeur) { this.ctx.storage.sql.exec('INSERT INTO garde (cle, valeur) VALUES (?, ?) ON CONFLICT (cle) DO UPDATE SET valeur = excluded.valeur', cle, valeur); }

  async fetch() {
    if (this.ctx.getWebSockets().length >= PLACES) return new Response('Trop de monde', { status: 429 });
    const [client, serveur] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(serveur);
    serveur.serializeAttachment({ ok: false });
    return new Response(null, { status: 101, webSocket: client });
  }
  presents() { return this.ctx.getWebSockets().map((w) => w.deserializeAttachment()).filter((x) => x?.ok).map((x) => x.id); }
  atous(x, sauf) { const t = JSON.stringify(x); for (const w of this.ctx.getWebSockets()) if (w !== sauf && w.deserializeAttachment()?.ok) try { w.send(t); } catch { /* parti entre-temps */ } }

  async webSocketMessage(w, brut) {
    const dire = (x) => w.send(JSON.stringify(x)), fermer = (code, t) => { try { dire({ t }); } catch { /* déjà parti */ } w.close(code, t); };
    if (typeof brut !== 'string' || brut.length > TAILLE) return fermer(4009, 'trop');
    const r = this.rythme.get(w) || { a: 0, n: 0 }, maintenant = Date.now();
    if (maintenant - r.a > 5000) { r.a = maintenant; r.n = 0; }
    this.rythme.set(w, r);
    if (++r.n > 60) return fermer(4029, 'doucement');
    let m; try { m = JSON.parse(brut); } catch { return fermer(4000, 'illisible'); }
    const moi = w.deserializeAttachment() || { ok: false };

    if (m.t === 'bonjour' && !moi.ok) {
      if (!JETON.test(m.acces)) return fermer(4003, 'refus');
      const acces = await empreinte(m.acces), connu = this.lire('acces');
      if (!connu) {
        if (!m.creer || !JETON.test(m.maitre)) return fermer(4004, 'absente');
        this.poser('acces', acces); this.poser('maitre', await empreinte(m.maitre)); this.poser('n', 0);
      } else if (connu !== acces) return fermer(4003, 'refus');
      const x = { ok: true, id: crypto.randomUUID().slice(0, 8), maitre: JETON.test(m.maitre) && this.lire('maitre') === await empreinte(m.maitre) };
      w.serializeAttachment(x);
      const n = this.lire('n') || 0;
      dire({ t: 'bienvenue', toi: x.id, n, doc: n > (Number(m.n) || 0) || m.tout ? this.lire('doc') ?? null : null });
      this.atous({ t: 'la', liste: this.presents() });
      return this.dater();
    }
    if (!moi.ok) return fermer(4003, 'refus');

    if (m.t === 'maj') {
      const n = this.lire('n') || 0;
      if (typeof m.doc !== 'string') return undefined;
      // Quelqu'un est passé avant : on lui donne la dernière version, son Classeur réunit les deux et recommence.
      if (m.base !== n) return dire({ t: 'retard', ref: m.ref, n, doc: this.lire('doc') ?? null });
      this.ctx.storage.transactionSync(() => { this.poser('doc', m.doc); this.poser('n', n + 1); });
      dire({ t: 'recu', ref: m.ref, n: n + 1 });
      this.atous({ t: 'maj', n: n + 1, doc: m.doc, de: moi.id }, w);
      return this.dater();
    }
    if (m.t === 'signe' && typeof m.d === 'string' && m.d.length <= SIGNE) return this.atous({ t: 'signe', de: moi.id, d: m.d }, w);
    if (m.t === 'fermer' && moi.maitre) {
      this.atous({ t: 'fermee' });
      for (const x of this.ctx.getWebSockets()) x.close(4010, 'fermee');
      await this.ctx.storage.deleteAlarm();
      this.ctx.storage.sql.exec('DELETE FROM garde');
    }
    return undefined;
  }
  webSocketClose(w, code) { try { w.close(code === 1006 || code === 1005 ? 1000 : code); } catch { /* déjà fermé */ } this.partir(w); }
  webSocketError(w) { this.partir(w); }
  partir(w) { const x = w.deserializeAttachment(); if (x?.ok) { w.serializeAttachment({ ok: false }); this.atous({ t: 'la', liste: this.presents() }, w); } }

  // Un tableau que plus personne n'ouvre pendant six mois est effacé.
  async dater() {
    const vu = Number(this.lire('vu')) || 0;
    if (Date.now() - vu < JOUR) return;
    this.poser('vu', Date.now());
    await this.ctx.storage.setAlarm(Date.now() + OUBLI);
  }
  async alarm() {
    const reste = (Number(this.lire('vu')) || 0) + OUBLI - JOUR - Date.now();
    if (reste > 0 || this.presents().length) return this.ctx.storage.setAlarm(Date.now() + Math.max(reste, JOUR));
    this.ctx.storage.sql.exec('DELETE FROM garde');
  }
}

const PAGE = (adresse) => `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Relais Classeur</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0c0d;color:#edece9;font:16px/1.55 system-ui,sans-serif}main{width:min(560px,88vw)}svg{display:block;width:76px;margin:0 0 26px;padding:16px 14px;border-radius:22px;background:#6c68ac}h1{margin:0 0 8px;font-size:30px;font-weight:500;letter-spacing:-.03em}p{margin:0;color:#a3a19c}.a{display:flex;gap:8px;margin:26px 0 22px}code{flex:1;overflow:auto;padding:13px 18px;border-radius:22px;background:#171719;font:15px ui-monospace,Consolas,monospace;white-space:nowrap}button{padding:0 22px;border:0;border-radius:22px;background:#edece9;color:#0c0c0d;font:500 15px system-ui;cursor:pointer}</style>
<main><svg viewBox="0 0 48 28" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4l12 10L4 24M44 4L32 14l12 10M19 25h10"/></svg><h1>Ton relais marche</h1><p>Copie cette adresse, c’est celle dont Classeur a besoin.</p><div class="a"><code id="a">${adresse}</code><button id="b" type="button">Copier</button></div><p>Il fait passer les tableaux partagés d’un PC à l’autre. Tout est chiffré avant d’arriver ici : personne ne peut les lire, même pas toi depuis Cloudflare.</p></main>
<script>b.onclick=async()=>{await navigator.clipboard.writeText(a.textContent);b.textContent='Copiée'}</script></html>`;

export default {
  async fetch(q, env) {
    const u = new URL(q.url), salle = /^\/salle\/([a-f0-9]{40})$/.exec(u.pathname);
    if (salle) {
      if (q.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('Ouvre ce tableau depuis Classeur.', { status: 426 });
      return env.SALLES.get(env.SALLES.idFromName(salle[1])).fetch(q);
    }
    if (u.pathname === '/sante') return Response.json({ relais: 'classeur', version: 1 }, { headers: { 'cache-control': 'no-store' } });
    if (u.pathname !== '/') return new Response('Rien ici.', { status: 404 });
    return new Response(PAGE(u.origin.replace(/[<>&"]/g, '')), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' } });
  },
};
