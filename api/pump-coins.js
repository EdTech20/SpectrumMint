let cachedCoinsData = null;
let lastCoinsFetchTime = 0;
const CACHE_TTL_MS = 15000;

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');

  const urlObj = new URL(req.url || '/api/pump-coins', 'https://spectrummint.vercel.app');
  const isRefresh = urlObj.searchParams.get('refresh') === 'true';
  const sort = urlObj.searchParams.get('sort') || 'last_trade_timestamp';

  const now = Date.now();
  if (!isRefresh && cachedCoinsData && (now - lastCoinsFetchTime < CACHE_TTL_MS)) {
    res.status(200).json(cachedCoinsData);
    return;
  }

  try {
    const [boostsRes, profileRes] = await Promise.all([
      fetch('https://api.dexscreener.com/token-boosts/latest/v1', {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      }).then(r => (r.ok ? r.json() : [])).catch(() => []),
      fetch('https://api.dexscreener.com/token-profiles/latest/v1', {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      }).then(r => (r.ok ? r.json() : [])).catch(() => [])
    ]);

    const combined = [];
    const seen = new Set();
    for (const item of [...(Array.isArray(boostsRes) ? boostsRes : []), ...(Array.isArray(profileRes) ? profileRes : [])]) {
      if (item.chainId === 'solana' && item.tokenAddress && !seen.has(item.tokenAddress)) {
        seen.add(item.tokenAddress);
        combined.push(item);
      }
    }

    if (combined.length === 0) {
      throw new Error('No Solana tokens returned');
    }

    let candidates = combined;
    if (isRefresh && combined.length > 8) {
      const rotateBy = Math.floor(Math.random() * (combined.length - 6)) + 1;
      candidates = [...combined.slice(rotateBy), ...combined.slice(0, rotateBy)];
    }

    const topProfiles = candidates.slice(0, 30);
    const addressList = topProfiles.map(p => p.tokenAddress).join(',');

    const pairsMap = new Map();
    try {
      const pairRes = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${addressList}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      if (pairRes.ok) {
        const pairData = await pairRes.json();
        if (Array.isArray(pairData.pairs)) {
          pairData.pairs.forEach(pair => {
            if (pair.baseToken?.address && !pairsMap.has(pair.baseToken.address)) {
              pairsMap.set(pair.baseToken.address, pair);
            }
          });
        }
      }
    } catch (pairErr) {
      console.warn('[API /pump-coins] Pair resolution warning:', pairErr.message);
    }

    const coins = topProfiles.map((p, idx) => {
      const pair = pairsMap.get(p.tokenAddress);
      const name = pair?.baseToken?.name || p.description?.slice(0, 24) || `Solana Coin ${idx + 1}`;
      const symbol = pair?.baseToken?.symbol || p.tokenAddress.slice(0, 4).toUpperCase();
      const usdMcap = pair?.marketCap || pair?.fdv || 0;
      const solMcap = usdMcap > 0 ? Math.max(1.5, parseFloat((usdMcap / 155).toFixed(2))) : 28.5;

      let iconUrl = p.icon || '';
      if (iconUrl.startsWith('ipfs://')) {
        iconUrl = iconUrl.replace('ipfs://', 'https://gateway.pinata.cloud/ipfs/');
      }

      const twitter = p.links?.find(l => l.type === 'twitter' || l.label?.toLowerCase().includes('twitter') || l.url?.includes('x.com'))?.url || '';
      const telegram = p.links?.find(l => l.type === 'telegram' || l.label?.toLowerCase().includes('telegram') || l.url?.includes('t.me'))?.url || '';
      const website = p.links?.find(l => !l.type || l.type === 'website' || l.label?.toLowerCase().includes('website'))?.url || p.url || '';

      const buys = pair?.txns?.h24?.buys || 0;
      const sells = pair?.txns?.h24?.sells || 0;

      return {
        mint: p.tokenAddress,
        name: name.slice(0, 32),
        symbol: symbol.slice(0, 10).toUpperCase(),
        description: p.description || `${name} ($${symbol}) live on Solana.`,
        image_uri: iconUrl || 'https://pump.fun/logo.png',
        metadata_uri: '',
        twitter,
        telegram,
        website,
        market_cap: solMcap,
        usd_market_cap: Math.round(usdMcap),
        reply_count: buys + sells,
        created_timestamp: pair?.pairCreatedAt || now,
        last_trade_timestamp: pair?.pairCreatedAt || now
      };
    });

    if (sort === 'market_cap') {
      coins.sort((a, b) => b.usd_market_cap - a.usd_market_cap);
    } else if (sort === 'created_timestamp') {
      coins.sort((a, b) => (b.created_timestamp || 0) - (a.created_timestamp || 0));
    }

    cachedCoinsData = coins;
    lastCoinsFetchTime = now;
    res.status(200).json(coins);
  } catch (err) {
    if (cachedCoinsData && cachedCoinsData.length > 0) {
      res.status(200).json(cachedCoinsData);
      return;
    }
    res.status(502).json({ error: err.message || 'Unable to load live token feed' });
  }
}
