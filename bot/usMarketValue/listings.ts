const listingOverrides: Record<string, string> = {
  6758: '6758:TYO',
  7203: '7203:TYO',
  7267: '7267:TYO',
  7751: '7751:TYO',
  4502: '4502:TYO',
  600029: '600029:SHA',
  600115: '600115:SHA',
  'NASDAQ:PHG': 'PHG:NYSE',
  'NASDAQ:NUS': 'NUS:NYSE',
  'NYSE:ICL': 'ICL:NYSE',
  'OTCMKTS:ZNOG': 'ZNOG:OTCMKTS',
  BBVA: 'BBVA:BME',
  LOGI: 'LOGN:SWX',
  SAP: 'SAP:ETR',
  HSBA: 'HSBA:LON',
  UCG: 'UCG:BIT',
  SMSN: 'SMSN:LON',
  PANDORA: 'PNDORA:CPH',
  PNDORA: 'PNDORA:CPH',
  SWHC: 'SWBI:NASDAQ',
  FNMA: 'FNMA:OTCMKTS',
  FMCC: 'FMCC:OTCMKTS',
};
const otherExchanges: Record<string, string> = {
  N: 'NYSE', A: 'NYSEAMERICAN', P: 'NYSEARCA', V: 'IEX', Z: 'BATS',
};

export function normalizeSymbol(symbol: string): string {
  return symbol.toUpperCase().replaceAll('.', '-');
}

export function normalizeListing(listing: string): string {
  const [symbol, exchange] = listing.split(':');
  return `${normalizeSymbol(symbol)}:${exchange.toUpperCase()}`;
}

export function parseDirectories(nasdaq: string, other: string): Map<string, string> {
  const rows = (text: string) => text.trim().split(/\r?\n/).slice(1).map((row) => row.split('|'));
  return new Map([
    ...rows(nasdaq).filter((row) => row[3] === 'N' && row[6] !== 'Y')
      .map((row) => [normalizeSymbol(row[0]), 'NASDAQ'] as const),
    ...rows(other).filter((row) => row[6] === 'N' && row[4] !== 'Y' && otherExchanges[row[2]])
      .map((row) => [normalizeSymbol(row[0]), otherExchanges[row[2]]] as const),
  ]);
}

export async function fetchDirectories(signal: AbortSignal) {
  const data = await Promise.all(['nasdaqlisted', 'otherlisted'].map(async (filename) => {
    const response = await fetch(
      `https://www.nasdaqtrader.com/dynamic/SymDir/${filename}.txt`,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
    );
    if (!response.ok) throw new Error(`Nasdaq symbol directory returned HTTP ${response.status}`);
    return response.text();
  }));
  return parseDirectories(data[0], data[1]);
}

export function companyListing(id: string, previous: string | undefined, directories: ReadonlyMap<string, string>) {
  const [first, second] = id.split(':');
  const ticker = second || first;
  const symbol = normalizeSymbol(ticker);
  const exchange = second ? first.toUpperCase() : directories.get(symbol);
  const override = listingOverrides[id];
  const listing = override ?? (exchange && `${ticker.toUpperCase()}:${exchange}`);
  const [listingTicker, listingExchange] = listing?.split(':') ?? [ticker, ''];
  const isUs = (!previous || previous === 'USD')
    && ['NASDAQ', 'NYSE', 'NYSEAMERICAN', 'NYSEARCA', 'BATS', 'IEX'].includes(listingExchange);
  return {
    id, ticker, listing, symbol: normalizeSymbol(listingTicker), isUs,
  };
}
