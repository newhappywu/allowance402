// Asset identity + exact minor-unit amount handling.
//
// Every order binds the full asset identity — network, code, issuer and
// decimals — so two assets that share a code but have different issuers can
// never be confused. Amounts are integer minor units (Stellar: 7 decimals,
// 1 unit = 10^7 minor) end to end; floats only appear at display edges.

export const NETWORK = 'stellar-testnet';
export const DECIMALS = 7;
export const MINOR_PER_UNIT = 10 ** DECIMALS;

export const XLM_ASSET = Object.freeze({
  code: 'XLM',
  issuer: null,
  decimals: DECIMALS,
  network: NETWORK,
});

/** Stablecoin used for dollar-denominated budgets (testnet issuer). */
export function usdAsset(issuer) {
  return { code: 'USD', issuer: issuer ?? null, decimals: DECIMALS, network: NETWORK };
}

/**
 * Normalise user-supplied asset input. Returns null for anything that is
 * not a well-formed asset identity (a non-native asset must name its issuer).
 */
export function normalizeAsset(input) {
  if (!input) return { ...XLM_ASSET };
  if (typeof input === 'string') {
    if (input === 'XLM') return { ...XLM_ASSET };
    const [code, issuer] = input.split(':');
    if (!code || !issuer) return null;
    return { code, issuer, decimals: DECIMALS, network: NETWORK };
  }
  const code = String(input.code ?? '').trim();
  if (!code) return null;
  if (code === 'XLM' && !input.issuer) return { ...XLM_ASSET };
  const issuer = input.issuer ? String(input.issuer).trim() : null;
  if (!issuer) return null; // non-native assets must bind an issuer
  const decimals = input.decimals === undefined ? DECIMALS : Number(input.decimals);
  if (decimals !== DECIMALS) return null; // Stellar assets are 7-decimal
  const network = input.network ?? NETWORK;
  if (network !== NETWORK) return null; // testnet only, by design
  return { code, issuer, decimals, network };
}

export const assetKey = (asset) =>
  asset.code === 'XLM' && !asset.issuer ? 'XLM' : `${asset.code}:${asset.issuer}`;

export const sameAsset = (a, b) => assetKey(a) === assetKey(b);

/**
 * Parse a decimal amount (string or number) into integer minor units.
 * Returns null for invalid input or precision beyond the asset decimals —
 * over-precision amounts are rejected, never silently rounded.
 */
export function amountToMinor(amount, decimals = DECIMALS) {
  if (amount === null || amount === undefined) return null;
  const text = typeof amount === 'number' ? String(amount) : String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [whole, frac = ''] = text.split('.');
  if (frac.length > decimals) return null;
  const minor = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(minor);
}

export function minorToAmount(minor, decimals = DECIMALS) {
  return minor / 10 ** decimals;
}

export function minorToAmountString(minor, decimals = DECIMALS) {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 10 ** decimals);
  const frac = String(abs % 10 ** decimals).padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}
