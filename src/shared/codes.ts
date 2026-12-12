// Mini-codes imprimés sur les étiquettes, et lecture de ce qu'un scan renvoie.
//
// Le QR contient une adresse complète (https://<domaine>/t/CODE) pour que l'appareil photo du
// téléphone ouvre directement la fiche. L'étiquette, elle, n'affiche que le nom et le mini-code,
// qui peut être tapé à la main si le QR est abîmé.

/** Sans 0/O, 1/I/L ni U : pas de confusion à la lecture ni à la saisie. */
export const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
/**
 * Quatre caractères : 810 000 codes possibles. La longueur ne sert pas à l'unicité (le serveur la
 * vérifie à la création) mais à ce qu'une faute de frappe tombe rarement sur le code d'un autre
 * objet : environ une fois sur mille pour quelques centaines d'outils et de lieux.
 */
export const CODE_LENGTH = 4;

const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function generateCode(randomBytes: (n: number) => Uint8Array): string {
  let out = '';
  // Tirage par rejet pour rester uniforme (256 n'est pas multiple de 30).
  const limit = 256 - (256 % CODE_ALPHABET.length);
  while (out.length < CODE_LENGTH) {
    for (const byte of randomBytes(CODE_LENGTH * 2)) {
      if (byte < limit && out.length < CODE_LENGTH) out += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return out;
}

/** Normalise une saisie manuelle : majuscules, sans espaces ni tirets. Null si ce n'est pas un code. */
export function normalizeCode(input: string): string | null {
  const cleaned = input.toUpperCase().replace(/[\s\-_.]/g, '');
  return CODE_PATTERN.test(cleaned) ? cleaned : null;
}

export type ScanTarget = { kind: 'tool' | 'location' | 'unknown'; code: string };

/**
 * Interprète le texte d'un QR ou d'une saisie. Le domaine est ignoré volontairement : une
 * étiquette imprimée avec une ancienne adresse reste lisible par le scanner de l'application.
 */
export function parseScan(text: string): ScanTarget | null {
  const trimmed = text.trim();
  const match = /(?:^|\/)([tl])\/([A-Za-z0-9]+)\/?(?:[?#].*)?$/i.exec(trimmed);
  if (match) {
    const code = normalizeCode(match[2] as string);
    if (!code) return null;
    return { kind: (match[1] as string).toLowerCase() === 't' ? 'tool' : 'location', code };
  }
  const code = normalizeCode(trimmed);
  return code ? { kind: 'unknown', code } : null;
}

/** Adresse encodée dans le QR. En majuscules, le QR utilise le mode alphanumérique et sort plus petit. */
export function scanUrl(publicUrl: string, kind: 'tool' | 'location', code: string, uppercase: boolean): string {
  const base = publicUrl.replace(/\/+$/, '');
  const url = `${base}/${kind === 'tool' ? 't' : 'l'}/${code}`;
  return uppercase ? url.toUpperCase() : url;
}
