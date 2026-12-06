import { getUserAgent } from '../utilities';

export async function querySparql(query: string, fallbackEndpoint?: string): Promise<Record<string, string>[]> {
  const search = `?query=${encodeURIComponent(query)}`;
  const options = {
    headers: {
      Accept: 'application/sparql-results+json',
      'User-Agent': getUserAgent(),
    },
  };
  let res = await fetch(`https://query-next.wikidata.org/sparql${search}`, options);
  if (fallbackEndpoint && [502, 503, 504].includes(res.status)) {
    await res.text();
    res = await fetch(`${fallbackEndpoint}${search}`, options);
  }
  if (!res.ok) {
    throw new Error(`Wikidata SPARQL query failed (HTTP ${res.status}): ${await res.text()}`);
  }
  const data = await res.json();
  return data.results.bindings.map(
    (binding: Record<string, { value: string }>) => Object.fromEntries(
      Object.entries(binding).map((entry) => [entry[0], entry[1].value]),
    ),
  );
}

function companiesWithMayaIdQuery() {
  return `
  SELECT ?entityId ?mayaId ?articleName WHERE {
    ?entity wdt:P10817 ?mayaId .
  
    OPTIONAL {
      ?article schema:about ?entity ;
               schema:name ?articleName ;
               schema:isPartOf <https://he.wikipedia.org/> .
    }
  
    BIND(STRAFTER(STR(?entity), "entity/") AS ?entityId) .
  }`;
}

function personWithBirthdayInDayQuery(day: number, month: number) {
  return `
  SELECT DISTINCT ?hebrewArticle WHERE {
    ?hebrewArticle schema:isPartOf <https://he.wikipedia.org/>;
      schema:about ?person.
    ?person wdt:P31 wd:Q5;
      wdt:P569 ?birthDate.
    FILTER(MONTH(?birthDate) = ${month} && DAY(?birthDate) = ${day})
    FILTER NOT EXISTS { ?person wdt:P570 ?deathDate. }
  }`;
}

function companiesWithTickerQuery() {
  return `SELECT ?companyId ?exchangeLabel ?exchangeShortName ?ticker ?articleName WHERE {
      ?company p:P414 ?statement.
      ?statement ps:P414 ?exchange.
      OPTIONAL { ?statement pq:P249 ?ticker. }
      OPTIONAL { ?exchange wdt:P1813 ?exchangeShortName. }
  
      ?article schema:about ?company;
              schema:isPartOf <https://he.wikipedia.org/>;
              schema:name ?articleName.
  
      SERVICE wikibase:label { bd:serviceParam wikibase:language "he,en". }
  
      BIND(STRAFTER(STR(?company), "entity/") AS ?companyId)
    }`;
}

export type CompaniesWithMayaIdResult = {
  entityId: string;
  mayaId: string;
  articleName?: string;
}

export async function companiesWithMayaId(): Promise<CompaniesWithMayaIdResult[]> {
  return querySparql(companiesWithMayaIdQuery(), 'https://query.wikidata.org/sparql')
    .then((results) => results.map((result) => ({
      entityId: result.entityId,
      mayaId: result.mayaId,
      articleName: result.articleName,
    })));
}

export type PersonWithBirthdayInDayResult = {
  hebrewArticle: string;
}
export async function personWithBirthdayInDay(day: number, month: number): Promise<PersonWithBirthdayInDayResult[]> {
  return querySparql(personWithBirthdayInDayQuery(day, month)).then((results) => results.map((result) => ({
    hebrewArticle: result.hebrewArticle,
  })));
}

export type CompaniesWithTickerResult = {
  companyId: string;
  exchangeLabel: string;
  exchangeShortName: string;
  ticker: string;
  articleName: string;
}

export async function companiesWithTicker(): Promise<CompaniesWithTickerResult[]> {
  return querySparql(companiesWithTickerQuery()).then((results) => results.map((result) => ({
    companyId: result.companyId,
    exchangeLabel: result.exchangeLabel,
    exchangeShortName: result.exchangeShortName,
    ticker: result.ticker,
    articleName: result.articleName,
  })));
}
