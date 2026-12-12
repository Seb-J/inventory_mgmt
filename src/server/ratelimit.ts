// Limiteur de débit en mémoire (fenêtre fixe), suffisant pour une instance unique :
// il protège la connexion, l'inscription et le mot de passe oublié contre les essais en rafale.

const MAX_ENTRIES = 20_000;

export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  private lastSweep = 0;

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  /** Vrai tant que la limite n'est pas dépassée pour cette clé. Ne compte rien. */
  allowed(key: string): boolean {
    const entry = this.hits.get(key);
    return !entry || entry.resetAt <= this.now() || entry.count < this.limit;
  }

  /** Compte une tentative. Renvoie false si la limite est dépassée. */
  hit(key: string): boolean {
    const now = this.now();
    this.trim(now);
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  /** Efface le compteur (après une connexion réussie, par exemple). */
  reset(key: string): void {
    this.hits.delete(key);
  }

  get size(): number {
    return this.hits.size;
  }

  /**
   * Garde la table bornée, même face à quelqu'un qui change d'adresse à chaque requête : les entrées
   * expirées sont retirées (au plus une fois par seconde), puis les plus anciennes si cela ne suffit pas.
   */
  private trim(now: number): void {
    if (this.hits.size < MAX_ENTRIES || now - this.lastSweep < 1000) return;
    this.lastSweep = now;
    for (const [key, entry] of this.hits) {
      if (entry.resetAt <= now) this.hits.delete(key);
    }
    let excess = this.hits.size - MAX_ENTRIES / 2;
    for (const key of this.hits.keys()) {
      if (excess-- <= 0) break;
      this.hits.delete(key);
    }
  }
}

/**
 * Clé de comptage pour une adresse de visiteur. En IPv6, un abonné dispose d'un préfixe /64 entier
 * (des milliards de milliards d'adresses) : on compte donc par préfixe, sinon il suffirait de changer
 * d'adresse à chaque essai.
 */
export function addressKey(address: string): string {
  const ip = address
    .trim()
    .toLowerCase()
    // Certains proxys ajoutent le port d'origine : « 203.0.113.7:51234 » ou « [2001:db8::1]:51234 ».
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, '$1')
    .replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
    .replace(/%.*$/, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1] as string;
  if (!ip.includes(':')) return ip;

  const [head = '', tail] = ip.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const groups = tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => '0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
